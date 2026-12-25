import { createHash } from "node:crypto";
import { formatSafeErrorName, getRedisClient } from "@/lib/redis";
import { storage } from "@/lib/storage";
import type { ConceptGraph, DocumentChunk, ExplainResponse, MergePlan } from "@/types/graph";

const OCR_CACHE_KEY = "cache-ocr";
const EXTRACT_CACHE_KEY = "cache-extract";
const MERGE_CACHE_KEY = "cache-merge";
const EXPLAIN_CACHE_KEY = "cache-explain";

/** 30 days in seconds for every shared Redis cache entry. */
export const CACHE_TTL_SECONDS = 30 * 24 * 60 * 60; // 2_592_000

export const MERGE_CACHE_VERSION = 2;
export const EXPLAIN_CACHE_VERSION = 3;

export type CacheNamespace = "ocr" | "extract" | "merge" | "explain";

export interface CachedExtractionEntry {
  graph: ConceptGraph;
  chunks: DocumentChunk[];
}

type CacheMap<T> = Record<string, T>;

const LOCAL_FILE_KEY_BY_NAMESPACE: Record<CacheNamespace, string> = {
  ocr: OCR_CACHE_KEY,
  extract: EXTRACT_CACHE_KEY,
  merge: MERGE_CACHE_KEY,
  explain: EXPLAIN_CACHE_KEY,
};

let warnedMissingProdRedis = false;

/** Builds the single-entry Redis key pattern: `cache:<namespace>:<sha256>`. */
export function buildRedisCacheKey(namespace: CacheNamespace, cacheKey: string): string {
  return `cache:${namespace}:${cacheKey}`;
}

/**
 * Computes a server-side SHA-256 hex digest from raw bytes or UTF-8 text.
 * Never trust a client-supplied hash for cache keys.
 */
export function sha256Hex(input: string | Buffer | Uint8Array): string {
  return createHash("sha256").update(input).digest("hex");
}

/**
 * Deterministic JSON serialization with sorted object keys so cache hashes
 * are independent of property insertion order.
 */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`).join(",")}}`;
}

export function computeOcrCacheKey(mimeType: string, rawBytes: Buffer): string {
  const hash = createHash("sha256");
  hash.update(`${mimeType}\n`);
  hash.update(rawBytes);
  return hash.digest("hex");
}

export function computeExtractCacheKey(payload: unknown): string {
  return sha256Hex(canonicalJson(payload));
}

export function computeMergeCacheKey(payload: unknown): string {
  return sha256Hex(`merge:v${MERGE_CACHE_VERSION}\n${canonicalJson(payload)}`);
}

export interface ExplainCacheKeyPayload {
  provider: "groq" | "gemini";
  model: string;
  promptVersion: string;
  targetNode: unknown;
  knownNodes: unknown[];
  missingNodes: unknown[];
  downstreamNodes: unknown[];
  sourceChunks: unknown[];
  externalReference: unknown;
}

export function computeExplainCacheKey(payload: ExplainCacheKeyPayload): string {
  return sha256Hex(`explain:v${EXPLAIN_CACHE_VERSION}\n${canonicalJson(payload)}`);
}

function shouldSkipLocalCacheInProd(): boolean {
  if (process.env.NODE_ENV !== "production") {
    return false;
  }
  if (!warnedMissingProdRedis) {
    warnedMissingProdRedis = true;
    console.warn("[cache] Upstash Redis is not configured in production; skipping shared cache.");
  }
  return true;
}

async function readCacheEntry<T>(namespace: CacheNamespace, cacheKey: string): Promise<T | null> {
  const redis = getRedisClient();
  if (redis) {
    try {
      const value = await redis.get<T>(buildRedisCacheKey(namespace, cacheKey));
      return value ?? null;
    } catch (error) {
      console.warn(
        `[cache] Redis read failed namespace=${namespace} err=${formatSafeErrorName(error)}`
      );
      return null;
    }
  }

  if (shouldSkipLocalCacheInProd()) {
    return null;
  }

  try {
    const cache = await storage.readJson<CacheMap<T>>(LOCAL_FILE_KEY_BY_NAMESPACE[namespace], {});
    return cache[cacheKey] ?? null;
  } catch (error) {
    console.warn(
      `[cache] Local read failed namespace=${namespace} err=${formatSafeErrorName(error)}`
    );
    return null;
  }
}

async function writeCacheEntry<T>(
  namespace: CacheNamespace,
  cacheKey: string,
  value: T
): Promise<void> {
  const redis = getRedisClient();
  if (redis) {
    try {
      await redis.set(buildRedisCacheKey(namespace, cacheKey), value, { ex: CACHE_TTL_SECONDS });
    } catch (error) {
      console.warn(
        `[cache] Redis write failed namespace=${namespace} err=${formatSafeErrorName(error)}`
      );
    }
    return;
  }

  if (shouldSkipLocalCacheInProd()) {
    return;
  }

  try {
    const localKey = LOCAL_FILE_KEY_BY_NAMESPACE[namespace];
    const cache = await storage.readJson<CacheMap<T>>(localKey, {});
    cache[cacheKey] = value;
    await storage.writeJson(localKey, cache);
  } catch (error) {
    console.warn(
      `[cache] Local write failed namespace=${namespace} err=${formatSafeErrorName(error)}`
    );
  }
}

async function deleteCacheEntry(namespace: CacheNamespace, cacheKey: string): Promise<void> {
  const redis = getRedisClient();
  if (redis) {
    try {
      await redis.del(buildRedisCacheKey(namespace, cacheKey));
    } catch (error) {
      console.warn(
        `[cache] Redis delete failed namespace=${namespace} err=${formatSafeErrorName(error)}`
      );
    }
    return;
  }

  if (shouldSkipLocalCacheInProd()) {
    return;
  }

  try {
    const localKey = LOCAL_FILE_KEY_BY_NAMESPACE[namespace];
    const cache = await storage.readJson<CacheMap<unknown>>(localKey, {});
    if (cacheKey in cache) {
      delete cache[cacheKey];
      await storage.writeJson(localKey, cache);
    }
  } catch (error) {
    console.warn(
      `[cache] Local delete failed namespace=${namespace} err=${formatSafeErrorName(error)}`
    );
  }
}

export async function getCachedOcrPage(cacheKey: string): Promise<string | null> {
  return readCacheEntry<string>("ocr", cacheKey);
}

export async function saveCachedOcrPage(cacheKey: string, markdown: string): Promise<void> {
  await writeCacheEntry("ocr", cacheKey, markdown);
}

export async function getCachedExtraction(cacheKey: string): Promise<CachedExtractionEntry | null> {
  return readCacheEntry<CachedExtractionEntry>("extract", cacheKey);
}

export async function saveCachedExtraction(
  cacheKey: string,
  entry: CachedExtractionEntry
): Promise<void> {
  await writeCacheEntry("extract", cacheKey, entry);
}

export async function getCachedMergePlan(cacheKey: string): Promise<MergePlan | null> {
  return readCacheEntry<MergePlan>("merge", cacheKey);
}

export async function saveCachedMergePlan(cacheKey: string, plan: MergePlan): Promise<void> {
  await writeCacheEntry("merge", cacheKey, plan);
}

export async function getCachedExplanation(cacheKey: string): Promise<ExplainResponse | null> {
  return readCacheEntry<ExplainResponse>("explain", cacheKey);
}

export async function saveCachedExplanation(
  cacheKey: string,
  response: ExplainResponse
): Promise<void> {
  await writeCacheEntry("explain", cacheKey, response);
}

export async function deleteCachedExplanation(cacheKey: string): Promise<void> {
  await deleteCacheEntry("explain", cacheKey);
}

/** Test helper to reset one-time production Redis warning state. */
export function resetCacheWarningsForTests(): void {
  warnedMissingProdRedis = false;
}
