/**
 * Server-only Google Drive API v3 client for Mithun & Sakhi Wedding Gallery.
 *
 * Authentication:
 * - Uses OAuth 2.0 server-to-server refresh tokens (GOOGLE_CLIENT_ID,
 *   GOOGLE_CLIENT_SECRET, GOOGLE_REFRESH_TOKEN) scoped to drive.readonly.
 * - Never exposes OAuth credentials, refresh tokens, access tokens, folder IDs,
 *   or short-lived Google thumbnail URLs to browser clients.
 * - Validates every requested fileId against the configured wedding folder.
 */

import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export interface DrivePhotoItem {
  id: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  width: number;
  height: number;
  aspectRatio: number;
  createdTime: string;
  modifiedTime: string;
}

export interface PaginatedDrivePhotosResult {
  photos: DrivePhotoItem[];
  totalCount: number;
  page: number;
  limit: number;
  totalPages: number;
  hasMore: boolean;
  configured: boolean;
  error?: string;
}

export interface DriveOAuthRuntimeConfig {
  clientId: string;
  clientSecret: string;
  refreshToken: string;
  folderId: string;
}

export interface DriveOAuthClientConfig {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
}

interface RawDriveFile {
  id?: string;
  name?: string;
  mimeType?: string;
  size?: string;
  trashed?: boolean;
  parents?: string[];
  createdTime?: string;
  modifiedTime?: string;
  thumbnailLink?: string;
  imageMediaMetadata?: {
    width?: number;
    height?: number;
    rotation?: number;
  };
}

interface DriveIndexCache {
  folderId: string;
  photos: DrivePhotoItem[];
  photoMap: Map<string, DrivePhotoItem>;
  fetchedAt: number;
}

interface ThumbnailEntry {
  url: string;
  cachedAt: number;
}

interface OAuthTokenResponse {
  access_token?: string;
  expires_in?: number;
  refresh_token?: string;
  scope?: string;
  token_type?: string;
  error?: string;
  error_description?: string;
}

const DRIVE_API_BASE = "https://www.googleapis.com/drive/v3/files";
const GOOGLE_OAUTH_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const GOOGLE_OAUTH_TOKEN_URL = "https://oauth2.googleapis.com/token";
export const GOOGLE_DRIVE_OAUTH_SCOPE =
  "https://www.googleapis.com/auth/drive.readonly";

const DRIVE_FILE_ID_REGEX = /^[a-zA-Z0-9_-]{10,128}$/;
const INDEX_CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes — balances auto-discovery & API quota
const THUMB_LINK_TTL_MS = 15 * 60 * 1000; // 15 minutes — short-lived Drive thumbnail links
const ACCESS_TOKEN_REFRESH_BUFFER_MS = 120 * 1000; // Refresh proactively 2 minutes before expiry
const MAX_PAGINATION_PAGES = 50; // Safety ceiling (up to 50,000 files at pageSize=1000)

interface GlobalDriveState {
  indexCache: DriveIndexCache | null;
  inFlightIndex: Promise<DriveIndexCache> | null;
  thumbLinks: Map<string, ThumbnailEntry>;
  accessToken: string | null;
  accessTokenExpiresAt: number;
  activeRefreshToken: string | null;
  envRefreshTokenSnapshot: string | null;
  inFlightTokenRefresh: Promise<string> | null;
}

const globalForDrive = globalThis as unknown as {
  __mswGoogleDriveState?: GlobalDriveState;
};

function getDriveState(): GlobalDriveState {
  if (!globalForDrive.__mswGoogleDriveState) {
    globalForDrive.__mswGoogleDriveState = {
      indexCache: null,
      inFlightIndex: null,
      thumbLinks: new Map(),
      accessToken: null,
      accessTokenExpiresAt: 0,
      activeRefreshToken: null,
      envRefreshTokenSnapshot: null,
      inFlightTokenRefresh: null,
    };
  }
  return globalForDrive.__mswGoogleDriveState;
}

export class DriveApiError extends Error {
  status: number;
  code: string;

  constructor(message: string, status = 502, code = "DRIVE_API_ERROR") {
    super(message);
    this.name = "DriveApiError";
    this.status = status;
    this.code = code;
  }
}

function assertServerOnly(): void {
  if (typeof window !== "undefined") {
    throw new Error("Google Drive client must never run in the browser.");
  }
}

function resolveDefaultSiteOrigin(): string {
  const envUrl = process.env.NEXT_PUBLIC_SITE_URL?.trim();
  if (envUrl) {
    return envUrl.replace(/\/+$/, "");
  }
  if (process.env.VERCEL_URL) {
    return `https://${process.env.VERCEL_URL.replace(/\/+$/, "")}`;
  }
  return "http://localhost:3000";
}

export function getDriveOAuthClientConfig(
  fallbackOrigin?: string
): DriveOAuthClientConfig | null {
  assertServerOnly();
  const clientId = process.env.GOOGLE_CLIENT_ID?.trim();
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) {
    return null;
  }

  const configuredRedirect = process.env.GOOGLE_REDIRECT_URI?.trim();
  const baseOrigin = fallbackOrigin?.replace(/\/+$/, "") || resolveDefaultSiteOrigin();
  const redirectUri =
    configuredRedirect || `${baseOrigin}/api/google-drive/callback`;

  return { clientId, clientSecret, redirectUri };
}

export function getDriveConfig(): DriveOAuthRuntimeConfig | null {
  assertServerOnly();
  const clientId = process.env.GOOGLE_CLIENT_ID?.trim();
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET?.trim();
  const refreshToken = process.env.GOOGLE_REFRESH_TOKEN?.trim();
  const folderId = process.env.GOOGLE_DRIVE_FOLDER_ID?.trim();

  if (!clientId || !clientSecret || !refreshToken || !folderId) {
    return null;
  }
  return { clientId, clientSecret, refreshToken, folderId };
}

export function buildGoogleDriveOAuthUrl(
  config: DriveOAuthClientConfig,
  state: string
): string {
  assertServerOnly();
  const params = new URLSearchParams({
    client_id: config.clientId,
    redirect_uri: config.redirectUri,
    response_type: "code",
    scope: GOOGLE_DRIVE_OAUTH_SCOPE,
    access_type: "offline",
    prompt: "consent",
    include_granted_scopes: "true",
    state,
  });
  return `${GOOGLE_OAUTH_AUTH_URL}?${params.toString()}`;
}

export const DRIVE_OAUTH_STATE_COOKIE_NAME = "msw_gdrive_oauth_state";
const OAUTH_STATE_TTL_MS = 10 * 60 * 1000; // 10 minutes

export function createDriveOAuthStateChallenge(
  adminUserId: string,
  clientSecret: string
): { state: string; cookieValue: string } {
  assertServerOnly();
  const state = randomBytes(32).toString("base64url");
  const expiresAt = Date.now() + OAUTH_STATE_TTL_MS;
  const payload = `${state}.${adminUserId}.${expiresAt}`;
  const sig = createHmac("sha256", clientSecret)
    .update(payload)
    .digest("base64url");
  return {
    state,
    cookieValue: `${payload}.${sig}`,
  };
}

export function verifyDriveOAuthStateChallenge(
  queryState: string | null,
  cookieValue: string | undefined,
  adminUserId: string,
  clientSecret: string
): boolean {
  assertServerOnly();
  if (!queryState || !cookieValue) return false;

  const parts = cookieValue.split(".");
  if (parts.length !== 4) return false;

  const [cookieState, cookieUserId, expiresAtRaw, cookieSig] = parts;
  if (!cookieState || !cookieUserId || !expiresAtRaw || !cookieSig) {
    return false;
  }

  const expiresAt = Number(expiresAtRaw);
  if (!Number.isFinite(expiresAt) || Date.now() > expiresAt) {
    return false;
  }

  if (cookieUserId !== adminUserId) {
    return false;
  }

  const payload = `${cookieState}.${cookieUserId}.${expiresAtRaw}`;
  const expectedSig = createHmac("sha256", clientSecret)
    .update(payload)
    .digest("base64url");

  const sigA = Buffer.from(cookieSig, "utf8");
  const sigB = Buffer.from(expectedSig, "utf8");
  if (sigA.length !== sigB.length || !timingSafeEqual(sigA, sigB)) {
    return false;
  }

  const stateA = Buffer.from(queryState, "utf8");
  const stateB = Buffer.from(cookieState, "utf8");
  return stateA.length === stateB.length && timingSafeEqual(stateA, stateB);
}

export function isValidDriveFileId(fileId: string): boolean {
  return DRIVE_FILE_ID_REGEX.test(fileId);
}

export function isJpegMimeType(mimeType?: string | null): boolean {
  if (!mimeType) return false;
  const normalized = mimeType.toLowerCase().trim();
  return normalized === "image/jpeg" || normalized === "image/jpg";
}

/**
 * Resolves display-oriented dimensions from Google Drive imageMediaMetadata.
 * Google Drive's rotation field uses 90-degree clockwise steps (0, 1, 2, 3).
 * Steps 1 (90deg) and 3 (270deg) swap width and height for portrait photos.
 */
export function resolveOrientedDimensions(
  rawWidth?: number | null,
  rawHeight?: number | null,
  rotation?: number | null
): { width: number; height: number; aspectRatio: number } {
  const validW = typeof rawWidth === "number" && rawWidth > 0 ? rawWidth : 1200;
  const validH = typeof rawHeight === "number" && rawHeight > 0 ? rawHeight : 1600;
  const shouldSwap = rotation === 1 || rotation === 3;

  const width = shouldSwap ? validH : validW;
  const height = shouldSwap ? validW : validH;
  const aspectRatio = Number((width / height).toFixed(4));

  return { width, height, aspectRatio };
}

function sanitizeMessage(text: string, secrets: Array<string | null | undefined> = []): string {
  let clean = text;
  for (const secret of secrets) {
    if (secret && secret.length >= 4) {
      clean = clean.split(secret).join("[REDACTED]");
    }
  }
  clean = clean.replace(/Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, "Bearer [REDACTED]");
  clean = clean.replace(
    /((?:client_secret|refresh_token|access_token|code)=)[^&\s"']+/gi,
    "$1[REDACTED]"
  );
  return clean.replace(/([?&]key=)[^&\s"']+/gi, "$1[REDACTED]");
}

function collectRuntimeSecrets(
  config: DriveOAuthRuntimeConfig,
  extra: Array<string | null | undefined> = []
): string[] {
  const state = getDriveState();
  return [
    config.clientId,
    config.clientSecret,
    config.refreshToken,
    state.activeRefreshToken,
    state.accessToken,
    ...extra,
  ].filter((v): v is string => Boolean(v));
}

async function fetchWithRetry(
  url: string,
  init: RequestInit,
  secrets: string[] = [],
  maxRetries = 2
): Promise<Response> {
  let attempt = 0;
  let lastError: unknown;

  while (attempt <= maxRetries) {
    try {
      const response = await fetch(url, {
        ...init,
        cache: "no-store",
      });

      const isTransient =
        response.status === 429 ||
        response.status === 500 ||
        response.status === 502 ||
        response.status === 503;

      if (!isTransient || attempt === maxRetries) {
        return response;
      }

      const retryAfterHeader = response.headers.get("retry-after");
      const retryAfterSec = retryAfterHeader ? Number(retryAfterHeader) : NaN;
      if (response.status === 429 && !Number.isNaN(retryAfterSec) && retryAfterSec > 5) {
        return response;
      }

      await response.body?.cancel().catch(() => {});
      const backoffMs =
        !Number.isNaN(retryAfterSec) && retryAfterSec > 0 && retryAfterSec <= 5
          ? retryAfterSec * 1000
          : 250 * Math.pow(2, attempt) + Math.floor(Math.random() * 120);

      await new Promise((resolve) => setTimeout(resolve, backoffMs));
      attempt++;
    } catch (err) {
      if (init.signal?.aborted) {
        throw new DriveApiError("Google Drive request was aborted.", 499, "DRIVE_REQUEST_ABORTED");
      }
      lastError = err;
      if (attempt === maxRetries) {
        const message = err instanceof Error ? err.message : "Network failure";
        throw new DriveApiError(
          `Unable to reach Google Drive: ${sanitizeMessage(message, secrets)}`,
          502,
          "DRIVE_NETWORK_ERROR"
        );
      }
      const backoffMs = 250 * Math.pow(2, attempt);
      await new Promise((resolve) => setTimeout(resolve, backoffMs));
      attempt++;
    }
  }

  throw new DriveApiError(
    `Google Drive request failed after retries: ${sanitizeMessage(String(lastError), secrets)}`,
    502,
    "DRIVE_RETRY_EXHAUSTED"
  );
}

function syncRefreshTokenState(
  state: GlobalDriveState,
  envRefreshToken: string
): string {
  if (state.envRefreshTokenSnapshot !== envRefreshToken) {
    state.envRefreshTokenSnapshot = envRefreshToken;
    state.activeRefreshToken = envRefreshToken;
    state.accessToken = null;
    state.accessTokenExpiresAt = 0;
  }
  if (!state.activeRefreshToken) {
    state.activeRefreshToken = envRefreshToken;
  }
  return state.activeRefreshToken;
}

function computeTokenRefreshDeadline(expiresInSeconds?: number): number {
  const validSeconds =
    typeof expiresInSeconds === "number" &&
    Number.isFinite(expiresInSeconds) &&
    expiresInSeconds > 0
      ? expiresInSeconds
      : 3600;
  const ttlMs = validSeconds * 1000;
  const bufferMs = Math.min(
    ACCESS_TOKEN_REFRESH_BUFFER_MS,
    Math.floor(ttlMs * 0.25)
  );
  return Date.now() + Math.max(1000, ttlMs - bufferMs);
}

async function performRefreshTokenGrant(
  config: DriveOAuthRuntimeConfig
): Promise<string> {
  const state = getDriveState();
  const refreshToken = syncRefreshTokenState(state, config.refreshToken);
  const secrets = collectRuntimeSecrets(config, [refreshToken]);

  const body = new URLSearchParams({
    client_id: config.clientId,
    client_secret: config.clientSecret,
    refresh_token: refreshToken,
    grant_type: "refresh_token",
  });

  const res = await fetchWithRetry(
    GOOGLE_OAUTH_TOKEN_URL,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: body.toString(),
    },
    secrets,
    1
  );

  let data: OAuthTokenResponse = {};
  try {
    data = (await res.json()) as OAuthTokenResponse;
  } catch {
    data = {};
  }

  if (!res.ok || !data.access_token) {
    state.accessToken = null;
    state.accessTokenExpiresAt = 0;

    const oauthError = data.error || "";
    const detail = sanitizeMessage(
      data.error_description || oauthError || `HTTP ${res.status}`,
      secrets
    );

    if (oauthError === "invalid_grant") {
      // Fall back to base env refresh token if an in-memory rotated token became stale
      state.activeRefreshToken = config.refreshToken;
      throw new DriveApiError(
        "Google Drive OAuth authorization expired or was revoked. An administrator must re-authorize via /api/google-drive/auth.",
        503,
        "DRIVE_OAUTH_INVALID_GRANT"
      );
    }

    if (oauthError === "invalid_client") {
      throw new DriveApiError(
        "Google Drive OAuth client credentials are invalid.",
        503,
        "DRIVE_OAUTH_INVALID_CLIENT"
      );
    }

    throw new DriveApiError(
      `Unable to refresh Google Drive OAuth access token (${detail}).`,
      res.status >= 500 || res.status === 429 ? 503 : 502,
      "DRIVE_OAUTH_REFRESH_FAILED"
    );
  }

  state.accessToken = data.access_token;
  state.accessTokenExpiresAt = computeTokenRefreshDeadline(data.expires_in);

  // Safely track rotated refresh tokens returned by Google in warm memory
  if (
    typeof data.refresh_token === "string" &&
    data.refresh_token.trim().length > 0
  ) {
    state.activeRefreshToken = data.refresh_token.trim();
  }

  return data.access_token;
}

/**
 * Returns a cached Google OAuth 2.0 access token, refreshing proactively before expiry
 * and deduplicating concurrent refresh requests.
 */
export async function getDriveAccessToken(
  config: DriveOAuthRuntimeConfig,
  options?: { forceRefresh?: boolean }
): Promise<string> {
  assertServerOnly();
  const state = getDriveState();
  syncRefreshTokenState(state, config.refreshToken);

  if (options?.forceRefresh) {
    state.accessToken = null;
    state.accessTokenExpiresAt = 0;
  } else if (state.accessToken && Date.now() < state.accessTokenExpiresAt) {
    return state.accessToken;
  }

  if (!state.inFlightTokenRefresh) {
    state.inFlightTokenRefresh = performRefreshTokenGrant(config).finally(() => {
      state.inFlightTokenRefresh = null;
    });
  }

  return await state.inFlightTokenRefresh;
}

/**
 * Exchanges a one-time OAuth authorization code for an offline refresh token.
 * Strictly intended for the admin-only `/api/google-drive/callback` route.
 */
export async function exchangeOAuthAuthorizationCode(
  code: string,
  config: DriveOAuthClientConfig
): Promise<{
  refreshToken: string | null;
  scope: string;
  tokenType: string;
  expiresIn: number;
}> {
  assertServerOnly();
  const secrets = [config.clientId, config.clientSecret, code];

  const body = new URLSearchParams({
    code,
    client_id: config.clientId,
    client_secret: config.clientSecret,
    redirect_uri: config.redirectUri,
    grant_type: "authorization_code",
  });

  const res = await fetchWithRetry(
    GOOGLE_OAUTH_TOKEN_URL,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: body.toString(),
    },
    secrets,
    1
  );

  let data: OAuthTokenResponse = {};
  try {
    data = (await res.json()) as OAuthTokenResponse;
  } catch {
    data = {};
  }

  if (!res.ok || !data.access_token) {
    const safeDesc = sanitizeMessage(
      data.error_description || data.error || `HTTP ${res.status}`,
      secrets
    );
    throw new DriveApiError(
      `Google OAuth authorization code exchange failed (${safeDesc}).`,
      400,
      "OAUTH_CODE_EXCHANGE_FAILED"
    );
  }

  return {
    refreshToken:
      typeof data.refresh_token === "string" && data.refresh_token.trim().length > 0
        ? data.refresh_token.trim()
        : null,
    scope: data.scope || GOOGLE_DRIVE_OAUTH_SCOPE,
    tokenType: data.token_type || "Bearer",
    expiresIn: typeof data.expires_in === "number" ? data.expires_in : 3600,
  };
}

async function fetchDriveWithAuth(
  url: string,
  init: RequestInit,
  config: DriveOAuthRuntimeConfig,
  maxRetries = 2
): Promise<Response> {
  const token = await getDriveAccessToken(config);
  const headers = new Headers(init.headers);
  headers.set("Authorization", `Bearer ${token}`);

  const secrets = collectRuntimeSecrets(config, [token]);
  const res = await fetchWithRetry(url, { ...init, headers }, secrets, maxRetries);

  if (res.status !== 401) {
    return res;
  }

  // Token may have been revoked or expired early on Google's side — refresh once and retry
  await res.body?.cancel().catch(() => {});
  const refreshedToken = await getDriveAccessToken(config, { forceRefresh: true });
  const retryHeaders = new Headers(init.headers);
  retryHeaders.set("Authorization", `Bearer ${refreshedToken}`);

  return await fetchWithRetry(
    url,
    { ...init, headers: retryHeaders },
    collectRuntimeSecrets(config, [refreshedToken]),
    maxRetries
  );
}

function mapRawFileToPhotoItem(
  raw: RawDriveFile,
  thumbLinks: Map<string, ThumbnailEntry>
): DrivePhotoItem | null {
  if (!raw.id || !raw.name || !isJpegMimeType(raw.mimeType)) {
    return null;
  }

  const sizeBytes = Number(raw.size) || 0;
  const { width, height, aspectRatio } = resolveOrientedDimensions(
    raw.imageMediaMetadata?.width,
    raw.imageMediaMetadata?.height,
    raw.imageMediaMetadata?.rotation
  );

  if (raw.thumbnailLink) {
    thumbLinks.set(raw.id, {
      url: raw.thumbnailLink,
      cachedAt: Date.now(),
    });
  }

  return {
    id: raw.id,
    name: raw.name,
    mimeType: "image/jpeg",
    sizeBytes,
    width,
    height,
    aspectRatio,
    createdTime: raw.createdTime || "",
    modifiedTime: raw.modifiedTime || "",
  };
}

async function fetchFullFolderIndex(
  config: DriveOAuthRuntimeConfig
): Promise<DriveIndexCache> {
  const state = getDriveState();
  const photos: DrivePhotoItem[] = [];
  const photoMap = new Map<string, DrivePhotoItem>();
  let pageToken: string | null = null;
  let pageCount = 0;

  do {
    pageCount++;
    const params = new URLSearchParams({
      q: `'${config.folderId}' in parents and trashed = false and (mimeType = 'image/jpeg' or mimeType = 'image/jpg')`,
      fields:
        "nextPageToken, files(id, name, mimeType, size, createdTime, modifiedTime, imageMediaMetadata(width, height, rotation), thumbnailLink)",
      pageSize: "1000",
      orderBy: "name asc",
      supportsAllDrives: "true",
      includeItemsFromAllDrives: "true",
    });

    if (pageToken) {
      params.set("pageToken", pageToken);
    }

    const res = await fetchDriveWithAuth(
      `${DRIVE_API_BASE}?${params.toString()}`,
      { method: "GET" },
      config
    );

    if (!res.ok) {
      let reason = "";
      try {
        const errBody = (await res.json()) as {
          error?: { message?: string; errors?: Array<{ reason?: string }> };
        };
        reason = errBody?.error?.errors?.[0]?.reason || errBody?.error?.message || "";
      } catch {
        reason = res.statusText;
      }

      const safeReason = sanitizeMessage(reason, collectRuntimeSecrets(config));
      if (res.status === 404) {
        throw new DriveApiError("Wedding photo folder was not found.", 404, "FOLDER_NOT_FOUND");
      }
      if (res.status === 401) {
        throw new DriveApiError(
          "Google Drive OAuth authorization failed. Please re-authorize via /api/google-drive/auth.",
          503,
          "DRIVE_OAUTH_UNAUTHORIZED"
        );
      }
      if (res.status === 403 || res.status === 429) {
        throw new DriveApiError(
          `Google Drive rate or permission limit reached (${safeReason || res.status}).`,
          res.status === 429 ? 429 : 503,
          reason || "DRIVE_QUOTA_OR_PERMISSION"
        );
      }
      throw new DriveApiError(
        `Google Drive listing failed (${res.status}): ${safeReason}`,
        502,
        "DRIVE_LIST_FAILED"
      );
    }

    const data = (await res.json()) as {
      nextPageToken?: string;
      files?: RawDriveFile[];
    };

    if (Array.isArray(data.files)) {
      for (const rawFile of data.files) {
        const mapped = mapRawFileToPhotoItem(rawFile, state.thumbLinks);
        if (mapped && !photoMap.has(mapped.id)) {
          photos.push(mapped);
          photoMap.set(mapped.id, mapped);
        }
      }
    }

    pageToken = data.nextPageToken || null;
  } while (pageToken && pageCount < MAX_PAGINATION_PAGES);

  return {
    folderId: config.folderId,
    photos,
    photoMap,
    fetchedAt: Date.now(),
  };
}

/**
 * Returns the complete cached folder index, deduplicating concurrent refreshes.
 */
export async function listAllDrivePhotos(options?: {
  forceRefresh?: boolean;
}): Promise<DrivePhotoItem[]> {
  const config = getDriveConfig();
  if (!config) {
    throw new DriveApiError(
      "Google Drive integration is not configured.",
      503,
      "DRIVE_NOT_CONFIGURED"
    );
  }

  const state = getDriveState();
  const now = Date.now();
  const cache = state.indexCache;

  const isFresh =
    !options?.forceRefresh &&
    cache !== null &&
    cache.folderId === config.folderId &&
    now - cache.fetchedAt < INDEX_CACHE_TTL_MS;

  if (isFresh && cache) {
    return cache.photos;
  }

  if (!state.inFlightIndex) {
    state.inFlightIndex = fetchFullFolderIndex(config)
      .then((newCache) => {
        state.indexCache = newCache;
        return newCache;
      })
      .finally(() => {
        state.inFlightIndex = null;
      });
  }

  const resolved = await state.inFlightIndex;
  return resolved.photos;
}

export async function getPaginatedDrivePhotos(
  page = 1,
  limit = 24
): Promise<PaginatedDrivePhotosResult> {
  const config = getDriveConfig();
  const safeLimit = Math.min(Math.max(1, Math.floor(limit)), 60);
  const requestedPage = Math.max(1, Math.floor(page));

  if (!config) {
    return {
      photos: [],
      totalCount: 0,
      page: 1,
      limit: safeLimit,
      totalPages: 1,
      hasMore: false,
      configured: false,
    };
  }

  const allPhotos = await listAllDrivePhotos();
  const totalCount = allPhotos.length;
  const totalPages = Math.max(1, Math.ceil(totalCount / safeLimit));
  const clampedPage = Math.min(requestedPage, totalPages);
  const start = (clampedPage - 1) * safeLimit;
  const photos = allPhotos.slice(start, start + safeLimit);

  return {
    photos,
    totalCount,
    page: clampedPage,
    limit: safeLimit,
    totalPages,
    hasMore: clampedPage < totalPages,
    configured: true,
  };
}

/**
 * Verifies a single file ID exists inside the configured wedding Drive folder
 * and returns its authoritative metadata (refreshes thumbnailLink if requested).
 */
export async function verifyAndGetDrivePhoto(
  fileId: string,
  options?: { requireFreshThumb?: boolean }
): Promise<DrivePhotoItem> {
  if (!isValidDriveFileId(fileId)) {
    throw new DriveApiError("Invalid photograph identifier.", 400, "INVALID_FILE_ID");
  }

  const config = getDriveConfig();
  if (!config) {
    throw new DriveApiError(
      "Google Drive integration is not configured.",
      503,
      "DRIVE_NOT_CONFIGURED"
    );
  }

  const state = getDriveState();

  // Check cached folder index first unless fresh thumbnail URL was explicitly requested
  if (!options?.requireFreshThumb) {
    if (!state.indexCache || state.indexCache.folderId !== config.folderId) {
      await listAllDrivePhotos();
    }
    const cachedItem = state.indexCache?.photoMap.get(fileId);
    if (cachedItem) {
      return cachedItem;
    }
  }

  // Fallback / fresh lookup directly from Drive API with strict folder parent check
  const params = new URLSearchParams({
    fields:
      "id, name, mimeType, size, trashed, parents, createdTime, modifiedTime, imageMediaMetadata(width, height, rotation), thumbnailLink",
    supportsAllDrives: "true",
  });

  const res = await fetchDriveWithAuth(
    `${DRIVE_API_BASE}/${encodeURIComponent(fileId)}?${params.toString()}`,
    { method: "GET" },
    config
  );

  if (res.status === 404) {
    throw new DriveApiError("Photograph not found.", 404, "FILE_NOT_FOUND");
  }

  if (res.status === 401) {
    throw new DriveApiError(
      "Google Drive OAuth authorization failed. Please re-authorize via /api/google-drive/auth.",
      503,
      "DRIVE_OAUTH_UNAUTHORIZED"
    );
  }

  if (!res.ok) {
    throw new DriveApiError(
      `Unable to verify photograph (${res.status}).`,
      res.status === 429 ? 429 : 502,
      "DRIVE_VERIFY_FAILED"
    );
  }

  const raw = (await res.json()) as RawDriveFile;
  const inConfiguredFolder =
    Array.isArray(raw.parents) && raw.parents.includes(config.folderId);

  if (raw.trashed || !inConfiguredFolder || !isJpegMimeType(raw.mimeType)) {
    throw new DriveApiError(
      "Photograph is not part of the authorized wedding gallery.",
      403,
      "UNAUTHORIZED_FILE"
    );
  }

  const item = mapRawFileToPhotoItem(raw, state.thumbLinks);
  if (!item) {
    throw new DriveApiError("Invalid photograph metadata.", 404, "INVALID_METADATA");
  }

  // Add to in-memory map if discovered dynamically (e.g., newly uploaded photo)
  if (state.indexCache && state.indexCache.folderId === config.folderId) {
    if (!state.indexCache.photoMap.has(item.id)) {
      state.indexCache.photoMap.set(item.id, item);
      state.indexCache.photos.push(item);
    }
  }

  return item;
}

function buildSizedThumbnailUrl(thumbnailLink: string, widthPx: number): string {
  if (/=s\d+$/.test(thumbnailLink)) {
    return thumbnailLink.replace(/=s\d+$/, `=w${widthPx}`);
  }
  if (/=w\d+(-h\d+)?$/.test(thumbnailLink)) {
    return thumbnailLink.replace(/=w\d+(-h\d+)?$/, `=w${widthPx}`);
  }
  return `${thumbnailLink}=w${widthPx}`;
}

async function fetchThumbnailBytes(
  sizedUrl: string,
  config: DriveOAuthRuntimeConfig
): Promise<Response> {
  const authedRes = await fetchDriveWithAuth(sizedUrl, { method: "GET" }, config, 1);
  if (authedRes.ok || authedRes.status !== 400) {
    return authedRes;
  }
  // Signed lh3 CDN URLs occasionally reject Authorization headers with HTTP 400
  await authedRes.body?.cancel().catch(() => {});
  return await fetchWithRetry(
    sizedUrl,
    { method: "GET" },
    collectRuntimeSecrets(config),
    0
  );
}

/**
 * Fetches an optimized thumbnail or preview image from Google Drive without modifying the original JPG.
 * Automatically refreshes short-lived thumbnailLink URLs when stale or expired.
 */
export async function fetchDriveThumbnail(
  fileId: string,
  variant: "grid" | "preview"
): Promise<{ buffer: ArrayBuffer; contentType: string }> {
  const photo = await verifyAndGetDrivePhoto(fileId);
  const config = getDriveConfig();
  if (!config) {
    throw new DriveApiError("Drive not configured.", 503, "DRIVE_NOT_CONFIGURED");
  }

  const state = getDriveState();
  const targetWidth = variant === "preview" ? 1600 : 600;
  const now = Date.now();

  let thumbEntry = state.thumbLinks.get(photo.id);
  if (!thumbEntry || now - thumbEntry.cachedAt >= THUMB_LINK_TTL_MS) {
    await verifyAndGetDrivePhoto(photo.id, { requireFreshThumb: true });
    thumbEntry = state.thumbLinks.get(photo.id);
  }

  if (thumbEntry) {
    const sizedUrl = buildSizedThumbnailUrl(thumbEntry.url, targetWidth);
    const thumbRes = await fetchThumbnailBytes(sizedUrl, config);

    if (thumbRes.ok) {
      return {
        buffer: await thumbRes.arrayBuffer(),
        contentType: thumbRes.headers.get("content-type") || "image/jpeg",
      };
    }

    // If short-lived Google lh3 thumbnail URL expired (403/404/410), refresh metadata once and retry
    if (thumbRes.status === 403 || thumbRes.status === 404 || thumbRes.status === 410) {
      await thumbRes.body?.cancel().catch(() => {});
      await verifyAndGetDrivePhoto(photo.id, { requireFreshThumb: true });
      const refreshedEntry = state.thumbLinks.get(photo.id);
      if (refreshedEntry) {
        const retryRes = await fetchThumbnailBytes(
          buildSizedThumbnailUrl(refreshedEntry.url, targetWidth),
          config
        );
        if (retryRes.ok) {
          return {
            buffer: await retryRes.arrayBuffer(),
            contentType: retryRes.headers.get("content-type") || "image/jpeg",
          };
        }
      }
    }
  }

  throw new DriveApiError(
    "Thumbnail preview is temporarily unavailable.",
    502,
    "THUMBNAIL_UNAVAILABLE"
  );
}

/**
 * Opens an unmodified binary stream for an original JPG file via Drive API v3 alt=media.
 */
export async function openDriveOriginalStream(
  fileId: string,
  options?: { signal?: AbortSignal }
): Promise<{
  photo: DrivePhotoItem;
  stream: ReadableStream<Uint8Array>;
  contentType: string;
}> {
  const photo = await verifyAndGetDrivePhoto(fileId);
  const config = getDriveConfig();
  if (!config) {
    throw new DriveApiError("Drive not configured.", 503, "DRIVE_NOT_CONFIGURED");
  }

  const params = new URLSearchParams({
    alt: "media",
    supportsAllDrives: "true",
  });

  const res = await fetchDriveWithAuth(
    `${DRIVE_API_BASE}/${encodeURIComponent(photo.id)}?${params.toString()}`,
    { method: "GET", signal: options?.signal },
    config
  );

  if (!res.ok || !res.body) {
    let reason = "";
    try {
      const text = await res.text();
      reason = sanitizeMessage(text, collectRuntimeSecrets(config));
    } catch {
      reason = res.statusText;
    }

    if (reason.includes("downloadQuotaExceeded")) {
      throw new DriveApiError(
        "Google Drive temporary download limit reached for this photo. Please try again shortly.",
        429,
        "DOWNLOAD_QUOTA_EXCEEDED"
      );
    }

    if (reason.includes("rateLimitExceeded") || reason.includes("userRateLimitExceeded")) {
      throw new DriveApiError(
        "Google Drive API rate limit reached briefly. Please try again in a moment.",
        429,
        "DRIVE_RATE_LIMIT_EXCEEDED"
      );
    }

    if (res.status === 401) {
      throw new DriveApiError(
        "Google Drive OAuth authorization failed. Please re-authorize via /api/google-drive/auth.",
        503,
        "DRIVE_OAUTH_UNAUTHORIZED"
      );
    }

    if (res.status === 404) {
      throw new DriveApiError("Original photograph not found.", 404, "FILE_NOT_FOUND");
    }

    throw new DriveApiError(
      `Failed to stream original photograph (HTTP ${res.status}).`,
      res.status === 429 ? 429 : res.status === 403 ? 403 : 502,
      "ORIGINAL_DOWNLOAD_FAILED"
    );
  }

  return {
    photo,
    stream: res.body,
    contentType: res.headers.get("content-type") || photo.mimeType || "image/jpeg",
  };
}

export function invalidateDriveIndexCache(): void {
  const state = getDriveState();
  state.indexCache = null;
}

export function resetDriveAuthStateForTests(): void {
  const state = getDriveState();
  state.indexCache = null;
  state.inFlightIndex = null;
  state.thumbLinks.clear();
  state.accessToken = null;
  state.accessTokenExpiresAt = 0;
  state.activeRefreshToken = null;
  state.envRefreshTokenSnapshot = null;
  state.inFlightTokenRefresh = null;
}
