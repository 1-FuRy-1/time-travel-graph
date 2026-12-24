import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { POST as extractPost } from "../src/app/api/extract/route";
import { POST as mergePost } from "../src/app/api/merge/route";
import { POST as ocrPost } from "../src/app/api/ocr/route";
import {
  GEMINI_EXPLAIN_MODEL_CHAIN,
  GEMINI_MAX_REQUESTS_PER_MIN,
  GEMINI_MODEL_CHAIN,
} from "../src/config/gemini";
import { UPLOAD_LIMITS } from "../src/config/limits";
import { resetGeminiPacerForTests, setGeminiPacerForTests } from "../src/lib/llm";
import { mergeGraphsInWaves, type CachedMergeWave } from "../src/lib/merge-waves";
import { splitPagesIntoChunks, type SlicedPdfPage } from "../src/lib/pdf-client";
import { storage } from "../src/lib/storage";
import type { MergeGraphInput, MergeResponse } from "../src/types/drive";

function assertRollingRpmLimit(timestamps: number[], maxPerMinute: number, label: string): void {
  const sorted = [...timestamps].sort((a, b) => a - b);
  let left = 0;
  for (let right = 0; right < sorted.length; right++) {
    while (sorted[right] - sorted[left] >= 60_000) {
      left++;
    }
    const countInWindow = right - left + 1;
    assert.ok(
      countInWindow <= maxPerMinute,
      `${label}: ${countInWindow} Gemini calls within 60s window (${sorted[left]}..${sorted[right]}) exceeds ${maxPerMinute}`
    );
  }
}

function makeFakeImageBase64(pageNumber: number): string {
  return Buffer.from(`fake-scanned-page-${pageNumber}-`.repeat(12), "utf8").toString("base64");
}

function makeGeminiOkResponse(text: string): Response {
  return new Response(
    JSON.stringify({
      candidates: [
        {
          content: {
            role: "model",
            parts: [{ text }],
          },
        },
      ],
    }),
    { status: 200, headers: { "Content-Type": "application/json" } }
  );
}

function makeGeminiErrorResponse(status: number, code: string, message: string): Response {
  return new Response(
    JSON.stringify({ error: { code: status, status: code, message } }),
    { status, headers: { "Content-Type": "application/json" } }
  );
}

async function runTests(): Promise<void> {
  // 1. Verify updated limits & model order
  assert.equal(UPLOAD_LIMITS.MAX_TOTAL_PAGES_PER_RUN, 200, "Must accept 200 total pages per run");
  assert.equal(UPLOAD_LIMITS.BYOK_MAX_OCR_PAGES_PER_SLICE, 200, "Must accept 200 scanned OCR pages per run");
  assert.equal(UPLOAD_LIMITS.MAX_OCR_BATCH_IMAGES, 2, "Must keep 2 pages per OCR request");
  assert.ok(UPLOAD_LIMITS.MAX_MERGE_DOCS >= 32, "MAX_MERGE_DOCS must be >= 32");
  assert.equal(GEMINI_MAX_REQUESTS_PER_MIN, 15, "Gemini RPM limit must be 15");
  assert.deepEqual(GEMINI_MODEL_CHAIN, [
    "gemini-3.5-flash-lite",
    "gemini-3.1-flash-lite",
    "gemini-3.8-flash",
  ]);
  assert.deepEqual(GEMINI_EXPLAIN_MODEL_CHAIN, [
    "gemini-3.5-flash-lite",
    "gemini-3.1-flash-lite",
    "gemini-3.8-flash",
  ]);

  const originalFetch = globalThis.fetch;
  const originalReadJson = storage.readJson;
  const originalWriteJson = storage.writeJson;

  const memoryStore = new Map<string, unknown>();
  storage.readJson = async <T>(key: string, fallback: T): Promise<T> =>
    (memoryStore.has(key) ? structuredClone(memoryStore.get(key)) : fallback) as T;
  storage.writeJson = async (key: string, data: unknown): Promise<void> => {
    memoryStore.set(key, structuredClone(data));
  };

  let virtualNow = 0;
  setGeminiPacerForTests({
    maxPerMinute: 15,
    minIntervalMs: 4_100,
    nowFn: () => virtualNow,
    sleepFn: async (ms) => {
      virtualNow += ms;
    },
  });

  const callTimestamps: number[] = [];
  const calledModels: string[] = [];
  let ocrFailOnPage: number | null = null;
  let extractFailOnChunkStart: number | null = null;
  let forceTransient503Count = 0;

  globalThis.fetch = async (input, init) => {
    const url = String(input);
    const modelMatch = url.match(/models\/([^:]+):generateContent/);
    const model = modelMatch?.[1] ?? "unknown";
    calledModels.push(model);
    callTimestamps.push(virtualNow);

    if (forceTransient503Count > 0) {
      forceTransient503Count--;
      return makeGeminiErrorResponse(503, "UNAVAILABLE", "Temporary overload");
    }

    const body = JSON.parse(String(init?.body ?? "{}")) as {
      contents?: Array<{ parts?: Array<{ text?: string }> }>;
    };
    const promptText = body.contents?.[0]?.parts?.[0]?.text ?? "";

    // OCR prompt
    if (promptText.includes("Transcribe each handwritten or scanned page image")) {
      const orderMatch = promptText.match(/this exact order:\s*([0-9,\s]+)\./);
      const pageNums = (orderMatch?.[1] ?? "")
        .split(",")
        .map((s) => Number(s.trim()))
        .filter((n) => Number.isFinite(n) && n > 0);
      assert.ok(pageNums.length >= 1 && pageNums.length <= 2, `OCR batch must be <= 2 pages, got ${pageNums}`);
      if (ocrFailOnPage !== null && pageNums.includes(ocrFailOnPage)) {
        return makeGeminiErrorResponse(400, "INVALID_ARGUMENT", "Simulated OCR failure on page");
      }
      return makeGeminiOkResponse(
        JSON.stringify({
          pages: pageNums.map((p) => ({
            pageNumber: p,
            text: `Scanned lecture notes for page ${p} covering concept $\\theta_${p}$ and $\\frac{${p}}{2}$.`,
          })),
        })
      );
    }

    // Merge prompt
    if (promptText.includes("You are merging concept graphs")) {
      return makeGeminiOkResponse(JSON.stringify({ merges: [], crossEdges: [] }));
    }

    // Extract prompt
    if (promptText.includes("DOCUMENT CHUNKS:")) {
      const pageMatch = promptText.match(/Page:\s*(\d+)/);
      const firstPage = Number(pageMatch?.[1] ?? "0");
      if (extractFailOnChunkStart !== null && firstPage === extractFailOnChunkStart) {
        return makeGeminiErrorResponse(400, "INVALID_ARGUMENT", "Simulated extract failure");
      }
      return makeGeminiOkResponse(
        JSON.stringify({
          nodes: [
            {
              id: `concept-${firstPage}`,
              label: `Concept ${firstPage}`,
              shortSummary: `Summary for chunk starting at page ${firstPage}.`,
              difficulty: "intermediate",
              origin: "in_document",
              sourceChunkIds: ["chunk-0"],
            },
          ],
          edges: [],
        })
      );
    }

    throw new Error(`Unexpected mocked fetch URL/prompt: ${url}`);
  };

  try {
    // 2. Full 200-page scanned PDF run (with simulated transient 503 retries & model fallback)
    resetGeminiPacerForTests();
    memoryStore.clear();
    callTimestamps.length = 0;
    calledModels.length = 0;
    virtualNow = 0;
    forceTransient503Count = 3; // triggers retries on 3.5-flash-lite (x2) -> 3.1-flash-lite (x1) -> succeeds on 3.1-flash-lite

    const ocrPages: SlicedPdfPage[] = [];
    let ocrApiCalls = 0;
    for (let p = 1; p <= 200; p += 2) {
      ocrApiCalls++;
      const batch = [p, p + 1];
      const req = new NextRequest("http://localhost:3001/api/ocr", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-user-api-key": "TEST_STAGE1C_KEY_1" },
        body: JSON.stringify({
          pages: batch.map((num) => ({
            pageNumber: num,
            mimeType: "image/jpeg",
            imageBase64: makeFakeImageBase64(num),
          })),
        }),
      });
      const res = await ocrPost(req);
      assert.equal(res.status, 200, `OCR batch ${batch.join(",")} should succeed`);
      const json = (await res.json()) as { pages: Array<{ pageNumber: number; text: string }> };
      for (const item of json.pages) {
        ocrPages.push({
          pageNumber: item.pageNumber,
          text: item.text,
          usedOcr: true,
          charCount: item.text.length,
        });
      }
    }
    assert.equal(ocrApiCalls, 100, "200 pages with 2/batch = 100 OCR requests");
    assert.equal(ocrPages.length, 200);
    // Verify fallback order on the 3 simulated 503s: 3.5 (attempt 1), 3.5 (attempt 2), 3.1 (attempt 1), 3.1 (attempt 2 succeeds)
    assert.deepEqual(calledModels.slice(0, 4), [
      "gemini-3.5-flash-lite",
      "gemini-3.5-flash-lite",
      "gemini-3.1-flash-lite",
      "gemini-3.1-flash-lite",
    ]);

    const chunks = splitPagesIntoChunks(
      ocrPages,
      UPLOAD_LIMITS.AUTO_CHUNK_MAX_PAGES,
      UPLOAD_LIMITS.AUTO_CHUNK_MAX_CHARS
    );
    assert.equal(chunks.length, 16, "200 normal scanned pages split into 16 chunks (15×13 + 5)");

    const sliceGraphs: MergeGraphInput[] = [];
    for (let i = 0; i < chunks.length; i++) {
      const ch = chunks[i];
      const sourceId = `src_${i + 1}`;
      const req = new NextRequest("http://localhost:3001/api/extract", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-user-api-key": "TEST_STAGE1C_KEY_1" },
        body: JSON.stringify({
          title: "200-Page Scanned Book",
          pages: ch.pages.map((pg) => ({ pageNumber: pg.pageNumber, text: pg.text })),
          pageRange: { startPage: ch.startPage, endPage: ch.endPage, totalDocumentPages: 200 },
          sourceId,
        }),
      });
      const res = await extractPost(req);
      assert.equal(res.status, 200, `Extract chunk ${i + 1} should succeed`);
      const extracted = (await res.json()) as {
        graph: { nodes: MergeGraphInput["nodes"]; edges: MergeGraphInput["edges"] };
      };
      sliceGraphs.push({
        id: sourceId,
        sourceId,
        title: `Part ${i + 1}`,
        pageRange: { startPage: ch.startPage, endPage: ch.endPage, totalDocumentPages: 200 },
        nodes: extracted.graph.nodes,
        edges: extracted.graph.edges,
      });
    }

    const merged200 = await mergeGraphsInWaves({
      mode: "combine",
      sliceGraphs,
      waveSize: UPLOAD_LIMITS.MAX_MERGE_DOCS,
      postMerge: async (body) => {
        const req = new NextRequest("http://localhost:3001/api/merge", {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-user-api-key": "TEST_STAGE1C_KEY_1" },
          body: JSON.stringify(body),
        });
        const res = await mergePost(req);
        assert.equal(res.status, 200, "Merge call should succeed");
        return (await res.json()) as MergeResponse;
      },
    });
    assert.equal(merged200.waveCount, 1, "16 chunks merge in 1 wave");
    assert.equal(merged200.graph.nodes.length, 16);
    assert.equal(callTimestamps.length, 100 + 3 + 16 + 1, "100 OCR + 3 retries + 16 extract + 1 merge = 120 Gemini calls");
    assertRollingRpmLimit(callTimestamps, 15, "200-page run + 503 retries");

    // 3. Failure partway through + simulated browser refresh (empty in-memory state, real server cache)
    resetGeminiPacerForTests();
    memoryStore.clear();
    callTimestamps.length = 0;
    virtualNow = 0;
    forceTransient503Count = 0;
    ocrFailOnPage = 5; // batch (5,6) fails after pages 1-4 finished

    const partialPages: SlicedPdfPage[] = [];
    for (const batch of [[1, 2], [3, 4], [5, 6]]) {
      const req = new NextRequest("http://localhost:3001/api/ocr", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-user-api-key": "TEST_STAGE1C_KEY_2" },
        body: JSON.stringify({
          pages: batch.map((num) => ({
            pageNumber: num,
            mimeType: "image/jpeg",
            imageBase64: makeFakeImageBase64(num),
          })),
        }),
      });
      const res = await ocrPost(req);
      if (batch.includes(5)) {
        assert.equal(res.status, 400, "Simulated page 5 failure");
        break;
      }
      assert.equal(res.status, 200);
      const json = (await res.json()) as { pages: Array<{ pageNumber: number; text: string }> };
      for (const item of json.pages) {
        partialPages.push({ pageNumber: item.pageNumber, text: item.text, usedOcr: true, charCount: item.text.length });
      }
    }
    const callsBeforeRefresh = callTimestamps.length; // 2 OCR calls + 2 attempts on failing batch (400 retries once) = 4
    assert.equal(callsBeforeRefresh, 4);

    // Simulate refresh: re-send batches 1..6; pages 1-4 MUST hit cache (0 Gemini calls), only 5-6 calls Gemini
    ocrFailOnPage = null;
    callTimestamps.length = 0;
    for (const batch of [[1, 2], [3, 4], [5, 6]]) {
      const req = new NextRequest("http://localhost:3001/api/ocr", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-user-api-key": "TEST_STAGE1C_KEY_2" },
        body: JSON.stringify({
          pages: batch.map((num) => ({
            pageNumber: num,
            mimeType: "image/jpeg",
            imageBase64: makeFakeImageBase64(num),
          })),
        }),
      });
      const res = await ocrPost(req);
      assert.equal(res.status, 200);
      const json = (await res.json()) as { pages: Array<{ pageNumber: number; text: string; cached: boolean }> };
      if (batch[0] <= 3) {
        assert.ok(json.pages.every((p) => p.cached), `Batch ${batch.join(",")} must be served from OCR cache after refresh`);
      } else {
        assert.ok(json.pages.every((p) => !p.cached), `Batch ${batch.join(",")} must call Gemini fresh`);
      }
    }
    assert.equal(callTimestamps.length, 1, "Only failed batch (5,6) should hit Gemini after refresh");

    // Extract failure partway through + simulated refresh -> finished chunk 1 hits cache
    callTimestamps.length = 0;
    extractFailOnChunkStart = 14;
    const sampleTwoChunks = [
      [{ pageNumber: 1, text: "A".repeat(80) }],
      [{ pageNumber: 14, text: "B".repeat(80) }],
    ];
    const rEx1 = await extractPost(
      new NextRequest("http://localhost:3001/api/extract", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-user-api-key": "TEST_STAGE1C_KEY_2" },
        body: JSON.stringify({
          title: "Partial Extract",
          pages: sampleTwoChunks[0],
          pageRange: { startPage: 1, endPage: 1 },
          sourceId: "src_a",
        }),
      })
    );
    assert.equal(rEx1.status, 200);
    const rEx2Fail = await extractPost(
      new NextRequest("http://localhost:3001/api/extract", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-user-api-key": "TEST_STAGE1C_KEY_2" },
        body: JSON.stringify({
          title: "Partial Extract",
          pages: sampleTwoChunks[1],
          pageRange: { startPage: 14, endPage: 14 },
          sourceId: "src_b",
        }),
      })
    );
    assert.equal(rEx2Fail.status, 400);

    // Retry after simulated refresh (new random sourceId) -> chunk 1 MUST still hit cache!
    extractFailOnChunkStart = null;
    callTimestamps.length = 0;
    const rEx1Cached = await extractPost(
      new NextRequest("http://localhost:3001/api/extract", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-user-api-key": "TEST_STAGE1C_KEY_2" },
        body: JSON.stringify({
          title: "Partial Extract",
          pages: sampleTwoChunks[0],
          pageRange: { startPage: 1, endPage: 1 },
          sourceId: "src_new_after_refresh",
        }),
      })
    );
    assert.equal(rEx1Cached.status, 200);
    const rEx1Body = (await rEx1Cached.json()) as { cached: boolean; graph: { nodes: Array<{ id: string }> } };
    assert.equal(rEx1Body.cached, true, "Finished extract chunk must hit server cache after refresh even with new sourceId");
    assert.ok(rEx1Body.graph.nodes[0].id.startsWith("src_new_after_refresh__"));
    assert.equal(callTimestamps.length, 0, "Cached extract chunk must make 0 Gemini calls");

    // 4. Dense 200-page run (> 16 chunks) wave-merge + wave retry test (combine & attach)
    const twentyChunks: MergeGraphInput[] = Array.from({ length: 20 }, (_, i) => ({
      id: `s${i + 1}`,
      sourceId: `s${i + 1}`,
      title: `Dense chunk ${i + 1}`,
      nodes: [
        {
          id: `s${i + 1}__n1`,
          label: `Node ${i + 1}`,
          shortSummary: `Summary ${i + 1}`,
          difficulty: "beginner",
          origin: "in_document",
          sourceChunkIds: [`s${i + 1}__chunk-0`],
        },
      ],
      edges: [],
    }));

    const waveSizes: number[] = [];
    const completedWaves = new Map<string, CachedMergeWave>();
    let failWave2 = true;

    await assert.rejects(
      () =>
        mergeGraphsInWaves({
          mode: "combine",
          sliceGraphs: twentyChunks,
          waveSize: 16,
          completedWaves,
          postMerge: async (body) => {
            waveSizes.push(body.graphs.length);
            if (waveSizes.length === 2 && failWave2) {
              throw new Error("Simulated wave 2 failure");
            }
            const nodes = body.graphs.flatMap((g) => g.nodes.map((n) => ({ ...n, depth: 0 })));
            return {
              plan: { merges: [], crossEdges: [] },
              mergedGraph: { nodes, edges: [] },
              nodeIdRedirects: {},
              cached: false,
            };
          },
        }),
      /Simulated wave 2 failure/
    );
    assert.deepEqual(waveSizes, [16, 5], "20 chunks must split into waves of 16 and 5 (1 acc + 4)");

    // Retry with completedWaves -> wave 1 skipped, only wave 2 runs!
    failWave2 = false;
    waveSizes.length = 0;
    const waveRetryResult = await mergeGraphsInWaves({
      mode: "combine",
      sliceGraphs: twentyChunks,
      waveSize: 16,
      completedWaves,
      postMerge: async (body) => {
        waveSizes.push(body.graphs.length);
        const nodes = body.graphs.flatMap((g) => g.nodes.map((n) => ({ ...n, depth: 0 })));
        const firstId = nodes[0].id;
        assert.ok(!firstId.includes("s1__s1__"), `Wave 1 ID must not be double-prefixed: ${firstId}`);
        return {
          plan: { merges: [], crossEdges: [] },
          mergedGraph: { nodes, edges: [] },
          nodeIdRedirects: {},
          cached: false,
        };
      },
    });
    assert.deepEqual(waveSizes, [5], "Retry must skip completed wave 1 and run only wave 2");
    assert.equal(waveRetryResult.graph.nodes.length, 20);
    assert.equal(waveRetryResult.graph.nodes[0].id, "s1__n1");
    assert.deepEqual(waveRetryResult.graph.nodes[0].sourceChunkIds, ["s1__chunk-0"]);

    // Attach mode with 18 new slices (existing + 18 = 19 -> 2 waves: 16 and 4) preserving existing IDs
    const existingBase: MergeGraphInput = {
      id: "existing_graph",
      title: "Existing",
      nodes: [
        {
          id: "orig-root",
          label: "Original Root",
          shortSummary: "Already in Drive",
          difficulty: "beginner",
          origin: "in_document",
          sourceChunkIds: ["orig-chunk-0"],
        },
      ],
      edges: [],
    };
    const attachModes: string[] = [];
    const attachSizes: number[] = [];
    const attachResult = await mergeGraphsInWaves({
      mode: "attach",
      baseGraph: existingBase,
      sliceGraphs: twentyChunks.slice(0, 18),
      waveSize: 16,
      postMerge: async (body) => {
        attachModes.push(body.mode);
        attachSizes.push(body.graphs.length);
        assert.equal(body.graphs[0].nodes[0].id, "orig-root", "Existing ID must stay unprefixed at index 0");
        const nodes = body.graphs.flatMap((g) => g.nodes.map((n) => ({ ...n, depth: 0 })));
        const redirects: Record<string, string> =
          attachModes.length === 1
            ? { s1__n1: "mid_node" }
            : { mid_node: "orig-root" };
        return {
          plan: { merges: [], crossEdges: [] },
          mergedGraph: { nodes, edges: [] },
          nodeIdRedirects: redirects,
          cached: false,
        };
      },
    });
    assert.deepEqual(attachModes, ["attach", "attach"]);
    assert.deepEqual(attachSizes, [16, 4]);
    assert.equal(attachResult.graph.nodes.length, 19);
    assert.equal(attachResult.nodeIdRedirects.s1__n1, "orig-root", "Cross-wave redirects must flatten");

    console.log("ALL STAGE 1C (200-PAGE, 15-RPM PACING, MODEL ORDER, PARTIAL FAILURE) TESTS PASSED");
  } finally {
    globalThis.fetch = originalFetch;
    storage.readJson = originalReadJson;
    storage.writeJson = originalWriteJson;
    setGeminiPacerForTests(null);
    resetGeminiPacerForTests();
  }
}

runTests().catch((err) => {
  console.error("STAGE 1C TEST FAILED:", err);
  process.exit(1);
});
