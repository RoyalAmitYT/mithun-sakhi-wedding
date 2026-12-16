import { NextRequest, NextResponse } from "next/server";
import { getAdminContext } from "@/lib/supabase/auth-helpers";
import { getSiteUrl } from "@/lib/site-url";
import {
  buildGoogleDriveOAuthUrl,
  createDriveOAuthStateChallenge,
  DRIVE_OAUTH_STATE_COOKIE_NAME,
  getDriveOAuthClientConfig,
} from "@/lib/google-drive";

export const instant = false;

/**
 * Initiates the one-time single-owner Google Drive OAuth 2.0 consent flow.
 * Strictly restricted to authenticated active administrators.
 */
export async function GET(request: NextRequest) {
  const adminCtx = await getAdminContext();
  if (!adminCtx) {
    return NextResponse.json(
      { error: "Administrator authentication required. Please sign in at /admin/login first." },
      { status: 401, headers: { "Cache-Control": "private, no-store" } }
    );
  }

  if (!adminCtx.isSuperAdmin && !adminCtx.hasPermission("photos")) {
    return NextResponse.json(
      { error: "Photos administrator permission is required." },
      { status: 403, headers: { "Cache-Control": "private, no-store" } }
    );
  }

  const oauthConfig = getDriveOAuthClientConfig(getSiteUrl());
  if (!oauthConfig) {
    return NextResponse.json(
      {
        error:
          "Google OAuth client credentials (GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET) are not configured on the server.",
      },
      { status: 503, headers: { "Cache-Control": "private, no-store" } }
    );
  }

  const { state, cookieValue } = createDriveOAuthStateChallenge(
    adminCtx.user.id,
    oauthConfig.clientSecret
  );
  const authUrl = buildGoogleDriveOAuthUrl(oauthConfig, state);

  const isHttps =
    request.headers.get("x-forwarded-proto") === "https" ||
    oauthConfig.redirectUri.startsWith("https://") ||
    process.env.VERCEL === "1";

  const response = NextResponse.redirect(authUrl, {
    status: 302,
    headers: {
      "Cache-Control": "private, no-store, no-cache, must-revalidate",
      Pragma: "no-cache",
      "Referrer-Policy": "no-referrer",
    },
  });

  response.cookies.set({
    name: DRIVE_OAUTH_STATE_COOKIE_NAME,
    value: cookieValue,
    httpOnly: true,
    sameSite: "lax",
    secure: isHttps,
    path: "/api/google-drive",
    maxAge: 600,
  });

  return response;
}
