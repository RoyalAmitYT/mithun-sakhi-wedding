import { NextRequest, NextResponse } from "next/server";
import { fetchDriveThumbnail, isValidDriveFileId } from "@/lib/google-drive";
import { checkDriveBurstLimit, driveErrorResponse } from "@/lib/drive-route-utils";

export const instant = false;

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ fileId: string }> }
) {
  const { fileId } = await params;

  if (!isValidDriveFileId(fileId)) {
    return NextResponse.json({ error: "Invalid photograph identifier." }, { status: 400 });
  }

  const burst = checkDriveBurstLimit(request, "drive-thumb", 240, 60_000);
  if (!burst.allowed) {
    return NextResponse.json(
      { error: "Too many preview requests. Please wait a moment." },
      { status: 429, headers: { "Retry-After": String(burst.retryAfter) } }
    );
  }

  try {
    const { searchParams } = new URL(request.url);
    const variantParam = searchParams.get("variant");
    const variant: "grid" | "preview" = variantParam === "preview" ? "preview" : "grid";

    const { buffer, contentType } = await fetchDriveThumbnail(fileId, variant);

    return new NextResponse(buffer, {
      status: 200,
      headers: {
        "Content-Type": contentType,
        "Content-Length": String(buffer.byteLength),
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "public, max-age=86400, s-maxage=604800, stale-while-revalidate=86400",
      },
    });
  } catch (err) {
    return driveErrorResponse(err, "Unable to load photograph preview.");
  }
}
