import { NextRequest, NextResponse } from "next/server";
import { isValidDriveFileId, openDriveOriginalStream } from "@/lib/google-drive";
import { buildAttachmentDisposition, driveErrorResponse } from "@/lib/drive-route-utils";
import { checkRateLimit } from "@/lib/rate-limit";

export const instant = false;

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ fileId: string }> }
) {
  const { fileId } = await params;

  if (!isValidDriveFileId(fileId)) {
    return NextResponse.json({ error: "Invalid photograph identifier." }, { status: 400 });
  }

  const rateLimit = await checkRateLimit("media", { limit: 35, windowSeconds: 60 });
  if (!rateLimit.allowed) {
    return NextResponse.json(
      {
        error:
          rateLimit.error ||
          "Download rate limit reached. Please wait a moment before downloading another photograph.",
      },
      {
        status: rateLimit.error ? 503 : 429,
        headers: { "Retry-After": String(rateLimit.retryAfter || 60) },
      }
    );
  }

  try {
    const { photo, stream, contentType } = await openDriveOriginalStream(fileId);

    // Wrap stream to guard against silent upstream truncation
    const expectedSize = photo.sizeBytes;
    let transferredBytes = 0;

    const verifiedStream = new ReadableStream<Uint8Array>({
      async start(controller) {
        const reader = stream.getReader();
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            if (value && value.length > 0) {
              transferredBytes += value.length;
              controller.enqueue(value);
            }
          }
          if (expectedSize > 0 && transferredBytes !== expectedSize) {
            controller.error(
              new Error(
                `Original download truncated: expected ${expectedSize} bytes, received ${transferredBytes} bytes.`
              )
            );
            return;
          }
          controller.close();
        } catch (err) {
          await reader.cancel().catch(() => {});
          controller.error(err instanceof Error ? err : new Error("Download stream interrupted."));
        }
      },
      async cancel() {
        await stream.cancel().catch(() => {});
      },
    });

    const headers = new Headers();
    headers.set("Content-Type", contentType);
    headers.set("Content-Disposition", buildAttachmentDisposition(photo.name));
    headers.set("X-Content-Type-Options", "nosniff");
    headers.set("Cache-Control", "private, no-store");
    if (expectedSize > 0) {
      headers.set("Content-Length", String(expectedSize));
    }

    return new NextResponse(verifiedStream, { status: 200, headers });
  } catch (err) {
    return driveErrorResponse(err, "Unable to download original photograph.");
  }
}
