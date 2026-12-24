/**
 * Centralized Groq model configuration for study explanations.
 * Deprecated models (shut down Aug 16, 2026): llama-3.1-8b-instant, llama-3.3-70b-versatile.
 * Active candidates to compare via scripts/compare-explain-models.ts:
 * - openai/gpt-oss-120b
 * - openai/gpt-oss-20b
 * - qwen/qwen3.8-27b
 */
export const GROQ_EXPLAIN_MODEL_CANDIDATES = [
  "openai/gpt-oss-120b",
  "openai/gpt-oss-20b",
  "qwen/qwen3.8-27b",
] as const;

export const GROQ_EXPLAIN_MODEL = "openai/gpt-oss-120b";
export const GROQ_EXPLAIN_REASONING_EFFORT = "medium" as const;

/**
 * Conservative token budget sized for Groq's reported 8,000 TPM free-tier limit
 * (input + output tokens combined). Keep headroom below 8,000 for tokenizer variance.
 * `max_completion_tokens` is raised to 3,200 to give `reasoning_effort: "medium"` room
 * to think and still finish the structured explanation without truncation; source notes
 * are capped at 9,800 chars (~3,267 conservative tokens) to fit cleanly within 7,500.
 */
export const GROQ_FREE_TIER_TPM_BUDGET = 7_500;
export const GROQ_EXPLAIN_MAX_OUTPUT_TOKENS = 3_200;
export const GROQ_CHAT_MAX_OUTPUT_TOKENS = 1_500;
export const GROQ_ESTIMATED_CHARS_PER_TOKEN = 3; // conservative for math/LaTeX-heavy notes
export const GROQ_MAX_SOURCE_CHARS = 9_800;
export const GROQ_CHAT_MAX_SOURCE_CHARS = 8_000;
export const GROQ_CHAT_MAX_CONCEPT_LIST_CHARS = 4_500;
export const GROQ_CHAT_MAX_HISTORY_CHARS = 3_600;
export const CHAT_MAX_RECENT_MESSAGES = 8;
export const GROQ_REQUEST_TIMEOUT_MS = 30_000;
