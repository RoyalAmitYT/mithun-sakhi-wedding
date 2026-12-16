/**
 * Zero-dependency streaming ZIP STORE (compression method = 0) generator.
 *
 * Designed specifically for original wedding JPGs:
 * - Preserves every original JPG bitstream untouched (zero recompression).
 * - Streams chunks directly with backpressure without buffering the entire ZIP archive in memory.
 * - Uses PKZIP Data Descriptors (flag bit 3 = 0x0008) + UTF-8 filenames (bit 11 = 0x0800).
 * - Aborts cleanly on client disconnect, upstream errors, or byte-count mismatches so incomplete
 *   ZIP archives are never silently sealed and upstream Drive fetches are canceled promptly.
 */

export const MAX_ZIP_FILES = 15;
export const MAX_ZIP_TOTAL_BYTES = 140 * 1024 * 1024; // 140 MB per batch for mobile memory & Vercel Hobby safety

export interface ZipStoreEntryInput {
  name: string;
  expectedSize?: number;
  openStream: () => Promise<ReadableStream<Uint8Array>>;
  onCancel?: () => Promise<void> | void;
}

export interface CreateZipStoreOptions {
  signal?: AbortSignal;
}

interface CompletedZipEntry {
  nameBytes: Uint8Array;
  crc32: number;
  size: number;
  localHeaderOffset: number;
  dosTime: number;
  dosDate: number;
}

// Precompute IEEE 802.3 CRC-32 lookup table
const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

export function crc32Update(crc: number, chunk: Uint8Array): number {
  let c = (crc ^ 0xffffffff) >>> 0;
  for (let i = 0; i < chunk.length; i++) {
    c = (CRC32_TABLE[(c ^ chunk[i]) & 0xff] ^ (c >>> 8)) >>> 0;
  }
  return (c ^ 0xffffffff) >>> 0;
}

export function sanitizeZipEntryName(rawName: string): string {
  const base = rawName
    .replace(/[/\\]+/g, "_")
    .replace(/\.\.+/g, "_")
    .replace(/[\x00-\x1f\x7f<>:"|?*]+/g, "_")
    .replace(/^\.+/, "")
    .trim();
  return base || "wedding-photo.jpg";
}

export function deduplicateZipEntryNames(names: string[]): string[] {
  const seen = new Map<string, number>();
  return names.map((raw) => {
    const clean = sanitizeZipEntryName(raw);
    const key = clean.toLowerCase();
    const count = seen.get(key) ?? 0;
    seen.set(key, count + 1);
    if (count === 0) return clean;

    const dotIdx = clean.lastIndexOf(".");
    if (dotIdx > 0) {
      return `${clean.slice(0, dotIdx)}_${count + 1}${clean.slice(dotIdx)}`;
    }
    return `${clean}_${count + 1}`;
  });
}

function getDosDateTime(date = new Date()): { dosTime: number; dosDate: number } {
  const year = Math.max(1980, date.getFullYear());
  const dosTime =
    ((date.getHours() & 0x1f) << 11) |
    ((date.getMinutes() & 0x3f) << 5) |
    ((date.getSeconds() >> 1) & 0x1f);
  const dosDate =
    (((year - 1980) & 0x7f) << 9) |
    (((date.getMonth() + 1) & 0x0f) << 5) |
    (date.getDate() & 0x1f);
  return { dosTime, dosDate };
}

function buildLocalFileHeader(
  nameBytes: Uint8Array,
  dosTime: number,
  dosDate: number
): Uint8Array {
  const header = new Uint8Array(30 + nameBytes.length);
  const view = new DataView(header.buffer);
  view.setUint32(0, 0x04034b50, true); // Local file header signature
  view.setUint16(4, 20, true); // Version needed to extract (2.0)
  view.setUint16(6, 0x0808, true); // General purpose bit flag: Data Descriptor + UTF-8
  view.setUint16(8, 0, true); // Compression method: 0 = STORE (uncompressed)
  view.setUint16(10, dosTime, true);
  view.setUint16(12, dosDate, true);
  view.setUint32(14, 0, true); // CRC-32 (deferred to data descriptor)
  view.setUint32(18, 0, true); // Compressed size (deferred)
  view.setUint32(22, 0, true); // Uncompressed size (deferred)
  view.setUint16(26, nameBytes.length, true);
  view.setUint16(28, 0, true); // Extra field length
  header.set(nameBytes, 30);
  return header;
}

function buildDataDescriptor(crc32: number, size: number): Uint8Array {
  const desc = new Uint8Array(16);
  const view = new DataView(desc.buffer);
  view.setUint32(0, 0x08074b50, true); // Data descriptor signature
  view.setUint32(4, crc32 >>> 0, true);
  view.setUint32(8, size >>> 0, true);
  view.setUint32(12, size >>> 0, true);
  return desc;
}

function buildCentralDirectoryHeader(entry: CompletedZipEntry): Uint8Array {
  const header = new Uint8Array(46 + entry.nameBytes.length);
  const view = new DataView(header.buffer);
  view.setUint32(0, 0x02014b50, true); // Central file header signature
  view.setUint16(4, 20, true); // Version made by
  view.setUint16(6, 20, true); // Version needed to extract
  view.setUint16(8, 0x0808, true); // Flags: Data Descriptor + UTF-8
  view.setUint16(10, 0, true); // Compression method: 0 = STORE
  view.setUint16(12, entry.dosTime, true);
  view.setUint16(14, entry.dosDate, true);
  view.setUint32(16, entry.crc32 >>> 0, true);
  view.setUint32(20, entry.size >>> 0, true);
  view.setUint32(24, entry.size >>> 0, true);
  view.setUint16(28, entry.nameBytes.length, true);
  view.setUint16(30, 0, true); // Extra field length
  view.setUint16(32, 0, true); // File comment length
  view.setUint16(34, 0, true); // Disk number start
  view.setUint16(36, 0, true); // Internal file attributes
  view.setUint32(38, 0, true); // External file attributes
  view.setUint32(42, entry.localHeaderOffset >>> 0, true);
  header.set(entry.nameBytes, 46);
  return header;
}

function buildEndOfCentralDirectory(
  entryCount: number,
  centralDirSize: number,
  centralDirOffset: number
): Uint8Array {
  const eocd = new Uint8Array(22);
  const view = new DataView(eocd.buffer);
  view.setUint32(0, 0x06054b50, true); // EOCD signature
  view.setUint16(4, 0, true); // Number of this disk
  view.setUint16(6, 0, true); // Disk where central directory starts
  view.setUint16(8, entryCount, true);
  view.setUint16(10, entryCount, true);
  view.setUint32(12, centralDirSize >>> 0, true);
  view.setUint32(16, centralDirOffset >>> 0, true);
  view.setUint16(20, 0, true); // ZIP file comment length
  return eocd;
}

/**
 * Estimates the exact byte length of a ZIP STORE archive produced by createZipStoreStream.
 * Used for Content-Length / progress telemetry.
 */
export function estimateZipStoreByteLength(
  entries: Array<{ name: string; sizeBytes: number }>
): number {
  const encoder = new TextEncoder();
  const deduped = deduplicateZipEntryNames(entries.map((e) => e.name));
  let total = 22; // End of Central Directory
  for (let i = 0; i < entries.length; i++) {
    const nameLen = encoder.encode(deduped[i]).length;
    total += 30 + nameLen; // Local File Header
    total += entries[i].sizeBytes; // Raw stored file bytes
    total += 16; // Data Descriptor
    total += 46 + nameLen; // Central Directory Header
  }
  return total;
}

export function createZipStoreStream(
  entries: ZipStoreEntryInput[],
  options?: CreateZipStoreOptions
): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  const uniqueNames = deduplicateZipEntryNames(entries.map((e) => e.name));
  const { dosTime, dosDate } = getDosDateTime();

  let cancelled = Boolean(options?.signal?.aborted);
  let activeReader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  let pullResolver: (() => void) | null = null;
  const openedIndices = new Set<number>();

  const wakePull = () => {
    if (pullResolver) {
      const resolve = pullResolver;
      pullResolver = null;
      resolve();
    }
  };

  const cleanupStreams = async () => {
    cancelled = true;
    wakePull();
    const reader = activeReader;
    activeReader = null;
    if (reader) {
      await reader.cancel().catch(() => {});
    }
    for (let j = 0; j < entries.length; j++) {
      if (!openedIndices.has(j) && entries[j]?.onCancel) {
        await Promise.resolve(entries[j].onCancel?.()).catch(() => {});
      }
    }
  };

  return new ReadableStream<Uint8Array>(
    {
      async start(controller) {
        let offset = 0;
        const completed: CompletedZipEntry[] = [];

        const onSignalAbort = () => {
          void cleanupStreams().then(() => {
            try {
              controller.error(new Error("ZIP download cancelled by client."));
            } catch {
              // Stream already closed or errored
            }
          });
        };

        options?.signal?.addEventListener("abort", onSignalAbort, { once: true });

        const emit = (chunk: Uint8Array) => {
          if (cancelled) return;
          controller.enqueue(chunk);
          offset += chunk.length;
        };

        const waitForBackpressure = async () => {
          if (cancelled) return;
          if (controller.desiredSize !== null && controller.desiredSize <= 0) {
            await new Promise<void>((resolve) => {
              pullResolver = resolve;
            });
          }
        };

        try {
          for (let i = 0; i < entries.length; i++) {
            if (cancelled || options?.signal?.aborted) {
              await cleanupStreams();
              return;
            }

            const entry = entries[i];
            const nameBytes = encoder.encode(uniqueNames[i]);

            // Open upstream stream BEFORE emitting local header so immediate fetch failures abort cleanly
            openedIndices.add(i);
            const upstream = await entry.openStream();
            if (cancelled || options?.signal?.aborted) {
              await upstream.cancel().catch(() => {});
              await cleanupStreams();
              return;
            }

            const reader = upstream.getReader();
            activeReader = reader;

            const localHeaderOffset = offset;
            emit(buildLocalFileHeader(nameBytes, dosTime, dosDate));

            let crc = 0;
            let entrySize = 0;

            try {
              while (true) {
                if (cancelled || options?.signal?.aborted) {
                  await cleanupStreams();
                  return;
                }
                const { done, value } = await reader.read();
                if (cancelled || options?.signal?.aborted) {
                  await cleanupStreams();
                  return;
                }
                if (done) break;
                if (value && value.length > 0) {
                  crc = crc32Update(crc, value);
                  entrySize += value.length;
                  emit(value);
                  await waitForBackpressure();
                }
              }
            } catch (streamErr) {
              await reader.cancel().catch(() => {});
              throw streamErr;
            } finally {
              if (activeReader === reader) {
                activeReader = null;
              }
            }

            if (
              typeof entry.expectedSize === "number" &&
              entry.expectedSize > 0 &&
              entrySize !== entry.expectedSize
            ) {
              throw new Error(
                `Incomplete transfer for "${uniqueNames[i]}": expected ${entry.expectedSize} bytes, received ${entrySize} bytes.`
              );
            }

            emit(buildDataDescriptor(crc, entrySize));

            completed.push({
              nameBytes,
              crc32: crc,
              size: entrySize,
              localHeaderOffset,
              dosTime,
              dosDate,
            });
          }

          if (cancelled || options?.signal?.aborted) {
            await cleanupStreams();
            return;
          }

          const centralDirOffset = offset;
          let centralDirSize = 0;
          for (const item of completed) {
            const cdh = buildCentralDirectoryHeader(item);
            emit(cdh);
            centralDirSize += cdh.length;
          }

          emit(buildEndOfCentralDirectory(completed.length, centralDirSize, centralDirOffset));
          controller.close();
        } catch (err) {
          await cleanupStreams();
          if (!options?.signal?.aborted) {
            controller.error(err instanceof Error ? err : new Error(String(err)));
          }
        } finally {
          options?.signal?.removeEventListener("abort", onSignalAbort);
        }
      },
      pull() {
        wakePull();
      },
      async cancel() {
        await cleanupStreams();
      },
    },
    new ByteLengthQueuingStrategy({ highWaterMark: 512 * 1024 })
  );
}
