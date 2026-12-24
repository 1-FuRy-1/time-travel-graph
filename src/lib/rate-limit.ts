import { createHash } from "node:crypto";
import { NextRequest } from "next/server";
import { UPLOAD_LIMITS } from "@/config/limits";

export type RateLimitBucket = "verify-key" | "verify-groq-key" | "extract" | "merge" | "explain" | "chat" | "ocr";

const WINDOW_MS = 60_000;
const requestTimestamps = new Map<string, number[]>();

/**
 * Per-minute sliding-window limits sized for a 200-page PDF (including 100% scanned OCR):
 * - ocr: 100 calls (200p / 2 per batch) or 104 calls across eight 25p slices -> 150/min/user (+44% retry headroom)
 * - extract: 16–24 calls across 80p/25p runs (13p or 42k chars/chunk) -> 40/min/user (+67% retry headroom)
 * - merge: 3–15 calls across multi-chunk runs -> 25/min/user
 * - explain: interactive reading -> 60/min/user
 * - verify-key: sign-in, reload, retry -> 15/min/user
 *
 * Per-IP ceilings are 4x looser so shared NAT IPs don't collide while fake-key spraying
 * from one IP is still blocked with HTTP 429 + Retry-After.
 */
export const RATE_LIMIT_CONFIG: Record<RateLimitBucket, { perUser: number; perIp: number }> = {
  "verify-key": { perUser: 15, perIp: 60 },
  "verify-groq-key": { perUser: 15, perIp: 60 },
  extract: { perUser: 40, perIp: 160 },
  merge: { perUser: 25, perIp: 100 },
  explain: { perUser: 60, perIp: 240 },
  chat: { perUser: 60, perIp: 240 },
  ocr: { perUser: 150, perIp: 600 },
};

function hashApiKey(apiKey: string): string {
  return createHash("sha256").update(apiKey).digest("hex");
}

function getClientIp(req: NextRequest): string {
  const forwarded = req.headers.get("x-forwarded-for");
  if (forwarded) {
    const first = forwarded.split(",")[0]?.trim();
    if (first) return first;
  }
  return req.headers.get("x-real-ip")?.trim() || "local";
}

function computeRetryAfterSec(recent: number[], now: number): number {
  const oldest = recent[0] ?? now;
  return Math.max(1, Math.ceil((oldest + WINDOW_MS - now) / 1000));
}

function pruneExpired(cutoff: number): void {
  if (requestTimestamps.size <= 500) return;
  for (const [entryKey, list] of requestTimestamps.entries()) {
    const pruned = list.filter((ts) => ts > cutoff);
    if (pruned.length === 0) requestTimestamps.delete(entryKey);
    else requestTimestamps.set(entryKey, pruned);
  }
}

/**
 * In-memory sliding-window anti-abuse rate limiter.
 * - On routes with `x-user-api-key`, limits per user by SHA-256 hash of the key (held in memory only, never logged).
 * - Also enforces a looser per-IP limit so rotating fake keys from one IP cannot bypass limiting.
 */
export function checkBurstRateLimit(
  req: NextRequest,
  bucket: RateLimitBucket,
  explicitApiKey?: string | null
): { allowed: boolean; retryAfterSec: number; remaining: number } {
  const now = Date.now();
  const cutoff = now - WINDOW_MS;
  const { perUser, perIp } = RATE_LIMIT_CONFIG[bucket];

  const ipKey = `ip:${bucket}:${getClientIp(req)}`;
  const ipRecent = (requestTimestamps.get(ipKey) ?? []).filter((ts) => ts > cutoff);

  const userApiKey = explicitApiKey?.trim() || getRequiredUserApiKey(req);
  const userKey = userApiKey ? `user:${bucket}:${hashApiKey(userApiKey)}` : null;
  const userRecent = userKey
    ? (requestTimestamps.get(userKey) ?? []).filter((ts) => ts > cutoff)
    : null;

  if (userKey && userRecent && userRecent.length >= perUser) {
    requestTimestamps.set(userKey, userRecent);
    requestTimestamps.set(ipKey, ipRecent);
    return {
      allowed: false,
      retryAfterSec: computeRetryAfterSec(userRecent, now),
      remaining: 0,
    };
  }

  if (ipRecent.length >= perIp) {
    requestTimestamps.set(ipKey, ipRecent);
    if (userKey && userRecent) requestTimestamps.set(userKey, userRecent);
    return {
      allowed: false,
      retryAfterSec: computeRetryAfterSec(ipRecent, now),
      remaining: 0,
    };
  }

  ipRecent.push(now);
  requestTimestamps.set(ipKey, ipRecent);
  if (userKey && userRecent) {
    userRecent.push(now);
    requestTimestamps.set(userKey, userRecent);
  }

  pruneExpired(cutoff);

  const ipRemaining = Math.max(0, perIp - ipRecent.length);
  const remaining =
    userRecent !== null ? Math.min(Math.max(0, perUser - userRecent.length), ipRemaining) : ipRemaining;

  return {
    allowed: true,
    retryAfterSec: 0,
    remaining,
  };
}

/**
 * Reads the required user Gemini API key from `x-user-api-key`.
 * Returns trimmed string or null if missing/empty. Never logs the key.
 */
export function getRequiredUserApiKey(req: NextRequest): string | null {
  const raw = req.headers.get("x-user-api-key")?.trim();
  return raw ? raw : null;
}

/**
 * Reads the required user Groq API key from `x-user-groq-key`.
 * Returns trimmed string or null if missing/empty. Never logs the key.
 */
export function getRequiredUserGroqApiKey(req: NextRequest): string | null {
  const raw = req.headers.get("x-user-groq-key")?.trim();
  return raw ? raw : null;
}

/**
 * Checks whether the request body exceeds UPLOAD_LIMITS.MAX_REQUEST_BODY_MB.
 */
export function isRequestBodyTooLarge(rawBodyLengthBytes: number): boolean {
  const maxBytes = UPLOAD_LIMITS.MAX_REQUEST_BODY_MB * 1024 * 1024;
  return rawBodyLengthBytes > maxBytes;
}
