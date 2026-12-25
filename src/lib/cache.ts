import { createHash } from "node:crypto";
import { storage } from "@/lib/storage";
import type { ConceptGraph, DocumentChunk, ExplainResponse, MergePlan } from "@/types/graph";

const OCR_CACHE_KEY = "cache-ocr";
const EXTRACT_CACHE_KEY = "cache-extract";
const MERGE_CACHE_KEY = "cache-merge";
const EXPLAIN_CACHE_KEY = "cache-explain";

export const MERGE_CACHE_VERSION = 2;
export const EXPLAIN_CACHE_VERSION = 3;

export interface CachedExtractionEntry {
  graph: ConceptGraph;
  chunks: DocumentChunk[];
}

type OcrCacheMap = Record<string, string>;
type ExtractCacheMap = Record<string, CachedExtractionEntry>;
type MergeCacheMap = Record<string, MergePlan>;
type ExplainCacheMap = Record<string, ExplainResponse>;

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

export async function getCachedOcrPage(cacheKey: string): Promise<string | null> {
  const cache = await storage.readJson<OcrCacheMap>(OCR_CACHE_KEY, {});
  return cache[cacheKey] ?? null;
}

export async function saveCachedOcrPage(cacheKey: string, markdown: string): Promise<void> {
  const cache = await storage.readJson<OcrCacheMap>(OCR_CACHE_KEY, {});
  cache[cacheKey] = markdown;
  await storage.writeJson(OCR_CACHE_KEY, cache);
}

export async function getCachedExtraction(cacheKey: string): Promise<CachedExtractionEntry | null> {
  const cache = await storage.readJson<ExtractCacheMap>(EXTRACT_CACHE_KEY, {});
  return cache[cacheKey] ?? null;
}

export async function saveCachedExtraction(
  cacheKey: string,
  entry: CachedExtractionEntry
): Promise<void> {
  const cache = await storage.readJson<ExtractCacheMap>(EXTRACT_CACHE_KEY, {});
  cache[cacheKey] = entry;
  await storage.writeJson(EXTRACT_CACHE_KEY, cache);
}

export async function getCachedMergePlan(cacheKey: string): Promise<MergePlan | null> {
  const cache = await storage.readJson<MergeCacheMap>(MERGE_CACHE_KEY, {});
  return cache[cacheKey] ?? null;
}

export async function saveCachedMergePlan(cacheKey: string, plan: MergePlan): Promise<void> {
  const cache = await storage.readJson<MergeCacheMap>(MERGE_CACHE_KEY, {});
  cache[cacheKey] = plan;
  await storage.writeJson(MERGE_CACHE_KEY, cache);
}

export async function getCachedExplanation(cacheKey: string): Promise<ExplainResponse | null> {
  const cache = await storage.readJson<ExplainCacheMap>(EXPLAIN_CACHE_KEY, {});
  return cache[cacheKey] ?? null;
}

export async function saveCachedExplanation(
  cacheKey: string,
  response: ExplainResponse
): Promise<void> {
  const cache = await storage.readJson<ExplainCacheMap>(EXPLAIN_CACHE_KEY, {});
  cache[cacheKey] = response;
  await storage.writeJson(EXPLAIN_CACHE_KEY, cache);
}

export async function deleteCachedExplanation(cacheKey: string): Promise<void> {
  const cache = await storage.readJson<ExplainCacheMap>(EXPLAIN_CACHE_KEY, {});
  if (cacheKey in cache) {
    delete cache[cacheKey];
    await storage.writeJson(EXPLAIN_CACHE_KEY, cache);
  }
}
