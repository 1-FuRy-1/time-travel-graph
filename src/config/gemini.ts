/**
 * Centralized Gemini 3.x model configuration.
 * Keep all model IDs here so upgrades and fallbacks stay in one place.
 */
export const GEMINI_MODEL_CHAIN = [
  "gemini-3.5-flash-lite",
  "gemini-3.8-flash",
  "gemini-3.1-flash-lite",
] as const;

/**
 * Explanation-specific chain: prefers the stronger explanation model first,
 * then falls back seamlessly on 503/transient spikes or 404 model unavailability.
 */
export const GEMINI_EXPLAIN_MODEL_CHAIN = [
  "gemini-3.8-flash",
  "gemini-3.5-flash-lite",
  "gemini-3.1-flash-lite",
] as const;

export const GEMINI_MODEL = GEMINI_MODEL_CHAIN[0];
export const GEMINI_MAX_RETRIES_PER_MODEL = 2;
export const GEMINI_EXPLAIN_MAX_OUTPUT_TOKENS = 6144;
