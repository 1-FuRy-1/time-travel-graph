import { createHash } from "node:crypto";
import { DEMO_DOCUMENTS } from "@/lib/demo-seed";
import { storage } from "@/lib/storage";
import type { ExplainResponse, StoredDocument } from "@/types/graph";

const STORE_KEY = "store";
const OCR_CACHE_KEY = "ocr-cache";

type StoreData = Record<string, StoredDocument>;
type OcrCacheData = Record<string, string>;

export function hashContent(rawText: string): string {
  return createHash("sha256").update(rawText).digest("hex");
}

async function readStore(): Promise<StoreData> {
  const data = await storage.readJson<StoreData>(STORE_KEY, {});
  if (Object.keys(data).length === 0) {
    const seeded: StoreData = {};
    for (const demo of DEMO_DOCUMENTS) {
      seeded[demo.id] = demo;
    }
    await storage.writeJson(STORE_KEY, seeded);
    return seeded;
  }
  return data;
}

export async function saveDocument(doc: StoredDocument): Promise<StoredDocument> {
  const store = await readStore();
  store[doc.id] = doc;
  await storage.writeJson(STORE_KEY, store);
  return doc;
}

export async function getDocument(id: string): Promise<StoredDocument | null> {
  const store = await readStore();
  return store[id] ?? null;
}

export async function findDocumentByHash(contentHash: string): Promise<StoredDocument | null> {
  const store = await readStore();
  for (const doc of Object.values(store)) {
    if (doc.contentHash === contentHash) {
      return doc;
    }
  }
  return null;
}

export async function listDocuments(): Promise<StoredDocument[]> {
  const store = await readStore();
  return Object.values(store).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export async function saveCachedExplanation(
  id: string,
  cacheKey: string,
  response: ExplainResponse
): Promise<StoredDocument | null> {
  const store = await readStore();
  const doc = store[id];
  if (!doc) return null;

  doc.explanationCache[cacheKey] = response;
  store[id] = doc;
  await storage.writeJson(STORE_KEY, store);
  return doc;
}

export async function getCachedOcrPage(cacheKey: string): Promise<string | null> {
  const cache = await storage.readJson<OcrCacheData>(OCR_CACHE_KEY, {});
  return cache[cacheKey] ?? null;
}

export async function saveCachedOcrPage(cacheKey: string, markdown: string): Promise<void> {
  const cache = await storage.readJson<OcrCacheData>(OCR_CACHE_KEY, {});
  cache[cacheKey] = markdown;
  await storage.writeJson(OCR_CACHE_KEY, cache);
}
