import { NextRequest, NextResponse } from "next/server";
import { DriveApiError } from "@/lib/google-drive";

interface BurstEntry {
  timestamps: number[];
}

const burstStore = new Map<string, BurstEntry>();
const MAX_BURST_STORE_KEYS = 2000;

export function extractClientIp(request: NextRequest): string {
  const realIp = request.headers.get("x-real-ip")?.trim();
  if (realIp) return realIp;

  const vercelIp = request.headers.get("x-vercel-ip")?.trim();
  if (vercelIp) return vercelIp;

  const cfIp = request.headers.get("cf-connecting-ip")?.trim();
  if (cfIp) return cfIp;

  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded) {
    const parts = forwarded
      .split(",")
      .map((p) => p.trim())
      .filter(Boolean);
    if (parts.length > 0) return parts[parts.length - 1];
  }

  return "127.0.0.1";
}

/**
 * Lightweight in-memory sliding-window burst limiter for high-volume CDN-cached
 * thumbnail and gallery pagination endpoints (avoids exhausting the 100-req/min
 * database RPC bucket on normal masonry grid rendering).
 */
export function checkDriveBurstLimit(
  request: NextRequest,
  namespace: string,
  limit: number,
  windowMs = 60_000
): { allowed: boolean; retryAfter: number } {
  const ip = extractClientIp(request);
  const key = `${namespace}:${ip}`;
  const now = Date.now();

  if (burstStore.size > MAX_BURST_STORE_KEYS) {
    // Evict stale entries opportunistically
    for (const [k, entry] of burstStore.entries()) {
      const valid = entry.timestamps.filter((t) => now - t < windowMs);
      if (valid.length === 0) {
        burstStore.delete(k);
      } else {
        entry.timestamps = valid;
      }
    }
  }

  const existing = burstStore.get(key)?.timestamps ?? [];
  const valid = existing.filter((t) => now - t < windowMs);

  if (valid.length >= limit) {
    const earliest = valid[0] ?? now;
    const retryAfter = Math.max(1, Math.ceil((earliest + windowMs - now) / 1000));
    burstStore.set(key, { timestamps: valid });
    return { allowed: false, retryAfter };
  }

  valid.push(now);
  burstStore.set(key, { timestamps: valid });
  return { allowed: true, retryAfter: 0 };
}

export function buildAttachmentDisposition(rawFileName: string): string {
  const cleanName = rawFileName.replace(/[\r\n"/\\]+/g, "_").trim() || "wedding-photo.jpg";
  const asciiFallback = cleanName.replace(/[^\x20-\x7e]/g, "_");
  const encoded = encodeURIComponent(cleanName);
  return `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encoded}`;
}

export function driveErrorResponse(err: unknown, fallbackMessage: string): NextResponse {
  if (err instanceof DriveApiError) {
    return NextResponse.json(
      { error: err.message, code: err.code },
      { status: err.status }
    );
  }
  const message =
    err instanceof Error && err.message ? err.message : fallbackMessage;
  return NextResponse.json({ error: message }, { status: 500 });
}
