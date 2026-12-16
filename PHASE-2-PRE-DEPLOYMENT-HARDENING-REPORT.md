# PHASE 2 — PRE-DEPLOYMENT HARDENING REPORT

**Project:** Mithun & Sakhi Wedding Website  
**Date:** 2026-12-16  
**Branch:** `main` (`8cdf9026dedf1e2e0c38760eb2b35ced98b2e4ba`, 1 commit ahead of `origin/main`)  
**Decision:** `PHASE 2 COMPLETE — READY WITH CONDITIONS`

---

## 1. Executive Summary

Phase 2 inspected and hardened the integrated Next.js `16.5.2` + Google Drive OAuth 2.0 wedding gallery across OAuth readiness, Drive API quota/retry resilience, Vercel Hobby compatibility, ZIP streaming disconnect/backpressure handling, mobile browser heap consumption, production security headers, and environment hygiene.

Targeted, low-risk fixes were implemented without altering site design or existing features (`Wedding Films`, Supabase media fallback, Admin, RSVP, Wishes). All verification checks passed after the final edit: `npm audit` (`0` vulnerabilities), `npm audit --omit=dev` (`0` vulnerabilities), `typecheck` (`0` errors), `eslint` (`0` errors, `6` pre-existing warnings), Phase 5 blocker closure (`49/49`), Google Drive + Playwright E2E (`54/54` including 3 new hardening checks), and production `next build` (`37/37` routes).

Production deployment readiness remains **conditional** (`PHASE 2 COMPLETE — READY WITH CONDITIONS`) only because external Google Cloud Console and Vercel Dashboard states cannot be independently verified from the local repository, and Phase 2 working-tree hardening changes are uncommitted on `main`.

---

## 2. Git Baseline Confirmation

Verified before starting Phase 2 and preserved throughout:

* **Active branch:** `main`
* **HEAD commit:** `8cdf9026dedf1e2e0c38760eb2b35ced98b2e4ba` (`origin/main` at `8f8cdce`, 1 commit ahead, unpushed)
* **Initial working tree:** Clean at start of Phase 2
* **Local environment file:** `.env.local` present (`True`) and Git-ignored (`.gitignore:33`)
* **Preserved backups:** `stash@{0}: On main: phase-1.3-pre-integration-main-backup`, branch `security/nextjs-16.5.2`, and worktree `..\mithun-sakhi-wedding-security-16.5.2` remain intact

---

## 3. Google OAuth Production Readiness (Task A)

### Code-Level Verification
* **Authorization & Callback:** `src/app/api/google-drive/auth/route.ts` and `src/app/api/google-drive/callback/route.ts` restrict OAuth setup to authenticated active administrators (`getAdminContext()`, `isSuperAdmin || hasPermission("photos")`, returning `401`/`403` otherwise). Public visitors never sign in with Google.
* **CSRF & Cookie Security:** `createDriveOAuthStateChallenge` / `verifyDriveOAuthStateChallenge` in `src/lib/google-drive.ts` bind a 32-byte random `state` + `adminCtx.user.id` + 10-minute expiration via HMAC-SHA256 (`timingSafeEqual`), stored in `msw_gdrive_oauth_state` (`httpOnly: true`, `sameSite: "lax"`, `secure: true` on HTTPS/Vercel, `path: "/api/google-drive"`, cleared on every callback exit).
* **Redirect URI Validation:** `getDriveOAuthClientConfig` uses `GOOGLE_REDIRECT_URI` when configured (never trusting client query/host headers) or `${getSiteUrl()}/api/google-drive/callback`, matching `https://mithun-sakhi-wedding.vercel.app/api/google-drive/callback`.
* **Access Token Refresh, Rotation & Revocation:** `getDriveAccessToken` caches tokens in memory, refreshes 120 seconds before expiry, deduplicates concurrent refreshes via `inFlightTokenRefresh`, tracks rotated `refresh_token` responses in `activeRefreshToken`, retries once on HTTP `401` (`fetchDriveWithAuth`), and maps `invalid_grant` to HTTP `503` (`DRIVE_OAUTH_INVALID_GRANT`) without leaking secrets.
* **Scope:** `https://www.googleapis.com/auth/drive.readonly` (required to read pre-existing shared folders without per-file Picker selection) paired with strict server-side folder containment (`parents.includes(folderId)`).

### External Configuration (Unverifiable Locally — Requires Manual Owner Confirmation)
* **Google Cloud OAuth Consent Screen:** Cannot be verified from local files. If left in `Testing`, `GOOGLE_REFRESH_TOKEN` expires every **7 days**. Must be published as **`In Production`** (External, Unverified) so single-owner authorization (`1 / 100` user cap) avoids 7-day expiry without triggering full public verification / CASA security assessment (unless exceeding 100 consenting Google accounts).
* **6-Month Inactivity Rule & Serverless Rotation Caveat:** Even `In Production` tokens expire if unused for 6 consecutive months or manually revoked. If Google ever rotates a `refresh_token` dynamically, Vercel serverless instances keep the rotated token in warm memory only.

---

## 4. Google Drive API Reliability & Quotas (Task B)

* **Pagination & Caching:** `fetchFullFolderIndex` fetches up to 1,000 items per page (`pageSize=1000`, `2` `files.list` calls for `1,199` JPGs), deduplicates concurrent cold refreshes via `state.inFlightIndex`, caches the folder index for 5 minutes (`INDEX_CACHE_TTL_MS`), and caches short-lived `thumbnailLink` URLs for 15 minutes (`THUMB_LINK_TTL_MS`).
* **Thumbnail Efficiency:** `DriveGallerySection` loads 24 lazy-loaded `=w600` thumbnails per page via `/api/drive/thumb/[fileId]`, returning `Cache-Control: public, max-age=86400, s-maxage=604800, stale-while-revalidate=86400` so Vercel Edge CDN absorbs repeat visitor views.
* **Hardening Implemented (Retry & Quota Protection):**
  * Previously, `fetchWithRetry` canceled `response.body` before inspecting `Retry-After` and slept `250ms` even on long cooldowns (`Retry-After > 5s`).
  * Fixed `fetchWithRetry` in `src/lib/google-drive.ts` to return immediately on `429` when `Retry-After > 5s` (before canceling body so upstream error reasons remain readable) instead of amplifying rate-limit hits.
  * Updated `openDriveOriginalStream` to map `rateLimitExceeded` / `userRateLimitExceeded` to HTTP `429` (`DRIVE_RATE_LIMIT_EXCEEDED`) with a user-friendly message.
  * Added `AbortSignal` propagation (`signal?: AbortSignal`) so canceled downloads do not continue retrying upstream fetches.

---

## 5. Vercel Hobby Compatibility (Task C)

* **Runtime & Streaming:** All `/api/drive/*` and `/api/google-drive/*` routes run on standard Node.js runtime (`export const instant = false;`). `GET /api/drive/download/[fileId]` and `POST /api/drive/download-zip` return `ReadableStream<Uint8Array>`, bypassing Vercel's `4.5 MB` buffered response payload limit.
* **`maxDuration` Assessment (Verified Platform Constraint):**
  * No route exports `maxDuration = 300`, and **hardcoding `maxDuration = 300` was intentionally avoided**.
  * Under Vercel Fluid Compute (default enabled on modern Hobby projects), Hobby functions allow and default to **300 seconds (5 minutes)**. However, if Fluid Compute is disabled on a Vercel Hobby project, exporting `maxDuration = 300` (> `60`) **fails Vercel deployment validation** (`"Serverless Functions must have a maxDuration between 1 and 60 for plan hobby"`).
  * Leaving `maxDuration` unset allows Fluid Compute projects to use 300s automatically, while lowering `MAX_ZIP_TOTAL_BYTES` to `140 MB` keeps typical ZIP downloads inside legacy 60s windows and comfortably inside 300s on slower mobile links.
* **Warm-Instance State & Bandwidth:** `globalForDrive` caches and `checkDriveBurstLimit` are per warm container; original & ZIP downloads (`checkRateLimit("media", ...)`) use Supabase `check_rate_limit_atomic` across instances. Because Vercel Functions proxy ~11 GB originals, **~9 full-gallery download equivalents (~99 GB)** reaches Vercel Hobby's **100 GB/month** Fast Data Transfer allowance.

---

## 6. ZIP Download & Mobile Performance (Task D)

* **Upstream Disconnect & Backpressure:**
  * Previously, `createZipStoreStream` (`src/lib/zip-stream.ts`) lacked a `cancel()` hook, did not accept an `AbortSignal`, and enqueued chunks without awaiting `desiredSize` backpressure.
  * Added `cancel()`, `pull()` backpressure awareness (`ByteLengthQueuingStrategy` 512 KB high-water mark), and `signal?: AbortSignal` support in `createZipStoreStream`, wired through `request.signal` in `/api/drive/download/[fileId]` and `/api/drive/download-zip` (including `onCancel` cleanup for pre-opened entry 0 streams). Canceling or closing the browser mid-ZIP now cancels the active Google Drive upstream reader and prevents opening subsequent entries.
* **Mobile Browser Blob Memory Optimization & Batch Cap:**
  * `streamBinaryDownload` (`src/components/gallery/drive-gallery-utils.ts`) buffers chunks in memory to report progress, catch JSON error responses (`413`/`429`/`503`), and detect truncated transfers before triggering a Blob download. (Direct browser streaming via `<form>` loses progress/truncation checks, and `showSaveFilePicker` is unsupported on iOS Safari.)
  * Removed the redundant `2×` `Uint8Array` copy inside `streamBinaryDownload` (`chunks.shift()` reusing underlying `ArrayBuffer` cleanly and clearing arrays immediately after `new Blob(...)`).
  * Reduced `MAX_ZIP_TOTAL_BYTES` from `260 MB` to **`140 MB`** (`src/lib/drive-types.ts`, `src/lib/zip-stream.ts`), accommodating ~15 average (~9.2 MB) wedding JPGs while cutting worst-case mobile browser heap from `~520 MB` down to `~140 MB` (73% reduction).

---

## 7. Production Security Audit (Task E)

* **Security Headers (`next.config.ts`):** `X-Content-Type-Options: nosniff`, `X-Frame-Options: SAMEORIGIN` (`DENY` on `/api/google-drive/callback`), `Referrer-Policy: strict-origin-when-cross-origin` (`no-referrer` on `/api/google-drive/callback`), `Strict-Transport-Security: max-age=63072000; includeSubDomains; preload`, `Permissions-Policy: camera=(), microphone=(), geolocation=()`, and `Content-Security-Policy` remain intact and compatible with Drive thumbnails (`/api/...` `'self'`), Supabase (`*.supabase.co`), YouTube films (`ytimg.com`, `youtube-nocookie.com`), and Google OAuth redirects.
* **Access Controls & Containment:** Strict file ID regex (`^[a-zA-Z0-9_-]{10,128}$`), folder parent validation, JPEG MIME enforcement, PKZIP filename sanitization, `private, no-store` download headers, distributed HMAC-SHA256 rate limiting (`RATE_LIMIT_SALT` + `SUPABASE_SERVICE_ROLE_KEY`), and zero OAuth/Drive secret exposure in HTML/JSON/logs were verified.

---

## 8. Environment Configuration Audit (Task F)

* **Required Variables Present & Non-Empty in `.env.local`:** `NEXT_PUBLIC_SITE_URL`, `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `RATE_LIMIT_SALT`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI`, `GOOGLE_REFRESH_TOKEN`, `GOOGLE_DRIVE_FOLDER_ID`.
* **Unused Legacy Variable Confirmed:** `GOOGLE_API_KEY` exists in `.env.local` and is checked only conditionally for non-exposure in `scripts/test_google_drive_gallery.mjs:453`, with **zero references anywhere in `src/`**. Safe for the owner to retire from `.env.local` and omit from Vercel.
* **Template Updated:** `.env.example` documents the exact production `GOOGLE_REDIRECT_URI` comment alongside all server-only OAuth, Supabase, and `RATE_LIMIT_SALT` placeholders (no secrets included).

---

## 9. Changes Implemented

1. **Drive Retry & Rate-Limit Hardening (`src/lib/google-drive.ts`):** Return `429` immediately when `Retry-After > 5s` (before body cancel), abort retries promptly when `AbortSignal` triggers, map `rateLimitExceeded`/`userRateLimitExceeded` to HTTP `429`, and thread `signal` in `openDriveOriginalStream`.
2. **ZIP Disconnect Cleanup & Backpressure (`src/lib/zip-stream.ts`):** Added `cancel()`, `onCancel`, `AbortSignal` support, and `ByteLengthQueuingStrategy` (512 KB) `pull()` backpressure.
3. **Download Route Abort Propagation (`src/app/api/drive/download/[fileId]/route.ts`, `src/app/api/drive/download-zip/route.ts`):** Wired `request.signal` and unconsumed `firstOpened` stream cleanup.
4. **Mobile Blob Memory & Batch Cap Tuning (`src/components/gallery/drive-gallery-utils.ts`, `src/lib/drive-types.ts`, `src/lib/zip-stream.ts`):** Eliminated `2×` client `Uint8Array` duplication in `streamBinaryDownload` and lowered `MAX_ZIP_TOTAL_BYTES` from `260 MB` to `140 MB`.
5. **Docs & Test Coverage (`.env.example`, `scripts/test_google_drive_gallery.mjs`):** Added production redirect comment in `.env.example`, added 3 hardening unit tests (ZIP `cancel()`, `Retry-After > 5` + `429` mapping, `140 MB` constant), and widened fixed-window rate-limit test loop (`10` -> `18`) to eliminate UTC minute-boundary flakes.

---

## 10. Files Modified

* `src/lib/google-drive.ts`
* `src/lib/zip-stream.ts`
* `src/lib/drive-types.ts`
* `src/app/api/drive/download/[fileId]/route.ts`
* `src/app/api/drive/download-zip/route.ts`
* `src/components/gallery/drive-gallery-utils.ts`
* `.env.example`
* `scripts/test_google_drive_gallery.mjs`

*(Note: `PHASE-2-PRE-DEPLOYMENT-HARDENING-REPORT.md` was also created as required by Section 11.)*

---

## 11. Tests and Results (All Re-Run After Final Code Edit)

| Check | Result | Details |
| :--- | :--- | :--- |
| `npm.cmd audit` | **PASS** | `found 0 vulnerabilities` (`AUDIT_ALL=0`) |
| `npm.cmd audit --omit=dev` | **PASS** | `found 0 vulnerabilities` (`AUDIT_PROD=0`) |
| `npm.cmd run typecheck` | **PASS** | `tsc --noEmit` (`TYPECHECK=0`) |
| `npm.cmd run lint` | **PASS** | `0` errors; `6` pre-existing `@next/next/no-img-element` warnings in `src/components/invitation/official-wedding-invitation.tsx` (`LINT=0`) |
| `node scripts/verify_phase5_blocker_closure.mjs` | **PASS** | `49 PASSED, 0 FAILED` (`PHASE5=0`) |
| `npm.cmd run build` | **PASS** | Next.js `16.5.2` Turbopack (`Cache Components enabled`, `Partial Prefetching enabled`), `37/37` routes compiled (`BUILD=0`) |
| `node scripts/test_google_drive_gallery.mjs` | **PASS** | `54 passed, 0 failed` (`22` unit tests + `21` API/OAuth/SHA-256/security checks + `11` Desktop & 390px Mobile Playwright E2E checks) |

---

## 12. Outstanding Risks

1. **Vercel Hobby Monthly Bandwidth (`100 GB/month`):** Proxying originals/ZIPs counts toward Vercel Fast Data Transfer; ~9 full ~11 GB downloads exhausts monthly Hobby transfer.
2. **External Google Cloud / Vercel State Unverifiable Locally:** OAuth Consent Screen publishing state (`In Production` vs `Testing`) and Vercel Dashboard Fluid Compute toggle + Production env values rely on owner confirmation.
3. **Uncommitted Phase 2 Changes:** The 8 modified files (+ this report) sit uncommitted on `main` awaiting review/commit before push/deploy.

---

## 13. Manual Actions Required From User (Before Deploying)

1. Confirm in **Google Cloud Console → APIs & Services → OAuth consent screen** that **Publishing status** is **`In Production`** (External, Unverified — do **not** leave in `Testing`), Authorized Redirect URI includes `https://mithun-sakhi-wedding.vercel.app/api/google-drive/callback`, and scope is `https://www.googleapis.com/auth/drive.readonly`.
2. Confirm in **Vercel Dashboard → Project Settings**:
   * **Functions → Fluid Compute** is enabled (for 300s streaming duration on Hobby).
   * Production Environment Variables include `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REFRESH_TOKEN`, `GOOGLE_DRIVE_FOLDER_ID`, `GOOGLE_REDIRECT_URI=https://mithun-sakhi-wedding.vercel.app/api/google-drive/callback`, `NEXT_PUBLIC_SITE_URL=https://mithun-sakhi-wedding.vercel.app`, `RATE_LIMIT_SALT` (unique 32-byte hex), `SUPABASE_SERVICE_ROLE_KEY`, `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`, and `NEXT_PUBLIC_SUPABASE_ANON_KEY`.
3. Optionally remove the retired `GOOGLE_API_KEY` from `.env.local` (and ensure it is not set in Vercel).
4. Review and approve committing Phase 2 hardening changes on `main` before pushing/deploying.

---

## 14. Major Issues Requiring Phase 2.1

* **None blocking initial wedding gallery launch** if expected guest original/ZIP traffic stays within Vercel Hobby's **100 GB/month** bandwidth limit.
* **Future / Conditional Phase 2.1 Candidate:** If guests are expected to download >100 GB/month of original JPGs, proxying originals through Vercel Functions will hit Hobby bandwidth caps and would require upgrading to Vercel Pro or offloading original static files to external storage/CDN (e.g., Cloudflare R2 / direct object storage).

---

## 15. Final Deployment Readiness Decision

### `PHASE 2 COMPLETE — READY WITH CONDITIONS`

Code-level hardening, OAuth security, Drive API rate/quota resilience, ZIP disconnect & backpressure handling, mobile Blob memory optimization (`140 MB` batch cap), `0` npm vulnerabilities, and full regression validation (`typecheck`, `lint`, Phase 5 `49/49`, Drive + Playwright `54/54`, `next build` `37/37` routes) are complete on `main`. Production deployment should proceed only after committing approved Phase 2 changes and manually confirming Google Cloud OAuth (`In Production`) and Vercel Dashboard (Fluid Compute + Production environment variables) settings.
