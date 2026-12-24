/**
 * Centralized Gemini 3.x model configuration.
 * Keep all model IDs here so upgrades and fallbacks stay in one place.
 * Order matches key daily quotas: 500/day, 500/day, 20/day.
 */
export const GEMINI_MODEL_CHAIN = [
  "gemini-3.5-flash-lite",
  "gemini-3.1-flash-lite",
  "gemini-3.8-flash",
] as const;

/**
 * Explanation-specific chain (aligned with key daily quotas so 3.8-flash's 20/day limit is saved as fallback).
 */
export const GEMINI_EXPLAIN_MODEL_CHAIN = [
  "gemini-3.5-flash-lite",
  "gemini-3.1-flash-lite",
  "gemini-3.8-flash",
] as const;

export const GEMINI_MODEL = GEMINI_MODEL_CHAIN[0];
export const GEMINI_MAX_RETRIES_PER_MODEL = 2;
export const GEMINI_MAX_REQUESTS_PER_MIN = 15;
export const GEMINI_EXPLAIN_MAX_OUTPUT_TOKENS = 6144;
