import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import React from "react";
import { NextRequest } from "next/server";
import { POST as chatPost } from "../src/app/api/chat/route";
import { POST as explainPost } from "../src/app/api/explain/route";
import { POST as extractPost } from "../src/app/api/extract/route";
import { POST as mergePost } from "../src/app/api/merge/route";
import { POST as ocrPost } from "../src/app/api/ocr/route";
import {
  ApiKeyRejectedError,
  detectRejectedKeyFromText,
  detectRejectedKeyProvider,
  formatKeyRejectedMessage,
  isDriveExpiredErrorMessage,
  shouldClearErrorOnKeyUpdate,
} from "../src/lib/api-key-errors";
import { DriveApiError } from "../src/lib/drive/client";
import { DriveProvider, type DriveContextValue } from "../src/lib/drive/context";
import { resetGeminiPacerForTests, setGeminiPacerForTests } from "../src/lib/llm";
import { postOcrBatchWithRetry } from "../src/lib/pdf-client";
import {
  postJsonWithRetry,
  savePreparedGraphToDrive,
  type PreparedDriveSave,
} from "../src/lib/upload-helpers";
import type { DriveGraphFile, DriveIndex, DriveIndexGraphEntry } from "../src/types/drive";
import type { ConceptGraph, DocumentChunk } from "../src/types/graph";

function makeJsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });
}

function makeReq(url: string, body: unknown, headers: Record<string, string>): NextRequest {
  return new NextRequest(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...headers,
    },
    body: JSON.stringify(body),
  });
}

const SAMPLE_NODE = {
  id: "recursion",
  label: "Recursion",
  shortSummary: "A function that solves a problem by calling itself on smaller inputs.",
  difficulty: "beginner" as const,
  origin: "in_document" as const,
  depth: 0,
  sourceChunkIds: ["c1"],
};

const SAMPLE_CHUNKS: DocumentChunk[] = [
  {
    id: "c1",
    docId: "src_1",
    index: 0,
    sectionTitle: "Recursion",
    pageNumber: 1,
    content: "Recursion defines a solution in terms of smaller instances of the same problem with a base case.",
  },
];

const SAMPLE_GRAPH: ConceptGraph = {
  nodes: [SAMPLE_NODE],
  edges: [],
};

function testKeyErrorClassification() {
  // Explicit rejections
  assert.equal(detectRejectedKeyProvider({ status: 401, code: "GEMINI_401", error: "invalid", provider: "gemini" }), "gemini");
  assert.equal(detectRejectedKeyProvider({ status: 403, code: "GEMINI_403", error: "denied" }), "gemini");
  assert.equal(detectRejectedKeyProvider({ status: 400, error: "API_KEY_INVALID: API key not valid." }), "gemini");
  assert.equal(detectRejectedKeyProvider({ status: 401, code: "MISSING_API_KEY", error: "MISSING_API_KEY", defaultProvider: "gemini" }), "gemini");
  assert.equal(detectRejectedKeyProvider({ status: 401, code: "MISSING_API_KEY", error: "MISSING_API_KEY", provider: "both" }), "both");
  assert.equal(detectRejectedKeyProvider({ status: 401, error: "Your Groq API key appears invalid.", provider: "groq" }), "groq");
  assert.equal(detectRejectedKeyProvider({ status: 401, error: "MISSING_GROQ_KEY" }), "groq");

  // Rate limits, outages, missing models, and non-auth 400s must NEVER look like a dead key
  for (const status of [429, 500, 502, 503, 504, 408, 404]) {
    assert.equal(
      detectRejectedKeyProvider({ status, code: `GEMINI_${status}`, error: "API key rate limit", provider: "gemini" }),
      null,
      `HTTP ${status} must not be classified as a rejected key`
    );
  }
  assert.equal(
    detectRejectedKeyProvider({ status: 400, code: "GEMINI_400", error: "Something went wrong. Resume to continue.", provider: "gemini" }),
    null
  );
  assert.equal(detectRejectedKeyProvider({ status: 400, error: "Invalid JSON body" }), null);

  // Text-only fallback must also reject rate limits / outages
  assert.equal(detectRejectedKeyFromText("Your Groq API key appears invalid or lacks permission."), "groq");
  assert.equal(detectRejectedKeyFromText("Your Gemini API key was rejected."), "gemini");
  assert.equal(detectRejectedKeyFromText("Groq rate limit reached right now (429)."), null);
  assert.equal(detectRejectedKeyFromText("Gemini is temporarily unavailable right now (503)."), null);

  // Clearing rules on key update
  assert.equal(shouldClearErrorOnKeyUpdate("groq", formatKeyRejectedMessage("groq"), "groq"), true);
  assert.equal(shouldClearErrorOnKeyUpdate("groq", formatKeyRejectedMessage("groq"), "gemini"), false);
  assert.equal(shouldClearErrorOnKeyUpdate("gemini", formatKeyRejectedMessage("gemini"), "gemini"), true);
  assert.equal(shouldClearErrorOnKeyUpdate("gemini", formatKeyRejectedMessage("gemini"), "groq"), false);
  assert.equal(shouldClearErrorOnKeyUpdate("both", formatKeyRejectedMessage("both"), "gemini"), true);
  assert.equal(shouldClearErrorOnKeyUpdate("both", formatKeyRejectedMessage("both"), "groq"), true);
  assert.equal(
    shouldClearErrorOnKeyUpdate(null, "Google Drive session expired. Click Reconnect Drive.", "gemini"),
    false
  );
  assert.equal(isDriveExpiredErrorMessage("Google Drive session expired. Click Reconnect Drive."), true);
}

async function testApiRoutesAndClients() {
  const origFetch = globalThis.fetch;
  let fakeNow = 1_700_000_000_000;
  setGeminiPacerForTests({
    maxPerMinute: 100,
    minIntervalMs: 0,
    nowFn: () => fakeNow,
    sleepFn: async (ms) => {
      fakeNow += ms;
    },
  });
  resetGeminiPacerForTests();

  try {
    // --- 1. /api/ocr, /api/extract, /api/merge normalize 400 API_KEY_INVALID & 401 -> 401 GEMINI_401 with provider="gemini" ---
    let geminiMode: "401" | "400_bad_key" | "429" | "503" = "401";
    let groqMode: "401" | "429" | "503" = "401";
    let geminiCalls = 0;
    let groqCalls = 0;

    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("generativelanguage.googleapis.com")) {
        geminiCalls += 1;
        if (geminiMode === "401") {
          return makeJsonResponse({ error: { code: 401, status: "UNAUTHENTICATED", message: "API key deleted." } }, 401);
        }
        if (geminiMode === "400_bad_key") {
          return makeJsonResponse(
            { error: { code: 400, status: "INVALID_ARGUMENT", message: "API key not valid. Please pass a valid API key." } },
            400
          );
        }
        if (geminiMode === "429") {
          return makeJsonResponse({ error: { code: 429, status: "RESOURCE_EXHAUSTED", message: "Rate limit exceeded." } }, 429);
        }
        return makeJsonResponse({ error: { code: 503, status: "UNAVAILABLE", message: "Service busy." } }, 503);
      }
      if (url.includes("api.groq.com")) {
        groqCalls += 1;
        if (groqMode === "401") {
          return makeJsonResponse({ error: { message: "Invalid API Key" } }, 401);
        }
        if (groqMode === "429") {
          return makeJsonResponse({ error: { message: "Rate limit exceeded" } }, 429);
        }
        return makeJsonResponse({ error: { message: "Groq down" } }, 503);
      }
      throw new Error(`Unexpected fetch URL in test: ${url}`);
    }) as typeof fetch;

    const tinyJpegB64 = Buffer.concat([
      Buffer.from([0xff, 0xd8, 0xff]),
      Buffer.alloc(120, 0x42),
      Buffer.from([0xff, 0xd9]),
    ]).toString("base64");

    // /api/ocr: 400 API_KEY_INVALID -> normalized to HTTP 401 GEMINI_401, provider=gemini, retryable=false, 1 attempt only
    geminiMode = "400_bad_key";
    geminiCalls = 0;
    const ocrRes = await ocrPost(
      makeReq(
        "http://localhost/api/ocr",
        { pages: [{ pageNumber: 1, mimeType: "image/jpeg", imageBase64: tinyJpegB64 }] },
        { "x-user-api-key": "dead_gem_key_ocr_1" }
      )
    );
    const ocrJson = (await ocrRes.json()) as { code?: string; provider?: string; error?: string; retryable?: boolean };
    assert.equal(ocrRes.status, 401);
    assert.equal(ocrJson.code, "GEMINI_401");
    assert.equal(ocrJson.provider, "gemini");
    assert.equal(ocrJson.retryable, false);
    assert.equal(geminiCalls, 1, "Auth failure must not retry or fall back");
    assert.equal(
      detectRejectedKeyProvider({ status: ocrRes.status, code: ocrJson.code, error: ocrJson.error, provider: ocrJson.provider }),
      "gemini"
    );

    // /api/extract: 401 -> GEMINI_401, provider=gemini, retryable=false
    geminiMode = "401";
    geminiCalls = 0;
    const extractRes = await extractPost(
      makeReq(
        "http://localhost/api/extract",
        {
          title: "Test PDF",
          pages: [
            {
              pageNumber: 1,
              text: "Recursion is a technique where a function calls itself with a smaller input until reaching a base case.",
            },
          ],
          pageRange: { startPage: 1, endPage: 1, totalDocumentPages: 1 },
          sourceId: "src_dead",
        },
        { "x-user-api-key": "dead_gem_key_extract_1" }
      )
    );
    const extractJson = (await extractRes.json()) as { code?: string; provider?: string; error?: string; retryable?: boolean };
    assert.equal(extractRes.status, 401);
    assert.equal(extractJson.code, "GEMINI_401");
    assert.equal(extractJson.provider, "gemini");
    assert.equal(extractJson.retryable, false);
    assert.equal(geminiCalls, 1);

    // /api/merge: 401 -> GEMINI_401, provider=gemini
    geminiMode = "401";
    geminiCalls = 0;
    const mergeRes = await mergePost(
      makeReq(
        "http://localhost/api/merge",
        {
          mode: "combine",
          graphs: [
            { id: "g1", title: "Part 1", nodes: [SAMPLE_NODE], edges: [] },
            { id: "g2", title: "Part 2", nodes: [{ ...SAMPLE_NODE, id: "base-case", label: "Base Case" }], edges: [] },
          ],
        },
        { "x-user-api-key": "dead_gem_key_merge_1" }
      )
    );
    const mergeJson = (await mergeRes.json()) as { code?: string; provider?: string; error?: string };
    assert.equal(mergeRes.status, 401);
    assert.equal(mergeJson.code, "GEMINI_401");
    assert.equal(mergeJson.provider, "gemini");
    assert.equal(geminiCalls, 1);

    // /api/explain: Groq 401 -> HTTP 401, provider=groq, does NOT fall back to Gemini
    groqMode = "401";
    groqCalls = 0;
    geminiCalls = 0;
    const explainGroq401 = await explainPost(
      makeReq(
        "http://localhost/api/explain",
        {
          targetNode: SAMPLE_NODE,
          topology: { nodes: [SAMPLE_NODE], edges: [] },
          knownNodeIds: [],
          sourceChunks: SAMPLE_CHUNKS,
          bypassCache: true,
        },
        { "x-user-groq-key": "dead_groq_key_1", "x-user-api-key": "valid_gem_key_1" }
      )
    );
    const explainGroq401Json = (await explainGroq401.json()) as { provider?: string; error?: string; retryable?: boolean };
    assert.equal(explainGroq401.status, 401);
    assert.equal(explainGroq401Json.provider, "groq");
    assert.equal(explainGroq401Json.retryable, false);
    assert.equal(groqCalls, 1);
    assert.equal(geminiCalls, 0, "Dead Groq key must fail directly with provider=groq");
    assert.match(explainGroq401Json.error ?? "", /groq/i);

    // /api/chat: Groq 429 (rate limit) -> falls back to Gemini -> Gemini 401 -> reports provider=gemini ONLY
    groqMode = "429";
    geminiMode = "401";
    groqCalls = 0;
    geminiCalls = 0;
    const chatFallback401 = await chatPost(
      makeReq(
        "http://localhost/api/chat",
        {
          targetNode: SAMPLE_NODE,
          topology: { nodes: [SAMPLE_NODE], edges: [] },
          knownNodeIds: [],
          sourceChunks: SAMPLE_CHUNKS,
          recentMessages: [],
          question: "How does recursion terminate?",
        },
        { "x-user-groq-key": "limited_groq_key_1", "x-user-api-key": "dead_gem_key_chat_1" }
      )
    );
    const chatFallback401Json = (await chatFallback401.json()) as { provider?: string; error?: string; retryable?: boolean };
    assert.equal(chatFallback401.status, 401);
    assert.equal(chatFallback401Json.provider, "gemini");
    assert.equal(chatFallback401Json.retryable, false);
    assert.equal(groqCalls, 1);
    assert.equal(geminiCalls, 1);
    assert.equal(
      detectRejectedKeyProvider({
        status: chatFallback401.status,
        error: chatFallback401Json.error,
        provider: chatFallback401Json.provider,
      }),
      "gemini"
    );

    // /api/chat: Groq 429 + Gemini 429 -> NOT a dead key (detectRejectedKeyProvider === null)
    groqMode = "429";
    geminiMode = "429";
    const chatBoth429 = await chatPost(
      makeReq(
        "http://localhost/api/chat",
        {
          targetNode: SAMPLE_NODE,
          topology: { nodes: [SAMPLE_NODE], edges: [] },
          knownNodeIds: [],
          sourceChunks: SAMPLE_CHUNKS,
          recentMessages: [],
          question: "What is a base case?",
        },
        { "x-user-groq-key": "limited_groq_key_2", "x-user-api-key": "limited_gem_key_2" }
      )
    );
    const chatBoth429Json = (await chatBoth429.json()) as { error?: string; retryable?: boolean };
    assert.equal(chatBoth429.status, 429);
    assert.equal(chatBoth429Json.retryable, true);
    assert.equal(detectRejectedKeyProvider({ status: chatBoth429.status, error: chatBoth429Json.error }), null);

    // --- 2. Client helpers (postJsonWithRetry & postOcrBatchWithRetry) ---
    let clientAttempts = 0;
    globalThis.fetch = (async () => {
      clientAttempts += 1;
      return makeJsonResponse(
        { code: "GEMINI_401", provider: "gemini", error: "API key invalid", retryable: false },
        401
      );
    }) as typeof fetch;

    await assert.rejects(
      () =>
        postJsonWithRetry({
          url: "http://localhost/api/extract",
          apiKey: "dead_key",
          body: {},
          label: "Chunk 1/2",
        }),
      (err: unknown) => {
        assert.ok(err instanceof ApiKeyRejectedError);
        assert.equal(err.provider, "gemini");
        assert.equal(err.status, 401);
        assert.match(err.message, /Gemini/i);
        return true;
      }
    );
    assert.equal(clientAttempts, 1, "postJsonWithRetry must stop immediately on rejected key");

    clientAttempts = 0;
    await assert.rejects(
      () =>
        postOcrBatchWithRetry(
          [{ pageNumber: 1, mimeType: "image/jpeg", imageBase64: tinyJpegB64 }],
          "dead_key"
        ),
      (err: unknown) => {
        assert.ok(err instanceof ApiKeyRejectedError);
        assert.equal(err.provider, "gemini");
        return true;
      }
    );
    assert.equal(clientAttempts, 1, "postOcrBatchWithRetry must stop immediately on rejected key");

    // 429 -> retries and resolves without ever throwing ApiKeyRejectedError
    let retryCalls = 0;
    globalThis.fetch = (async () => {
      retryCalls += 1;
      if (retryCalls === 1) {
        return makeJsonResponse(
          { code: "RATE_LIMITED", error: "Slow down", retryable: true },
          429,
          { "Retry-After": "0.01" }
        );
      }
      return makeJsonResponse({ ok: true }, 200);
    }) as typeof fetch;

    const okAfter429 = await postJsonWithRetry<{ ok: boolean }>({
      url: "http://localhost/api/extract",
      apiKey: "good_key",
      body: {},
      label: "Chunk 1/1",
    });
    assert.equal(okAfter429.ok, true);
    assert.equal(retryCalls, 2);
  } finally {
    globalThis.fetch = origFetch;
    setGeminiPacerForTests(null);
    resetGeminiPacerForTests();
  }
}

async function testPreparedSaveResumeWithoutAiCalls() {
  const file = new File(["pdf-bytes-198p"], "big-198-pages.pdf", { type: "application/pdf" });
  const driveIndex: DriveIndex = {
    schemaVersion: 1,
    folderId: "main_folder",
    updatedAt: "2026-12-25T00:00:00.000Z",
    folders: {
      sub_folder: {
        id: "sub_folder",
        name: "Algorithms",
        createdAt: "2026-12-25T00:00:00.000Z",
        updatedAt: "2026-12-25T00:00:00.000Z",
      },
    },
    graphs: {},
  };

  // --- Scenario A: New 198-page upload expires during PDF lookup, then Resume saves cleanly ---
  const preparedNew: PreparedDriveSave = {
    mode: "new",
    graphId: "g_198",
    effectiveTitle: "Big 198 Page Notes",
    finalGraph: SAMPLE_GRAPH,
    finalChunks: SAMPLE_CHUNKS,
    nodeIdRedirects: {},
    primarySourceId: "src_1",
    fullPageRange: { startPage: 1, endPage: 198, totalDocumentPages: 198 },
    targetPdfFolderId: "sub_folder",
    pinnedSubjectFolderId: "sub_folder",
    uploadedPdf: null,
  };

  let tokenExpired = true;
  let pdfFindCalls = 0;
  let pdfUploadCalls = 0;
  let bundleCreateCalls = 0;

  const newDeps = {
    findPdfInFolderByName: async () => {
      pdfFindCalls += 1;
      if (tokenExpired) throw new DriveApiError("TOKEN_EXPIRED", "Expired", 401);
      return null;
    },
    uploadPdfToDrive: async () => {
      pdfUploadCalls += 1;
      if (tokenExpired) throw new DriveApiError("TOKEN_EXPIRED", "Expired", 401);
      return { id: "pdf_198_id" };
    },
    createGraphBundleInDrive: async (p: { graphId: string; title: string; subjectFolderId?: string }) => {
      bundleCreateCalls += 1;
      if (tokenExpired) throw new DriveApiError("TOKEN_EXPIRED", "Expired", 401);
      assert.equal(p.subjectFolderId, "sub_folder");
      return {
        index: {
          ...driveIndex,
          graphs: {
            [p.graphId]: {
              id: p.graphId,
              title: p.title,
              graphFileId: "gf",
              explanationsFileId: "ef",
              progressFileId: "pf",
              subjectFolderId: p.subjectFolderId,
              nodeCount: 1,
              understoodCount: 0,
              sourcePdfs: [],
              updatedAt: "2026-12-25T01:00:00.000Z",
            },
          },
        },
      };
    },
    downloadExistingGraphFile: async (): Promise<DriveGraphFile> => {
      throw new Error("Should not download existing graph for mode=new");
    },
    saveAttachedSliceBundle: async () => {
      throw new Error("Should not call attach save for mode=new");
    },
    runWithDriveErrorHandling: async <T,>(fn: () => Promise<T>) => fn(),
  };

  // Attempt 1 fails with TOKEN_EXPIRED before saving PDF
  await assert.rejects(
    () =>
      savePreparedGraphToDrive({
        prepared: preparedNew,
        file,
        folderId: "main_folder",
        indexFileId: "idx_1",
        driveIndex,
        deps: newDeps,
      }),
    (err: unknown) => err instanceof DriveApiError && err.code === "TOKEN_EXPIRED"
  );
  assert.equal(preparedNew.uploadedPdf, null);

  // User clicks Reconnect Drive -> token refreshed -> Resume calls savePreparedGraphToDrive directly
  tokenExpired = false;
  const savedNew = await savePreparedGraphToDrive({
    prepared: preparedNew,
    file,
    folderId: "main_folder",
    indexFileId: "idx_1",
    driveIndex,
    deps: newDeps,
  });
  assert.equal(savedNew.graphId, "g_198");
  assert.equal(pdfFindCalls, 2);
  assert.equal(pdfUploadCalls, 1);
  assert.equal(bundleCreateCalls, 1);
  assert.equal((preparedNew.uploadedPdf as { id: string } | null)?.id, "pdf_198_id");

  // --- Scenario B: PDF upload succeeds, createGraphBundleInDrive expires -> Resume skips re-uploading PDF ---
  const preparedAfterUpload: PreparedDriveSave = {
    ...preparedNew,
    graphId: "g_198_b",
    uploadedPdf: null,
  };
  let bUploadCalls = 0;
  let bBundleCalls = 0;
  let expireBundle = true;
  const bDeps = {
    ...newDeps,
    findPdfInFolderByName: async () => null,
    uploadPdfToDrive: async () => {
      bUploadCalls += 1;
      return { id: "pdf_already_uploaded" };
    },
    createGraphBundleInDrive: async (p: { graphId: string; title: string }) => {
      bBundleCalls += 1;
      if (expireBundle) throw new DriveApiError("TOKEN_EXPIRED", "Expired", 401);
      return { index: { ...driveIndex, updatedAt: "2026-12-25T02:00:00.000Z" } };
    },
  };

  await assert.rejects(
    () =>
      savePreparedGraphToDrive({
        prepared: preparedAfterUpload,
        file,
        folderId: "main_folder",
        indexFileId: "idx_1",
        driveIndex,
        deps: bDeps,
      }),
    (err: unknown) => err instanceof DriveApiError && err.code === "TOKEN_EXPIRED"
  );
  assert.equal(preparedAfterUpload.uploadedPdf?.id, "pdf_already_uploaded");

  expireBundle = false;
  await savePreparedGraphToDrive({
    prepared: preparedAfterUpload,
    file,
    folderId: "main_folder",
    indexFileId: "idx_1",
    driveIndex,
    deps: bDeps,
  });
  assert.equal(bUploadCalls, 1, "Resume must reuse already-uploaded PDF instead of uploading twice");
  assert.equal(bBundleCalls, 2);

  // --- Scenario C: Attach mode expires right before saveAttachedSliceBundle -> Resume saves cleanly ---
  const entry: DriveIndexGraphEntry = {
    id: "g_existing",
    title: "Existing",
    graphFileId: "gf_existing",
    explanationsFileId: "ef_existing",
    progressFileId: "pf_existing",
    nodeCount: 1,
    understoodCount: 0,
    sourcePdfs: [],
    updatedAt: "2026-12-25T00:00:00.000Z",
  };
  const preparedAttach: PreparedDriveSave = {
    mode: "attach",
    graphId: "g_existing",
    effectiveTitle: "Existing",
    finalGraph: SAMPLE_GRAPH,
    finalChunks: SAMPLE_CHUNKS,
    nodeIdRedirects: { old_n: "recursion" },
    primarySourceId: "src_2",
    fullPageRange: { startPage: 1, endPage: 198, totalDocumentPages: 198 },
    targetPdfFolderId: "main_folder",
    uploadedPdf: { id: "pdf_attach_id" },
  };
  let expireAttach = true;
  let attachSaveCalls = 0;
  const attachDeps = {
    ...newDeps,
    downloadExistingGraphFile: async (): Promise<DriveGraphFile> => ({
      schemaVersion: 1,
      id: "g_existing",
      title: "Existing",
      sourcePdfs: [],
      chunks: [],
      graph: SAMPLE_GRAPH,
      createdAt: "2026-12-25T00:00:00.000Z",
      updatedAt: "2026-12-25T00:00:00.000Z",
    }),
    saveAttachedSliceBundle: async () => {
      attachSaveCalls += 1;
      if (expireAttach) throw new DriveApiError("TOKEN_EXPIRED", "Expired", 401);
      return { index: { ...driveIndex, updatedAt: "2026-12-25T03:00:00.000Z" } };
    },
  };
  await assert.rejects(
    () =>
      savePreparedGraphToDrive({
        prepared: preparedAttach,
        file,
        folderId: "main_folder",
        indexFileId: "idx_1",
        driveIndex,
        targetEntry: entry,
        deps: attachDeps,
      }),
    (err: unknown) => err instanceof DriveApiError && err.code === "TOKEN_EXPIRED"
  );
  expireAttach = false;
  const savedAttach = await savePreparedGraphToDrive({
    prepared: preparedAttach,
    file,
    folderId: "main_folder",
    indexFileId: "idx_1",
    driveIndex,
    targetEntry: entry,
    deps: attachDeps,
  });
  assert.equal(savedAttach.graphId, "g_existing");
  assert.equal(attachSaveCalls, 2);
}

async function testUiWiringInvariants() {
  const cwd = process.cwd();
  const contextSrc = await fs.readFile(path.join(cwd, "src", "lib", "drive", "context.tsx"), "utf8");
  assert.ok(contextSrc.includes("geminiKeyVersion") && contextSrc.includes("groqKeyVersion"));
  assert.ok(contextSrc.includes("markGeminiKeyRejected") && contextSrc.includes("markGroqKeyRejected"));
  assert.ok(contextSrc.includes("skipPausedAction"));
  // Rejecting a key must NOT delete the saved file in appDataFolder
  const markGeminiBlock = contextSrc.slice(contextSrc.indexOf("const markGeminiKeyRejected"), contextSrc.indexOf("const markGroqKeyRejected"));
  assert.ok(!markGeminiBlock.includes("deleteSavedGeminiKey") && !markGeminiBlock.includes("setHasSavedGeminiKey(false)"));
  const markGroqBlock = contextSrc.slice(contextSrc.indexOf("const markGroqKeyRejected"), contextSrc.indexOf("const clearGeminiKey"));
  assert.ok(!markGroqBlock.includes("deleteSavedGroqKey") && !markGroqBlock.includes("setHasSavedGroqKey(false)"));

  const modalsSrc = await fs.readFile(path.join(cwd, "src", "components", "dashboard", "DashboardModals.tsx"), "utf8");
  assert.ok(modalsSrc.includes("Update API keys"));
  assert.ok(modalsSrc.includes("Reconnect Drive"));
  assert.ok(modalsSrc.includes("skipPausedAction: true"));
  assert.ok(modalsSrc.includes("preparedSave"));
  assert.ok(modalsSrc.includes("savePreparedGraphToDrive"));
  assert.ok(modalsSrc.includes("geminiKeyVersion"));
  assert.ok(modalsSrc.includes("Resume (save to Drive)"));
  assert.ok(modalsSrc.includes("markGeminiKeyRejected"));
  assert.ok(modalsSrc.includes("needsGeminiKey"));
  assert.ok(modalsSrc.includes("!resumeState.preparedSave && !geminiApiKey"));

  const viewerSrc = await fs.readFile(path.join(cwd, "src", "components", "atlas", "AtlasViewer.tsx"), "utf8");
  assert.ok(viewerSrc.includes("geminiKeyVersion") && viewerSrc.includes("groqKeyVersion"));
  assert.ok(viewerSrc.includes("shouldClearErrorOnKeyUpdate"));
  assert.ok(viewerSrc.includes("explainErrorProvider"));

  const atlasPageSrc = await fs.readFile(path.join(cwd, "src", "app", "atlas", "[id]", "page.tsx"), "utf8");
  assert.ok(atlasPageSrc.includes("markGeminiKeyRejected") && atlasPageSrc.includes("markGroqKeyRejected"));
  assert.ok(atlasPageSrc.includes("chatErrorProviderByConcept"));
  assert.ok(atlasPageSrc.includes("shouldClearErrorOnKeyUpdate"));

  const readingSrc = await fs.readFile(path.join(cwd, "src", "components", "panel", "ReadingPanel.tsx"), "utf8");
  assert.ok(readingSrc.includes("detectRejectedKeyFromText"));
  assert.ok(readingSrc.includes("Update API keys"));

  const chatSrc = await fs.readFile(path.join(cwd, "src", "components", "panel", "ConceptChat.tsx"), "utf8");
  assert.ok(chatSrc.includes("detectRejectedKeyFromText"));
  assert.ok(chatSrc.includes("Update API keys"));

  const portalSrc = await fs.readFile(path.join(cwd, "src", "components", "ui", "ModalPortal.tsx"), "utf8");
  assert.ok(portalSrc.includes("modalStack") && portalSrc.includes("isTopModal"));
}

async function testReconnectDriveKeyGuards() {
  interface HookSlot {
    value?: unknown;
    deps?: unknown[];
    cleanup?: (() => void) | void;
    hasMounted?: boolean;
  }

  class MiniHarness {
    private slots: HookSlot[] = [];
    private cursor = 0;
    private pendingEffects: Array<{ slot: HookSlot; fn: () => (() => void) | void }> = [];
    private rerenderQueued = false;
    public lastValue!: DriveContextValue;

    private depsEqual(a?: unknown[], b?: unknown[]): boolean {
      if (!a || !b || a.length !== b.length) return false;
      for (let i = 0; i < a.length; i++) if (!Object.is(a[i], b[i])) return false;
      return true;
    }

    private makeDispatcher() {
      const self = this;
      const nextSlot = (): HookSlot => {
        const idx = self.cursor++;
        if (!self.slots[idx]) self.slots[idx] = {};
        return self.slots[idx];
      };
      return {
        useState<T>(init: T | (() => T)): [T, (u: T | ((prev: T) => T)) => void] {
          const slot = nextSlot();
          if (!("value" in slot)) slot.value = typeof init === "function" ? (init as () => T)() : init;
          const setState = (updater: T | ((prev: T) => T)) => {
            const prev = slot.value as T;
            const next = typeof updater === "function" ? (updater as (p: T) => T)(prev) : updater;
            if (!Object.is(prev, next)) {
              slot.value = next;
              self.render();
            }
          };
          return [slot.value as T, setState];
        },
        useRef<T>(init: T): { current: T } {
          const slot = nextSlot();
          if (!("value" in slot)) slot.value = { current: init };
          return slot.value as { current: T };
        },
        useMemo<T>(fn: () => T, deps: unknown[]): T {
          const slot = nextSlot();
          if (!self.depsEqual(slot.deps, deps)) {
            slot.value = fn();
            slot.deps = deps;
          }
          return slot.value as T;
        },
        useCallback<T extends (...args: never[]) => unknown>(fn: T, deps: unknown[]): T {
          const slot = nextSlot();
          if (!self.depsEqual(slot.deps, deps)) {
            slot.value = fn;
            slot.deps = deps;
          }
          return slot.value as T;
        },
        useEffect(fn: () => (() => void) | void, deps?: unknown[]): void {
          const slot = nextSlot();
          if (!slot.hasMounted || !self.depsEqual(slot.deps, deps)) {
            slot.deps = deps;
            slot.hasMounted = true;
            self.pendingEffects.push({ slot, fn });
          }
        },
        useContext<T>(ctx: React.Context<T>): T {
          return (ctx as unknown as { _currentValue: T })._currentValue;
        },
      };
    }

    public render(): DriveContextValue {
      if (this.rerenderQueued) return this.lastValue;
      this.rerenderQueued = true;
      try {
        const internals = (React as unknown as {
          __CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE: { H: unknown };
        }).__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;
        const prevH = internals.H;
        this.cursor = 0;
        this.pendingEffects = [];
        internals.H = this.makeDispatcher();
        let el: React.ReactElement;
        try {
          el = DriveProvider({ children: null }) as React.ReactElement;
        } finally {
          internals.H = prevH;
        }
        this.lastValue = (el.props as { value: DriveContextValue }).value;
        const effects = this.pendingEffects;
        this.pendingEffects = [];
        this.rerenderQueued = false;
        for (const eff of effects) {
          if (typeof eff.slot.cleanup === "function") eff.slot.cleanup();
          eff.slot.cleanup = eff.fn();
        }
        return this.lastValue;
      } finally {
        this.rerenderQueued = false;
      }
    }
  }

  const makeStorage = () => {
    const data = new Map<string, string>();
    return {
      getItem: (k: string) => data.get(k) ?? null,
      setItem: (k: string, v: string) => void data.set(k, v),
      removeItem: (k: string) => void data.delete(k),
      clear: () => void data.clear(),
    };
  };
  const flush = async () => {
    for (let i = 0; i < 8; i++) await Promise.resolve();
    await new Promise((r) => setTimeout(r, 15));
  };

  const g = globalThis as unknown as Record<string, unknown>;
  const savedGlobals = {
    window: g.window,
    localStorage: g.localStorage,
    sessionStorage: g.sessionStorage,
    document: g.document,
    fetch: globalThis.fetch,
    clientId: process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID,
    pickerKey: process.env.NEXT_PUBLIC_GOOGLE_PICKER_API_KEY,
    appId: process.env.NEXT_PUBLIC_GOOGLE_APP_ID,
  };

  try {
    process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID = "client_id_test";
    process.env.NEXT_PUBLIC_GOOGLE_PICKER_API_KEY = "picker_key_test";
    process.env.NEXT_PUBLIC_GOOGLE_APP_ID = "app_id_test";

    const localStore = makeStorage();
    const sessionStore = makeStorage();
    let grantedScope =
      "https://www.googleapis.com/auth/drive.file https://www.googleapis.com/auth/drive.appdata";
    let hasIndexFile = false; // forces driveIndex === null to exercise the exact fixed branch
    let deleteCalls = 0;
    let gemAppDataReads = 0;
    let groqAppDataReads = 0;

    const appDataFiles = new Map<string, string>([
      ["gem_key_file", JSON.stringify({ schemaVersion: 1, apiKey: "OLD_SAVED_GEM", updatedAt: "2026-12-25T00:00:00Z" })],
      ["groq_key_file", JSON.stringify({ schemaVersion: 1, apiKey: "OLD_SAVED_GROQ", updatedAt: "2026-12-25T00:00:00Z" })],
    ]);

    g.window = {
      localStorage: localStore,
      sessionStorage: sessionStore,
      location: { pathname: "/dashboard" },
      google: {
        accounts: {
          oauth2: {
            initTokenClient: (cfg: { callback: (resp: unknown) => void }) => ({
              requestAccessToken: () =>
                setTimeout(
                  () => cfg.callback({ access_token: "tok_acct_a", expires_in: 3600, scope: grantedScope }),
                  0
                ),
            }),
            revoke: (_t: string, cb?: () => void) => cb?.(),
          },
        },
      },
    };
    g.localStorage = localStore;
    g.sessionStorage = sessionStore;
    g.document = {
      querySelector: () => ({ addEventListener: () => {}, removeEventListener: () => {} }),
      createElement: () => ({ setAttribute: () => {}, addEventListener: () => {} }),
      head: { appendChild: () => {} },
    };

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? "GET").toUpperCase();

      if (url.endsWith("/api/verify-key") || url.endsWith("/api/verify-groq-key")) {
        return makeJsonResponse({ valid: true }, 200);
      }
      if (url.includes("/drive/v3/about")) {
        return makeJsonResponse({ user: { permissionId: "perm_A", emailAddress: "student@example.edu" } }, 200);
      }
      if (url.includes("/drive/v3/files/folder_a")) {
        return makeJsonResponse({ id: "folder_a", name: "Star Atlas", mimeType: "application/vnd.google-apps.folder", trashed: false }, 200);
      }
      if (url.includes("spaces=appDataFolder")) {
        const files: Array<{ id: string; name: string; mimeType: string }> = [];
        if (url.includes("gemini-key.json") && appDataFiles.has("gem_key_file")) {
          files.push({ id: "gem_key_file", name: "gemini-key.json", mimeType: "application/json" });
        }
        if (url.includes("groq-key.json") && appDataFiles.has("groq_key_file")) {
          files.push({ id: "groq_key_file", name: "groq-key.json", mimeType: "application/json" });
        }
        return makeJsonResponse({ files }, 200);
      }
      if (url.includes("/drive/v3/files/gem_key_file")) {
        if (method === "DELETE") {
          deleteCalls += 1;
          appDataFiles.delete("gem_key_file");
          return new Response(null, { status: 204 });
        }
        gemAppDataReads += 1;
        return new Response(appDataFiles.get("gem_key_file") ?? "", { status: 200 });
      }
      if (url.includes("/drive/v3/files/groq_key_file")) {
        if (method === "DELETE") {
          deleteCalls += 1;
          appDataFiles.delete("groq_key_file");
          return new Response(null, { status: 204 });
        }
        groqAppDataReads += 1;
        return new Response(appDataFiles.get("groq_key_file") ?? "", { status: 200 });
      }
      if (url.includes("/drive/v3/files/idx_a")) {
        return makeJsonResponse({ schemaVersion: 1, folderId: "folder_a", updatedAt: "2026-12-25T00:00:00Z", graphs: {} }, 200);
      }
      if (url.includes("/drive/v3/files?q=") || url.includes("/drive/v3/files?")) {
        const decodedUrl = decodeURIComponent(url);
        if (hasIndexFile && decodedUrl.includes("role") && decodedUrl.includes("'index'")) {
          return makeJsonResponse({ files: [{ id: "idx_a", name: "index.json", mimeType: "application/json" }] }, 200);
        }
        return makeJsonResponse({ files: [] }, 200);
      }
      throw new Error(`Unexpected fetch in DriveProvider guard test: ${method} ${url}`);
    }) as typeof fetch;

    // --- Sub-case 1: driveIndex === null, rejected saved keys stay unused on reconnect ---
    const h1 = new MiniHarness();
    h1.render();
    await flush();
    await h1.lastValue.signIn();
    await flush();
    assert.equal(h1.lastValue.driveIndex, null);
    assert.equal(h1.lastValue.geminiApiKey, "OLD_SAVED_GEM");
    assert.equal(h1.lastValue.groqApiKey, "OLD_SAVED_GROQ");

    h1.lastValue.markGeminiKeyRejected();
    h1.lastValue.markGroqKeyRejected();
    await flush();
    const gemReadsBefore = gemAppDataReads;
    const groqReadsBefore = groqAppDataReads;

    await h1.lastValue.reconnectDrive();
    await flush();
    assert.equal(h1.lastValue.geminiApiKey, null, "Rejected Gemini saved key must NOT reload when driveIndex is null");
    assert.equal(h1.lastValue.groqApiKey, null, "Rejected Groq saved key must NOT reload when driveIndex is null");
    assert.equal(gemAppDataReads, gemReadsBefore);
    assert.equal(groqAppDataReads, groqReadsBefore);
    assert.equal(deleteCalls, 0);

    // --- Sub-case 2: driveIndex === null, newer unremembered keys are NOT overwritten on reconnect ---
    const gemV0 = h1.lastValue.geminiKeyVersion;
    const groqV0 = h1.lastValue.groqKeyVersion;
    await h1.lastValue.verifyAndSaveGeminiKey("NEW_VALID_GEM", { remember: false });
    await h1.lastValue.verifyAndSaveGroqKey("NEW_VALID_GROQ", { remember: false });
    await flush();
    assert.equal(h1.lastValue.geminiKeyVersion, gemV0 + 1);
    assert.equal(h1.lastValue.groqKeyVersion, groqV0 + 1);

    await h1.lastValue.reconnectDrive();
    await flush();
    assert.equal(h1.lastValue.geminiApiKey, "NEW_VALID_GEM", "Newer in-memory Gemini key must NOT be overwritten");
    assert.equal(h1.lastValue.groqApiKey, "NEW_VALID_GROQ", "Newer in-memory Groq key must NOT be overwritten");
    assert.ok(appDataFiles.get("gem_key_file")?.includes("OLD_SAVED_GEM"));
    assert.ok(appDataFiles.get("groq_key_file")?.includes("OLD_SAVED_GROQ"));

    // --- Sub-case 3: driveIndex === null, nothing rejected & no newer key -> saved keys DO load when scope granted ---
    grantedScope = "https://www.googleapis.com/auth/drive.file";
    const h2 = new MiniHarness();
    h2.render();
    await flush();
    await h2.lastValue.signIn();
    await flush();
    assert.equal(h2.lastValue.driveIndex, null);
    assert.equal(h2.lastValue.geminiApiKey, null);
    assert.equal(h2.lastValue.groqApiKey, null);

    grantedScope =
      "https://www.googleapis.com/auth/drive.file https://www.googleapis.com/auth/drive.appdata";
    await h2.lastValue.reconnectDrive();
    await flush();
    assert.equal(h2.lastValue.geminiApiKey, "OLD_SAVED_GEM", "Saved Gemini key should load normally when nothing was rejected");
    assert.equal(h2.lastValue.groqApiKey, "OLD_SAVED_GROQ", "Saved Groq key should load normally when nothing was rejected");

    // --- Sub-case 4: driveIndex loaded -> skipPausedAction skips auto-retry, default reconnect still retries ---
    hasIndexFile = true;
    const h3 = new MiniHarness();
    h3.render();
    await flush();
    await h3.lastValue.signIn();
    await flush();
    assert.ok(h3.lastValue.driveIndex !== null, "Mock must match role='index' query cleanly");
    let pausedCount = 0;
    await assert.rejects(() =>
      h3.lastValue.runWithDriveErrorHandling(async () => {
        pausedCount += 1;
        if (pausedCount === 1) throw new DriveApiError("TOKEN_EXPIRED", "Expired", 401);
        return "ok";
      })
    );
    await flush();
    await h3.lastValue.reconnectDrive({ skipPausedAction: true });
    await flush();
    assert.equal(pausedCount, 1);

    let pausedCount2 = 0;
    await assert.rejects(() =>
      h3.lastValue.runWithDriveErrorHandling(async () => {
        pausedCount2 += 1;
        if (pausedCount2 === 1) throw new DriveApiError("TOKEN_EXPIRED", "Expired", 401);
        return "ok";
      })
    );
    await flush();
    await h3.lastValue.reconnectDrive();
    await flush();
    assert.equal(pausedCount2, 2);
  } finally {
    g.window = savedGlobals.window;
    g.localStorage = savedGlobals.localStorage;
    g.sessionStorage = savedGlobals.sessionStorage;
    g.document = savedGlobals.document;
    globalThis.fetch = savedGlobals.fetch;
    process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID = savedGlobals.clientId;
    process.env.NEXT_PUBLIC_GOOGLE_PICKER_API_KEY = savedGlobals.pickerKey;
    process.env.NEXT_PUBLIC_GOOGLE_APP_ID = savedGlobals.appId;
  }
}

async function main() {
  testKeyErrorClassification();
  await testApiRoutesAndClients();
  await testPreparedSaveResumeWithoutAiCalls();
  await testReconnectDriveKeyGuards();
  await testUiWiringInvariants();
  console.log("ALL KEY REJECTION, AUTO-CLEAR & DRIVE RECONNECT RESUME TESTS PASSED");
}

void main();
