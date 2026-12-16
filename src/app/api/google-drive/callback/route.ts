import { NextRequest, NextResponse } from "next/server";
import { getAdminContext } from "@/lib/supabase/auth-helpers";
import { getSiteUrl } from "@/lib/site-url";
import {
  DRIVE_OAUTH_STATE_COOKIE_NAME,
  DriveApiError,
  exchangeOAuthAuthorizationCode,
  getDriveOAuthClientConfig,
  verifyDriveOAuthStateChallenge,
} from "@/lib/google-drive";

export const instant = false;

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function buildAdminSetupHtml(options: {
  title: string;
  heading: string;
  bodyHtml: string;
}): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="referrer" content="no-referrer" />
  <title>${escapeHtml(options.title)}</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; background: #faf7f2; color: #2b2118; margin: 0; padding: 2rem; line-height: 1.55; }
    main { max-width: 680px; margin: 0 auto; background: #fff; border: 1px solid #e7dfd3; border-radius: 12px; padding: 2rem; box-shadow: 0 8px 28px rgba(43, 33, 24, 0.06); }
    h1 { margin-top: 0; font-size: 1.35rem; }
    textarea { width: 100%; min-height: 88px; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 0.85rem; padding: 0.75rem; border: 1px solid #cbbba4; border-radius: 8px; background: #fcfaf7; color: #1c1917; box-sizing: border-box; }
    code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; background: #f3ede4; padding: 0.12rem 0.35rem; border-radius: 4px; }
    .warn { background: #fff8eb; border: 1px solid #f0d7a7; border-radius: 8px; padding: 0.9rem 1rem; margin: 1rem 0; font-size: 0.92rem; }
    a { color: #7c3f1d; font-weight: 600; }
  </style>
</head>
<body>
  <main>
    <h1>${escapeHtml(options.heading)}</h1>
    ${options.bodyHtml}
  </main>
</body>
</html>`;
}

/**
 * Handles the Google Drive OAuth 2.0 callback for an authenticated admin.
 * Validates the short-lived HttpOnly CSRF state cookie, exchanges the one-time
 * authorization code on the server, and renders the refresh token once without
 * persisting it to logs, databases, or cookies.
 */
export async function GET(request: NextRequest) {
  const adminCtx = await getAdminContext();
  if (!adminCtx) {
    return NextResponse.json(
      { error: "Administrator authentication required." },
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
  const isHttps =
    request.headers.get("x-forwarded-proto") === "https" ||
    Boolean(oauthConfig?.redirectUri.startsWith("https://")) ||
    process.env.VERCEL === "1";

  const clearStateCookie = (res: NextResponse) => {
    res.cookies.set({
      name: DRIVE_OAUTH_STATE_COOKIE_NAME,
      value: "",
      httpOnly: true,
      sameSite: "lax",
      secure: isHttps,
      path: "/api/google-drive",
      maxAge: 0,
    });
    return res;
  };

  if (!oauthConfig) {
    return clearStateCookie(
      NextResponse.json(
        {
          error:
            "Google OAuth client credentials (GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET) are not configured.",
        },
        { status: 503, headers: { "Cache-Control": "private, no-store" } }
      )
    );
  }

  const { searchParams } = new URL(request.url);
  const queryState = searchParams.get("state");
  const code = searchParams.get("code");
  const oauthError = searchParams.get("error");
  const oauthErrorDescription = searchParams.get("error_description");
  const cookieState = request.cookies.get(DRIVE_OAUTH_STATE_COOKIE_NAME)?.value;

  const stateValid = verifyDriveOAuthStateChallenge(
    queryState,
    cookieState,
    adminCtx.user.id,
    oauthConfig.clientSecret
  );

  if (!stateValid) {
    return clearStateCookie(
      NextResponse.json(
        {
          error:
            "Invalid or expired Google Drive OAuth state cookie. Please restart authorization at /api/google-drive/auth.",
        },
        { status: 400, headers: { "Cache-Control": "private, no-store" } }
      )
    );
  }

  if (oauthError) {
    const safeErr = oauthErrorDescription
      ? `${oauthError}: ${oauthErrorDescription}`
      : oauthError;
    return clearStateCookie(
      new NextResponse(
        buildAdminSetupHtml({
          title: "Google Drive OAuth Declined",
          heading: "Google Drive Authorization Failed",
          bodyHtml: `<p>Google returned an authorization error: <code>${escapeHtml(
            safeErr
          )}</code></p><p><a href="/api/google-drive/auth">Try again</a> or return to <a href="/admin">/admin</a>.</p>`,
        }),
        {
          status: 400,
          headers: {
            "Content-Type": "text/html; charset=utf-8",
            "Cache-Control": "private, no-store, no-cache, must-revalidate",
            Pragma: "no-cache",
            "Referrer-Policy": "no-referrer",
            "X-Content-Type-Options": "nosniff",
            "X-Frame-Options": "DENY",
          },
        }
      )
    );
  }

  if (!code) {
    return clearStateCookie(
      NextResponse.json(
        { error: "Missing OAuth authorization code." },
        { status: 400, headers: { "Cache-Control": "private, no-store" } }
      )
    );
  }

  try {
    const tokenResult = await exchangeOAuthAuthorizationCode(code, oauthConfig);

    if (!tokenResult.refreshToken) {
      return clearStateCookie(
        new NextResponse(
          buildAdminSetupHtml({
            title: "Refresh Token Not Issued",
            heading: "No Refresh Token Returned by Google",
            bodyHtml: `<p>Google returned an access token but omitted <code>refresh_token</code>. If you previously authorized this OAuth client, remove prior access under Google Account → Security → Third-party apps, then re-run <a href="/api/google-drive/auth">/api/google-drive/auth</a>.</p>`,
          }),
          {
            status: 400,
            headers: {
              "Content-Type": "text/html; charset=utf-8",
              "Cache-Control": "private, no-store, no-cache, must-revalidate",
              Pragma: "no-cache",
              "Referrer-Policy": "no-referrer",
              "X-Content-Type-Options": "nosniff",
              "X-Frame-Options": "DENY",
            },
          }
        )
      );
    }

    const html = buildAdminSetupHtml({
      title: "Google Drive OAuth Connected",
      heading: "Google Drive Refresh Token Generated (Copy Once)",
      bodyHtml: `
        <p>Copy this server-only value into <code>.env.local</code> and your Vercel Project Environment Variables (never prefix with <code>NEXT_PUBLIC_</code>):</p>
        <p><strong>Environment variable:</strong> <code>GOOGLE_REFRESH_TOKEN</code></p>
        <textarea readonly aria-label="Google Refresh Token">${escapeHtml(
          tokenResult.refreshToken
        )}</textarea>
        <div class="warn">
          <strong>Security &amp; OAuth Status Reminder:</strong>
          <ul>
            <li>This page is <code>no-store</code> and the token has <strong>not</strong> been saved to any database, cookie, or server log.</li>
            <li>Close this tab after storing <code>GOOGLE_REFRESH_TOKEN</code> in <code>.env.local</code> and Vercel.</li>
            <li>Granted scope: <code>${escapeHtml(tokenResult.scope)}</code></li>
          </ul>
        </div>
        <p><a href="/gallery">Open Wedding Gallery</a> · <a href="/admin">Return to Admin Dashboard</a></p>
      `,
    });

    return clearStateCookie(
      new NextResponse(html, {
        status: 200,
        headers: {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "private, no-store, no-cache, must-revalidate",
          Pragma: "no-cache",
          "Referrer-Policy": "no-referrer",
          "X-Content-Type-Options": "nosniff",
          "X-Frame-Options": "DENY",
        },
      })
    );
  } catch (err) {
    const safeMsg =
      err instanceof DriveApiError
        ? err.message
        : "Failed to exchange Google OAuth authorization code.";

    return clearStateCookie(
      NextResponse.json(
        { error: safeMsg },
        { status: err instanceof DriveApiError ? err.status : 500, headers: { "Cache-Control": "private, no-store" } }
      )
    );
  }
}
