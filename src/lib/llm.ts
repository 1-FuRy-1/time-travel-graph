import { createHash } from "node:crypto";
import { GoogleGenAI, ThinkingLevel, Type, type Schema } from "@google/genai";
import { z } from "zod";
import {
  GEMINI_EXPLAIN_MAX_OUTPUT_TOKENS,
  GEMINI_EXPLAIN_MODEL_CHAIN,
  GEMINI_MAX_REQUESTS_PER_MIN,
  GEMINI_MAX_RETRIES_PER_MODEL,
  GEMINI_MODEL,
  GEMINI_MODEL_CHAIN,
} from "@/config/gemini";
import type { MergeGraphInput } from "@/types/drive";
import { sanitizeExplanationText } from "@/lib/math-render";
import {
  MergePlanSchema,
  RawLLMGraphSchema,
  type ConceptNode,
  type DocumentChunk,
  type ExternalReference,
  type MergePlan,
  type RawLLMGraph,
} from "@/types/graph";

export { GEMINI_MODEL };

export class MissingApiKeyError extends Error {
  constructor() {
    super("MISSING_API_KEY");
    this.name = "MissingApiKeyError";
  }
}

export class GeminiApiError extends Error {
  readonly status: number;
  readonly retryable: boolean;
  constructor(status: number, userMessage: string, retryable = false) {
    super(userMessage);
    this.name = "GeminiApiError";
    this.status = status;
    this.retryable = retryable;
  }
}

function getClient(userApiKey?: string): GoogleGenAI {
  const apiKey = userApiKey?.trim();
  if (!apiKey) {
    throw new MissingApiKeyError();
  }
  return new GoogleGenAI({ apiKey });
}

interface ParsedGeminiError {
  status: number;
  code: string;
  message: string;
  details?: string;
}

function parseGeminiSdkError(error: unknown, secretKey?: string): ParsedGeminiError {
  const errObj = error as { status?: number; code?: string | number; message?: string } | null;
  let status =
    typeof errObj?.status === "number"
      ? errObj.status
      : typeof errObj?.code === "number"
        ? errObj.code
        : 0;
  let code = typeof errObj?.code === "string" ? errObj.code : "";
  let message = error instanceof Error ? error.message : String(error);
  let details: string | undefined;

  // Google GenAI SDK often embeds JSON error payload inside error.message
  const trimmed = message.trim();
  if (trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed) as {
        error?: { code?: number; status?: string; message?: string; details?: unknown };
      };
      if (parsed.error) {
        if (!status && typeof parsed.error.code === "number") status = parsed.error.code;
        if (!code && typeof parsed.error.status === "string") code = parsed.error.status;
        if (typeof parsed.error.message === "string") message = parsed.error.message;
        if (parsed.error.details !== undefined) details = JSON.stringify(parsed.error.details);
      }
    } catch {
      // Leave message as-is
    }
  } else {
    const jsonStart = trimmed.indexOf('{"error"');
    if (jsonStart !== -1) {
      try {
        const parsed = JSON.parse(trimmed.slice(jsonStart)) as {
          error?: { code?: number; status?: string; message?: string; details?: unknown };
        };
        if (parsed.error) {
          if (!status && typeof parsed.error.code === "number") status = parsed.error.code;
          if (!code && typeof parsed.error.status === "string") code = parsed.error.status;
          if (typeof parsed.error.message === "string") message = parsed.error.message;
          if (parsed.error.details !== undefined) details = JSON.stringify(parsed.error.details);
        }
      } catch {
        // Leave message as-is
      }
    }
  }

  if (!status) {
    if (/\b503\b|UNAVAILABLE|high demand/i.test(message)) status = 503;
    else if (/\b429\b|RESOURCE_EXHAUSTED|rate limit|quota/i.test(message)) status = 429;
    else if (/\b404\b|NOT_FOUND|no longer available/i.test(message)) status = 404;
    else if (/\b401\b|UNAUTHENTICATED|API key not valid|API_KEY_INVALID/i.test(message))
      status = 401;
    else if (/\b403\b|PERMISSION_DENIED/i.test(message)) status = 403;
    else if (/\b400\b|INVALID_ARGUMENT/i.test(message)) status = 400;
    else if (/\b504\b|DEADLINE_EXCEEDED/i.test(message)) status = 504;
    else if (/\b502\b/i.test(message)) status = 502;
    else if (/\b500\b|INTERNAL/i.test(message)) status = 500;
    else if (/\b408\b/i.test(message)) status = 408;
    else status = 500;
  }

  // Never leak the user's API key back into error strings or logs
  if (secretKey && secretKey.length > 4) {
    message = message.replaceAll(secretKey, "[REDACTED]");
    if (details) details = details.replaceAll(secretKey, "[REDACTED]");
  }

  return { status, code, message, details };
}

function measureContentsSize(
  contents: Parameters<GoogleGenAI["models"]["generateContent"]>[0]["contents"]
): { chars: number; bytes: number; parts: number } {
  if (typeof contents === "string") {
    return { chars: contents.length, bytes: Buffer.byteLength(contents, "utf8"), parts: 1 };
  }
  if (!Array.isArray(contents)) {
    return { chars: 0, bytes: 0, parts: 0 };
  }
  let chars = 0;
  let bytes = 0;
  for (const part of contents) {
    if (typeof part === "string") {
      chars += part.length;
      bytes += Buffer.byteLength(part, "utf8");
    } else if (part && typeof part === "object") {
      const p = part as { text?: unknown; inlineData?: { data?: unknown } };
      if (typeof p.text === "string") {
        chars += p.text.length;
        bytes += Buffer.byteLength(p.text, "utf8");
      }
      if (typeof p.inlineData?.data === "string") {
        bytes += Math.ceil((p.inlineData.data.length * 3) / 4);
      }
    }
  }
  return { chars, bytes, parts: contents.length };
}

function isTransientStatus(status: number): boolean {
  return status === 408 || status === 429 || status === 500 || status === 502 || status === 503 || status === 504;
}

function isSizeRelatedError(message: string): boolean {
  return /token|too large|too long|context length|max.*input|payload.*size|exceeds.*limit|input.*length|request size/i.test(
    message
  );
}

function isAuthError(parsed: ParsedGeminiError): boolean {
  if (parsed.status === 401 || parsed.status === 403) return true;
  return /API_KEY_INVALID|API key not valid|PERMISSION_DENIED|UNAUTHENTICATED/i.test(
    parsed.message
  );
}

function toFriendlyErrorMessage(parsed: ParsedGeminiError): string {
  if (isAuthError(parsed)) {
    return "Your Gemini API key appears invalid or lacks permission. Please verify it in Google AI Studio.";
  }
  if (parsed.status === 400) {
    if (isSizeRelatedError(parsed.message)) {
      return "This selection is too large for Gemini to process. Please try a shorter page range.";
    }
    return "Something went wrong. Resume to continue.";
  }
  if (parsed.status === 503) {
    return "Gemini is experiencing high demand right now across our fallback models. Please try again in a few seconds.";
  }
  if (parsed.status === 429) {
    return "Gemini rate limit reached for your API key. Please wait a moment and retry.";
  }
  if (parsed.status === 504 || parsed.status === 408) {
    return "Gemini timed out while responding. Please retry.";
  }
  if (parsed.status === 404) {
    return "The configured Gemini model is temporarily unavailable. Please try again shortly.";
  }
  return "Something went wrong. Resume to continue.";
}

const PACER_WINDOW_MS = 60_000;
const PACER_DEFAULT_MIN_INTERVAL_MS = Math.ceil(PACER_WINDOW_MS / GEMINI_MAX_REQUESTS_PER_MIN) + 100; // 4100ms (~14.6 req/min ceiling)

interface GeminiPacerConfig {
  maxPerMinute: number;
  minIntervalMs: number;
  nowFn: () => number;
  sleepFn: (ms: number) => Promise<void>;
}

const DEFAULT_PACER_CONFIG: GeminiPacerConfig = {
  maxPerMinute: GEMINI_MAX_REQUESTS_PER_MIN,
  minIntervalMs: PACER_DEFAULT_MIN_INTERVAL_MS,
  nowFn: () => Date.now(),
  sleepFn: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};

let pacerConfig: GeminiPacerConfig = DEFAULT_PACER_CONFIG;
const pacerTimestamps = new Map<string, number[]>();
const pacerChains = new Map<string, Promise<void>>();

/** Test hook for virtual-clock verification of the 15 RPM pacer. */
export function setGeminiPacerForTests(overrides: Partial<GeminiPacerConfig> | null): void {
  pacerConfig = overrides ? { ...DEFAULT_PACER_CONFIG, ...overrides } : DEFAULT_PACER_CONFIG;
}

/** Test hook to clear in-memory pacer state between test cases. */
export function resetGeminiPacerForTests(): void {
  pacerTimestamps.clear();
  pacerChains.clear();
}

function hashKeyForPacer(apiKey: string): string {
  return createHash("sha256").update(apiKey).digest("hex");
}

function pruneIdlePacerEntries(cutoff: number): void {
  if (pacerTimestamps.size <= 200) return;
  for (const [keyHash, list] of pacerTimestamps.entries()) {
    const recent = list.filter((ts) => ts > cutoff);
    if (recent.length === 0) {
      pacerTimestamps.delete(keyHash);
      pacerChains.delete(keyHash);
    } else {
      pacerTimestamps.set(keyHash, recent);
    }
  }
}

/**
 * Serialized per-key pacer guaranteeing every Gemini generateContent attempt
 * (including retries and model fallbacks) stays within GEMINI_MAX_REQUESTS_PER_MIN (15/min).
 * Keyed strictly by SHA-256 hash in memory — never stores or logs raw keys or hashes.
 */
async function acquireGeminiRequestSlot(apiKey: string): Promise<void> {
  const keyHash = hashKeyForPacer(apiKey);
  const prev = pacerChains.get(keyHash) ?? Promise.resolve();

  let release!: () => void;
  const next = new Promise<void>((resolve) => {
    release = resolve;
  });
  pacerChains.set(keyHash, prev.then(() => next));

  await prev;
  try {
    const { maxPerMinute, minIntervalMs, nowFn, sleepFn } = pacerConfig;

    while (true) {
      const now = nowFn();
      const cutoff = now - PACER_WINDOW_MS;
      const recent = (pacerTimestamps.get(keyHash) ?? []).filter((ts) => ts > cutoff);

      let waitMs = 0;
      if (recent.length >= maxPerMinute) {
        waitMs = Math.max(waitMs, recent[0] + PACER_WINDOW_MS - now);
      }
      if (recent.length > 0 && minIntervalMs > 0) {
        const last = recent[recent.length - 1];
        waitMs = Math.max(waitMs, last + minIntervalMs - now);
      }

      if (waitMs <= 0) {
        recent.push(now);
        pacerTimestamps.set(keyHash, recent);
        pruneIdlePacerEntries(cutoff);
        return;
      }

      await sleepFn(waitMs);
    }
  } finally {
    release();
  }
}

async function sleepWithJitter(attempt: number): Promise<void> {
  // Exponential backoff with random jitter: ~1.0-1.4s (attempt 1), ~2.5-3.1s (attempt 2)
  const baseMs = attempt === 1 ? 1000 : 2500;
  const jitterMs = Math.floor(Math.random() * (attempt === 1 ? 400 : 600));
  await pacerConfig.sleepFn(baseMs + jitterMs);
}

export interface GeminiCallContext {
  step: "ocr" | "extract" | "merge" | "explain";
  chunk?: string;
}

async function generateContentWithFallback(params: {
  ai: GoogleGenAI;
  apiKey: string;
  contents: Parameters<GoogleGenAI["models"]["generateContent"]>[0]["contents"];
  config: NonNullable<Parameters<GoogleGenAI["models"]["generateContent"]>[0]["config"]>;
  models?: readonly string[];
  context?: GeminiCallContext;
}): Promise<string> {
  const models = params.models ?? GEMINI_MODEL_CHAIN;
  const stepLabel = params.context?.step ?? "unknown";
  const chunkLabel = params.context?.chunk ?? "n/a";
  let lastParsed: ParsedGeminiError = {
    status: 500,
    code: "UNKNOWN",
    message: "No Gemini model succeeded.",
  };

  for (let mIdx = 0; mIdx < models.length; mIdx++) {
    const model = models[mIdx];

    for (let attempt = 1; attempt <= GEMINI_MAX_RETRIES_PER_MODEL; attempt++) {
      try {
        await acquireGeminiRequestSlot(params.apiKey);
        const response = await params.ai.models.generateContent({
          model,
          contents: params.contents,
          config: params.config,
        });
        return response.text ?? "";
      } catch (err) {
        const parsed = parseGeminiSdkError(err, params.apiKey);
        lastParsed = parsed;

        // TEMP diagnostic metadata (no API keys, no PDF text)
        const size = measureContentsSize(params.contents);
        const thinkingLevel = params.config.thinkingConfig?.thinkingLevel ?? "none";
        console.error(
          `[gemini] step=${stepLabel} chunk=${chunkLabel} model=${model} attempt=${attempt}/${GEMINI_MAX_RETRIES_PER_MODEL} inputChars=${size.chars} inputBytes=${size.bytes} parts=${size.parts} mime=${params.config.responseMimeType ?? "none"} hasSchema=${Boolean(params.config.responseSchema)} thinking=${thinkingLevel} status=${parsed.status} code=${parsed.code}: ${parsed.message}${parsed.details ? ` details=${parsed.details}` : ""}`
        );

        // Fail immediately on invalid API keys or permission errors — no retry, no fallback
        if (isAuthError(parsed)) {
          throw new GeminiApiError(parsed.status, toFriendlyErrorMessage(parsed), false);
        }

        // For non-size HTTP 400 errors, retry ONCE automatically on the same model before surfacing an error
        if (parsed.status === 400) {
          if (!isSizeRelatedError(parsed.message) && attempt === 1) {
            await sleepWithJitter(1);
            continue;
          }
          throw new GeminiApiError(400, toFriendlyErrorMessage(parsed), !isSizeRelatedError(parsed.message));
        }

        // Fall back immediately to next model if this model ID is unavailable (404)
        if (parsed.status === 404) {
          break;
        }

        // Retry transient errors with exponential backoff + jitter
        if (isTransientStatus(parsed.status) && attempt < GEMINI_MAX_RETRIES_PER_MODEL) {
          await sleepWithJitter(attempt);
          continue;
        }

        // Exhausted retries for this model -> move to next model in fallback chain
        break;
      }
    }
  }

  throw new GeminiApiError(
    lastParsed.status,
    toFriendlyErrorMessage(lastParsed),
    isTransientStatus(lastParsed.status)
  );
}

function stripMarkdownFences(rawText: string): string {
  const trimmed = rawText.trim();
  const fenceMatch = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return fenceMatch ? fenceMatch[1].trim() : trimmed;
}

const LATEX_T_COMMANDS = new Set([
  "theta",
  "times",
  "text",
  "textbf",
  "textit",
  "textrm",
  "texttt",
  "textsf",
  "textnormal",
  "textstyle",
  "tau",
  "top",
  "tilde",
  "tan",
  "tanh",
  "to",
  "triangle",
  "triangleq",
  "triangledown",
  "triangleleft",
  "triangleright",
  "tfrac",
  "tbinom",
  "therefore",
  "thickapprox",
  "thicksim",
  "tiny",
  "tag",
  "tr",
  "trace",
  "transpose",
  "twoheadrightarrow",
  "twoheadleftarrow",
]);

const LATEX_N_COMMANDS = new Set([
  "neq",
  "ne",
  "nabla",
  "nu",
  "notin",
  "natural",
  "norm",
  "ni",
  "nless",
  "ngtr",
  "nleq",
  "ngeq",
  "nparallel",
  "nmid",
  "nrightarrow",
  "nleftarrow",
  "nRightarrow",
  "nLeftarrow",
  "neg",
  "newline",
  "noindent",
  "normalsize",
  "notag",
  "nonumber",
  "nearrow",
  "nwarrow",
]);

function readAsciiWord(input: string, start: number): string {
  let end = start;
  while (end < input.length) {
    const code = input.charCodeAt(end);
    const isLetter = (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
    if (!isLetter) break;
    end++;
  }
  return input.slice(start, end);
}

/**
 * String-aware JSON backslash repair.
 * - Consumes already-valid escape pairs (`\\`, `\"`, `\/`, `\uXXXX`) intact so `\\Theta` is never
 *   turned into invalid `\\\Theta`.
 * - Escapes invalid escapes (e.g. `\Theta`, `\sigma`, `\underline`) so JSON.parse does not throw.
 * - When `preserveLatexEscapes` is true (OCR), also escapes single-backslash LaTeX commands that
 *   collide with JSON control escapes (`\b...`, `\f...`, `\r...`, and known `\t...` / `\n...`
 *   commands such as `\theta`, `\frac`, `\neq`) before JSON.parse can silently turn them into
 *   control characters (tab, form feed, backspace, carriage return, newline).
 */
export function escapeInvalidJsonBackslashes(
  raw: string,
  preserveLatexEscapes = false
): string {
  let out = "";
  let inString = false;
  let i = 0;

  while (i < raw.length) {
    const ch = raw[i];

    if (!inString) {
      out += ch;
      if (ch === '"') inString = true;
      i++;
      continue;
    }

    if (ch === '"') {
      out += ch;
      inString = false;
      i++;
      continue;
    }

    if (ch !== "\\") {
      out += ch;
      i++;
      continue;
    }

    const next = raw[i + 1];
    if (next === undefined) {
      out += "\\\\";
      i++;
      continue;
    }

    // Already-escaped backslash, quote, or slash — emit pair intact so `\\Theta` stays `\\Theta`.
    if (next === "\\" || next === '"' || next === "/") {
      out += `\\${next}`;
      i += 2;
      continue;
    }

    if (next === "u") {
      const hex = raw.slice(i + 2, i + 6);
      if (/^[0-9a-fA-F]{4}$/.test(hex)) {
        out += raw.slice(i, i + 6);
        i += 6;
      } else {
        out += "\\\\";
        i++;
      }
      continue;
    }

    if (next === "b" || next === "f" || next === "r" || next === "t" || next === "n") {
      if (preserveLatexEscapes) {
        const after = raw[i + 2] ?? "";
        const isAsciiLetter =
          (after >= "A" && after <= "Z") || (after >= "a" && after <= "z");
        if (isAsciiLetter) {
          if (next === "b" || next === "f" || next === "r") {
            out += "\\\\";
            i++;
            continue;
          }
          const word = readAsciiWord(raw, i + 1);
          if (
            (next === "t" && LATEX_T_COMMANDS.has(word)) ||
            (next === "n" && LATEX_N_COMMANDS.has(word))
          ) {
            out += "\\\\";
            i++;
            continue;
          }
        }
      }
      out += `\\${next}`;
      i += 2;
      continue;
    }

    // Any other single backslash escape (e.g. \Theta, \sigma, \cdot) is invalid JSON -> escape it.
    out += "\\\\";
    i++;
  }

  return out;
}

export function safeParseLLMJson<T>(rawText: string, schema: z.ZodSchema<T>): T {
  const cleaned = stripMarkdownFences(rawText);
  let parsed: unknown;

  try {
    parsed = JSON.parse(cleaned);
  } catch (error) {
    if (error instanceof SyntaxError) {
      const sanitized = escapeInvalidJsonBackslashes(cleaned, false);
      parsed = JSON.parse(sanitized);
    } else {
      throw error;
    }
  }

  return schema.parse(parsed);
}

/**
 * Parses Gemini OCR JSON replies while preserving LaTeX backslashes even when a command collides
 * with a valid JSON control escape (`\theta`, `\frac`, `\beta`, `\right`, `\neq`) and keeping
 * normal `\n` line breaks intact. Invalid/truncated JSON and schema mismatches still throw so
 * they are never cached.
 */
export function parseOcrTranscriptionJson(rawText: string): { pageNumber: number; text: string }[] {
  const cleaned = stripMarkdownFences(rawText);
  const repaired = escapeInvalidJsonBackslashes(cleaned, true);
  const parsed: unknown = JSON.parse(repaired);
  return OcrTranscriptionSchema.parse(parsed).pages;
}

/**
 * Verifies a user-supplied Gemini API key with a lightweight zero-token model lookup.
 * Falls back across GEMINI_MODEL_CHAIN only on 404/503; fails immediately on invalid key.
 * Never logs, caches, or stores the key.
 */
export async function verifyGeminiApiKey(
  apiKey: string
): Promise<{ valid: true } | { valid: false; error: string; status: 401 | 429 | 503 }> {
  const trimmed = apiKey.trim();
  if (!trimmed) {
    return { valid: false, error: "MISSING_API_KEY", status: 401 };
  }

  const ai = new GoogleGenAI({ apiKey: trimmed });
  let lastParsed: ParsedGeminiError | null = null;

  for (const model of GEMINI_MODEL_CHAIN) {
    try {
      await ai.models.get({ model });
      return { valid: true };
    } catch (error) {
      const parsed = parseGeminiSdkError(error, trimmed);
      lastParsed = parsed;

      if (isAuthError(parsed) || parsed.status === 400) {
        return { valid: false, error: toFriendlyErrorMessage(parsed), status: 401 };
      }
      if (parsed.status === 429) {
        return {
          valid: false,
          error: "Gemini rate limit reached right now. Please try again shortly.",
          status: 429,
        };
      }
      if (parsed.status === 404 || parsed.status === 503) {
        continue;
      }
      break;
    }
  }

  if (lastParsed?.status === 429) {
    return {
      valid: false,
      error: "Gemini rate limit reached right now. Please try again shortly.",
      status: 429,
    };
  }
  if (
    lastParsed &&
    (lastParsed.status === 404 ||
      lastParsed.status === 408 ||
      lastParsed.status === 500 ||
      lastParsed.status === 502 ||
      lastParsed.status === 503 ||
      lastParsed.status === 504)
  ) {
    return {
      valid: false,
      error: "Gemini is temporarily unavailable right now. Please try again shortly.",
      status: 503,
    };
  }

  return {
    valid: false,
    error: lastParsed ? toFriendlyErrorMessage(lastParsed) : "Invalid Gemini API key.",
    status: 401,
  };
}

export const OcrTranscriptionSchema = z.object({
  pages: z.array(
    z.object({
      pageNumber: z.number().int().min(1),
      text: z.string(),
    })
  ),
});

const OCR_RESPONSE_SCHEMA: Schema = {
  type: Type.OBJECT,
  properties: {
    pages: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          pageNumber: { type: Type.INTEGER },
          text: { type: Type.STRING },
        },
        required: ["pageNumber", "text"],
      },
    },
  },
  required: ["pages"],
};

export async function transcribeHandwrittenPages(
  pages: { pageNumber: number; mimeType: string; imageBase64: string }[],
  apiKey: string
): Promise<{ pageNumber: number; text: string }[]> {
  const ai = getClient(apiKey);

  const pageOrder = pages.map((p) => p.pageNumber).join(", ");
  const prompt = [
    "Transcribe each handwritten or scanned page image into clean Markdown.",
    "Convert mathematical formulas to LaTeX using $...$ for inline math and $$...$$ for block math (double-escape backslashes inside JSON strings, e.g. \\\\frac{a}{b}).",
    "Summarize hand-drawn diagrams clearly as [Diagram: ...].",
    `Return ONLY strict JSON matching { "pages": [{ "pageNumber": number, "text": string }] } for pages in this exact order: ${pageOrder}.`,
  ].join(" ");

  const contents = [
    { text: prompt },
    ...pages.map((p) => ({
      inlineData: {
        mimeType: p.mimeType,
        data: p.imageBase64,
      },
    })),
  ];

  const text = await generateContentWithFallback({
    ai,
    apiKey,
    contents,
    context: { step: "ocr", chunk: `p.${pages.map((p) => p.pageNumber).join(",")}` },
    config: {
      responseMimeType: "application/json",
      responseSchema: OCR_RESPONSE_SCHEMA,
      thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
    },
  });

  return parseOcrTranscriptionJson(text);
}

export async function extractConceptGraph(
  chunks: DocumentChunk[],
  apiKey: string,
  chunkLabel?: string
): Promise<RawLLMGraph> {
  const ai = getClient(apiKey);

  const formattedChunks = chunks
    .map(
      (c) =>
        `[${c.id}] (Section: ${c.sectionTitle}${c.pageNumber ? `, Page: ${c.pageNumber}` : ""})\n${c.content}`
    )
    .join("\n\n---\n\n");

  const prompt = [
    "Analyze the following document chunks and extract a prerequisite concept graph.",
    "Extract 8 to 18 key concepts as nodes and directed prerequisite edges (source -> target means 'source' is needed before understanding 'target').",
    "If a concept relies on an important foundational term NOT defined in the text, create a root node with origin: 'external', set wikiQuery to its full unambiguous Wikipedia article title (e.g. 'Pushdown automaton' instead of 'PDA'), link it as a prerequisite, and attach the sourceChunkIds where it is mentioned.",
    "For concepts defined in the text, set origin: 'in_document'.",
    "Edge weights must be numbers between 0 and 1 indicating prerequisite strength.",
    "Return ONLY strict JSON matching:",
    '{ "nodes": [{ "id": string, "label": string, "shortSummary": string, "difficulty": "beginner"|"intermediate"|"advanced", "origin": "in_document"|"external", "wikiQuery"?: string, "sourceChunkIds": string[] }], "edges": [{ "id": string, "source": string, "target": string, "weight": number, "reason": string }] }',
    "",
    "DOCUMENT CHUNKS:",
    formattedChunks,
  ].join("\n");

  const text = await generateContentWithFallback({
    ai,
    apiKey,
    contents: prompt,
    context: { step: "extract", chunk: chunkLabel },
    config: {
      responseMimeType: "application/json",
      thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
    },
  });

  return safeParseLLMJson(text, RawLLMGraphSchema);
}

function prefixIfNeeded(id: string, prefix: string): string {
  return id.startsWith(prefix) ? id : `${prefix}${id}`;
}

/**
 * Generates a compact merge plan from lightweight graph summaries (nodes + edges only, no chunk text).
 * In `attach` mode, instructs the model to preserve existing graph node IDs (index 0) as `keepNodeId`.
 */
export async function generateMergePlan(
  graphs: MergeGraphInput[],
  mode: "attach" | "combine",
  apiKey: string,
  chunkLabel?: string
): Promise<MergePlan> {
  const ai = getClient(apiKey);

  const summary = graphs.map((g, idx) => {
    const keepUnprefixed = mode === "attach" && idx === 0;
    const prefix = `${g.sourceId || g.id}__`;

    return {
      graphId: g.id,
      role: keepUnprefixed ? "existing_graph" : "new_slice",
      title: g.title,
      pageRange: g.pageRange,
      nodes: g.nodes.map((node) => ({
        id: keepUnprefixed ? node.id : prefixIfNeeded(node.id, prefix),
        label: node.label,
        origin: node.origin,
        shortSummary: node.shortSummary,
      })),
    };
  });

  const attachInstruction =
    mode === "attach"
      ? "IMPORTANT: Whenever a concept in a `new_slice` duplicates a concept in `existing_graph`, ALWAYS set `keepNodeId` to the `existing_graph` node ID and `dropNodeId` to the `new_slice` node ID."
      : "Keep the best canonical node ID as `keepNodeId` and remove `dropNodeId`.";

  const prompt = [
    "You are merging concept graphs extracted from multiple PDF slices or documents.",
    "Identify duplicate concepts referring to the exact same idea across different graphs (return them in `merges`).",
    attachInstruction,
    "Also identify important prerequisite relationships across graphs (return them in `crossEdges` with `source`, `target`, `weight` in [0.1, 1], and `reason`).",
    "Use ONLY the exact node IDs provided below.",
    "Return ONLY compact MergePlan JSON matching:",
    '{ "merges": [{ "keepNodeId": string, "dropNodeId": string, "reason": string }], "crossEdges": [{ "source": string, "target": string, "weight": number, "reason": string }] }',
    "",
    "GRAPH NODE SUMMARIES:",
    JSON.stringify(summary, null, 2),
  ].join("\n");

  const text = await generateContentWithFallback({
    ai,
    apiKey,
    contents: prompt,
    context: { step: "merge", chunk: chunkLabel ?? `${mode}:${graphs.length}_graphs` },
    config: {
      responseMimeType: "application/json",
      thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
    },
  });

  return safeParseLLMJson(text, MergePlanSchema);
}

const LLMExplanationRawSchema = z.object({
  explanation: z.string(),
  analogy: z.string(),
  knownPrereqsUsed: z.array(z.string()),
  missingPrereqsFlagged: z.array(
    z.object({
      id: z.string().optional(),
      label: z.string(),
      reason: z.string(),
    })
  ),
});

export interface LLMExplanationOutput {
  explanation: string;
  analogy: string;
  knownPrereqsUsed: string[];
  missingPrereqsFlagged: Array<{ id: string; label: string; reason: string }>;
}

export async function generateConstrainedExplanation(params: {
  targetNode: ConceptNode;
  knownNodes: ConceptNode[];
  missingNodes: ConceptNode[];
  downstreamNodes?: ConceptNode[];
  sourceChunks: DocumentChunk[];
  externalReference?: ExternalReference | null;
  apiKey: string;
}): Promise<LLMExplanationOutput> {
  const {
    targetNode,
    knownNodes,
    missingNodes,
    downstreamNodes = [],
    sourceChunks,
    externalReference,
    apiKey,
  } = params;
  const ai = getClient(apiKey);

  // Pass ONLY clean human-readable display titles & summaries — never raw internal node/chunk IDs
  const knownList = knownNodes.map((n) => `- ${n.label}: ${n.shortSummary}`).join("\n");
  const missingList = missingNodes.map((n) => `- ${n.label}: ${n.shortSummary}`).join("\n");
  const downstreamList = downstreamNodes
    .map((n) => `- ${n.label}: ${n.shortSummary}`)
    .join("\n");
  const chunkList = sourceChunks
    .map(
      (c) =>
        `(${c.sectionTitle}${c.pageNumber !== undefined ? `, Page ${c.pageNumber}` : ""})\n${c.content}`
    )
    .join("\n\n---\n\n");

  const hasSourceExcerpts = sourceChunks.length > 0;
  const externalContext =
    targetNode.origin === "external" && externalReference
      ? `\nWIKIPEDIA REFERENCE (${externalReference.title}):\n${externalReference.summary}\n`
      : "";

  const notesInstruction = hasSourceExcerpts
    ? "2. `### From Your Lecture Notes (PDF)` — Thoroughly cover every definition, step, rule, theorem, algorithm, and formula present in the referenced PDF pages below. Format all equations cleanly in KaTeX (`$$...$$` / `$...$`), explicitly define every variable and symbol, and cite page numbers `(p. X)`. If adjacent page context helps complete a definition or example, integrate it seamlessly."
    : "2. `### From Your Lecture Notes (PDF)` — No exact PDF page excerpts were saved for this older graph. State that briefly in one line, then present the rigorous textbook-level definitions, rules, algorithms, and KaTeX formulas with every variable/symbol explicitly defined.";

  const prompt = [
    `You are a sharp university professor and senior TA teaching "${targetNode.label}" to an engineering/CS undergraduate.`,
    "TONE: Crisp, clear, intellectually rigorous, and accessible. NEVER use childish, domestic, or patronizing everyday analogies (no 'building a shed in your backyard', 'mathematical brain', 'like baking a cake', etc.).",
    "NAMING RULE: Refer to concepts strictly by their clean display titles. NEVER output internal IDs, hashes, slugs, or snake_case identifiers.",
    "Format the `explanation` field in clean, thorough Markdown with KaTeX (`$...$` for inline math, `$$...$$` for display math — double-escape backslashes inside JSON strings, e.g. `\\\\frac{a}{b}`).",
    "Include EXACTLY these four Markdown sections inside `explanation`:",
    "1. `### Core Concept & Intuition` — Clear, rigorous explanation of what the concept is, what exact technical problem it solves, how it connects to the student's KNOWN PREREQUISITES (briefly bridging any unlearned MISSING PREREQUISITES inline so the explanation is self-contained), and where it feeds into downstream topics.",
    notesInstruction,
    "3. `### Worked Step-by-Step Example` — Walk through a concrete, non-trivial numerical or algorithmic trace step by step. Use the exact worked example from the PDF if present in the source excerpts; otherwise construct a realistic exam-style mini-problem with explicit numbers, tables/steps, and final verified calculations.",
    "4. `### Key Distinctions & Exam Pitfalls` — 3 to 5 sharp technical takeaways, edge cases, subtle distinctions, and common mistakes tested on exams.",
    "",
    "STRICT JSON RULES:",
    "- Never assume mastery of any concept listed in MISSING PREREQUISITES; flag key missing prerequisites in `missingPrereqsFlagged` with `{ label, reason }` using their exact clean display title.",
    "- List any KNOWN PREREQUISITES you actually built on inside `knownPrereqsUsed` (by clean display title).",
    "- In `analogy`, provide a crisp 1-to-2-sentence technical mental model / structural characterization (NOT a childish real-world analogy).",
    "- Return ONLY strict JSON matching:",
    '{ "explanation": string, "analogy": string, "knownPrereqsUsed": string[], "missingPrereqsFlagged": [{ "label": string, "reason": string }] }',
    "",
    `TARGET CONCEPT: ${targetNode.label} — ${targetNode.shortSummary}`,
    `DIFFICULTY: ${targetNode.difficulty} | ORIGIN: ${targetNode.origin}`,
    "",
    `KNOWN PREREQUISITES (student understands):\n${knownList || "(None marked yet)"}`,
    "",
    `MISSING PREREQUISITES (bridge briefly inline; do not assume mastery):\n${missingList || "(None)"}`,
    "",
    `DOWNSTREAM CONCEPTS (what this enables next):\n${downstreamList || "(None listed)"}`,
    externalContext,
    `PDF SOURCE EXCERPTS (includes full referenced pages and adjacent context when available):\n${chunkList || "(No saved page excerpts for this node)"}`,
  ].join("\n");

  const text = await generateContentWithFallback({
    ai,
    apiKey,
    contents: prompt,
    models: GEMINI_EXPLAIN_MODEL_CHAIN,
    context: { step: "explain", chunk: targetNode.label.slice(0, 60) },
    config: {
      responseMimeType: "application/json",
      maxOutputTokens: GEMINI_EXPLAIN_MAX_OUTPUT_TOKENS,
      thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
    },
  });

  const raw = safeParseLLMJson(text, LLMExplanationRawSchema);

  // Resolve flagged prerequisite labels back to real node IDs strictly on the server
  const missingByLabel = new Map<string, ConceptNode>();
  for (const n of missingNodes) {
    missingByLabel.set(n.label.trim().toLowerCase(), n);
  }
  const resolvedFlags = raw.missingPrereqsFlagged
    .map((flag) => {
      const cleanLabel = flag.label.trim();
      const matched = missingByLabel.get(cleanLabel.toLowerCase());
      const resolvedId = matched?.id ?? flag.id;
      if (!resolvedId) return null;
      return {
        id: resolvedId,
        label: matched?.label ?? cleanLabel,
        reason: sanitizeExplanationText(flag.reason),
      };
    })
    .filter((f): f is { id: string; label: string; reason: string } => f !== null);

  return {
    explanation: sanitizeExplanationText(raw.explanation),
    analogy: sanitizeExplanationText(raw.analogy),
    knownPrereqsUsed: raw.knownPrereqsUsed.map((s) => sanitizeExplanationText(s)),
    missingPrereqsFlagged: resolvedFlags,
  };
}
