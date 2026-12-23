import assert from "node:assert/strict";
import {
  clearMemoryAccessToken,
  getMemoryAccessToken,
  hasAppDataScope,
  setMemoryAccessToken,
} from "../src/lib/drive/auth";
import { DriveApiError, getDriveAccountId } from "../src/lib/drive/client";
import {
  deleteSavedGeminiKey,
  loadSavedGeminiKey,
  saveGeminiKeyToAppData,
} from "../src/lib/drive/sync";
import {
  DRIVE_APPDATA_SCOPE,
  DRIVE_FILE_SCOPE,
  DRIVE_GEMINI_KEY_FILENAME,
  DRIVE_SCOPE,
  DriveGeminiKeyFileSchema,
} from "../src/types/drive";

type MockFile = { id: string; name: string; content: string; modifiedTime: string };

function installMockStorage() {
  const session = new Map<string, string>();
  const local = new Map<string, string>();
  const mk = (map: Map<string, string>) => ({
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
    removeItem: (k: string) => {
      map.delete(k);
    },
    clear: () => map.clear(),
  });
  (globalThis as Record<string, unknown>).window = {
    sessionStorage: mk(session),
    localStorage: mk(local),
  };
  return { session, local };
}

function createMockDriveFetch(
  accounts: Record<string, { permissionId: string; appData: MockFile[] }>,
  activeTokenRef: { token: string }
) {
  let idSeq = 1;
  const requests: Array<{ method: string; url: string; body?: string }> = [];

  const mockFetch = async (input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> => {
    const url = typeof input === "string" ? input : input.toString();
    const method = (init.method || "GET").toUpperCase();
    const bodyText =
      typeof init.body === "string"
        ? init.body
        : init.body instanceof Blob
          ? await init.body.text()
          : undefined;
    requests.push({ method, url, body: bodyText });

    const account = accounts[activeTokenRef.token];
    if (!account) {
      return new Response(JSON.stringify({ error: { message: "Invalid token" } }), { status: 401 });
    }

    // about?fields=user(permissionId)
    if (url.includes("/drive/v3/about")) {
      return new Response(JSON.stringify({ user: { permissionId: account.permissionId } }), {
        status: 200,
      });
    }

    // List appDataFolder files
    if (method === "GET" && url.includes("/drive/v3/files?")) {
      assert.ok(url.includes("spaces=appDataFolder"), "Must query spaces=appDataFolder");
      const files = account.appData
        .filter((f) => f.name === DRIVE_GEMINI_KEY_FILENAME)
        .map((f) => ({
          id: f.id,
          name: f.name,
          mimeType: "application/json",
          trashed: false,
          modifiedTime: f.modifiedTime,
        }));
      return new Response(JSON.stringify({ files }), { status: 200 });
    }

    // Download file media
    const mediaMatch = url.match(/\/drive\/v3\/files\/([^/?]+)\?alt=media/);
    if (method === "GET" && mediaMatch) {
      const id = decodeURIComponent(mediaMatch[1]);
      const found = account.appData.find((f) => f.id === id);
      if (!found) {
        return new Response(JSON.stringify({ error: { message: "Not found" } }), { status: 404 });
      }
      return new Response(found.content, { status: 200 });
    }

    // Create multipart file in appDataFolder
    if (method === "POST" && url.includes("/upload/drive/v3/files?uploadType=multipart")) {
      if (!bodyText?.includes('"appDataFolder"')) {
        throw new Error("Must upload into parents: [appDataFolder]");
      }
      const sections = bodyText.split("\r\n\r\n");
      const rawJson = sections[2]?.split("\r\n--")[0]?.trim();
      if (!rawJson) {
        throw new Error("Multipart upload must contain gemini-key JSON payload");
      }
      const parsed = DriveGeminiKeyFileSchema.parse(JSON.parse(rawJson));
      const created: MockFile = {
        id: `file_${idSeq++}`,
        name: DRIVE_GEMINI_KEY_FILENAME,
        content: JSON.stringify(parsed),
        modifiedTime: parsed.updatedAt,
      };
      account.appData.unshift(created);
      return new Response(
        JSON.stringify({ id: created.id, name: created.name, mimeType: "application/json" }),
        { status: 200 }
      );
    }

    // Update existing file
    const patchMatch = url.match(/\/upload\/drive\/v3\/files\/([^/?]+)\?uploadType=media/);
    if (method === "PATCH" && patchMatch) {
      const id = decodeURIComponent(patchMatch[1]);
      const found = account.appData.find((f) => f.id === id);
      if (!found) {
        return new Response(JSON.stringify({ error: { message: "Not found" } }), { status: 404 });
      }
      assert.ok(bodyText, "PATCH must include JSON body");
      const parsed = DriveGeminiKeyFileSchema.parse(JSON.parse(bodyText));
      found.content = JSON.stringify(parsed);
      found.modifiedTime = parsed.updatedAt;
      return new Response(
        JSON.stringify({ id: found.id, name: found.name, mimeType: "application/json" }),
        { status: 200 }
      );
    }

    // Delete file
    const delMatch = url.match(/\/drive\/v3\/files\/([^/?]+)$/);
    if (method === "DELETE" && delMatch) {
      const id = decodeURIComponent(delMatch[1]);
      const idx = account.appData.findIndex((f) => f.id === id);
      if (idx === -1) {
        return new Response(JSON.stringify({ error: { message: "Not found" } }), { status: 404 });
      }
      account.appData.splice(idx, 1);
      return new Response(null, { status: 204 });
    }

    return new Response(JSON.stringify({ error: { message: `Unhandled ${method} ${url}` } }), {
      status: 500,
    });
  };

  return { mockFetch, requests };
}

async function run() {
  // 1. Scopes include both drive.file and drive.appdata
  const scopes = DRIVE_SCOPE.split(" ");
  assert.ok(scopes.includes(DRIVE_FILE_SCOPE), "DRIVE_SCOPE must keep drive.file");
  assert.ok(scopes.includes(DRIVE_APPDATA_SCOPE), "DRIVE_SCOPE must include drive.appdata");

  // 2. Token + appDataGranted tracking (declined vs granted), zero Gemini key in storage
  const { session, local } = installMockStorage();
  setMemoryAccessToken("tok_a", 3600, false);
  assert.equal(getMemoryAccessToken(), "tok_a");
  assert.equal(hasAppDataScope(), false, "Declined drive.appdata must report false");

  setMemoryAccessToken("tok_a", 3600, true);
  assert.equal(hasAppDataScope(), true, "Granted drive.appdata must report true");

  // Simulate legacy token without appDataGranted field
  session.set(
    "star_atlas_drive_session",
    JSON.stringify({ accessToken: "tok_legacy", expiresAt: Date.now() + 60_000 })
  );
  clearMemoryAccessToken();
  assert.equal(hasAppDataScope(), false);

  // 3. Remember, sign out, sign in again, second Google account isolation, update, delete
  const accounts: Record<string, { permissionId: string; appData: MockFile[] }> = {
    tok_a: { permissionId: "perm_account_a", appData: [] },
    tok_b: { permissionId: "perm_account_b", appData: [] },
  };
  const activeTokenRef = { token: "tok_a" };
  const { mockFetch } = createMockDriveFetch(accounts, activeTokenRef);
  globalThis.fetch = mockFetch as typeof fetch;

  setMemoryAccessToken("tok_a", 3600, true);
  assert.equal(await getDriveAccountId(), "perm_account_a");
  assert.equal(await loadSavedGeminiKey(), null, "Initially no saved key");

  // Save key for account A
  const fakeKeyA = "TEST_KEY_ACCOUNT_A_PLACEHOLDER";
  const fileIdA = await saveGeminiKeyToAppData(fakeKeyA);
  assert.ok(fileIdA.startsWith("file_"));

  // Ensure key NEVER entered sessionStorage or localStorage
  for (const v of session.values()) assert.ok(!v.includes(fakeKeyA), "Key must not be in sessionStorage");
  for (const v of local.values()) assert.ok(!v.includes(fakeKeyA), "Key must not be in localStorage");

  // Sign out -> clear memory -> sign back in as account A -> loads saved key
  clearMemoryAccessToken();
  assert.equal(getMemoryAccessToken(), null);
  assert.equal(hasAppDataScope(), false);
  setMemoryAccessToken("tok_a", 3600, true);
  const loadedA = await loadSavedGeminiKey();
  assert.equal(loadedA?.fileId, fileIdA);
  assert.equal(loadedA?.apiKey, fakeKeyA);

  // Update existing file without creating duplicate
  const fakeKeyA2 = "TEST_KEY_ACCOUNT_A_UPDATED";
  const updatedIdA = await saveGeminiKeyToAppData(fakeKeyA2, fileIdA);
  assert.equal(updatedIdA, fileIdA);
  assert.equal(accounts.tok_a.appData.length, 1, "Updating should not create duplicate files");
  assert.equal((await loadSavedGeminiKey())?.apiKey, fakeKeyA2);

  // Switch to second Google account -> cannot see Account A's key
  activeTokenRef.token = "tok_b";
  setMemoryAccessToken("tok_b", 3600, true);
  assert.equal(await getDriveAccountId(), "perm_account_b");
  assert.equal(await loadSavedGeminiKey(), null, "Account B must not see Account A's key");

  // Switch back to Account A and remove saved key
  activeTokenRef.token = "tok_a";
  setMemoryAccessToken("tok_a", 3600, true);
  await deleteSavedGeminiKey(fileIdA);
  assert.equal(accounts.tok_a.appData.length, 0, "Delete must remove gemini-key.json");
  assert.equal(await loadSavedGeminiKey(), null);

  // Deleting again (404) must succeed cleanly
  await deleteSavedGeminiKey(fileIdA);

  // Updating with stale/missing fileId must fall back to creating a new file
  const recreatedId = await saveGeminiKeyToAppData(fakeKeyA, "missing_id");
  assert.equal(accounts.tok_a.appData.length, 1);
  assert.ok(recreatedId !== "missing_id");

  // Corrupt JSON in gemini-key.json must throw DriveApiError("CORRUPT_JSON")
  accounts.tok_a.appData[0].content = "{not json";
  await assert.rejects(
    () => loadSavedGeminiKey(),
    (err: unknown) => err instanceof DriveApiError && err.code === "CORRUPT_JSON"
  );

  // Verify no keys leaked into sessionStorage or localStorage at end
  for (const v of session.values()) {
    assert.ok(!v.includes("TEST_KEY_"), "No Gemini key in sessionStorage");
  }
  for (const v of local.values()) {
    assert.ok(!v.includes("TEST_KEY_"), "No Gemini key in localStorage");
  }

  console.log("ALL SAVED GEMINI KEY & APPDATA TESTS PASSED");
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
