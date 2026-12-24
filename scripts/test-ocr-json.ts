import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { POST as ocrPost } from "../src/app/api/ocr/route";
import { parseOcrTranscriptionJson, safeParseLLMJson, OcrTranscriptionSchema } from "../src/lib/llm";
import { storage } from "../src/lib/storage";

function testParserCases(): void {
  // 1. Properly double-escaped valid JSON with \Theta, \theta, \frac, and normal line breaks
  const validDoubleEscaped =
    '{"pages":[{"pageNumber":17,"text":"Heading\\nLet $\\\\Theta = \\\\frac{1}{2}$ and $\\\\theta = 30^\\\\circ$.\\nNext line."}]}';
  const r1 = parseOcrTranscriptionJson(validDoubleEscaped);
  assert.equal(r1.length, 1);
  assert.equal(
    r1[0].text,
    "Heading\nLet $\\Theta = \\frac{1}{2}$ and $\\theta = 30^\\circ$.\nNext line."
  );
  assert.ok(!r1[0].text.includes("\t"), "No tab corruption");
  assert.ok(!r1[0].text.includes("\f"), "No form-feed corruption");

  // 2. Single-backslash (unescaped) LaTeX colliding with JSON escapes + normal line breaks
  const singleBackslash =
    '{"pages":[{"pageNumber":17,"text":"Page 17\\nAngles: $\\Theta$, $\\theta$, $\\frac{a}{b}$, $\\beta$, $\\right)$, $x \\neq y$, $\\underline{z}$\\nnot equal line\\nnext line."}]}';
  const r2 = parseOcrTranscriptionJson(singleBackslash);
  assert.equal(
    r2[0].text,
    "Page 17\nAngles: $\\Theta$, $\\theta$, $\\frac{a}{b}$, $\\beta$, $\\right)$, $x \\neq y$, $\\underline{z}$\nnot equal line\nnext line."
  );
  assert.ok(!r2[0].text.includes("\t"), "\\theta must not become tab");
  assert.ok(!r2[0].text.includes("\f"), "\\frac must not become form feed");
  assert.ok(!r2[0].text.includes("\b"), "\\beta must not become backspace");
  assert.ok(!r2[0].text.includes("\r"), "\\right must not become carriage return");

  // 3. Regression: MIXED valid \\Theta + invalid \Theta in the same reply (old regex turned \\Theta into \\\Theta!)
  const mixedValidAndInvalid =
    '{"pages":[{"pageNumber":17,"text":"Valid \\\\Theta and invalid \\Theta, \\theta, \\\\theta, \\frac{x}{y}, \\\\frac{1}{2}\\nDone."}]}';
  const r3 = parseOcrTranscriptionJson(mixedValidAndInvalid);
  assert.equal(
    r3[0].text,
    "Valid \\Theta and invalid \\Theta, \\theta, \\theta, \\frac{x}{y}, \\frac{1}{2}\nDone."
  );
  // Also confirm safeParseLLMJson handles mixed \\Theta + \Theta without throwing
  const r3Shared = safeParseLLMJson(mixedValidAndInvalid, OcrTranscriptionSchema);
  assert.equal(r3Shared.pages[0].text.includes("\\Theta"), true);

  // 4. Markdown-fenced reply with unescaped \Theta, \theta, \frac and line breaks
  const fenced =
    '```json\n{"pages":[{"pageNumber":18,"text":"Line 1\\n\\frac{d}{dx} f(\\theta) = \\Theta\\nLine 3"}]}\n```';
  const r4 = parseOcrTranscriptionJson(fenced);
  assert.equal(r4[0].text, "Line 1\n\\frac{d}{dx} f(\\theta) = \\Theta\nLine 3");

  // 5. Real newline immediately before \frac / \theta / \Theta, plus CRLF preserved
  const newlineBeforeMath =
    '{"pages":[{"pageNumber":18,"text":"Top\\r\\n\\frac{a}{b}\\n\\theta\\n\\Theta"}]}';
  const r5 = parseOcrTranscriptionJson(newlineBeforeMath);
  assert.equal(r5[0].text, "Top\r\n\\frac{a}{b}\n\\theta\n\\Theta");

  // 6. Genuinely truncated/invalid JSON and wrong schema must throw
  assert.throws(() => parseOcrTranscriptionJson('{"pages":[{"pageNumber":17,"text":"unterminated'), SyntaxError);
  assert.throws(() => parseOcrTranscriptionJson('{"wrong":true}'));
  assert.throws(() => parseOcrTranscriptionJson('{"pages":[{"pageNumber":17}]}'));
}

async function testOcrRouteAndCaching(): Promise<void> {
  const originalFetch = globalThis.fetch;
  const originalReadJson = storage.readJson;
  const originalWriteJson = storage.writeJson;

  const memoryStore = new Map<string, unknown>();
  storage.readJson = async <T>(key: string, fallback: T): Promise<T> =>
    (memoryStore.has(key) ? structuredClone(memoryStore.get(key)) : fallback) as T;
  storage.writeJson = async (key: string, data: unknown): Promise<void> => {
    memoryStore.set(key, structuredClone(data));
  };

  // Tiny valid base64 (>= 100 chars per OcrRequestSchema)
  const makeImageBase64 = (seed: string) => Buffer.from(seed.repeat(80), "utf8").toString("base64");
  const makeRequest = (pageNumber: number, seed: string, key = "TEST_OCR_KEY_NOT_REAL_1") =>
    new NextRequest("http://localhost:3001/api/ocr", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-user-api-key": key,
      },
      body: JSON.stringify({
        pages: [{ pageNumber, mimeType: "image/jpeg", imageBase64: makeImageBase64(seed) }],
      }),
    });

  let capturedRequestBody: Record<string, unknown> | null = null;
  let nextMockText = "";

  globalThis.fetch = async (_input, init) => {
    capturedRequestBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    return new Response(
      JSON.stringify({
        candidates: [
          {
            content: {
              role: "model",
              parts: [{ text: nextMockText }],
            },
          },
        ],
      }),
      { status: 200, headers: { "Content-Type": "application/json" } }
    );
  };

  try {
    // A. Valid/repaired reply containing \Theta, \theta, \frac and \n — check schema sent + cache saved
    nextMockText =
      '{"pages":[{"pageNumber":17,"text":"Step 1\\nLet \\\\Theta = \\Theta + \\theta + \\frac{1}{2}\\nStep 2"}]}';
    const okRes = await ocrPost(makeRequest(17, "page17-valid-seed-"));
    assert.equal(okRes.status, 200);
    const okJson = (await okRes.json()) as { pages: Array<{ pageNumber: number; text: string; cached: boolean }> };
    assert.equal(okJson.pages[0].pageNumber, 17);
    assert.equal(okJson.pages[0].cached, false);
    assert.equal(
      okJson.pages[0].text,
      "Step 1\nLet \\Theta = \\Theta + \\theta + \\frac{1}{2}\nStep 2"
    );

    // Verify Gemini request included responseMimeType + responseSchema
    const genCfg = (capturedRequestBody as { generationConfig?: Record<string, unknown> } | null)?.generationConfig;
    assert.equal(genCfg?.responseMimeType, "application/json");
    assert.ok(genCfg?.responseSchema, "OCR request must pass responseSchema");
    const schema = genCfg?.responseSchema as {
      type?: string;
      required?: string[];
      properties?: { pages?: { type?: string; items?: { required?: string[] } } };
    };
    assert.equal(schema.type, "OBJECT");
    assert.deepEqual(schema.required, ["pages"]);
    assert.equal(schema.properties?.pages?.type, "ARRAY");
    assert.deepEqual(schema.properties?.pages?.items?.required, ["pageNumber", "text"]);

    // Verify clean text was written to cache
    const cachedAfterOk = (memoryStore.get("cache-ocr") as Record<string, string>) ?? {};
    assert.equal(Object.keys(cachedAfterOk).length, 1);
    assert.equal(
      Object.values(cachedAfterOk)[0],
      "Step 1\nLet \\Theta = \\Theta + \\theta + \\frac{1}{2}\nStep 2"
    );

    // B. Invalid/truncated JSON reply -> 502 INVALID_OCR_JSON, NOT cached
    nextMockText = '{"pages":[{"pageNumber":18,"text":"Bad \\uZZZ truncated';
    const badJsonRes = await ocrPost(makeRequest(18, "page18-invalid-json-"));
    assert.equal(badJsonRes.status, 502);
    const badJsonBody = (await badJsonRes.json()) as { code?: string };
    assert.equal(badJsonBody.code, "INVALID_OCR_JSON");
    const cachedAfterBadJson = (memoryStore.get("cache-ocr") as Record<string, string>) ?? {};
    assert.equal(Object.keys(cachedAfterBadJson).length, 1, "Invalid JSON must never be cached");

    // C. Schema-mismatch reply -> 502 OCR_SCHEMA_MISMATCH, NOT cached
    nextMockText = '{"pages":[{"pageNumber":"eighteen","text":"bad"}]}';
    const badSchemaRes = await ocrPost(makeRequest(18, "page18-invalid-schema-"));
    assert.equal(badSchemaRes.status, 502);
    const badSchemaBody = (await badSchemaRes.json()) as { code?: string };
    assert.equal(badSchemaBody.code, "OCR_SCHEMA_MISMATCH");
    const cachedAfterBadSchema = (memoryStore.get("cache-ocr") as Record<string, string>) ?? {};
    assert.equal(Object.keys(cachedAfterBadSchema).length, 1, "Schema mismatch must never be cached");
  } finally {
    globalThis.fetch = originalFetch;
    storage.readJson = originalReadJson;
    storage.writeJson = originalWriteJson;
  }
}

async function main() {
  testParserCases();
  await testOcrRouteAndCaching();
  console.log("ALL OCR JSON & BACKSLASH ESCAPING TESTS PASSED");
}

main().catch((err) => {
  console.error("OCR JSON TEST FAILED:", err);
  process.exit(1);
});
