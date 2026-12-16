// Comprehensive Google Drive Gallery Unit, Integration, Security & Browser E2E Suite
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import zlib from "node:zlib";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { chromium } from "playwright";

import {
  crc32Update,
  createZipStoreStream,
  deduplicateZipEntryNames,
  estimateZipStoreByteLength,
  MAX_ZIP_TOTAL_BYTES,
  sanitizeZipEntryName,
} from "../src/lib/zip-stream.ts";
import {
  createDriveOAuthStateChallenge,
  getDriveAccessToken,
  listAllDrivePhotos,
  openDriveOriginalStream,
  resetDriveAuthStateForTests,
  resolveOrientedDimensions,
  verifyDriveOAuthStateChallenge,
} from "../src/lib/google-drive.ts";
import {
  formatBytes,
  getPaginationWindow,
} from "../src/components/gallery/drive-gallery-utils.ts";

const execFileAsync = promisify(execFile);

let passed = 0;
let failed = 0;

function check(condition, label, detail = "") {
  if (condition) {
    console.log(`  PASS: ${label}`);
    passed++;
  } else {
    console.error(`  FAIL: ${label}${detail ? ` (${detail})` : ""}`);
    failed++;
  }
}

async function runUnitTests() {
  console.log("\n[1/4] Unit Tests (ZIP STORE Stream, EXIF Rotation, Pagination Window)");

  // 1.1 CRC-32 matches Node zlib.crc32
  const sampleBuf = Buffer.from("Mithun & Sakhi Wedding Original JPG Binary Test Payload");
  const customCrc = crc32Update(0, sampleBuf);
  const nodeCrc = zlib.crc32(sampleBuf) >>> 0;
  check(customCrc === nodeCrc, "CRC-32 matches Node zlib.crc32");

  // 1.2 Filename sanitization & deduplication
  check(
    sanitizeZipEntryName("../../evil\\photo:1?.jpg") === "____evil_photo_1_.jpg" ||
      !sanitizeZipEntryName("../../evil\\photo:1?.jpg").includes(".."),
    "Sanitizes path traversal and illegal ZIP entry characters"
  );
  const deduped = deduplicateZipEntryNames(["DSC01.JPG", "DSC01.JPG", "dsc01.jpg"]);
  check(
    JSON.stringify(deduped) === JSON.stringify(["DSC01.JPG", "DSC01_2.JPG", "dsc01_3.jpg"]),
    "Deduplicates colliding filenames cleanly",
    JSON.stringify(deduped)
  );

  // 1.3 EXIF rotation dimension calculation
  const rotated = resolveOrientedDimensions(6192, 4128, 3);
  check(
    rotated.width === 4128 && rotated.height === 6192 && Math.abs(rotated.aspectRatio - 0.6667) < 0.001,
    "Swaps width/height for EXIF rotation=3 (270deg portrait)"
  );
  const unrotated = resolveOrientedDimensions(6192, 4128, 0);
  check(
    unrotated.width === 6192 && unrotated.height === 4128 && Math.abs(unrotated.aspectRatio - 1.5) < 0.001,
    "Preserves width/height for EXIF rotation=0 (landscape)"
  );

  // 1.4 Pagination window & byte formatting
  check(
    JSON.stringify(getPaginationWindow(1, 50)) === JSON.stringify([1, 2, "ellipsis", 50]),
    "Windowed pagination on page 1 of 50"
  );
  check(
    JSON.stringify(getPaginationWindow(25, 50)) ===
      JSON.stringify([1, "ellipsis", 24, 25, 26, "ellipsis", 50]),
    "Windowed pagination on middle page 25 of 50"
  );
  check(formatBytes(14114500) === "13.5 MB", "Formats byte sizes accurately");

  // 1.5 Streaming ZIP STORE archive integrity & Expand-Archive extraction
  const payloadA = crypto.randomBytes(64 * 1024);
  const payloadB = crypto.randomBytes(97 * 1024);
  const expectedEst = estimateZipStoreByteLength([
    { name: "photoA.jpg", sizeBytes: payloadA.length },
    { name: "photoB.jpg", sizeBytes: payloadB.length },
  ]);

  const zipStream = createZipStoreStream([
    {
      name: "photoA.jpg",
      expectedSize: payloadA.length,
      openStream: async () =>
        new ReadableStream({
          start(c) {
            c.enqueue(payloadA.subarray(0, 20000));
            c.enqueue(payloadA.subarray(20000));
            c.close();
          },
        }),
    },
    {
      name: "photoB.jpg",
      expectedSize: payloadB.length,
      openStream: async () =>
        new ReadableStream({
          start(c) {
            c.enqueue(payloadB);
            c.close();
          },
        }),
    },
  ]);

  const zipChunks = [];
  for await (const chunk of zipStream) {
    zipChunks.push(Buffer.from(chunk));
  }
  const zipBuffer = Buffer.concat(zipChunks);
  check(
    zipBuffer.length === expectedEst,
    "estimateZipStoreByteLength matches exact generated ZIP byte length",
    `expected=${expectedEst} actual=${zipBuffer.length}`
  );

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "msw-zip-unit-"));
  try {
    const zipPath = path.join(tmpDir, "test.zip");
    const extractDir = path.join(tmpDir, "extracted");
    await fs.writeFile(zipPath, zipBuffer);
    await execFileAsync("powershell", [
      "-NoProfile",
      "-Command",
      `Expand-Archive -LiteralPath '${zipPath}' -DestinationPath '${extractDir}' -Force`,
    ]);
    const extractedA = await fs.readFile(path.join(extractDir, "photoA.jpg"));
    const extractedB = await fs.readFile(path.join(extractDir, "photoB.jpg"));
    check(extractedA.equals(payloadA), "Extracted photoA.jpg is byte-for-byte identical");
    check(extractedB.equals(payloadB), "Extracted photoB.jpg is byte-for-byte identical");
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }

  // 1.6 Partial failure safety: truncated upstream aborts ZIP stream instead of sealing
  let abortedCleanly = false;
  const brokenStream = createZipStoreStream([
    {
      name: "broken.jpg",
      expectedSize: 1000,
      openStream: async () =>
        new ReadableStream({
          start(c) {
            c.enqueue(new Uint8Array(250));
            c.close();
          },
        }),
    },
  ]);
  try {
    for await (const _chunk of brokenStream) {
      // drain
    }
  } catch (err) {
    abortedCleanly = String(err?.message || "").includes("Incomplete transfer");
  }
  check(abortedCleanly, "Aborts ZIP stream on partial/truncated file transfer");

  // 1.7 OAuth CSRF state challenge signing & verification
  const challenge = createDriveOAuthStateChallenge("admin-user-1", "super-secret-client");
  check(
    verifyDriveOAuthStateChallenge(
      challenge.state,
      challenge.cookieValue,
      "admin-user-1",
      "super-secret-client"
    ),
    "OAuth state challenge validates matching admin user & HMAC signature"
  );
  check(
    !verifyDriveOAuthStateChallenge(
      challenge.state,
      challenge.cookieValue,
      "admin-user-2",
      "super-secret-client"
    ),
    "OAuth state challenge rejects mismatched admin user"
  );
  check(
    !verifyDriveOAuthStateChallenge(
      "tampered-state",
      challenge.cookieValue,
      "admin-user-1",
      "super-secret-client"
    ),
    "OAuth state challenge rejects tampered query state"
  );

  // 1.8 OAuth access-token caching, concurrent deduplication, rotation & 401 recovery
  const originalFetch = globalThis.fetch;
  const prevEnv = {
    GOOGLE_CLIENT_ID: process.env.GOOGLE_CLIENT_ID,
    GOOGLE_CLIENT_SECRET: process.env.GOOGLE_CLIENT_SECRET,
    GOOGLE_REFRESH_TOKEN: process.env.GOOGLE_REFRESH_TOKEN,
    GOOGLE_DRIVE_FOLDER_ID: process.env.GOOGLE_DRIVE_FOLDER_ID,
  };

  try {
    resetDriveAuthStateForTests();
    let tokenCalls = 0;
    const sentRefreshTokens = [];
    let driveCalls = 0;

    globalThis.fetch = async (url, init = {}) => {
      const urlStr = String(url);
      if (urlStr === "https://oauth2.googleapis.com/token") {
        tokenCalls++;
        const params = new URLSearchParams(String(init.body || ""));
        sentRefreshTokens.push(params.get("refresh_token"));
        if (tokenCalls === 1) {
          return new Response(
            JSON.stringify({
              access_token: "ya29.access-token-one",
              expires_in: 3600,
              refresh_token: "1//rotated-refresh-token-two",
              token_type: "Bearer",
            }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        }
        return new Response(
          JSON.stringify({
            access_token: "ya29.access-token-two",
            expires_in: 3600,
            token_type: "Bearer",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }

      if (urlStr.startsWith("https://www.googleapis.com/drive/v3/files")) {
        driveCalls++;
        const headers = new Headers(init.headers);
        const authHeader = headers.get("Authorization");
        if (driveCalls === 1) {
          // Simulate early server-side revocation forcing 401 recovery with rotated refresh token
          return new Response(JSON.stringify({ error: { message: "Invalid Credentials" } }), {
            status: 401,
            headers: { "Content-Type": "application/json" },
          });
        }
        check(
          authHeader === "Bearer ya29.access-token-two",
          "Retries Drive request once using refreshed OAuth Bearer access token"
        );
        return new Response(JSON.stringify({ files: [] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }

      throw new Error(`Unexpected mocked fetch URL: ${urlStr}`);
    };

    const oauthCfg = {
      clientId: "mock-client-id.apps.googleusercontent.com",
      clientSecret: "mock-client-secret-xyz",
      refreshToken: "1//initial-refresh-token-one",
      folderId: "mock-folder-id-12345",
    };

    const [t1, t2] = await Promise.all([
      getDriveAccessToken(oauthCfg),
      getDriveAccessToken(oauthCfg),
    ]);
    check(
      t1 === "ya29.access-token-one" && t2 === "ya29.access-token-one" && tokenCalls === 1,
      "Deduplicates concurrent OAuth token refreshes into a single HTTP request"
    );

    process.env.GOOGLE_CLIENT_ID = oauthCfg.clientId;
    process.env.GOOGLE_CLIENT_SECRET = oauthCfg.clientSecret;
    process.env.GOOGLE_REFRESH_TOKEN = oauthCfg.refreshToken;
    process.env.GOOGLE_DRIVE_FOLDER_ID = oauthCfg.folderId;

    await listAllDrivePhotos({ forceRefresh: true });
    check(
      sentRefreshTokens.length === 2 &&
        sentRefreshTokens[0] === "1//initial-refresh-token-one" &&
        sentRefreshTokens[1] === "1//rotated-refresh-token-two",
      "Tracks and sends rotated refresh_token on subsequent token refresh"
    );

    // Ensure secret values never leak into thrown error messages
    globalThis.fetch = async () =>
      new Response(
        JSON.stringify({
          error: "unauthorized_client",
          error_description: `Bad secret ${oauthCfg.clientSecret} or token 1//rotated-refresh-token-two`,
        }),
        { status: 400, headers: { "Content-Type": "application/json" } }
      );
    let sanitizedError = "";
    try {
      await getDriveAccessToken(oauthCfg, { forceRefresh: true });
    } catch (err) {
      sanitizedError = err instanceof Error ? err.message : String(err);
    }
    check(
      sanitizedError.length > 0 &&
        !sanitizedError.includes(oauthCfg.clientSecret) &&
        !sanitizedError.includes("1//rotated-refresh-token-two"),
      "Sanitizes OAuth client_secret and refresh_token from error messages"
    );

    // 1.9 ZIP stream cancellation cleanly cancels active upstream reader & skips remaining entries
    let entry1Cancelled = false;
    let entry2Opened = false;
    const cancelTestStream = createZipStoreStream([
      {
        name: "one.jpg",
        expectedSize: 1000,
        openStream: async () =>
          new ReadableStream({
            start(c) {
              c.enqueue(new Uint8Array(64));
            },
            cancel() {
              entry1Cancelled = true;
            },
          }),
      },
      {
        name: "two.jpg",
        expectedSize: 1000,
        openStream: async () => {
          entry2Opened = true;
          return new ReadableStream({
            start(c) {
              c.close();
            },
          });
        },
      },
    ]);
    const zReader = cancelTestStream.getReader();
    await zReader.read();
    await zReader.cancel("client disconnected");
    check(
      entry1Cancelled && !entry2Opened,
      "ZIP stream cancel() cancels upstream reader and prevents subsequent Drive opens"
    );

    // 1.10 Retry-After > 5s on 429 skips wasteful retry & maps rateLimitExceeded to HTTP 429
    resetDriveAuthStateForTests();
    let mediaCalls = 0;
    globalThis.fetch = async (url) => {
      const urlStr = String(url);
      if (urlStr === "https://oauth2.googleapis.com/token") {
        return new Response(
          JSON.stringify({ access_token: "ya29.hardening-token", expires_in: 3600 }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      if (urlStr.includes("alt=media")) {
        mediaCalls++;
        return new Response(
          JSON.stringify({ error: { errors: [{ reason: "userRateLimitExceeded" }] } }),
          { status: 429, headers: { "Content-Type": "application/json", "Retry-After": "30" } }
        );
      }
      if (urlStr.startsWith("https://www.googleapis.com/drive/v3/files/validFileId123")) {
        return new Response(
          JSON.stringify({
            id: "validFileId123",
            name: "photo.jpg",
            mimeType: "image/jpeg",
            size: "1024",
            trashed: false,
            parents: [oauthCfg.folderId],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      return new Response(JSON.stringify({ files: [] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    };

    let rateLimitStatus = 0;
    let rateLimitCode = "";
    try {
      await openDriveOriginalStream("validFileId123");
    } catch (err) {
      rateLimitStatus = err?.status || 0;
      rateLimitCode = err?.code || "";
    }
    check(
      mediaCalls === 1 && rateLimitStatus === 429 && rateLimitCode === "DRIVE_RATE_LIMIT_EXCEEDED",
      "Skips retries when Retry-After > 5s and surfaces userRateLimitExceeded as HTTP 429",
      `calls=${mediaCalls} status=${rateLimitStatus} code=${rateLimitCode}`
    );

    check(
      MAX_ZIP_TOTAL_BYTES === 140 * 1024 * 1024,
      "MAX_ZIP_TOTAL_BYTES is hardened to 140 MB for mobile & Vercel Hobby reliability"
    );
  } finally {
    resetDriveAuthStateForTests();
    globalThis.fetch = originalFetch;
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

async function loadEnvLocal() {
  const env = { ...process.env };
  const p = path.join(process.cwd(), ".env.local");
  let text = "";
  try {
    text = await fs.readFile(p, "utf8");
  } catch (err) {
    if (err && typeof err === "object" && "code" in err && err.code === "ENOENT") {
      return env;
    }
    throw err;
  }

  for (const line of text.split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.startsWith("#") || !t.includes("=")) continue;
    const eq = t.indexOf("=");
    const k = t.slice(0, eq).trim();
    let v = t.slice(eq + 1).trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
      v = v.slice(1, -1);
    }
    if (!env[k]) {
      env[k] = v;
    }
  }
  return env;
}

async function waitForServer(baseUrl, timeoutMs = 30000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const r = await fetch(`${baseUrl}/gallery`);
      if (r.ok) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error("Timed out waiting for Next.js production server");
}

async function runLiveIntegrationTests(baseUrl, env) {
  console.log("\n[2/4] API Integration, Integrity & Security Tests");

  // 2.0 Admin OAuth setup routes reject unauthenticated access
  const authGuardRes = await fetch(`${baseUrl}/api/google-drive/auth`, { redirect: "manual" });
  check(
    authGuardRes.status === 401 || authGuardRes.status === 403,
    "GET /api/google-drive/auth blocks unauthenticated callers",
    `status=${authGuardRes.status}`
  );
  const cbGuardRes = await fetch(`${baseUrl}/api/google-drive/callback?state=test&code=test`, {
    redirect: "manual",
  });
  check(
    cbGuardRes.status === 401 || cbGuardRes.status === 403,
    "GET /api/google-drive/callback blocks unauthenticated callers",
    `status=${cbGuardRes.status}`
  );

  const hasOAuthEnv = Boolean(
    env.GOOGLE_CLIENT_ID?.trim() &&
      env.GOOGLE_CLIENT_SECRET?.trim() &&
      env.GOOGLE_REFRESH_TOKEN?.trim() &&
      env.GOOGLE_DRIVE_FOLDER_ID?.trim()
  );

  if (!hasOAuthEnv) {
    const missing = [
      !env.GOOGLE_CLIENT_ID?.trim() && "GOOGLE_CLIENT_ID",
      !env.GOOGLE_CLIENT_SECRET?.trim() && "GOOGLE_CLIENT_SECRET",
      !env.GOOGLE_REFRESH_TOKEN?.trim() && "GOOGLE_REFRESH_TOKEN",
      !env.GOOGLE_DRIVE_FOLDER_ID?.trim() && "GOOGLE_DRIVE_FOLDER_ID",
    ].filter(Boolean);

    const uncfgRes = await fetch(`${baseUrl}/api/drive/photos?page=1&limit=24`);
    const uncfgBody = await uncfgRes.json();
    check(
      uncfgRes.status === 200 && uncfgBody.configured === false,
      "GET /api/drive/photos returns configured=false gracefully when OAuth credentials are unset",
      `status=${uncfgRes.status}`
    );
    check(
      false,
      "Live Google Drive OAuth verification requires OAuth env vars in .env.local",
      `Missing: ${missing.join(", ")}`
    );
    return { liveReady: false };
  }

  // 2.1 Paginated listing of all 1,199 photos
  const p1Res = await fetch(`${baseUrl}/api/drive/photos?page=1&limit=24`);
  const p1 = await p1Res.json();
  check(p1Res.status === 200, "GET /api/drive/photos page 1 returns 200");
  check(p1.totalCount === 1199, "Discovers all 1,199 photographs automatically", `got ${p1.totalCount}`);
  check(p1.totalPages === 50, "Calculates 50 total pages at 24/page", `got ${p1.totalPages}`);
  check(Array.isArray(p1.photos) && p1.photos.length === 24, "Page 1 returns 24 photos");

  const p50Res = await fetch(`${baseUrl}/api/drive/photos?page=50&limit=24`);
  const p50 = await p50Res.json();
  check(
    p50Res.status === 200 && p50.photos.length === 23 && p50.hasMore === false,
    "Page 50 returns remaining 23 photos with hasMore=false",
    `len=${p50.photos?.length}`
  );

  // 2.2 Security: zero secret leakage in API responses & HTML
  const galleryHtml = await (await fetch(`${baseUrl}/gallery`)).text();
  const apiText = JSON.stringify(p1);
  for (const secretName of [
    "GOOGLE_CLIENT_SECRET",
    "GOOGLE_REFRESH_TOKEN",
    "GOOGLE_DRIVE_FOLDER_ID",
    "GOOGLE_API_KEY",
  ]) {
    const val = env[secretName]?.trim();
    if (val) {
      check(
        !galleryHtml.includes(val) && !apiText.includes(val),
        `${secretName} is never exposed in HTML or API JSON`
      );
    }
  }
  check(
    !apiText.includes("lh3.googleusercontent.com"),
    "Short-lived Google thumbnailLink URLs are never leaked to clients"
  );

  // 2.3 Validation & Folder Containment
  const badIdRes = await fetch(`${baseUrl}/api/drive/thumb/bad!!id`);
  check(badIdRes.status === 400, "Rejects malformed fileId with HTTP 400");

  const foreignIdRes = await fetch(`${baseUrl}/api/drive/download/1AbCdEfGhIjKlMnOpQrStUvWxYz123456`);
  check(
    foreignIdRes.status === 404 || foreignIdRes.status === 403,
    "Blocks unauthorized/foreign Drive fileId",
    `status=${foreignIdRes.status}`
  );

  // 2.4 Thumbnails (=w600 and =w1600)
  const firstPhoto = p1.photos[0];
  const secondPhoto = p1.photos[1];

  const thumbGridRes = await fetch(`${baseUrl}/api/drive/thumb/${firstPhoto.id}?variant=grid`);
  const thumbGridBuf = Buffer.from(await thumbGridRes.arrayBuffer());
  check(
    thumbGridRes.status === 200 &&
      thumbGridRes.headers.get("content-type")?.includes("image/jpeg") &&
      thumbGridRes.headers.get("cache-control")?.includes("s-maxage=604800") &&
      thumbGridBuf.length > 10_000 &&
      thumbGridBuf.length < 300_000,
    "Grid thumbnail (=w600) returns JPEG with CDN s-maxage caching",
    `bytes=${thumbGridBuf.length}`
  );

  const thumbPrevRes = await fetch(`${baseUrl}/api/drive/thumb/${firstPhoto.id}?variant=preview`);
  const thumbPrevBuf = Buffer.from(await thumbPrevRes.arrayBuffer());
  check(
    thumbPrevRes.status === 200 && thumbPrevBuf.length > 50_000,
    "Lightbox preview (=w1600) returns high-res JPEG",
    `bytes=${thumbPrevBuf.length}`
  );

  // 2.5 Original JPG download + SHA-256 verification against Google Drive authoritative checksum
  const accessToken = await getDriveAccessToken({
    clientId: env.GOOGLE_CLIENT_ID.trim(),
    clientSecret: env.GOOGLE_CLIENT_SECRET.trim(),
    refreshToken: env.GOOGLE_REFRESH_TOKEN.trim(),
    folderId: env.GOOGLE_DRIVE_FOLDER_ID.trim(),
  });

  const driveMetaRes = await fetch(
    `https://www.googleapis.com/drive/v3/files/${firstPhoto.id}?fields=sha256Checksum,size&supportsAllDrives=true`,
    { headers: { Authorization: `Bearer ${accessToken}` } }
  );
  const driveMeta = await driveMetaRes.json();

  const origRes = await fetch(`${baseUrl}/api/drive/download/${firstPhoto.id}`);
  const origBuf = Buffer.from(await origRes.arrayBuffer());
  const origSha256 = origRes.ok ? crypto.createHash("sha256").update(origBuf).digest("hex") : "";
  check(
    origRes.status === 200 &&
      origRes.headers.get("content-disposition")?.includes("attachment") &&
      origBuf.length === Number(driveMeta.size) &&
      origSha256 === driveMeta.sha256Checksum,
    "Original JPG download matches Drive sha256Checksum byte-for-byte",
    `status=${origRes.status} bytes=${origBuf.length} ${!origRes.ok ? origBuf.toString("utf8") : ""}`
  );

  // 2.6 Multi-photo ZIP download + extraction SHA-256 verification
  const driveMeta2 = await (
    await fetch(
      `https://www.googleapis.com/drive/v3/files/${secondPhoto.id}?fields=sha256Checksum,size&supportsAllDrives=true`,
      { headers: { Authorization: `Bearer ${accessToken}` } }
    )
  ).json();

  const zipRes = await fetch(`${baseUrl}/api/drive/download-zip`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ fileIds: [firstPhoto.id, secondPhoto.id, firstPhoto.id] }), // includes duplicate to verify dedup
  });
  const zipBuf = Buffer.from(await zipRes.arrayBuffer());
  check(
    zipRes.status === 200 &&
      zipRes.headers.get("content-type") === "application/zip" &&
      zipRes.headers.get("x-zip-file-count") === "2",
    "POST /api/drive/download-zip deduplicates IDs and streams ZIP",
    `status=${zipRes.status} zipBytes=${zipBuf.length} ${!zipRes.ok ? zipBuf.toString("utf8") : ""}`
  );
  if (!zipRes.ok) {
    throw new Error(`ZIP endpoint returned HTTP ${zipRes.status}: ${zipBuf.toString("utf8")}`);
  }

  const tmpZipDir = await fs.mkdtemp(path.join(os.tmpdir(), "msw-drive-zip-"));
  try {
    const zipFile = path.join(tmpZipDir, "selected.zip");
    const outDir = path.join(tmpZipDir, "out");
    await fs.writeFile(zipFile, zipBuf);
    await execFileAsync("powershell", [
      "-NoProfile",
      "-Command",
      `Expand-Archive -LiteralPath '${zipFile}' -DestinationPath '${outDir}' -Force`,
    ]);
    const extracted1 = await fs.readFile(path.join(outDir, firstPhoto.name));
    const extracted2 = await fs.readFile(path.join(outDir, secondPhoto.name));
    const sha1 = crypto.createHash("sha256").update(extracted1).digest("hex");
    const sha2 = crypto.createHash("sha256").update(extracted2).digest("hex");
    check(
      sha1 === driveMeta.sha256Checksum && sha2 === driveMeta2.sha256Checksum,
      "ZIP extracted JPGs match original Drive SHA-256 checksums byte-for-byte"
    );
  } finally {
    await fs.rm(tmpZipDir, { recursive: true, force: true });
  }

  // 2.7 Batch limit rejection (> 15 files)
  const tooManyIds = p1.photos.slice(0, 16).map((p) => p.id);
  const overLimitRes = await fetch(`${baseUrl}/api/drive/download-zip`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ fileIds: tooManyIds }),
  });
  check(overLimitRes.status === 400, "Enforces MAX_ZIP_FILES=15 batch cap with HTTP 400");

  // 2.8 Rate limiting check on ZIP endpoint (limit=8/min; we already did 1 successful ZIP -> 8 more triggers 429)
  let hit429 = false;
  for (let i = 0; i < 18; i++) {
    const rlRes = await fetch(`${baseUrl}/api/drive/download-zip`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ fileIds: [] }), // hits rate limit check before payload parsing
    });
    if (rlRes.status === 429) {
      hit429 = true;
      break;
    }
  }
  check(hit429, "Rate limiting triggers HTTP 429 on excessive ZIP requests");
  return { liveReady: true };
}

async function runBrowserE2ETests(baseUrl) {
  console.log("\n[3/4] Browser E2E & Mobile Responsiveness Tests (Desktop + Mobile)");

  let browser;
  try {
    try {
      browser = await chromium.launch({ channel: "msedge", headless: true });
    } catch {
      browser = await chromium.launch({ channel: "chrome", headless: true });
    }

    // Desktop context
    const desktopCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await desktopCtx.newPage();
    const consoleErrors = [];
    page.on("pageerror", (err) => consoleErrors.push(err.message));

    await page.goto(`${baseUrl}/gallery`, { waitUntil: "networkidle" });
    await page.waitForSelector('img[src*="/api/drive/thumb/"]');

    const headerVisible = await page.getByText("1,199 Photographs").isVisible();
    check(headerVisible, "Displays 1,199 Photographs count on /gallery");

    const loadedImages = await page.evaluate(async () => {
      const imgs = Array.from(document.querySelectorAll('img[src*="/api/drive/thumb/"]'));
      // Wait briefly for visible images to decode
      await Promise.all(
        imgs.slice(0, 6).map(
          (img) =>
            img.complete ||
            new Promise((res) => {
              img.addEventListener("load", res, { once: true });
              img.addEventListener("error", res, { once: true });
              setTimeout(res, 6000);
            })
        )
      );
      return imgs.slice(0, 6).map((i) => ({
        complete: i.complete,
        naturalWidth: i.naturalWidth,
      }));
    });
    check(
      loadedImages.length >= 6 && loadedImages.every((i) => i.complete && i.naturalWidth > 0),
      "Desktop gallery thumbnails render cleanly in browser"
    );

    // Open Lightbox & test Next/Prev
    await page.locator('div[role="button"][aria-label^="Preview "]').first().click();
    await page.waitForSelector('div[role="dialog"]');
    const lightboxOpen = await page.getByText("Original JPG", { exact: true }).isVisible();
    check(lightboxOpen, "Lightbox opens with preview image");
    await page.getByRole("button", { name: "Next photograph" }).click();
    const nextCounter = await page.getByText("2 of 1199").isVisible();
    check(nextCounter, "Lightbox Next button advances to photo 2 of 1199");
    await page.getByRole("button", { name: "Close viewer" }).click();
    await page.waitForSelector('div[role="dialog"]', { state: "detached" });

    // Multi-select across Page 1 -> Page 2 persistence
    await page.getByRole("button", { name: "Select Photos" }).click();
    await page.locator('div[role="button"][aria-label^="Select "]').nth(0).click();
    await page.locator('div[role="button"][aria-label^="Select "]').nth(1).click();
    check(
      await page.getByText("2 photos selected").isVisible(),
      "Multi-select counter updates to 2 photos selected"
    );

    // Navigate to Page 2 and confirm selection persists
    await page.getByRole("button", { name: "2", exact: true }).click();
    await page.waitForSelector("text=Page 2 of 50");
    await page.locator('div[role="button"][aria-label^="Select "]').nth(0).click();
    check(
      await page.getByText("3 photos selected").isVisible(),
      "Selection persists across page 1 -> page 2 navigation (3 selected)"
    );

    // Clear selection
    await page.getByRole("region", { name: "Selected photographs download bar" }).getByRole("button", { name: "Clear" }).click();
    check(
      !(await page.getByText("photos selected").isVisible()),
      "Clear button resets selection cleanly"
    );

    // Verify Wedding Films tab still works
    await page.getByRole("tab", { name: "Wedding Films" }).click();
    await page.locator("#panel-films").waitFor({ state: "visible", timeout: 5000 });
    check(
      await page.locator("#panel-films").isVisible(),
      "Existing Wedding Films tab remains functional"
    );

    check(consoleErrors.length === 0, "Zero uncaught page errors on Desktop", consoleErrors.join("; "));
    await desktopCtx.close();

    // Mobile responsiveness check (390x844)
    const mobileCtx = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const mPage = await mobileCtx.newPage();
    await mPage.goto(`${baseUrl}/gallery`, { waitUntil: "networkidle" });
    await mPage.waitForSelector('img[src*="/api/drive/thumb/"]');

    const noHorizontalOverflow = await mPage.evaluate(() => {
      return document.documentElement.scrollWidth <= document.documentElement.clientWidth;
    });
    check(noHorizontalOverflow, "Mobile (390px) gallery has zero horizontal overflow");

    // Test mobile select mode tap
    await mPage.getByRole("button", { name: "Select Photos" }).click();
    await mPage.locator('div[role="button"][aria-label^="Select "]').first().click();
    check(
      await mPage.getByText("1 photo selected").isVisible(),
      "Mobile multi-select tap updates selection bar cleanly"
    );
    await mobileCtx.close();
  } finally {
    if (browser) await browser.close();
  }
}

async function getFreePort() {
  return await new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : 3199;
      srv.close(() => resolve(port));
    });
  });
}

async function main() {
  await runUnitTests();

  const env = await loadEnvLocal();
  const port = await getFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;

  console.log(`\n[Starting production Next.js server on port ${port} for integration & E2E verification]`);
  const nextBin = path.join(process.cwd(), "node_modules", "next", "dist", "bin", "next");
  const serverProc = spawn(
    process.execPath,
    [nextBin, "start", "-p", String(port), "-H", "127.0.0.1"],
    {
      cwd: process.cwd(),
      env: {
        ...env,
        NODE_ENV: "production",
        RATE_LIMIT_SALT: env.RATE_LIMIT_SALT || "local_verification_test_salt_32bytes_min",
      },
      stdio: ["ignore", "pipe", "pipe"],
    }
  );

  try {
    await waitForServer(baseUrl, 45000);
    const { liveReady } = await runLiveIntegrationTests(baseUrl, env);
    if (liveReady) {
      await runBrowserE2ETests(baseUrl);
    } else {
      console.log("\n[3/4] Browser E2E skipped: add OAuth env vars to .env.local to execute live Drive E2E.");
    }
  } finally {
    serverProc.kill("SIGTERM");
    // Ensure Windows process tree terminates
    if (serverProc.pid) {
      await execFileAsync("taskkill", ["/PID", String(serverProc.pid), "/T", "/F"]).catch(() => {});
    }
  }

  console.log(`\n[4/4] Summary: ${passed} passed, ${failed} failed`);
  if (failed > 0) {
    process.exit(1);
  }
  process.exit(0);
}

main().catch((err) => {
  console.error("Test suite fatal error:", err);
  process.exit(1);
});
