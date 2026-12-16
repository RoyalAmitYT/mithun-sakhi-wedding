import type { DrivePhotoItem } from "@/lib/drive-types";

export type PaginationToken = number | "ellipsis";

const SELECTION_STORAGE_KEY = "msw_drive_gallery_selected_v1";
const EMPTY_SELECTION: DrivePhotoItem[] = [];
const selectionListeners = new Set<() => void>();
let cachedRawSelection: string | null = null;
let cachedParsedSelection: DrivePhotoItem[] = EMPTY_SELECTION;

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 MB";
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(0)} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * Computes a compact, mobile-friendly windowed pagination list:
 * e.g. [1, "ellipsis", 4, 5, 6, "ellipsis", 50]
 */
export function getPaginationWindow(
  currentPage: number,
  totalPages: number
): PaginationToken[] {
  if (totalPages <= 7) {
    return Array.from({ length: totalPages }, (_, i) => i + 1);
  }

  const tokens: PaginationToken[] = [1];
  const left = Math.max(2, currentPage - 1);
  const right = Math.min(totalPages - 1, currentPage + 1);

  if (left > 2) {
    tokens.push("ellipsis");
  }

  for (let p = left; p <= right; p++) {
    tokens.push(p);
  }

  if (right < totalPages - 1) {
    tokens.push("ellipsis");
  }

  tokens.push(totalPages);
  return tokens;
}

export function getSelectionSnapshot(): DrivePhotoItem[] {
  if (typeof window === "undefined") return EMPTY_SELECTION;
  try {
    const raw = window.localStorage.getItem(SELECTION_STORAGE_KEY);
    if (raw === cachedRawSelection) {
      return cachedParsedSelection;
    }
    cachedRawSelection = raw;
    if (!raw) {
      cachedParsedSelection = EMPTY_SELECTION;
      return cachedParsedSelection;
    }
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) {
      cachedParsedSelection = EMPTY_SELECTION;
      return cachedParsedSelection;
    }
    cachedParsedSelection = parsed.filter(
      (item): item is DrivePhotoItem =>
        Boolean(item) &&
        typeof item === "object" &&
        typeof (item as DrivePhotoItem).id === "string" &&
        typeof (item as DrivePhotoItem).name === "string"
    );
    return cachedParsedSelection;
  } catch {
    return EMPTY_SELECTION;
  }
}

export function getServerSelectionSnapshot(): DrivePhotoItem[] {
  return EMPTY_SELECTION;
}

export function subscribeSelection(callback: () => void): () => void {
  selectionListeners.add(callback);
  if (typeof window === "undefined") {
    return () => selectionListeners.delete(callback);
  }
  const onStorage = (e: StorageEvent) => {
    if (e.key === SELECTION_STORAGE_KEY) callback();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    selectionListeners.delete(callback);
    window.removeEventListener("storage", onStorage);
  };
}

export function updateStoredSelection(
  updater: DrivePhotoItem[] | ((prev: DrivePhotoItem[]) => DrivePhotoItem[])
): void {
  if (typeof window === "undefined") return;
  const current = getSelectionSnapshot();
  const next = typeof updater === "function" ? updater(current) : updater;
  const serialized = JSON.stringify(next);
  try {
    window.localStorage.setItem(SELECTION_STORAGE_KEY, serialized);
  } catch {
    // Ignore storage quota errors cleanly
  }
  cachedRawSelection = serialized;
  cachedParsedSelection = next;
  for (const listener of selectionListeners) {
    listener();
  }
}

export interface StreamDownloadOptions {
  url: string;
  method?: "GET" | "POST";
  body?: string;
  headers?: Record<string, string>;
  defaultFilename: string;
  fallbackExpectedBytes?: number;
  onProgress?: (loadedBytes: number, totalBytes: number) => void;
  signal?: AbortSignal;
}

/**
 * Downloads a binary stream from an API route while reporting byte progress,
 * surfacing JSON error payloads cleanly, minimizing transient mobile heap duplication,
 * and verifying non-truncated completion.
 */
export async function streamBinaryDownload({
  url,
  method = "GET",
  body,
  headers,
  defaultFilename,
  fallbackExpectedBytes = 0,
  onProgress,
  signal,
}: StreamDownloadOptions): Promise<void> {
  const response = await fetch(url, {
    method,
    headers,
    body,
    signal,
  });

  if (!response.ok) {
    let errorMessage = `Download failed (HTTP ${response.status}).`;
    try {
      const errJson = (await response.json()) as { error?: string };
      if (errJson?.error) errorMessage = errJson.error;
    } catch {
      // Non-JSON error body
    }
    throw new Error(errorMessage);
  }

  if (!response.body) {
    throw new Error("Download stream was empty.");
  }

  const contentLengthHeader =
    response.headers.get("content-length") ||
    response.headers.get("x-zip-expected-bytes");
  const expectedBytes = contentLengthHeader
    ? Number(contentLengthHeader)
    : fallbackExpectedBytes;

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let loadedBytes = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value && value.length > 0) {
      chunks.push(value);
      loadedBytes += value.length;
      onProgress?.(loadedBytes, expectedBytes);
    }
  }

  if (expectedBytes > 0 && loadedBytes !== expectedBytes) {
    chunks.length = 0;
    throw new Error(
      `Download was interrupted (${formatBytes(loadedBytes)} of ${formatBytes(expectedBytes)} received). Please retry.`
    );
  }

  const contentType = response.headers.get("content-type") || "application/octet-stream";
  const blobParts: BlobPart[] = [];
  while (chunks.length > 0) {
    const chunk = chunks.shift()!;
    // Reuse underlying ArrayBuffer cleanly without duplicating full ZIP payload in mobile RAM
    if (
      chunk.buffer instanceof ArrayBuffer &&
      chunk.byteOffset === 0 &&
      chunk.byteLength === chunk.buffer.byteLength
    ) {
      blobParts.push(chunk.buffer);
    } else {
      blobParts.push(chunk.slice().buffer);
    }
  }

  const blob = new Blob(blobParts, { type: contentType });
  blobParts.length = 0;
  const objectUrl = URL.createObjectURL(blob);

  try {
    const anchor = document.createElement("a");
    anchor.href = objectUrl;
    anchor.download = defaultFilename;
    anchor.style.display = "none";
    document.body.appendChild(anchor);
    anchor.click();
    document.body.removeChild(anchor);
  } finally {
    setTimeout(() => URL.revokeObjectURL(objectUrl), 1500);
  }
}
