import { NextRequest, NextResponse } from "next/server";
import {
  getPaginatedDrivePhotos,
  isValidDriveFileId,
  listAllDrivePhotos,
} from "@/lib/google-drive";
import { checkDriveBurstLimit, driveErrorResponse } from "@/lib/drive-route-utils";

export const instant = false;

export async function GET(request: NextRequest) {
  const burst = checkDriveBurstLimit(request, "drive-photos", 90, 60_000);
  if (!burst.allowed) {
    return NextResponse.json(
      { error: "Too many gallery requests. Please wait a moment and try again." },
      { status: 429, headers: { "Retry-After": String(burst.retryAfter) } }
    );
  }

  try {
    const { searchParams } = new URL(request.url);
    const idsParam = searchParams.get("ids");

    // Optional lookup of specific file IDs (used to hydrate cross-page favourites)
    if (idsParam !== null) {
      const requestedIds = idsParam
        .split(",")
        .map((s) => s.trim())
        .filter((s) => isValidDriveFileId(s))
        .slice(0, 100);

      if (requestedIds.length === 0) {
        return NextResponse.json({ photos: [] });
      }

      const allPhotos = await listAllDrivePhotos();
      const map = new Map(allPhotos.map((p) => [p.id, p]));
      const photos = requestedIds
        .map((id) => map.get(id))
        .filter((p): p is NonNullable<typeof p> => Boolean(p));

      return NextResponse.json(
        { photos },
        {
          headers: {
            "Cache-Control": "public, max-age=60, s-maxage=300, stale-while-revalidate=300",
          },
        }
      );
    }

    const pageRaw = Number(searchParams.get("page") || "1");
    const limitRaw = Number(searchParams.get("limit") || "24");
    const page = Number.isFinite(pageRaw) && pageRaw >= 1 ? Math.floor(pageRaw) : 1;
    const limit =
      Number.isFinite(limitRaw) && limitRaw >= 1 ? Math.min(Math.floor(limitRaw), 60) : 24;

    const result = await getPaginatedDrivePhotos(page, limit);

    return NextResponse.json(result, {
      status: 200,
      headers: {
        "Cache-Control": "public, max-age=60, s-maxage=300, stale-while-revalidate=300",
      },
    });
  } catch (err) {
    return driveErrorResponse(err, "Unable to load wedding photographs.");
  }
}
