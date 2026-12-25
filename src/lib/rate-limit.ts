import { createHash } from "node:crypto";
import { NextRequest } from "next/server";
import { UPLOAD_LIMITS } from "@/config/limits";
import { formatSafeErrorName, getRedisClient } from "@/lib/redis";

export type RateLimitBucket = "verify-key" | "verify-groq-key" | "extract" | "merge" | "explain" | "chat" | "ocr";

const WINDOW_MS = 60_000;
/** TTL for Redis fixed-window buckets (60s window + 5s clock-skew buffer). */
export const RATE_LIMIT_REDIS_TTL_SECONDS = 65;

const requestTimestamps = new Map<string, number[]>();
let warnedMissingProdRedis = false;

/**
 * Per-minute limits sized for a 200-page PDF (including 100% scanned OCR):
 * - ocr: 100 calls (200p / 2 per batch) or 104 calls across eight 25p slices -> 150/min/user (+44% retry headroom)
 * - extract: 16–24 calls across 80p/25p runs (13p or 42k chars/chunk) -> 40/min/user (+67% retry headroom)
 * - merge: 3–15 calls across multi-chunk runs -> 25/min/user
 * - explain / chat: interactive reading -> 60/min/user
 * - verify-key / verify-groq-key: sign-in, reload, retry -> 15/min/user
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

/**
 * Atomic single-command Redis fixed-window limiter checking both IP and user buckets.
 * Returns `{ allowed (1|0), retryAfterMs, remaining }`.
 */
const REDIS_RATE_LIMIT_LUA = `
local ttlSec = tonumber(ARGV[1])
local userLimit = tonumber(ARGV[2])
local ipLimit = tonumber(ARGV[3])
local hasUser = ARGV[4] == "1"

local ipCount = tonumber(redis.call("GET", KEYS[1]) or "0")
if hasUser then
  local userCount = tonumber(redis.call("GET", KEYS[2]) or "0")
  if userCount >= userLimit then
    local pttl = redis.call("PTTL", KEYS[2])
    return {0, pttl > 0 and pttl or (ttlSec * 1000), 0}
  end
end
if ipCount >= ipLimit then
  local pttl = redis.call("PTTL", KEYS[1])
  return {0, pttl > 0 and pttl or (ttlSec * 1000), 0}
end

local newIp = redis.call("INCR", KEYS[1])
if newIp == 1 or redis.call("TTL", KEYS[1]) == -1 then
  redis.call("EXPIRE", KEYS[1], ttlSec)
end
local ipRem = math.max(0, ipLimit - newIp)

if hasUser then
  local newUser = redis.call("INCR", KEYS[2])
  if newUser == 1 or redis.call("TTL", KEYS[2]) == -1 then
    redis.call("EXPIRE", KEYS[2], ttlSec)
  end
  local userRem = math.max(0, userLimit - newUser)
  return {1, 0, math.min(userRem, ipRem)}
end

return {1, 0, ipRem}
`;

function sha256Hex(value: string): string {
  return createHash("sha256").update(value).digest("hex");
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

export interface RateLimitResult {
  allowed: boolean;
  retryAfterSec: number;
  remaining: number;
}

function checkInMemoryRateLimit(
  req: NextRequest,
  bucket: RateLimitBucket,
  userApiKey: string | null
): RateLimitResult {
  const now = Date.now();
  const cutoff = now - WINDOW_MS;
  const { perUser, perIp } = RATE_LIMIT_CONFIG[bucket];

  const ipKey = `ip:${bucket}:${sha256Hex(getClientIp(req))}`;
  const ipRecent = (requestTimestamps.get(ipKey) ?? []).filter((ts) => ts > cutoff);

  const userKey = userApiKey ? `user:${bucket}:${sha256Hex(userApiKey)}` : null;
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
 * Distributed anti-abuse rate limiter backed by Upstash Redis when configured,
 * with automatic TTL expiry on every bucket key:
 * - `rl:<bucket>:ip:<sha256(ip)>:<windowBucket>` (TTL 65s)
 * - `rl:<bucket>:user:<sha256(apiKey)>:<windowBucket>` (TTL 65s)
 *
 * Falls back cleanly to the in-memory sliding-window limiter when Redis is not configured
 * or if a Redis error occurs (fail-open, never crashes an API request).
 * Never logs raw API keys, hashes, or client IPs.
 */
export async function checkBurstRateLimit(
  req: NextRequest,
  bucket: RateLimitBucket,
  explicitApiKey?: string | null
): Promise<RateLimitResult> {
  const userApiKey = explicitApiKey?.trim() || getRequiredUserApiKey(req);
  const redis = getRedisClient();

  if (!redis) {
    if (process.env.NODE_ENV === "production" && !warnedMissingProdRedis) {
      warnedMissingProdRedis = true;
      console.warn(
        "[rate-limit] Upstash Redis is not configured in production; using in-memory limiter."
      );
    }
    return checkInMemoryRateLimit(req, bucket, userApiKey);
  }

  const { perUser, perIp } = RATE_LIMIT_CONFIG[bucket];
  const windowBucket = Math.floor(Date.now() / WINDOW_MS);
  const ipHash = sha256Hex(getClientIp(req));
  const ipRedisKey = `rl:${bucket}:ip:${ipHash}:${windowBucket}`;
  const keys = userApiKey
    ? [ipRedisKey, `rl:${bucket}:user:${sha256Hex(userApiKey)}:${windowBucket}`]
    : [ipRedisKey];

  try {
    const rawResult = await redis.eval<[number, number, number, string], [number, number, number]>(
      REDIS_RATE_LIMIT_LUA,
      keys,
      [RATE_LIMIT_REDIS_TTL_SECONDS, perUser, perIp, userApiKey ? "1" : "0"]
    );

    if (!Array.isArray(rawResult) || rawResult.length < 3) {
      throw new Error("InvalidRateLimitResult");
    }

    const [allowedFlag, retryAfterMs, remaining] = rawResult;
    const allowed = Number(allowedFlag) === 1;
    const retryAfterSec = allowed
      ? 0
      : Math.max(1, Math.min(RATE_LIMIT_REDIS_TTL_SECONDS, Math.ceil(Number(retryAfterMs) / 1000)));

    return {
      allowed,
      retryAfterSec,
      remaining: Math.max(0, Number(remaining) || 0),
    };
  } catch (error) {
    console.warn(
      `[rate-limit] Redis check failed bucket=${bucket} err=${formatSafeErrorName(error)}; falling back to in-memory.`
    );
    return checkInMemoryRateLimit(req, bucket, userApiKey);
  }
}

/** Test helper to clear in-memory limiter state and warning flags. */
export function resetRateLimiterForTests(): void {
  requestTimestamps.clear();
  warnedMissingProdRedis = false;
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
