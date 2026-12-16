import { NextRequest, NextResponse } from "next/server";
import {
  DriveApiError,
  isValidDriveFileId,
  openDriveOriginalStream,
  verifyAndGetDrivePhoto,
  type DrivePhotoItem,
} from "@/lib/google-drive";
import {
  createZipStoreStream,
  estimateZipStoreByteLength,
  MAX_ZIP_FILES,
  MAX_ZIP_TOTAL_BYTES,
} from "@/lib/zip-stream";
import { buildAttachmentDisposition, driveErrorResponse } from "@/lib/drive-route-utils";
import { checkRateLimit } from "@/lib/rate-limit";

export const instant = false;

async function parseRequestedFileIds(request: NextRequest): Promise<string[]> {
  const contentType = request.headers.get("content-type")?.toLowerCase() || "";

  if (contentType.includes("application/json")) {
    const body = (await request.json()) as { fileIds?: unknown };
    if (!Array.isArray(body?.fileIds)) return [];
    return body.fileIds.filter((id): id is string => typeof id === "string");
  }

  if (
    contentType.includes("application/x-www-form-urlencoded") ||
    contentType.includes("multipart/form-data")
  ) {
    const formData = await request.formData();
    const raw = formData.get("fileIds");
    if (typeof raw === "string") {
      try {
        const parsed = JSON.parse(raw) as unknown;
        if (Array.isArray(parsed)) {
          return parsed.filter((id): id is string => typeof id === "string");
        }
      } catch {
        return raw
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean);
      }
    }
    return formData
      .getAll("fileId")
      .filter((v): v is string => typeof v === "string");
  }

  return [];
}

export async function POST(request: NextRequest) {
  const rateLimit = await checkRateLimit("media", { limit: 8, windowSeconds: 60 });
  if (!rateLimit.allowed) {
    return NextResponse.json(
      {
        error:
          rateLimit.error ||
          "Too many ZIP download requests. Please wait a minute before starting another batch.",
      },
      {
        status: rateLimit.error ? 503 : 429,
        headers: { "Retry-After": String(rateLimit.retryAfter || 60) },
      }
    );
  }

  try {
    const rawIds = await parseRequestedFileIds(request);

    // Deduplicate while preserving selection order
    const uniqueIds: string[] = [];
    const seen = new Set<string>();
    for (const rawId of rawIds) {
      const trimmed = rawId.trim();
      if (!trimmed || seen.has(trimmed)) continue;
      if (!isValidDriveFileId(trimmed)) {
        return NextResponse.json(
          { error: "One or more selected photograph identifiers are invalid." },
          { status: 400 }
        );
      }
      seen.add(trimmed);
      uniqueIds.push(trimmed);
    }

    if (uniqueIds.length === 0) {
      return NextResponse.json(
        { error: "Please select at least one photograph to download." },
        { status: 400 }
      );
    }

    if (uniqueIds.length > MAX_ZIP_FILES) {
      return NextResponse.json(
        {
          error: `Please select up to ${MAX_ZIP_FILES} photographs per ZIP batch to stay within server streaming limits.`,
        },
        { status: 400 }
      );
    }

    // Validate folder membership and collect authoritative byte sizes BEFORE starting ZIP
    const verifiedPhotos: DrivePhotoItem[] = [];
    let totalSourceBytes = 0;

    for (const fileId of uniqueIds) {
      const photo = await verifyAndGetDrivePhoto(fileId);
      verifiedPhotos.push(photo);
      totalSourceBytes += photo.sizeBytes;
    }

    if (totalSourceBytes > MAX_ZIP_TOTAL_BYTES) {
      const maxMb = Math.round(MAX_ZIP_TOTAL_BYTES / (1024 * 1024));
      const actualMb = (totalSourceBytes / (1024 * 1024)).toFixed(1);
      return NextResponse.json(
        {
          error: `Selected photographs total ${actualMb} MB, exceeding the ${maxMb} MB per-ZIP batch limit. Please download in smaller batches.`,
        },
        { status: 413 }
      );
    }

    // Pre-open the first stream before committing 200 OK so immediate Drive errors surface as clean JSON
    const firstOpened = await openDriveOriginalStream(verifiedPhotos[0].id);

    const zipEntries = verifiedPhotos.map((photo, index) => ({
      name: photo.name,
      expectedSize: photo.sizeBytes,
      openStream: async () => {
        if (index === 0) {
          return firstOpened.stream;
        }
        const opened = await openDriveOriginalStream(photo.id);
        return opened.stream;
      },
    }));

    const estimatedZipBytes = estimateZipStoreByteLength(
      verifiedPhotos.map((p) => ({ name: p.name, sizeBytes: p.sizeBytes }))
    );

    const zipStream = createZipStoreStream(zipEntries);
    const archiveName = `Mithun-Sakhi-Wedding-Photos-${verifiedPhotos.length}.zip`;

    const headers = new Headers();
    headers.set("Content-Type", "application/zip");
    headers.set("Content-Disposition", buildAttachmentDisposition(archiveName));
    headers.set("Content-Length", String(estimatedZipBytes));
    headers.set("X-Zip-File-Count", String(verifiedPhotos.length));
    headers.set("X-Zip-Expected-Bytes", String(estimatedZipBytes));
    headers.set("X-Content-Type-Options", "nosniff");
    headers.set("Cache-Control", "private, no-store");

    return new NextResponse(zipStream, { status: 200, headers });
  } catch (err) {
    if (err instanceof DriveApiError) {
      return driveErrorResponse(err, "Unable to assemble ZIP download.");
    }
    return driveErrorResponse(err, "Unable to assemble ZIP download.");
  }
}
