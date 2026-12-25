import {
  GROQ_CHAT_MAX_OUTPUT_TOKENS,
  GROQ_EXPLAIN_MAX_OUTPUT_TOKENS,
  GROQ_EXPLAIN_MODEL,
  GROQ_EXPLAIN_REASONING_EFFORT,
  GROQ_REQUEST_TIMEOUT_MS,
} from "@/config/groq";
import {
  parseChatReplyJson,
  parseExplanationJson,
  resolveExplanationOutput,
  type LLMExplanationOutput,
} from "@/lib/llm";
import { sanitizeExplanationText } from "@/lib/math-render";
import { buildChatPrompt, buildExplanationPrompt, type ChatPromptMessage } from "@/lib/prompts";
import type { ConceptNode, DocumentChunk, ExternalReference } from "@/types/graph";

const GROQ_MODELS_URL = "https://api.groq.com/openai/v1/models";
const GROQ_CHAT_COMPLETIONS_URL = "https://api.groq.com/openai/v1/chat/completions";

const GROQ_EXPLANATION_JSON_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    explanation: { type: "string" },
    analogy: { type: "string" },
    knownPrereqsUsed: {
      type: "array",
      items: { type: "string" },
    },
    missingPrereqsFlagged: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        properties: {
          label: { type: "string" },
          reason: { type: "string" },
        },
        required: ["label", "reason"],
      },
    },
  },
  required: ["explanation", "analogy", "knownPrereqsUsed", "missingPrereqsFlagged"],
} as const;

const GROQ_CHAT_JSON_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    reply: { type: "string" },
  },
  required: ["reply"],
} as const;

export class GroqApiError extends Error {
  readonly status: number;
  readonly retryable: boolean;
  readonly shouldFallbackToGemini: boolean;

  constructor(
    status: number,
    userMessage: string,
    options?: { retryable?: boolean; shouldFallbackToGemini?: boolean }
  ) {
    super(userMessage);
    this.name = "GroqApiError";
    this.status = status;
    this.retryable = options?.retryable ?? status !== 401;
    this.shouldFallbackToGemini = options?.shouldFallbackToGemini ?? status !== 401;
  }
}

export interface GroqUsage {
  promptTokens: number | null;
  completionTokens: number | null;
  totalTokens: number | null;
}

function redactKey(text: string, secretKey: string): string {
  if (!secretKey || secretKey.length <= 4) return text;
  return text.replaceAll(secretKey, "[REDACTED]");
}

/**
 * Verifies a user-supplied Groq API key using the zero-token GET /openai/v1/models endpoint.
 * Never sends notes/explanations, and never logs, caches, or stores the key.
 * Returns 401 only for rejected/invalid keys; 429/503 for temporary limits/outages.
 */
export async function verifyGroqApiKey(
  apiKey: string
): Promise<{ valid: true } | { valid: false; error: string; status: 401 | 429 | 503 }> {
  const trimmed = apiKey.trim();
  if (!trimmed) {
    return { valid: false, error: "MISSING_GROQ_KEY", status: 401 };
  }

  try {
    const res = await fetch(GROQ_MODELS_URL, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${trimmed}`,
      },
      cache: "no-store",
      signal: AbortSignal.timeout(10_000),
    });

    if (res.ok) {
      return { valid: true };
    }

    if (res.status === 401 || res.status === 403 || res.status === 400) {
      return {
        valid: false,
        error: "Your Groq API key appears invalid or lacks permission. Please verify it in the Groq Console.",
        status: 401,
      };
    }

    if (res.status === 429) {
      return {
        valid: false,
        error: "Groq rate limit reached right now. Please try again shortly.",
        status: 429,
      };
    }

    return {
      valid: false,
      error: "Groq is temporarily unavailable right now. Please try again shortly.",
      status: 503,
    };
  } catch {
    return {
      valid: false,
      error: "Groq is temporarily unavailable right now. Please try again shortly.",
      status: 503,
    };
  }
}

interface GroqChatCompletionResponse {
  choices?: Array<{
    finish_reason?: string | null;
    message?: {
      content?: string | null;
    };
  }>;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    total_tokens?: number;
  };
  error?: {
    message?: string;
    code?: string;
  };
}

/**
 * Generates a structured study explanation via Groq Chat Completions using strict json_schema.
 * Never logs keys or PDF text. Uses `escapeInvalidJsonBackslashes(..., true)` before JSON.parse
 * so LaTeX math (`\theta`, `\frac`, `\Theta`) is preserved without corruption, and throws on
 * invalid/incomplete replies so they are never cached.
 */
export async function generateGroqExplanation(params: {
  targetNode: ConceptNode;
  knownNodes: ConceptNode[];
  missingNodes: ConceptNode[];
  downstreamNodes?: ConceptNode[];
  sourceChunks: DocumentChunk[];
  externalReference?: ExternalReference | null;
  sourceTrimmed?: boolean;
  apiKey: string;
  model?: string;
  maxCompletionTokens?: number;
}): Promise<LLMExplanationOutput & { model: string; usage: GroqUsage; finishReason: string | null }> {
  const apiKey = params.apiKey.trim();
  if (!apiKey) {
    throw new GroqApiError(401, "MISSING_GROQ_KEY", {
      retryable: false,
      shouldFallbackToGemini: true,
    });
  }

  const model = params.model ?? GROQ_EXPLAIN_MODEL;
  const maxCompletionTokens = params.maxCompletionTokens ?? GROQ_EXPLAIN_MAX_OUTPUT_TOKENS;
  const { systemPrompt, userPrompt } = buildExplanationPrompt({
    targetNode: params.targetNode,
    knownNodes: params.knownNodes,
    missingNodes: params.missingNodes,
    downstreamNodes: params.downstreamNodes,
    sourceChunks: params.sourceChunks,
    externalReference: params.externalReference,
    sourceTrimmed: params.sourceTrimmed,
  });

  const body: Record<string, unknown> = {
    model,
    messages: [
      { role: "system", content: systemPrompt },
      { role: "user", content: userPrompt },
    ],
    response_format: {
      type: "json_schema",
      json_schema: {
        name: "study_explanation",
        strict: true,
        schema: GROQ_EXPLANATION_JSON_SCHEMA,
      },
    },
    max_completion_tokens: maxCompletionTokens,
    temperature: 0.3,
  };

  // Groq documents reasoning_effort 'low'|'medium'|'high' for gpt-oss models.
  // 'medium' improves mathematical/rule checking accuracy; GROQ_MAX_SOURCE_CHARS and
  // GROQ_EXPLAIN_MAX_OUTPUT_TOKENS are sized to keep total tokens under 7,500 (< 8,000 TPM).
  if (model.startsWith("openai/gpt-oss-")) {
    body.reasoning_effort = GROQ_EXPLAIN_REASONING_EFFORT;
  }

  let res: Response;
  try {
    res = await fetch(GROQ_CHAT_COMPLETIONS_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify(body),
      cache: "no-store",
      signal: AbortSignal.timeout(GROQ_REQUEST_TIMEOUT_MS),
    });
  } catch (error) {
    const isTimeout = error instanceof Error && /timeout|abort/i.test(error.name + error.message);
    throw new GroqApiError(
      isTimeout ? 504 : 503,
      "Groq is temporarily unavailable right now. Please try again shortly.",
      { retryable: true, shouldFallbackToGemini: true }
    );
  }

  if (!res.ok) {
    let detail = "";
    try {
      const errJson = (await res.json()) as GroqChatCompletionResponse;
      if (typeof errJson.error?.message === "string") {
        detail = redactKey(errJson.error.message, apiKey).slice(0, 200);
      }
    } catch {
      // Ignore non-JSON error body
    }

    if (res.status === 401 || res.status === 403) {
      throw new GroqApiError(
        401,
        "Your Groq API key appears invalid or lacks permission. Update your Groq API key to continue.",
        { retryable: false, shouldFallbackToGemini: false }
      );
    }

    if (res.status === 429) {
      console.warn(`[groq] explain rate-limited model=${model} status=429`);
      throw new GroqApiError(
        429,
        "Groq rate limit reached right now. Please try again shortly.",
        { retryable: true, shouldFallbackToGemini: true }
      );
    }

    console.warn(`[groq] explain failed model=${model} status=${res.status}${detail ? ` msg=${detail}` : ""}`);
    throw new GroqApiError(
      res.status >= 400 ? res.status : 503,
      "Groq is temporarily unavailable right now. Please try again shortly.",
      { retryable: true, shouldFallbackToGemini: true }
    );
  }

  let data: GroqChatCompletionResponse;
  try {
    data = (await res.json()) as GroqChatCompletionResponse;
  } catch {
    throw new GroqApiError(502, "Groq returned an invalid response.", {
      retryable: true,
      shouldFallbackToGemini: true,
    });
  }

  const choice = data.choices?.[0];
  const rawContent = choice?.message?.content;
  const finishReason = choice?.finish_reason ?? null;

  if (typeof rawContent !== "string" || !rawContent.trim()) {
    throw new GroqApiError(502, "Groq returned an empty explanation.", {
      retryable: true,
      shouldFallbackToGemini: true,
    });
  }

  if (finishReason === "length") {
    console.warn(`[groq] explain truncated model=${model} chars=${rawContent.length}`);
    throw new GroqApiError(502, "Groq returned a truncated explanation.", {
      retryable: true,
      shouldFallbackToGemini: true,
    });
  }

  try {
    const parsed = parseExplanationJson(rawContent);
    const resolved = resolveExplanationOutput(parsed, params.missingNodes);
    return {
      ...resolved,
      model,
      finishReason,
      usage: {
        promptTokens: data.usage?.prompt_tokens ?? null,
        completionTokens: data.usage?.completion_tokens ?? null,
        totalTokens: data.usage?.total_tokens ?? null,
      },
    };
  } catch {
    console.warn(
      `[groq] explain invalid JSON/schema model=${model} finish=${finishReason ?? "unknown"} chars=${rawContent.length}`
    );
    throw new GroqApiError(502, "Groq returned an unreadable explanation.", {
      retryable: true,
      shouldFallbackToGemini: true,
    });
  }
}

/**
 * Generates a study chat reply via Groq Chat Completions using strict json_schema.
 * Uses the same LaTeX backslash repair and prose sanitization as explanations.
 * Never logs keys, PDF text, or chat messages, and never caches replies.
 */
export async function generateGroqChatReply(params: {
  targetNode: ConceptNode;
  graphNodes: ConceptNode[];
  knownNodes: ConceptNode[];
  missingNodes: ConceptNode[];
  sourceChunks: DocumentChunk[];
  recentMessages: ChatPromptMessage[];
  question: string;
  sourceTrimmed?: boolean;
  apiKey: string;
  model?: string;
  maxCompletionTokens?: number;
}): Promise<{ reply: string; model: string; usage: GroqUsage; finishReason: string | null }> {
  const apiKey = params.apiKey.trim();
  if (!apiKey) {
    throw new GroqApiError(401, "MISSING_GROQ_KEY", {
      retryable: false,
      shouldFallbackToGemini: true,
    });
  }

  const model = params.model ?? GROQ_EXPLAIN_MODEL;
  const maxCompletionTokens = params.maxCompletionTokens ?? GROQ_CHAT_MAX_OUTPUT_TOKENS;
  const { systemPrompt, userPrompt } = buildChatPrompt(params);

  const body: Record<string, unknown> = {
    model,
    messages: [
      { role: "system", content: systemPrompt },
      { role: "user", content: userPrompt },
    ],
    response_format: {
      type: "json_schema",
      json_schema: {
        name: "study_chat_reply",
        strict: true,
        schema: GROQ_CHAT_JSON_SCHEMA,
      },
    },
    max_completion_tokens: maxCompletionTokens,
    temperature: 0.3,
  };

  if (model.startsWith("openai/gpt-oss-")) {
    body.reasoning_effort = GROQ_EXPLAIN_REASONING_EFFORT;
  }

  let res: Response;
  try {
    res = await fetch(GROQ_CHAT_COMPLETIONS_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify(body),
      cache: "no-store",
      signal: AbortSignal.timeout(GROQ_REQUEST_TIMEOUT_MS),
    });
  } catch (error) {
    const isTimeout = error instanceof Error && /timeout|abort/i.test(error.name + error.message);
    throw new GroqApiError(
      isTimeout ? 504 : 503,
      "Groq is temporarily unavailable right now. Please try again shortly.",
      { retryable: true, shouldFallbackToGemini: true }
    );
  }

  if (!res.ok) {
    let detail = "";
    try {
      const errJson = (await res.json()) as GroqChatCompletionResponse;
      if (typeof errJson.error?.message === "string") {
        detail = redactKey(errJson.error.message, apiKey).slice(0, 200);
      }
    } catch {
      // Ignore non-JSON error body
    }

    if (res.status === 401 || res.status === 403) {
      throw new GroqApiError(
        401,
        "Your Groq API key appears invalid or lacks permission. Update your Groq API key to continue.",
        { retryable: false, shouldFallbackToGemini: false }
      );
    }

    if (res.status === 429) {
      console.warn(`[groq] chat rate-limited model=${model} status=429`);
      throw new GroqApiError(
        429,
        "Groq rate limit reached right now. Please try again shortly.",
        { retryable: true, shouldFallbackToGemini: true }
      );
    }

    console.warn(`[groq] chat failed model=${model} status=${res.status}${detail ? ` msg=${detail}` : ""}`);
    throw new GroqApiError(
      res.status >= 400 ? res.status : 503,
      "Groq is temporarily unavailable right now. Please try again shortly.",
      { retryable: true, shouldFallbackToGemini: true }
    );
  }

  let data: GroqChatCompletionResponse;
  try {
    data = (await res.json()) as GroqChatCompletionResponse;
  } catch {
    throw new GroqApiError(502, "Groq returned an invalid chat response.", {
      retryable: true,
      shouldFallbackToGemini: true,
    });
  }

  const choice = data.choices?.[0];
  const rawContent = choice?.message?.content;
  const finishReason = choice?.finish_reason ?? null;

  if (typeof rawContent !== "string" || !rawContent.trim()) {
    throw new GroqApiError(502, "Groq returned an empty chat reply.", {
      retryable: true,
      shouldFallbackToGemini: true,
    });
  }

  if (finishReason === "length") {
    console.warn(`[groq] chat truncated model=${model} chars=${rawContent.length}`);
    throw new GroqApiError(502, "Groq returned a truncated chat reply.", {
      retryable: true,
      shouldFallbackToGemini: true,
    });
  }

  try {
    const parsed = parseChatReplyJson(rawContent);
    return {
      reply: sanitizeExplanationText(parsed.reply),
      model,
      finishReason,
      usage: {
        promptTokens: data.usage?.prompt_tokens ?? null,
        completionTokens: data.usage?.completion_tokens ?? null,
        totalTokens: data.usage?.total_tokens ?? null,
      },
    };
  } catch {
    console.warn(
      `[groq] chat invalid JSON/schema model=${model} finish=${finishReason ?? "unknown"} chars=${rawContent.length}`
    );
    throw new GroqApiError(502, "Groq returned an unreadable chat reply.", {
      retryable: true,
      shouldFallbackToGemini: true,
    });
  }
}
