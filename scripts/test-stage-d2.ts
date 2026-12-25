import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { NextRequest } from "next/server";
import {
  GEMINI_MAX_RETRIES_PER_MODEL,
  GEMINI_MODEL_CHAIN,
} from "../src/config/gemini";
import {
  buildRedisCacheKey,
  CACHE_TTL_SECONDS,
  deleteCachedExplanation,
  getCachedExplanation,
  getCachedExtraction,
  getCachedMergePlan,
  getCachedOcrPage,
  resetCacheWarningsForTests,
  saveCachedExplanation,
  saveCachedExtraction,
  saveCachedMergePlan,
  saveCachedOcrPage,
} from "../src/lib/cache";
import {
  extractConceptGraph,
  GeminiApiError,
  resetGeminiPacerForTests,
  setGeminiPacerForTests,
  verifyGeminiApiKey,
} from "../src/lib/llm";
import {
  checkBurstRateLimit,
  RATE_LIMIT_REDIS_TTL_SECONDS,
  resetRateLimiterForTests,
} from "../src/lib/rate-limit";
import {
  setRedisClientForTests,
  type UpstashRedisClient,
} from "../src/lib/redis";
import { storage } from "../src/lib/storage";
import type { ExplainResponse, MergePlan } from "../src/types/graph";

const ROOT = process.cwd();
const FAKE_KEY = "AIza_test_stage_d2_fake_key_0000001";
const SECRET_DOC_TEXT = "SUPER_SECRET_PDF_CONTENT_SHOULD_NEVER_BE_LOGGED";

interface StoredRedisEntry {
  value: unknown;
  ex?: number;
}

function makeMockRedis() {
  const store = new Map<string, StoredRedisEntry>();
  const evalCalls: Array<{ script: string; keys: string[]; args: unknown[] }> = [];

  const client: UpstashRedisClient = {
    async get<TData = unknown>(key: string): Promise<TData | null> {
      return (store.has(key) ? structuredClone(store.get(key)!.value) : null) as TData | null;
    },
    async set<TData = unknown>(key: string, value: TData, opts?: { ex?: number }): Promise<unknown> {
      store.set(key, { value: structuredClone(value), ex: opts?.ex });
      return "OK";
    },
    async del(...keys: string[]): Promise<number> {
      let deleted = 0;
      for (const k of keys) {
        if (store.delete(k)) deleted += 1;
      }
      return deleted;
    },
    async eval<TArgs extends unknown[], TData = unknown>(
      script: string,
      keys: string[],
      args: TArgs
    ): Promise<TData> {
      evalCalls.push({ script, keys: [...keys], args: [...args] });
      const ttlSec = Number(args[0]);
      const userLimit = Number(args[1]);
      const ipLimit = Number(args[2]);
      const hasUser = args[3] === "1";

      const ipKey = keys[0];
      const userKey = keys[1];
      const ipCount = Number(store.get(ipKey)?.value ?? 0);
      if (hasUser) {
        const userCount = Number(store.get(userKey)?.value ?? 0);
        if (userCount >= userLimit) {
          return [0, 42_000, 0] as TData;
        }
      }
      if (ipCount >= ipLimit) {
        return [0, 31_000, 0] as TData;
      }
      const newIp = ipCount + 1;
      store.set(ipKey, { value: newIp, ex: ttlSec });
      const ipRem = Math.max(0, ipLimit - newIp);

      if (hasUser) {
        const newUser = Number(store.get(userKey)?.value ?? 0) + 1;
        store.set(userKey, { value: newUser, ex: ttlSec });
        const userRem = Math.max(0, userLimit - newUser);
        return [1, 0, Math.min(userRem, ipRem)] as TData;
      }
      return [1, 0, ipRem] as TData;
    },
  };

  return { client, store, evalCalls };
}

function makeReq(ip = "203.0.113.42", apiKey?: string): NextRequest {
  const headers: Record<string, string> = { "x-forwarded-for": ip };
  if (apiKey) headers["x-user-api-key"] = apiKey;
  return new NextRequest("http://localhost:3001/api/test", { method: "POST", headers });
}

async function testRedisOneKeyPerEntryAndTtl(): Promise<void> {
  assert.equal(CACHE_TTL_SECONDS, 2_592_000, "Cache TTL must be exactly 30 days (2592000s)");
  const { client, store } = makeMockRedis();
  setRedisClientForTests(client);

  const hash = "a".repeat(64);
  const sampleExplain: ExplainResponse = {
    targetNodeId: "n1",
    targetLabel: "Sets",
    origin: "in_document",
    explanation: "Test explanation",
    analogy: "Test analogy",
    knownPrereqsUsed: [],
    missingPrereqsFlagged: [],
    sourceChunks: [],
    externalReference: null,
    provider: "groq",
    model: "openai/gpt-oss-120b",
    promptVersion: "explain-v5",
    cached: false,
  };
  const sampleMerge: MergePlan = { merges: [], crossEdges: [] };

  await saveCachedOcrPage(hash, "OCR page markdown");
  await saveCachedExtraction(hash, { graph: { nodes: [], edges: [] }, chunks: [] });
  await saveCachedMergePlan(hash, sampleMerge);
  await saveCachedExplanation(hash, sampleExplain);

  assert.equal(store.size, 4, "Each namespace entry must be stored under its own Redis key");
  for (const ns of ["ocr", "extract", "merge", "explain"] as const) {
    const key = buildRedisCacheKey(ns, hash);
    assert.equal(key, `cache:${ns}:${hash}`);
    assert.ok(store.has(key), `Missing Redis key ${key}`);
    assert.equal(store.get(key)?.ex, 2_592_000, `TTL for ${key} must be 30 days`);
  }

  assert.equal(await getCachedOcrPage(hash), "OCR page markdown");
  assert.deepEqual(await getCachedExtraction(hash), { graph: { nodes: [], edges: [] }, chunks: [] });
  assert.deepEqual(await getCachedMergePlan(hash), sampleMerge);
  assert.equal((await getCachedExplanation(hash))?.explanation, "Test explanation");

  await deleteCachedExplanation(hash);
  assert.equal(await getCachedExplanation(hash), null);
  assert.equal(store.size, 3, "Deleting explain key must not affect other entries");
  console.log("PASS: Redis one-key-per-entry caching + 30-day TTL");
}

async function testLocalFallbackAndProdMissingRedisFailOpen(): Promise<void> {
  const originalRead = storage.readJson;
  const originalWrite = storage.writeJson;
  const originalNodeEnv = process.env.NODE_ENV;
  const originalWarn = console.warn;
  const warnings: string[] = [];
  const localMap = new Map<string, unknown>();

  storage.readJson = async <T>(key: string, fallback: T): Promise<T> =>
    (localMap.has(key) ? structuredClone(localMap.get(key)) : fallback) as T;
  storage.writeJson = async (key: string, data: unknown): Promise<void> => {
    localMap.set(key, structuredClone(data));
  };
  console.warn = (...args: unknown[]) => {
    warnings.push(args.map((a) => String(a)).join(" "));
  };

  try {
    // 1. Development fallback to local storage when Redis is unset
    (process.env as Record<string, string | undefined>).NODE_ENV = "test";
    setRedisClientForTests(null);
    resetCacheWarningsForTests();
    await saveCachedOcrPage("k1", "local ocr text");
    assert.equal(await getCachedOcrPage("k1"), "local ocr text");
    assert.equal(localMap.has("cache-ocr"), true);

    // 2. Production with missing Redis must NOT throw and must NOT touch local storage
    localMap.clear();
    (process.env as Record<string, string | undefined>).NODE_ENV = "production";
    resetCacheWarningsForTests();
    await saveCachedOcrPage("k2", SECRET_DOC_TEXT);
    assert.equal(await getCachedOcrPage("k2"), null);
    assert.equal(localMap.size, 0, "Production without Redis must skip local disk cache");
    assert.ok(warnings.some((w) => w.includes("Upstash Redis is not configured")));
    assert.ok(warnings.every((w) => !w.includes(SECRET_DOC_TEXT)));

    // 3. Redis runtime error fail-open on read, write, and delete
    warnings.length = 0;
    const failingRedis: UpstashRedisClient = {
      async get() {
        throw new Error(`Boom with ${SECRET_DOC_TEXT} and ${FAKE_KEY}`);
      },
      async set() {
        throw new Error(`Write boom with ${SECRET_DOC_TEXT}`);
      },
      async del() {
        throw new Error("Delete boom");
      },
      async eval() {
        throw new Error("Eval boom");
      },
    };
    setRedisClientForTests(failingRedis);
    assert.equal(await getCachedOcrPage("k3"), null);
    await saveCachedOcrPage("k3", SECRET_DOC_TEXT);
    await deleteCachedExplanation("k3");
    assert.equal(warnings.length, 3);
    assert.ok(
      warnings.every((w) => !w.includes(SECRET_DOC_TEXT) && !w.includes(FAKE_KEY)),
      "Cache warnings must never log secrets or document text"
    );
    console.log("PASS: Dev local fallback & fail-open behavior on missing/failing Redis");
  } finally {
    storage.readJson = originalRead;
    storage.writeJson = originalWrite;
    (process.env as Record<string, string | undefined>).NODE_ENV = originalNodeEnv;
    console.warn = originalWarn;
    setRedisClientForTests(undefined);
  }
}

async function testRedisRateLimitAndFallback(): Promise<void> {
  const originalWarn = console.warn;
  const originalNodeEnv = process.env.NODE_ENV;
  const warnings: string[] = [];
  console.warn = (...args: unknown[]) => {
    warnings.push(args.map((a) => String(a)).join(" "));
  };

  try {
    resetRateLimiterForTests();
    const { client, evalCalls } = makeMockRedis();
    setRedisClientForTests(client);

    // Per-user limit on verify-key is 15/min
    for (let i = 0; i < 15; i++) {
      const res = await checkBurstRateLimit(makeReq("203.0.113.10", FAKE_KEY), "verify-key");
      assert.equal(res.allowed, true);
    }
    const blocked = await checkBurstRateLimit(makeReq("203.0.113.10", FAKE_KEY), "verify-key");
    assert.equal(blocked.allowed, false);
    assert.ok(blocked.retryAfterSec >= 1 && blocked.retryAfterSec <= RATE_LIMIT_REDIS_TTL_SECONDS);

    // Keys must never contain raw IP or raw API key
    const firstCall = evalCalls[0];
    assert.equal(firstCall.args[0], RATE_LIMIT_REDIS_TTL_SECONDS);
    assert.ok(firstCall.keys[0].startsWith("rl:verify-key:ip:"));
    assert.ok(firstCall.keys[1].startsWith("rl:verify-key:user:"));
    assert.ok(!firstCall.keys.join("|").includes("203.0.113.10"));
    assert.ok(!firstCall.keys.join("|").includes(FAKE_KEY));

    // Redis failure falls back to in-memory limiter (fail-open, never throws)
    resetRateLimiterForTests();
    const failingRedis: UpstashRedisClient = {
      async get() {
        throw new Error("down");
      },
      async set() {
        throw new Error("down");
      },
      async del() {
        throw new Error("down");
      },
      async eval() {
        throw new Error(`Redis down ${FAKE_KEY}`);
      },
    };
    setRedisClientForTests(failingRedis);
    const fbRes = await checkBurstRateLimit(makeReq("203.0.113.20", FAKE_KEY), "verify-key");
    assert.equal(fbRes.allowed, true);
    assert.ok(warnings.some((w) => w.includes("[rate-limit] Redis check failed")));
    assert.ok(warnings.every((w) => !w.includes(FAKE_KEY) && !w.includes("203.0.113.20")));

    // Missing Redis in production falls back to in-memory without throwing
    (process.env as Record<string, string | undefined>).NODE_ENV = "production";
    setRedisClientForTests(null);
    resetRateLimiterForTests();
    const prodFb = await checkBurstRateLimit(makeReq("203.0.113.30", FAKE_KEY), "verify-key");
    assert.equal(prodFb.allowed, true);
    assert.ok(warnings.some((w) => w.includes("using in-memory limiter")));
    console.log("PASS: Redis rate limiting (hashed keys + TTL) and fail-open fallback");
  } finally {
    console.warn = originalWarn;
    (process.env as Record<string, string | undefined>).NODE_ENV = originalNodeEnv;
    setRedisClientForTests(undefined);
  }
}

async function testGemini429RetryAndFallback(): Promise<void> {
  const originalFetch = globalThis.fetch;
  const originalConsoleError = console.error;
  console.error = () => {};

  let fakeNowMs = 1_000_000;
  setGeminiPacerForTests({
    nowFn: () => fakeNowMs,
    sleepFn: async (ms) => {
      fakeNowMs += ms;
    },
  });

  try {
    // A. Two 429s on model 0 -> falls back to model 1 and succeeds
    resetGeminiPacerForTests();
    const modelsHit: string[] = [];
    const timestamps: number[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      const m = url.match(/models\/([^:?]+)/)?.[1] ?? "unknown";
      modelsHit.push(m);
      timestamps.push(fakeNowMs);

      if (m === GEMINI_MODEL_CHAIN[0]) {
        return new Response(
          JSON.stringify({ error: { code: 429, status: "RESOURCE_EXHAUSTED", message: "Quota hit" } }),
          { status: 429, headers: { "Content-Type": "application/json" } }
        );
      }

      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      nodes: [
                        {
                          id: "c1",
                          label: "Sets",
                          shortSummary: "Collection of distinct objects",
                          difficulty: "beginner",
                          origin: "in_document",
                          sourceChunkIds: ["chunk-1"],
                        },
                      ],
                      edges: [],
                    }),
                  },
                ],
              },
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }) as typeof fetch;

    const extracted = await extractConceptGraph(
      [{ id: "chunk-1", docId: "d1", index: 0, sectionTitle: "Intro", content: "Sets are fundamental." }],
      FAKE_KEY,
      "p.1"
    );
    assert.equal(extracted.nodes.length, 1);
    assert.deepEqual(modelsHit, [GEMINI_MODEL_CHAIN[0], GEMINI_MODEL_CHAIN[0], GEMINI_MODEL_CHAIN[1]]);
    assert.ok(timestamps[1] - timestamps[0] >= 4100, "Retry must respect Gemini pacer interval");
    assert.ok(timestamps[2] - timestamps[1] >= 4100, "Model fallback must respect Gemini pacer interval");

    // B. Exhausted 429 across all 3 models x 2 retries -> throws retryable GeminiApiError(429)
    resetGeminiPacerForTests();
    let totalAttempts = 0;
    globalThis.fetch = (async () => {
      totalAttempts += 1;
      return new Response(
        JSON.stringify({ error: { code: 429, status: "RESOURCE_EXHAUSTED", message: "Rate limit" } }),
        { status: 429, headers: { "Content-Type": "application/json" } }
      );
    }) as typeof fetch;

    await assert.rejects(
      () =>
        extractConceptGraph(
          [{ id: "chunk-1", docId: "d1", index: 0, sectionTitle: "Intro", content: "Sets." }],
          FAKE_KEY,
          "p.1"
        ),
      (err: unknown) => {
        assert.ok(err instanceof GeminiApiError);
        assert.equal(err.status, 429);
        assert.equal(err.retryable, true);
        return true;
      }
    );
    assert.equal(totalAttempts, GEMINI_MODEL_CHAIN.length * GEMINI_MAX_RETRIES_PER_MODEL);

    // C. verifyGeminiApiKey treats 429 as temporary (429), not invalid key (401)
    let verifyCalls = 0;
    globalThis.fetch = (async () => {
      verifyCalls += 1;
      return new Response(
        JSON.stringify({ error: { code: 429, status: "RESOURCE_EXHAUSTED", message: "Busy" } }),
        { status: 429, headers: { "Content-Type": "application/json" } }
      );
    }) as typeof fetch;
    const verifyRes = await verifyGeminiApiKey(FAKE_KEY);
    assert.deepEqual(verifyRes, {
      valid: false,
      error: "Gemini rate limit reached right now. Please try again shortly.",
      status: 429,
    });
    assert.equal(verifyCalls, 1);

    console.log("PASS: Gemini 429 retry, pacer spacing, model fallback & verify-key 429 handling");
  } finally {
    globalThis.fetch = originalFetch;
    console.error = originalConsoleError;
    setGeminiPacerForTests(null);
    resetGeminiPacerForTests();
  }
}

function testRouteMaxDurations(): void {
  const expected: Record<string, number> = {
    "src/app/api/ocr/route.ts": 180,
    "src/app/api/extract/route.ts": 180,
    "src/app/api/merge/route.ts": 180,
    "src/app/api/explain/route.ts": 240,
    "src/app/api/chat/route.ts": 240,
    "src/app/api/verify-key/route.ts": 60,
    "src/app/api/verify-groq-key/route.ts": 30,
  };

  for (const [relPath, exp] of Object.entries(expected)) {
    const src = readFileSync(path.join(ROOT, relPath), "utf8");
    const match = src.match(/export\s+const\s+maxDuration\s*=\s*(\d+)\s*;/);
    assert.ok(match, `${relPath} must export maxDuration`);
    const actual = Number(match[1]);
    assert.equal(actual, exp, `${relPath} expected maxDuration=${exp}, got ${actual}`);
    assert.ok(actual <= 300, `${relPath} maxDuration must not exceed Vercel Hobby 300s`);
  }
  console.log("PASS: All API route maxDuration values verified (<= 300s)");
}

async function main() {
  await testRedisOneKeyPerEntryAndTtl();
  await testLocalFallbackAndProdMissingRedisFailOpen();
  await testRedisRateLimitAndFallback();
  await testGemini429RetryAndFallback();
  testRouteMaxDurations();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
