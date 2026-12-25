import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  clearMemoryAccessToken,
  setMemoryAccessToken,
} from "../src/lib/drive/auth";
import {
  clearResumableUploadSession,
  DriveApiError,
  getResumableUploadSession,
  makeResumableUploadKey,
  parseDriveRangeNextOffset,
  setDriveTokenExpiredHandler,
  uploadPdfToDrive,
  type ResumablePdfUploadSession,
  type UploadPdfProgressInfo,
} from "../src/lib/drive/client";
import {
  attachBeforeUnloadGuard,
  savePreparedGraphToDrive,
  shouldWarnBeforeUnload,
  type PreparedDriveSave,
} from "../src/lib/upload-helpers";

const CHUNK_256K = 256 * 1024;
const FOLDER_ID = "folder_stage_d3_123";

function makeFakePdf(sizeBytes: number, name = "notes.pdf", lastModified = 1_700_000_000_000): File {
  const bytes = new Uint8Array(sizeBytes);
  bytes.fill(65);
  return new File([bytes], name, { type: "application/pdf", lastModified });
}

function getHeader(headers: HeadersInit | undefined, name: string): string | null {
  if (!headers) return null;
  if (headers instanceof Headers) return headers.get(name);
  if (Array.isArray(headers)) {
    const found = headers.find(([k]) => k.toLowerCase() === name.toLowerCase());
    return found ? found[1] : null;
  }
  const key = Object.keys(headers).find((k) => k.toLowerCase() === name.toLowerCase());
  return key ? String(headers[key]) : null;
}

function testParseRangeAndHelpers(): void {
  const total = CHUNK_256K * 3;
  assert.equal(parseDriveRangeNextOffset(null, total), 0);
  assert.equal(parseDriveRangeNextOffset("", total), 0);
  assert.equal(parseDriveRangeNextOffset("invalid", total), 0);
  assert.equal(parseDriveRangeNextOffset("bytes=0-262143", total), 262_144);
  assert.equal(parseDriveRangeNextOffset("BYTES=0-524287", total), 524_288);
  assert.equal(parseDriveRangeNextOffset(`bytes=0-${total + 999}`, total), total);
  console.log("PASS: parseDriveRangeNextOffset edge cases");
}

async function testChunkedResumableUploadSuccess(): Promise<void> {
  const originalFetch = globalThis.fetch;
  clearResumableUploadSession();
  setMemoryAccessToken("token_initial_valid", 3600, false);

  const fileSize = CHUNK_256K * 2 + 12_345; // 3 chunks (2 full 256 KiB + trailing remainder)
  const file = makeFakePdf(fileSize, "multi.pdf");
  const sessionUrl = "https://www.googleapis.com/upload/drive/v3/files?upload_id=sess_multi";
  const calls: Array<{ url: string; method: string; contentRange: string | null; bodyLen: number }> = [];
  const progressEvents: UploadPdfProgressInfo[] = [];
  let savedParents: string[] | undefined;

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";

    if (url.includes("uploadType=resumable") && method === "POST") {
      const meta = JSON.parse(String(init?.body ?? "{}")) as { parents?: string[] };
      savedParents = meta.parents;
      return new Response(null, { status: 200, headers: { Location: sessionUrl } });
    }

    const contentRange = getHeader(init?.headers, "Content-Range");
    const bodyLen = init?.body instanceof Blob ? init.body.size : 0;
    calls.push({ url, method, contentRange, bodyLen });

    if (calls.length === 1) {
      assert.equal(contentRange, `bytes 0-${CHUNK_256K - 1}/${fileSize}`);
      assert.equal(bodyLen, CHUNK_256K);
      return new Response(null, { status: 308, headers: { Range: `bytes=0-${CHUNK_256K - 1}` } });
    }
    if (calls.length === 2) {
      assert.equal(contentRange, `bytes ${CHUNK_256K}-${CHUNK_256K * 2 - 1}/${fileSize}`);
      assert.equal(bodyLen, CHUNK_256K);
      return new Response(null, { status: 308, headers: { Range: `bytes=0-${CHUNK_256K * 2 - 1}` } });
    }
    assert.equal(contentRange, `bytes ${CHUNK_256K * 2}-${fileSize - 1}/${fileSize}`);
    assert.equal(bodyLen, 12_345);
    return new Response(
      JSON.stringify({ id: "drive_file_multi", name: "multi.pdf", mimeType: "application/pdf" }),
      { status: 200, headers: { "Content-Type": "application/json" } }
    );
  }) as typeof fetch;

  try {
    const result = await uploadPdfToDrive({
      file,
      folderId: FOLDER_ID,
      graphId: "g1",
      sourceId: "s1",
      chunkSizeBytes: CHUNK_256K,
      resumableThresholdBytes: 1024,
      onProgress: (_pct, info) => {
        if (info) progressEvents.push(info);
      },
    });
    assert.equal(result.id, "drive_file_multi");
    assert.deepEqual(savedParents, [FOLDER_ID], "Must preserve parents: [folderId]");
    assert.equal(calls.length, 3);
    assert.equal(getResumableUploadSession(makeResumableUploadKey(file, FOLDER_ID)), null);
    assert.equal(progressEvents[progressEvents.length - 1]?.percent, 100);
    console.log("PASS: Chunked resumable upload succeeds across 3 chunks");
  } finally {
    globalThis.fetch = originalFetch;
    clearMemoryAccessToken();
    clearResumableUploadSession();
  }
}

async function testResumeAfter503With308RangeProbe(): Promise<void> {
  const originalFetch = globalThis.fetch;
  clearResumableUploadSession();
  setMemoryAccessToken("token_valid_503", 3600, false);

  const fileSize = CHUNK_256K * 3;
  const file = makeFakePdf(fileSize, "interrupted503.pdf");
  const sessionUrl = "https://www.googleapis.com/upload/drive/v3/files?upload_id=sess_503";
  let trackedSession: ResumablePdfUploadSession | null = null;
  const putRanges: Array<string | null> = [];
  let attemptPhase = 1;

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";

    if (url.includes("uploadType=resumable") && method === "POST") {
      return new Response(null, { status: 200, headers: { Location: sessionUrl } });
    }

    const range = getHeader(init?.headers, "Content-Range");
    putRanges.push(range);

    if (attemptPhase === 1) {
      if (range === `bytes 0-${CHUNK_256K - 1}/${fileSize}`) {
        return new Response(null, { status: 308, headers: { Range: `bytes=0-${CHUNK_256K - 1}` } });
      }
      // Transient 503 on chunk 2
      return new Response(JSON.stringify({ error: { message: "Backend error" } }), { status: 503 });
    }

    // Attempt 2: Probe must send `bytes */<total>` and report chunk 1 confirmed
    if (range === `bytes */${fileSize}`) {
      return new Response(null, { status: 308, headers: { Range: `bytes=0-${CHUNK_256K - 1}` } });
    }
    if (range === `bytes ${CHUNK_256K}-${CHUNK_256K * 2 - 1}/${fileSize}`) {
      return new Response(null, { status: 308, headers: { Range: `bytes=0-${CHUNK_256K * 2 - 1}` } });
    }
    if (range === `bytes ${CHUNK_256K * 2}-${fileSize - 1}/${fileSize}`) {
      return new Response(
        JSON.stringify({ id: "drive_file_503", name: "interrupted503.pdf", mimeType: "application/pdf" }),
        { status: 201, headers: { "Content-Type": "application/json" } }
      );
    }
    throw new Error(`Unexpected Content-Range: ${range}`);
  }) as typeof fetch;

  try {
    await assert.rejects(() =>
      uploadPdfToDrive({
        file,
        folderId: FOLDER_ID,
        graphId: "g2",
        sourceId: "s2",
        chunkSizeBytes: CHUNK_256K,
        resumableThresholdBytes: 1024,
        onResumableSessionChange: (s) => {
          trackedSession = s;
        },
      })
    );
    assert.ok(trackedSession !== null, "Session must stay saved after 503");
    assert.equal((trackedSession as ResumablePdfUploadSession).bytesUploaded, CHUNK_256K);

    attemptPhase = 2;
    const seenResuming: boolean[] = [];
    const uploaded = await uploadPdfToDrive({
      file,
      folderId: FOLDER_ID,
      graphId: "g2",
      sourceId: "s2",
      chunkSizeBytes: CHUNK_256K,
      resumableThresholdBytes: 1024,
      resumableSession: trackedSession,
      onResumableSessionChange: (s) => {
        trackedSession = s;
      },
      onProgress: (_pct, info) => {
        if (info) seenResuming.push(info.resuming);
      },
    });
    assert.equal(uploaded.id, "drive_file_503");
    assert.equal(trackedSession, null);
    assert.ok(seenResuming.includes(true), "Must indicate resuming during progress callback");
    assert.deepEqual(putRanges, [
      `bytes 0-${CHUNK_256K - 1}/${fileSize}`,
      `bytes ${CHUNK_256K}-${CHUNK_256K * 2 - 1}/${fileSize}`, // failed 503
      `bytes */${fileSize}`, // probe
      `bytes ${CHUNK_256K}-${CHUNK_256K * 2 - 1}/${fileSize}`, // resumed here, NOT byte 0!
      `bytes ${CHUNK_256K * 2}-${fileSize - 1}/${fileSize}`,
    ]);
    console.log("PASS: Interruption + 308 Range probe resumes from exact next byte offset");
  } finally {
    globalThis.fetch = originalFetch;
    clearMemoryAccessToken();
    clearResumableUploadSession();
  }
}

async function testResumeAfter401ReconnectDrive(): Promise<void> {
  const originalFetch = globalThis.fetch;
  clearResumableUploadSession();
  setMemoryAccessToken("token_old_expiring", 3600, false);

  let expiredCallbackFired = 0;
  setDriveTokenExpiredHandler(() => {
    expiredCallbackFired += 1;
  });

  const fileSize = CHUNK_256K * 2;
  const file = makeFakePdf(fileSize, "reconnect.pdf");
  const sessionUrl = "https://www.googleapis.com/upload/drive/v3/files?upload_id=sess_401";
  let trackedSession: ResumablePdfUploadSession | null = null;
  let initCount = 0;
  const authHeadersOnResume: Array<string | null> = [];
  let reconnected = false;

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    const auth = getHeader(init?.headers, "Authorization");
    const range = getHeader(init?.headers, "Content-Range");

    if (url.includes("uploadType=resumable") && method === "POST") {
      initCount += 1;
      return new Response(null, { status: 200, headers: { Location: sessionUrl } });
    }

    if (!reconnected) {
      if (range === `bytes 0-${CHUNK_256K - 1}/${fileSize}`) {
        return new Response(null, { status: 308, headers: { Range: `bytes=0-${CHUNK_256K - 1}` } });
      }
      // 401 on chunk 2
      return new Response(JSON.stringify({ error: { message: "Invalid Credentials" } }), { status: 401 });
    }

    authHeadersOnResume.push(auth);
    assert.equal(auth, "Bearer token_fresh_after_reconnect");

    if (range === `bytes */${fileSize}`) {
      return new Response(null, { status: 308, headers: { Range: `bytes=0-${CHUNK_256K - 1}` } });
    }
    if (range === `bytes ${CHUNK_256K}-${fileSize - 1}/${fileSize}`) {
      return new Response(
        JSON.stringify({ id: "drive_file_401", name: "reconnect.pdf", mimeType: "application/pdf" }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }
    throw new Error(`Unexpected Content-Range after reconnect: ${range}`);
  }) as typeof fetch;

  try {
    await assert.rejects(
      () =>
        uploadPdfToDrive({
          file,
          folderId: FOLDER_ID,
          graphId: "g3",
          sourceId: "s3",
          chunkSizeBytes: CHUNK_256K,
          resumableThresholdBytes: 1024,
          onResumableSessionChange: (s) => {
            trackedSession = s;
          },
        }),
      (err: unknown) => {
        assert.ok(err instanceof DriveApiError);
        assert.equal(err.code, "TOKEN_EXPIRED");
        return true;
      }
    );

    assert.equal(expiredCallbackFired, 1);
    assert.ok(trackedSession !== null);
    assert.equal((trackedSession as ResumablePdfUploadSession).sessionUrl, sessionUrl);

    // Simulate Reconnect Drive giving a fresh token
    reconnected = true;
    setMemoryAccessToken("token_fresh_after_reconnect", 3600, false);

    const res = await uploadPdfToDrive({
      file,
      folderId: FOLDER_ID,
      graphId: "g3",
      sourceId: "s3",
      chunkSizeBytes: CHUNK_256K,
      resumableThresholdBytes: 1024,
      resumableSession: trackedSession,
      onResumableSessionChange: (s) => {
        trackedSession = s;
      },
    });
    assert.equal(res.id, "drive_file_401");
    assert.equal(initCount, 1, "Must reuse the exact same session URI after Reconnect Drive");
    assert.equal(authHeadersOnResume.length, 2); // probe + remaining chunk
    assert.equal(trackedSession, null);
    console.log("PASS: 401 -> Reconnect Drive resumes same session URI with new token");
  } finally {
    globalThis.fetch = originalFetch;
    setDriveTokenExpiredHandler(null);
    clearMemoryAccessToken();
    clearResumableUploadSession();
  }
}

async function testProbeCompletedAndExpiredRecovery(): Promise<void> {
  const originalFetch = globalThis.fetch;
  clearResumableUploadSession();
  setMemoryAccessToken("token_probe", 3600, false);

  const fileSize = CHUNK_256K * 2;
  const file = makeFakePdf(fileSize, "probe.pdf");
  const key = makeResumableUploadKey(file, FOLDER_ID);

  // A. Probe returns 200 -> treat as already complete, zero chunk PUTs
  let chunkCalls = 0;
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    const range = getHeader(init?.headers, "Content-Range");
    if (range === `bytes */${fileSize}`) {
      return new Response(
        JSON.stringify({ id: "already_done_id", name: "probe.pdf", mimeType: "application/pdf" }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }
    chunkCalls += 1;
    throw new Error("Should not upload chunks when probe reports completed");
  }) as typeof fetch;

  try {
    const done = await uploadPdfToDrive({
      file,
      folderId: FOLDER_ID,
      graphId: "g4",
      sourceId: "s4",
      chunkSizeBytes: CHUNK_256K,
      resumableThresholdBytes: 1024,
      resumableSession: {
        uploadKey: key,
        sessionUrl: "https://www.googleapis.com/upload/drive/v3/files?upload_id=done",
        totalBytes: fileSize,
        bytesUploaded: CHUNK_256K,
      },
    });
    assert.equal(done.id, "already_done_id");
    assert.equal(chunkCalls, 0);

    // B. Probe returns 410 (expired) -> clears stale session, checks duplicates, starts fresh session
    let dupCheckCount = 0;
    let freshInitCount = 0;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const range = getHeader(init?.headers, "Content-Range");
      if (url.includes("stale_410") && range === `bytes */${fileSize}`) {
        return new Response(null, { status: 410 });
      }
      if (url.includes("uploadType=resumable")) {
        freshInitCount += 1;
        return new Response(null, {
          status: 200,
          headers: { Location: "https://www.googleapis.com/upload/drive/v3/files?upload_id=fresh_after_410" },
        });
      }
      if (url.includes("fresh_after_410") && range === `bytes 0-${CHUNK_256K - 1}/${fileSize}`) {
        return new Response(null, { status: 308, headers: { Range: `bytes=0-${CHUNK_256K - 1}` } });
      }
      if (url.includes("fresh_after_410") && range === `bytes ${CHUNK_256K}-${fileSize - 1}/${fileSize}`) {
        return new Response(
          JSON.stringify({ id: "fresh_uploaded_id", name: "probe.pdf", mimeType: "application/pdf" }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      throw new Error(`Unexpected fetch: ${url} ${range}`);
    }) as typeof fetch;

    const fresh = await uploadPdfToDrive({
      file,
      folderId: FOLDER_ID,
      graphId: "g4",
      sourceId: "s4",
      chunkSizeBytes: CHUNK_256K,
      resumableThresholdBytes: 1024,
      resumableSession: {
        uploadKey: key,
        sessionUrl: "https://www.googleapis.com/upload/drive/v3/files?upload_id=stale_410",
        totalBytes: fileSize,
        bytesUploaded: CHUNK_256K,
      },
      onFindExistingPdf: async () => {
        dupCheckCount += 1;
        return null;
      },
    });
    assert.equal(dupCheckCount, 1, "Duplicate-PDF check must run after 404/410 recovery");
    assert.equal(freshInitCount, 1);
    assert.equal(fresh.id, "fresh_uploaded_id");

    console.log("PASS: Already-completed probe (200) and expired session (410) clean recovery");
  } finally {
    globalThis.fetch = originalFetch;
    clearMemoryAccessToken();
    clearResumableUploadSession();
  }
}

async function testSavePreparedGraphPreservesSession(): Promise<void> {
  const file = makeFakePdf(CHUNK_256K * 2, "bundle.pdf");
  const prepared: PreparedDriveSave = {
    mode: "new",
    graphId: "g5",
    effectiveTitle: "Bundle Test",
    finalGraph: { nodes: [], edges: [] },
    finalChunks: [],
    nodeIdRedirects: {},
    primarySourceId: "s5",
    fullPageRange: { startPage: 1, endPage: 2, totalDocumentPages: 2 },
    targetPdfFolderId: FOLDER_ID,
    pinnedSubjectFolderId: FOLDER_ID,
    uploadedPdf: null,
  };

  let findCalls = 0;
  let uploadCalls = 0;
  const savedSession: ResumablePdfUploadSession = {
    uploadKey: makeResumableUploadKey(file, FOLDER_ID),
    sessionUrl: "https://www.googleapis.com/upload/drive/v3/files?upload_id=sess_helper",
    totalBytes: file.size,
    bytesUploaded: CHUNK_256K,
  };

  const deps = {
    findPdfInFolderByName: async () => {
      findCalls += 1;
      return null;
    },
    uploadPdfToDrive: async (p: Parameters<typeof uploadPdfToDrive>[0]) => {
      uploadCalls += 1;
      if (uploadCalls === 1) {
        p.onResumableSessionChange?.(savedSession);
        throw new DriveApiError("TOKEN_EXPIRED", "Expired", 401);
      }
      assert.deepEqual(p.resumableSession, savedSession, "Resume must pass saved session back");
      p.onResumableSessionChange?.(null);
      return { id: "pdf_resumed_ok" };
    },
    createGraphBundleInDrive: async () => ({
      index: { schemaVersion: 1 as const, folderId: FOLDER_ID, updatedAt: new Date().toISOString(), graphs: {} },
    }),
    downloadExistingGraphFile: async () => {
      throw new Error("not used");
    },
    saveAttachedSliceBundle: async () => {
      throw new Error("not used");
    },
    runWithDriveErrorHandling: async <T,>(fn: () => Promise<T>) => fn(),
  };

  await assert.rejects(() =>
    savePreparedGraphToDrive({
      prepared,
      file,
      folderId: FOLDER_ID,
      indexFileId: "idx1",
      driveIndex: { schemaVersion: 1, folderId: FOLDER_ID, updatedAt: "", graphs: {} },
      deps,
    })
  );
  assert.deepEqual(prepared.resumableUploadSession, savedSession);
  assert.equal(findCalls, 1);

  const saved = await savePreparedGraphToDrive({
    prepared,
    file,
    folderId: FOLDER_ID,
    indexFileId: "idx1",
    driveIndex: { schemaVersion: 1, folderId: FOLDER_ID, updatedAt: "", graphs: {} },
    deps,
  });
  assert.equal(saved.graphId, "g5");
  assert.equal(findCalls, 1, "Must probe saved session URI instead of repeating folder listing");
  assert.equal(prepared.resumableUploadSession, null);
  assert.equal(prepared.uploadedPdf?.id, "pdf_resumed_ok");
  console.log("PASS: savePreparedGraphToDrive preserves & clears resumable session cleanly");
}

function testBeforeUnloadGuardAndWiring(): void {
  assert.equal(shouldWarnBeforeUnload({ running: false, hasInterruptedDriveUpload: false }), false);
  assert.equal(shouldWarnBeforeUnload({ running: true, hasInterruptedDriveUpload: false }), true);
  assert.equal(shouldWarnBeforeUnload({ running: false, hasInterruptedDriveUpload: true }), true);
  assert.equal(shouldWarnBeforeUnload({ running: true, hasInterruptedDriveUpload: true }), true);

  let registered: EventListenerOrEventListenerObject | null = null;
  let removed = false;
  const fakeWindow = {
    addEventListener(type: string, listener: EventListenerOrEventListenerObject) {
      assert.equal(type, "beforeunload");
      registered = listener;
    },
    removeEventListener(type: string, listener: EventListenerOrEventListenerObject) {
      assert.equal(type, "beforeunload");
      assert.equal(listener, registered);
      removed = true;
    },
  } as unknown as Pick<Window, "addEventListener" | "removeEventListener">;

  const noopCleanup = attachBeforeUnloadGuard(fakeWindow, false);
  assert.equal(registered, null);
  noopCleanup();
  assert.equal(removed, false);

  const cleanup = attachBeforeUnloadGuard(fakeWindow, true);
  assert.ok(registered !== null);

  let prevented = false;
  const fakeEvent = {
    returnValue: "initial",
    preventDefault() {
      prevented = true;
    },
  } as unknown as BeforeUnloadEvent;
  (registered as EventListener)(fakeEvent);
  assert.equal(prevented, true);
  assert.equal(fakeEvent.returnValue, "");

  cleanup();
  assert.equal(removed, true);

  const modalSrc = readFileSync(
    path.join(process.cwd(), "src/components/dashboard/DashboardModals.tsx"),
    "utf8"
  );
  assert.ok(modalSrc.includes("attachBeforeUnloadGuard"));
  assert.ok(modalSrc.includes("shouldWarnBeforeUnload"));
  assert.ok(modalSrc.includes("clearResumableUploadSession"));
  console.log("PASS: beforeunload guard activation, event contract, cleanup & modal wiring");
}

async function main() {
  testParseRangeAndHelpers();
  await testChunkedResumableUploadSuccess();
  await testResumeAfter503With308RangeProbe();
  await testResumeAfter401ReconnectDrive();
  await testProbeCompletedAndExpiredRecovery();
  await testSavePreparedGraphPreservesSession();
  testBeforeUnloadGuardAndWiring();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
