import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NextRequest } from "next/server";
import { POST as verifyGroqPost } from "../src/app/api/verify-groq-key/route";
import { HowToGetKeysToggle } from "../src/components/drive/HowToGetKeysToggle";
import {
  clearMemoryAccessToken,
  hasAppDataScope,
  setMemoryAccessToken,
} from "../src/lib/drive/auth";
import { getDriveAccountInfo } from "../src/lib/drive/client";
import {
  deleteSavedGeminiKey,
  deleteSavedGroqKey,
  loadSavedGeminiKey,
  loadSavedGroqKey,
  saveGeminiKeyToAppData,
  saveGroqKeyToAppData,
} from "../src/lib/drive/sync";
import { DriveProvider, useDrive, type DriveContextValue } from "../src/lib/drive/context";
import {
  DRIVE_GEMINI_KEY_FILENAME,
  DRIVE_GROQ_KEY_FILENAME,
} from "../src/types/drive";

class MemoryStorage {
  private map = new Map<string, string>();
  get length() {
    return this.map.size;
  }
  key(index: number) {
    return Array.from(this.map.keys())[index] ?? null;
  }
  getItem(k: string) {
    return this.map.get(k) ?? null;
  }
  setItem(k: string, v: string) {
    this.map.set(k, v);
  }
  removeItem(k: string) {
    this.map.delete(k);
  }
  clear() {
    this.map.clear();
  }
  entries() {
    return Array.from(this.map.entries());
  }
}

interface MockAppDataFile {
  id: string;
  name: string;
  content: string;
  modifiedTime: string;
}

interface MockAccount {
  permissionId: string;
  emailAddress: string;
  appData: MockAppDataFile[];
}

async function runRouteTests(): Promise<void> {
  const originalFetch = globalThis.fetch;
  let groqMockStatus = 200;
  let lastGroqRequest: { url: string; method: string; auth: string | null } | null = null;

  globalThis.fetch = async (input, init) => {
    const url = String(input);
    const headers = new Headers(init?.headers);
    if (url.includes("api.groq.com")) {
      lastGroqRequest = {
        url,
        method: init?.method ?? "GET",
        auth: headers.get("Authorization"),
      };
      if (groqMockStatus === 0) {
        throw new Error("Simulated network outage");
      }
      return new Response(JSON.stringify({ data: [] }), { status: groqMockStatus });
    }
    throw new Error(`Unexpected fetch URL in route test: ${url}`);
  };

  try {
    // 1. Missing key -> 401 MISSING_GROQ_KEY
    const missingRes = await verifyGroqPost(
      new NextRequest("http://localhost:3001/api/verify-groq-key", { method: "POST" })
    );
    assert.equal(missingRes.status, 401);
    const missingJson = (await missingRes.json()) as { error?: string };
    assert.equal(missingJson.error, "MISSING_GROQ_KEY");

    // 2. Valid key -> zero-token GET /openai/v1/models -> 200
    groqMockStatus = 200;
    const okRes = await verifyGroqPost(
      new NextRequest("http://localhost:3001/api/verify-groq-key", {
        method: "POST",
        headers: { "x-user-groq-key": "TEST_GROQ_KEY_VALID" },
      })
    );
    assert.equal(okRes.status, 200);
    assert.deepEqual(await okRes.json(), { valid: true });
    assert.equal(lastGroqRequest!.url, "https://api.groq.com/openai/v1/models");
    assert.equal(lastGroqRequest!.method, "GET");
    assert.equal(lastGroqRequest!.auth, "Bearer TEST_GROQ_KEY_VALID");

    // 3. Wrong key (401/403) -> 401, retryable=false
    groqMockStatus = 401;
    const badRes = await verifyGroqPost(
      new NextRequest("http://localhost:3001/api/verify-groq-key", {
        method: "POST",
        headers: { "x-user-groq-key": "TEST_GROQ_KEY_BAD" },
      })
    );
    assert.equal(badRes.status, 401);
    const badJson = (await badRes.json()) as { valid: boolean; retryable: boolean };
    assert.equal(badJson.valid, false);
    assert.equal(badJson.retryable, false);

    // 4. Busy service (429, 503, network outage) -> temporary + retryable=true
    for (const [upstream, expected] of [
      [429, 429],
      [503, 503],
      [0, 503],
    ] as const) {
      groqMockStatus = upstream;
      const res = await verifyGroqPost(
        new NextRequest("http://localhost:3001/api/verify-groq-key", {
          method: "POST",
          headers: { "x-user-groq-key": `TEST_GROQ_BUSY_${upstream}` },
        })
      );
      assert.equal(res.status, expected);
      const json = (await res.json()) as { valid: boolean; retryable: boolean };
      assert.equal(json.valid, false);
      assert.equal(json.retryable, true);
    }

    // 5. Per-user rate limit on /api/verify-groq-key (15/min/user; different user still allowed!)
    groqMockStatus = 200;
    for (let i = 0; i < 15; i++) {
      const r = await verifyGroqPost(
        new NextRequest("http://localhost:3001/api/verify-groq-key", {
          method: "POST",
          headers: {
            "x-user-groq-key": "TEST_GROQ_RATELIMIT_A",
            "x-forwarded-for": "10.0.0.10",
          },
        })
      );
      assert.equal(r.status, 200, `Call ${i + 1}/15 for user A should succeed`);
    }
    const blockedA = await verifyGroqPost(
      new NextRequest("http://localhost:3001/api/verify-groq-key", {
        method: "POST",
        headers: {
          "x-user-groq-key": "TEST_GROQ_RATELIMIT_A",
          "x-forwarded-for": "10.0.0.10",
        },
      })
    );
    assert.equal(blockedA.status, 429, "16th call for user A must be rate-limited");
    assert.ok(Number(blockedA.headers.get("Retry-After")) >= 1);
    const blockedBody = (await blockedA.json()) as { retryable?: boolean };
    assert.equal(blockedBody.retryable, true);

    const allowedB = await verifyGroqPost(
      new NextRequest("http://localhost:3001/api/verify-groq-key", {
        method: "POST",
        headers: {
          "x-user-groq-key": "TEST_GROQ_RATELIMIT_B",
          "x-forwarded-for": "10.0.0.10",
        },
      })
    );
    assert.equal(allowedB.status, 200, "User B on same IP must not be blocked by User A");
  } finally {
    globalThis.fetch = originalFetch;
  }
}

async function runSavedKeyIsolationTests(): Promise<void> {
  const sessionStorageMock = new MemoryStorage();
  const localStorageMock = new MemoryStorage();
  const prevWindow = (globalThis as { window?: unknown }).window;
  const prevFetch = globalThis.fetch;

  (globalThis as { window?: unknown }).window = {
    sessionStorage: sessionStorageMock,
    localStorage: localStorageMock,
  };

  let idSeq = 1;
  const accounts: Record<string, MockAccount> = {
    "tok-a": { permissionId: "perm-a", emailAddress: "a@example.test", appData: [] },
    "tok-b": { permissionId: "perm-b", emailAddress: "b@example.test", appData: [] },
  };
  let activeToken = "tok-a";

  globalThis.fetch = async (input, init) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    const acc = accounts[activeToken];
    if (!acc) return new Response("{}", { status: 401 });

    if (url.includes("/drive/v3/about")) {
      return new Response(
        JSON.stringify({ user: { permissionId: acc.permissionId, emailAddress: acc.emailAddress } }),
        { status: 200 }
      );
    }

    if (method === "GET" && url.includes("/drive/v3/files?")) {
      const q = decodeURIComponent(new URL(url).searchParams.get("q") ?? "");
      const nameMatch = q.match(/name = '([^']+)'/);
      const targetName = nameMatch?.[1] ?? "";
      const files = acc.appData
        .filter((f) => f.name === targetName)
        .map((f) => ({ id: f.id, name: f.name, mimeType: "application/json", trashed: false, modifiedTime: f.modifiedTime }));
      return new Response(JSON.stringify({ files }), { status: 200 });
    }

    const mediaMatch = url.match(/\/drive\/v3\/files\/([^/?]+)\?alt=media/);
    if (method === "GET" && mediaMatch) {
      const file = acc.appData.find((f) => f.id === mediaMatch[1]);
      if (!file) return new Response("{}", { status: 404 });
      return new Response(file.content, { status: 200 });
    }

    if (method === "POST" && url.includes("/upload/drive/v3/files?uploadType=multipart")) {
      const raw = await (init!.body as Blob).text();
      const metaMatch = raw.match(/\{"name":"([^"]+)","parents":\["appDataFolder"\][^}]*\}/);
      const name = metaMatch?.[1] ?? "";
      const parts = raw.split("Content-Type: application/json\r\n\r\n");
      const jsonPart = parts[parts.length - 1].split("\r\n--")[0].trim();
      const file: MockAppDataFile = {
        id: `f-${idSeq++}`,
        name,
        content: jsonPart,
        modifiedTime: new Date().toISOString(),
      };
      acc.appData.push(file);
      return new Response(JSON.stringify({ id: file.id, name: file.name, mimeType: "application/json" }), {
        status: 200,
      });
    }

    const patchMatch = url.match(/\/upload\/drive\/v3\/files\/([^/?]+)\?uploadType=media/);
    if (method === "PATCH" && patchMatch) {
      const file = acc.appData.find((f) => f.id === patchMatch[1]);
      if (!file) return new Response("{}", { status: 404 });
      file.content = String(init?.body ?? "");
      file.modifiedTime = new Date().toISOString();
      return new Response(JSON.stringify({ id: file.id, name: file.name, mimeType: "application/json" }), {
        status: 200,
      });
    }

    const delMatch = url.match(/\/drive\/v3\/files\/([^/?]+)$/);
    if (method === "DELETE" && delMatch) {
      const idx = acc.appData.findIndex((f) => f.id === delMatch[1]);
      if (idx === -1) return new Response("{}", { status: 404 });
      acc.appData.splice(idx, 1);
      return new Response(null, { status: 204 });
    }

    throw new Error(`Unhandled Drive mock: ${method} ${url}`);
  };

  try {
    // Old user: Account A already has saved gemini-key.json, no groq-key.json
    setMemoryAccessToken("tok-a", 3600, true);
    assert.equal(hasAppDataScope(), true);
    const infoA = await getDriveAccountInfo();
    assert.equal(infoA.id, "perm-a");
    assert.equal(infoA.email, "a@example.test");

    const gemId = await saveGeminiKeyToAppData("TEST_EXISTING_GEMINI_KEY_A");
    assert.equal((await loadSavedGeminiKey())?.apiKey, "TEST_EXISTING_GEMINI_KEY_A");
    assert.equal(await loadSavedGroqKey(), null, "Old user initially has no saved Groq key");

    // Adding Groq key MUST NOT overwrite or lose existing gemini-key.json
    const groqId = await saveGroqKeyToAppData("TEST_NEW_GROQ_KEY_A");
    assert.notEqual(gemId, groqId);
    assert.equal(accounts["tok-a"].appData.length, 2);
    assert.equal(accounts["tok-a"].appData.find((f) => f.id === gemId)?.name, DRIVE_GEMINI_KEY_FILENAME);
    assert.equal(accounts["tok-a"].appData.find((f) => f.id === groqId)?.name, DRIVE_GROQ_KEY_FILENAME);
    assert.equal((await loadSavedGeminiKey())?.apiKey, "TEST_EXISTING_GEMINI_KEY_A", "Gemini key must remain intact");
    assert.equal((await loadSavedGroqKey())?.apiKey, "TEST_NEW_GROQ_KEY_A");

    // Account switch: Account B must see NEITHER of Account A's keys
    activeToken = "tok-b";
    clearMemoryAccessToken();
    setMemoryAccessToken("tok-b", 3600, true);
    assert.equal(await loadSavedGeminiKey(), null);
    assert.equal(await loadSavedGroqKey(), null);

    // Switch back to Account A and remove ONLY Groq -> Gemini must survive!
    activeToken = "tok-a";
    clearMemoryAccessToken();
    setMemoryAccessToken("tok-a", 3600, true);
    await deleteSavedGroqKey(groqId);
    assert.equal(await loadSavedGroqKey(), null);
    assert.equal((await loadSavedGeminiKey())?.apiKey, "TEST_EXISTING_GEMINI_KEY_A", "Removing Groq must not delete Gemini");

    // Remove Gemini -> both gone
    await deleteSavedGeminiKey(gemId);
    assert.equal(await loadSavedGeminiKey(), null);

    // Never leak Gemini or Groq keys into browser storage
    for (const [, v] of sessionStorageMock.entries()) {
      assert.ok(!v.includes("TEST_EXISTING_GEMINI") && !v.includes("TEST_NEW_GROQ"));
    }
    for (const [, v] of localStorageMock.entries()) {
      assert.ok(!v.includes("TEST_EXISTING_GEMINI") && !v.includes("TEST_NEW_GROQ"));
    }

    // Confirm HowToGetKeysToggle renders collapsed button "How to get your keys"
    const toggleHtml = renderToStaticMarkup(React.createElement(HowToGetKeysToggle, { theme: "sage" }));
    assert.ok(toggleHtml.includes("How to get your keys"));
    assert.ok(toggleHtml.includes('aria-expanded="false"'));

    // Ensure DriveProvider + useDrive exports compile and expose dual-key contract
    assert.equal(typeof DriveProvider, "function");
    assert.equal(typeof useDrive, "function");
    const _typeCheck: Array<keyof DriveContextValue> = [
      "geminiApiKey",
      "groqApiKey",
      "hasSavedGeminiKey",
      "hasSavedGroqKey",
      "verifyAndSaveGeminiKey",
      "verifyAndSaveGroqKey",
      "retrySavedGeminiKey",
      "retrySavedGroqKey",
      "removeSavedGeminiKey",
      "removeSavedGroqKey",
      "clearGeminiKey",
      "clearGroqKey",
    ];
    assert.equal(_typeCheck.length, 12);
  } finally {
    globalThis.fetch = prevFetch;
    (globalThis as { window?: unknown }).window = prevWindow;
  }
}

async function main() {
  await runRouteTests();
  await runSavedKeyIsolationTests();
  console.log("ALL STAGE 4 (GROQ KEY VERIFY, RATE LIMIT, ISOLATION, TOGGLE) TESTS PASSED");
}

main().catch((err) => {
  console.error("STAGE 4 TEST FAILED:", err);
  process.exit(1);
});
