# PHASE 3 — DEPLOYMENT READINESS & RELEASE PREPARATION REPORT

**Project:** Mithun & Sakhi Wedding Website  
**Production URL:** `https://mithun-sakhi-wedding.vercel.app`  
**Date:** 2026-12-16  
**Branch:** `main` (`c8bf91885af41f2789790438847089e0a5744d0c`, 2 commits ahead of `origin/main`)  
**Decision:** `PHASE 3 COMPLETE — READY FOR RELEASE APPROVAL`

---

## 1. Executive Summary

Phase 3 completed full GitHub release readiness, Vercel/Next.js `16.5.2` configuration review, environment variable hygiene verification, feature readiness audit, deployment and rollback planning, post-deploy smoke-test checklists, and operational risk modeling for the **1,199-photo (~11 GB)** Google Drive wedding gallery.

All baseline checks match expectations (`main` at `c8bf918`, clean working tree prior to writing this report, `2` commits ahead of `origin/main`, `.env.local` preserved and Git-ignored, `stash@{0}`, `security/nextjs-16.5.2`, and `..\mithun-sakhi-wedding-security-16.5.2` intact). Both unpushed commits (`8cdf902` and `c8bf918`) contain zero committed secrets and zero database migration changes. The repository is ready for release approval (`git push origin main`) followed by post-deployment live smoke testing.

---

## 2. GitHub Release Readiness (Task A)

### Verified Git State
* **Remote (`origin`):** `https://github.com/RoyalAmitYT/mithun-sakhi-wedding.git`
* **Branch & Tracking:** `main` at `c8bf91885af41f2789790438847089e0a5744d0c` (`ahead 2` vs `origin/main` `8f8cdce`)
* **Existing Tags:** None
* **Tracked `.env*` Files (`git ls-files .env*`):** Only `.env.example` (`.env.local` ignored at `.gitignore:33`)

### Audit of Pending Commits (`origin/main..HEAD`)
1. **`8cdf902` (`security: upgrade Next.js to 16.5.2 and integrate Drive gallery`):**
   * Upgrades `next` and `eslint-config-next` (`16.4.3` → `16.5.2`) and applies `cross-spawn@7.1.2`, `minimatch@11.0.13`, `semver@7.8.6`/`6.3.2`, `@typescript-eslint/*@8.76.0` security patches (`0` audit vulnerabilities).
   * Integrates OAuth 2.0 Google Drive API v3 client (`src/lib/google-drive.ts`), streaming PKZIP STORE generator (`src/lib/zip-stream.ts`), `/api/drive/*` (`4` routes), `/api/google-drive/*` (`2` routes), gallery UI (`src/components/gallery/*`, `src/app/gallery/*`, `src/lib/server-data.ts`), and verification suite (`scripts/test_google_drive_gallery.mjs`).
2. **`c8bf918` (`hardening: complete Phase 2 pre-deployment improvements`):**
   * Hardens `Retry-After > 5s` cooldowns and `rateLimitExceeded` `HTTP 429` handling, wires `AbortSignal` / `cancel()` cleanup and `512 KB` backpressure into streaming downloads/ZIPs, eliminates `2×` mobile Blob RAM copies, reduces `MAX_ZIP_TOTAL_BYTES` to `140 MB`, documents production callback in `.env.example`, adds `PHASE-2-PRE-DEPLOYMENT-HARDENING-REPORT.md`, and expands tests to `54/54`.
* **Secret Scan Result:** `git grep` across `HEAD` and `8cdf902` confirmed zero committed credentials or tokens (only placeholder examples in `.env.example` and synthetic `"1//..."` test fixtures in `scripts/test_google_drive_gallery.mjs`).

### Proposed GitHub Push & Tagging Procedure *(Not Executed)*
1. Decide whether to commit [`PHASE-3-DEPLOYMENT-READINESS-REPORT.md`](file:///c:/Users/Rabin%20Gorain/Downloads/mithun-sakhi-wedding/PHASE-3-DEPLOYMENT-READINESS-REPORT.md) first (or leave untracked).
2. Push cleanly without `--force`: `git push origin main`
3. After post-deployment smoke tests pass on `https://mithun-sakhi-wedding.vercel.app`, optionally create an annotated GitHub release tag marking the Drive gallery + Next.js `16.5.2` milestone:
   * Recommended tag: **`v1.1.0-drive-gallery`** (`git tag -a v1.1.0-drive-gallery -m "Release Google Drive wedding gallery & Next.js 16.5.2 security baseline"` + `git push origin v1.1.0-drive-gallery`).

---

## 3. Vercel Production Configuration Findings (Task B)

* **Verified Local Repository Configuration:**
  * `vercel.json`: Absent (uses standard Next.js / Vercel framework detection).
  * Framework & Scripts (`package.json`): Next.js `16.5.2` (`next build`, `.next` output), Node.js engine `>=20.9.0` (verified locally on `v24.18.0`), TypeScript `^5`, Turbopack, `cacheComponents: true`, `partialPrefetching: true`.
  * Runtime: Standard Node.js (`export const instant = false;`) on all `/api/drive/*`, `/api/google-drive/*`, and `/api/media/[id]` route handlers (zero Edge runtime dependencies).
  * `maxDuration`: Intentionally omitted from route exports so Fluid Compute Hobby defaults (up to 300s) apply when enabled without triggering `1..60` deploy errors on non-Fluid projects.
* **Dashboard Configuration (Previously Verified Manually by User):**
  * Production branch `main`, domain `https://mithun-sakhi-wedding.vercel.app`, Fluid Compute setting, Deployment Protection, and all 11 production environment variables were confirmed in the Vercel Dashboard prior to Phase 3.

---

## 4. Production Environment Variable Audit (Task C)

| Variable Name | Scope | Requirement & Behavior |
| :--- | :--- | :--- |
| `GOOGLE_CLIENT_ID` | Server-only | **Required** for OAuth token refresh and admin `/api/google-drive/*` setup |
| `GOOGLE_CLIENT_SECRET` | Server-only | **Required** for OAuth token exchange/refresh and CSRF HMAC signing |
| `GOOGLE_REFRESH_TOKEN` | Server-only | **Required** offline single-owner credential (`drive.readonly`) |
| `GOOGLE_DRIVE_FOLDER_ID` | Server-only | **Required** (`120qx-PUk1_Rx_fyNjHnE7YhlgMpIZNxl`) for folder listing & containment |
| `GOOGLE_REDIRECT_URI` | Server-only | **Optional at runtime / Recommended in Prod** (`https://mithun-sakhi-wedding.vercel.app/api/google-drive/callback`; falls back safely to `${getSiteUrl()}/api/google-drive/callback`) |
| `RATE_LIMIT_SALT` | Server-only | **Strictly Required in Deployed Envs** (`VERCEL` / `NODE_ENV=production`); missing throws `MISSING_DEPLOYED_SALT` → `HTTP 503` (safe fail-closed) |
| `SUPABASE_SERVICE_ROLE_KEY` | Server-only | **Recommended in Prod** for atomic cross-instance RPC (`check_rate_limit_atomic`); falls back to local sliding-window memory if absent |
| `NEXT_PUBLIC_SITE_URL` | Public (`NEXT_PUBLIC_*`) | **Required** (`https://mithun-sakhi-wedding.vercel.app`) for canonical URLs & OAuth callback default |
| `NEXT_PUBLIC_SUPABASE_URL` | Public (`NEXT_PUBLIC_*`) | **Required** Supabase project URL |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` / `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Public (`NEXT_PUBLIC_*`) | Dual-key fallback (`PUBLISHABLE_KEY || ANON_KEY`) in Supabase clients; having both configured is valid and harmless, only one is strictly needed at runtime |
| `GOOGLE_API_KEY` *(retired)* | Legacy local only | **Unused (`0` references in `src/`)** — omit from Vercel and safe to remove from `.env.local` |

* No server-only secret is prefixed with `NEXT_PUBLIC_` or imported into client components.
* `.env.example` documents every required variable with placeholders only.
* `ENABLE_DESIGN_PREVIEW` (`notFound()` unless `"true"`) and `TEST_SIMULATED_TIME` (disabled when `NODE_ENV === "production"`) fail closed in production.

---

## 5. Production Feature Readiness (Task D)

* **Public Website & Core Features:** Homepage (`/`), Wedding Invitation, Couple/Ceremonies/Schedule/Events, Countdown, RSVP (`/rsvp`), Public & Admin Wishes (`/wishes`), Guest/Admin Auth (`/login`, `/admin/login`), Admin Dashboard (`/admin/*`), and Supabase Media Manager (`/admin/media`, `/api/media/[id]`) remain completely preserved.
* **Google Drive Gallery (`/gallery` → `Photographs` tab):**
  * Automatic pagination (24 JPGs/page across `1,199` items / `50` pages), EXIF-oriented masonry cards, lazy-loaded `=w600` thumbnails + `=w1600` lightbox preview, `Escape`/Arrow keyboard navigation, persistent cross-page `localStorage` multi-select, original `alt=media` JPG download, streaming ZIP STORE archive (`MAX_ZIP_FILES = 15`, `MAX_ZIP_TOTAL_BYTES = 140 MB`), loading skeletons, retry banners on transient errors, empty/selected-only views, ARIA roles/touch targets (`>=40px`), and `390px` zero-overflow mobile layout.
  * Graceful fallback: If Google Drive is unconfigured or empty, `GalleryView` falls back automatically to Supabase published photos while `Wedding Films` continues rendering YouTube films independently.

---

## 6. Deployment Procedure (Task E — Not Executed)

### Pre-Deployment
1. Review final `git status` and commit `PHASE-3-DEPLOYMENT-READINESS-REPORT.md` if tracking release reports in Git.
2. Confirm clean local baseline (`npm run typecheck`, `npm run lint`, `node scripts/test_google_drive_gallery.mjs`, `npm run build` all verified in Phase 2 at commit `c8bf918`).

### Deployment (Git-Connected Vercel Production on `main`)
1. Push `main` to GitHub: `git push origin main`.
2. Vercel automatically detects the push to the `main` production branch and builds commit `c8bf918` (running `npm install`, `npm run build` with Next.js `16.5.2` Turbopack).
3. Monitor Vercel Build Logs for green compilation (`37/37` routes, zero env/runtime errors). If a build fails, inspect build logs immediately — Vercel leaves the previous working production deployment live automatically.

### Post-Deployment
1. Execute `node scripts/verify_live_production.mjs` (verifies HTTP `200`, security headers, CSP, HSTS, assets, and public routes on `https://mithun-sakhi-wedding.vercel.app`).
2. Execute every item in the **Production Smoke-Test Checklist (Section 8)** across desktop and mobile (`390px`).

---

## 7. Rollback Strategy (Task F — Not Executed)

### How to Restore Quickly
1. **Application Regression / Instant Deployment Rollback (Fastest, `< 1 minute`):**
   * In **Vercel Dashboard → Deployments**, select the previous known-good production deployment (pre-Drive baseline `8f8cdce`) and click **Instant Rollback**. No rebuild or database change required.
2. **Drive-Specific Failure Without Affecting Wedding Website (Zero Redeploy Isolation):**
   * If Google Drive API quotas/OAuth fail while RSVP, Wishes, Wedding Films, and Admin are healthy: remove or clear `GOOGLE_REFRESH_TOKEN` in Vercel Production env vars and redeploy. [`getPaginatedDrivePhotos`](file:///c:/Users/Rabin%20Gorain/Downloads/mithun-sakhi-wedding/src/lib/google-drive.ts#L791-L827) immediately returns `configured: false`, gracefully switching `/gallery` back to Supabase photos + `Wedding Films` with zero downtime for RSVP, Wishes, or Admin.
3. **Git-Level Rollback:**
   * Revert `c8bf918` or `8cdf902..c8bf918` on `main` via non-destructive `git revert` and push, or restore local pre-integration state from preserved `stash@{0}` / `8f8cdce` if ever needed offline.
4. **Database Safety:**
   * Commits `8cdf902` and `c8bf918` introduce **zero** Supabase schema or migration changes (`20261116000018_distributed_rate_limiting.sql` was already applied in `5c4ba895`), so **no database rollback should be performed**.

### Triage Guide (App vs Config Issue)
* **All `/gallery` Drive endpoints return `503 DRIVE_NOT_CONFIGURED` / `DRIVE_OAUTH_INVALID_GRANT`:** Config/OAuth issue (check Vercel env vars or Google Cloud OAuth Consent Screen `In Production` + owner re-consent via `/api/google-drive/auth`).
* **Downloads return `503` ("Service temporarily unavailable"):** Missing `RATE_LIMIT_SALT` in Vercel Production (`rate-limit.ts`).
* **Deployment rejected on build with `maxDuration`:** External platform constraint — no route exports `maxDuration` in code, check Vercel dashboard overrides.

---

## 8. Production Smoke-Test Checklist (Task G)

*\*Items marked **(Prod-Only)** cannot be conclusively verified locally and must be validated live on `https://mithun-sakhi-wedding.vercel.app` after deployment.*

| Feature | Live Verification Step | Expected Result | Failure Severity |
| :--- | :--- | :--- | :--- |
| Homepage | Open `/` + check security headers (`verify_live_production.mjs`) | HTTP `200`, CSP/HSTS/`nosniff` present, hero & countdown render | **Critical** |
| Gallery load | Open `/gallery` | `1,199 Photographs` badge & Page 1 (`24` masonry cards) load | **Critical** |
| Drive pagination | Click page `2` and page `50` | Loads `24` items on p2, `23` items on p50; URL cache `s-maxage=300` *(Prod-Only CDN)* | **High** |
| Thumbnails | Inspect `=w600` images in Network tab across two reloads | `200 image/jpeg`, repeat view hits Vercel Edge cache (`x-vercel-cache: HIT`) *(Prod-Only)* | **High** |
| Lightbox | Click a card, test ArrowLeft/ArrowRight/`Escape` | Portaled lightbox opens `=w1600` preview cleanly, keyboard nav works | **High** |
| Original download | Download 1 original JPG inside Lightbox | Progress bar finishes, valid `.jpg` opens locally matching original resolution *(Prod-Only bandwidth/Fluid)* | **Critical** |
| ZIP download | Select 3–5 photos across pages → `Download ZIP` | Streams valid `.zip` containing exact unmodified `.jpg` files (`140 MB` / `15`-file limits enforced) *(Prod-Only timeout/mobile)* | **High** |
| Mobile gallery | Open `/gallery` on mobile / `390px` viewport | 2-column masonry, `0` horizontal overflow, select mode & floating ZIP bar usable | **High** |
| OAuth & token refresh | Verify unauth `/api/google-drive/auth` (`401`) + live Drive calls | Public visitors need no login; server `access_token` mints cleanly on Vercel *(Prod-Only callback domain)* | **Critical** |
| RSVP | Load `/rsvp` & verify form/submission readiness | HTTP `200`, atomic rate limit active with production `RATE_LIMIT_SALT` *(Prod-Only)* | **Critical** |
| Wishes | Load `/wishes` & existing guestbook entries | HTTP `200`, cached approved wishes render | **High** |
| Admin login | Visit `/admin` unauth (`307` → `/admin/login`), sign in at `/admin/login` | Protected routes gated, admin session works | **Critical** |
| Wedding Films | Switch to `Wedding Films` tab on `/gallery` | YouTube wedding films render and play inside CSP `frame-src` | **Medium** |

---

## 9. Operational Risk Assessment (Task H — 1,199 JPGs / ~11 GB Scale)

| Operational Risk | Likelihood / Impact | Evaluation & Practical Mitigation During Wedding Period |
| :--- | :--- | :--- |
| **Vercel Hobby Bandwidth (`100 GB/month`)** | **Medium / High** | Vercel proxies all `~11 GB` originals and ZIPs. **~9 full-gallery download equivalents** exhausts Hobby's 100 GB monthly limit. *Monitoring:* Check Vercel → Usage → Fast Data Transfer weekly after sharing the wedding link; upgrade to Pro or offload bulk downloads if approaching 80%. |
| **Vercel Execution Duration on Slow Mobile ZIPs** | **Low–Medium / Medium** | Lowered batch limit (`140 MB`) finishes in ~45–60s on normal LTE and well under Fluid Compute 300s on slower links; if Fluid Compute is off on Hobby (60s cap), multi-hundred-MB downloads on 3G could time out. |
| **Mobile Client ZIP Heap Memory** | **Low / Medium** | `streamBinaryDownload` buffers the ZIP Blob to verify exact byte length; removing `2×` buffer duplication and capping batches at `140 MB` keeps peak mobile browser heap near ~140 MB. |
| **Google Drive API Quota (`files.list` / `alt=media`)** | **Low / Medium** | 5-min index cache (`2` `files.list` calls per cold instance), 15-min thumbnail link cache, `Retry-After > 5s` fail-fast, and `s-maxage=604800` Edge CDN caching keep quota consumption very low; heavy viral original downloads could still trigger temporary per-file Google `downloadQuotaExceeded` (`429`). |
| **OAuth Refresh Token Expiry / Revocation** | **Low / High** | Under `In Production` (Unverified), single-owner token persists unless manually revoked, Google Account password/security policy revokes it, or it sits completely unused for **6 months**. Re-authorize in seconds via `/admin/login` → `/api/google-drive/auth` if needed. |
| **Supabase / Google Temporary Outage** | **Low / Medium** | `/gallery` wraps `getInitialDriveGalleryPage` cleanly so Google Drive downtime leaves Homepage, Wedding Films, RSVP, and Wishes working. `checkRateLimit` degrades cleanly if Supabase RPC fails transiently. |

---

## 10. Outstanding Blockers

* **None** in application code, security dependencies (`0` audit vulnerabilities), tests (`54/54` Drive/E2E, `49/49` Phase 5), or production build (`37/37` routes).
* **Pending Git Step:** Creating this report ([`PHASE-3-DEPLOYMENT-READINESS-REPORT.md`](file:///c:/Users/Rabin%20Gorain/Downloads/mithun-sakhi-wedding/PHASE-3-DEPLOYMENT-READINESS-REPORT.md)) adds 1 untracked doc file on `main` (commit alongside `main` or exclude per user preference before pushing).

---

## 11. Manual Actions Required From User

1. Confirm whether to commit [`PHASE-3-DEPLOYMENT-READINESS-REPORT.md`](file:///c:/Users/Rabin%20Gorain/Downloads/mithun-sakhi-wedding/PHASE-3-DEPLOYMENT-READINESS-REPORT.md) cleanly on `main`.
2. Authorize pushing `main` (`8cdf902` + `c8bf918`) to `origin/main` to trigger production deployment on Vercel.
3. Run the **Production Smoke-Test Checklist (Section 8)** immediately after Vercel finishes deploying `https://mithun-sakhi-wedding.vercel.app`.
4. Retire unused local `GOOGLE_API_KEY` from `.env.local` whenever convenient, and monitor Vercel Hobby Fast Data Transfer after sharing the gallery link.

---

## 12. Final Release Recommendation

### `PHASE 3 COMPLETE — READY FOR RELEASE APPROVAL`

The repository, Next.js `16.5.2` security baseline (`0` vulnerabilities), OAuth 2.0 + Google Drive gallery integration, streaming ZIP hardening, rollback procedures, and production smoke-test checklist are complete and verified on `main`. Waiting for explicit user approval before pushing to GitHub or deploying to Vercel.
