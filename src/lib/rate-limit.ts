import { NextRequest } from "next/server";
import { UPLOAD_LIMITS } from "@/config/limits";

export type RateLimitBucket = "verify-key" | "extract" | "merge" | "explain" | "ocr";

const WINDOW_MS = 60_000;
const requestTimestamps = new Map<string, number[]>();

function getBucketLimit(bucket: RateLimitBucket): number {
  switch (bucket) {
    case "verify-key":
      return UPLOAD_LIMITS.RATE_LIMIT_PER_MIN_VERIFY_KEY;
    case "extract":
      return UPLOAD_LIMITS.RATE_LIMIT_PER_MIN_EXTRACT;
    case "merge":
      return UPLOAD_LIMITS.RATE_LIMIT_PER_MIN_MERGE;
    case "explain":
      return UPLOAD_LIMITS.RATE_LIMIT_PER_MIN_EXPLAIN;
    case "ocr":
      return UPLOAD_LIMITS.RATE_LIMIT_PER_MIN_OCR;
  }
}

function getClientIp(req: NextRequest): string {
  const forwarded = req.headers.get("x-forwarded-for");
  if (forwarded) {
    const first = forwarded.split(",")[0]?.trim();
    if (first) return first;
  }
  return req.headers.get("x-real-ip")?.trim() || "local";
}

/**
 * Lightweight in-memory sliding-window anti-abuse burst limiter.
 * Keyed strictly by client IP + route bucket (never by user API keys or tokens).
 */
export function checkBurstRateLimit(
  req: NextRequest,
  bucket: RateLimitBucket
): { allowed: boolean; retryAfterSec: number; remaining: number } {
  const now = Date.now();
  const limit = getBucketLimit(bucket);
  const key = `${bucket}:${getClientIp(req)}`;

  const cutoff = now - WINDOW_MS;
  const recent = (requestTimestamps.get(key) ?? []).filter((ts) => ts > cutoff);

  if (recent.length >= limit) {
    const oldest = recent[0] ?? now;
    const retryAfterSec = Math.max(1, Math.ceil((oldest + WINDOW_MS - now) / 1000));
    requestTimestamps.set(key, recent);
    return { allowed: false, retryAfterSec, remaining: 0 };
  }

  recent.push(now);
  requestTimestamps.set(key, recent);

  // Opportunistic cleanup to keep map bounded on long-lived processes
  if (requestTimestamps.size > 500) {
    for (const [entryKey, list] of requestTimestamps.entries()) {
      const pruned = list.filter((ts) => ts > cutoff);
      if (pruned.length === 0) requestTimestamps.delete(entryKey);
      else requestTimestamps.set(entryKey, pruned);
    }
  }

  return {
    allowed: true,
    retryAfterSec: 0,
    remaining: Math.max(0, limit - recent.length),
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
 * Checks whether the request body exceeds UPLOAD_LIMITS.MAX_REQUEST_BODY_MB.
 */
export function isRequestBodyTooLarge(rawBodyLengthBytes: number): boolean {
  const maxBytes = UPLOAD_LIMITS.MAX_REQUEST_BODY_MB * 1024 * 1024;
  return rawBodyLengthBytes > maxBytes;
}
