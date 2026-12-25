export type RejectedKeyProvider = "gemini" | "groq" | "both";

export class ApiKeyRejectedError extends Error {
  readonly provider: RejectedKeyProvider;
  readonly status: number;
  readonly code: string;

  constructor(provider: RejectedKeyProvider, status: number, code: string, message?: string) {
    super(message || formatKeyRejectedMessage(provider));
    this.name = "ApiKeyRejectedError";
    this.provider = provider;
    this.status = status;
    this.code = code;
  }
}

export function isTransientHttpStatus(status: number): boolean {
  return (
    status === 404 ||
    status === 408 ||
    status === 429 ||
    status === 500 ||
    status === 502 ||
    status === 503 ||
    status === 504
  );
}

export function formatKeyRejectedMessage(provider: RejectedKeyProvider): string {
  if (provider === "gemini") {
    return "Your Gemini API key was rejected (invalid, revoked, or lacks permission). Update it to continue.";
  }
  if (provider === "groq") {
    return "Your Groq API key was rejected (invalid, revoked, or lacks permission). Update it to continue.";
  }
  return "Your API keys are missing or were rejected. Update them to continue.";
}

/**
 * Classifies an HTTP error response as a rejected API key vs transient/other error.
 * Strictly returns `null` for rate limits (429), outages (5xx/408/404), and non-auth 400s.
 */
export function detectRejectedKeyProvider(params: {
  status: number;
  code?: string;
  error?: string;
  provider?: string;
  defaultProvider?: RejectedKeyProvider;
}): RejectedKeyProvider | null {
  const { status, code = "", error = "", provider, defaultProvider } = params;

  // Never treat rate limits, timeouts, missing models, or server outages as a dead key
  if (isTransientHttpStatus(status) || code === "RATE_LIMITED") {
    return null;
  }

  const isMissingKey =
    code === "MISSING_API_KEY" ||
    error === "MISSING_API_KEY" ||
    code === "MISSING_GROQ_KEY" ||
    error === "MISSING_GROQ_KEY";

  const isAuth400 =
    status === 400 &&
    /API_KEY_INVALID|API key not valid|invalid.*api[\s_-]?key|UNAUTHENTICATED|PERMISSION_DENIED/i.test(
      error
    );

  const isRejected = status === 401 || status === 403 || isMissingKey || isAuth400;
  if (!isRejected) {
    return null;
  }

  if (provider === "gemini" || provider === "groq" || provider === "both") {
    return provider;
  }
  if (code === "MISSING_GROQ_KEY" || error === "MISSING_GROQ_KEY") {
    return "groq";
  }
  if (code.startsWith("GEMINI_")) {
    return "gemini";
  }

  const mentionsGroq = /\bgroq\b/i.test(error);
  const mentionsGemini = /\bgemini\b/i.test(error);
  if (mentionsGroq && !mentionsGemini) return "groq";
  if (mentionsGemini && !mentionsGroq) return "gemini";
  if (/API_KEY_INVALID|API key not valid/i.test(error) && !mentionsGroq) return "gemini";

  return defaultProvider ?? "both";
}

/**
 * Text-only fallback for UI components that receive an error string without a typed provider.
 * Strictly excludes rate limits / temporary outages so they never trigger "Update API keys".
 */
export function detectRejectedKeyFromText(errorText: string | null | undefined): RejectedKeyProvider | null {
  if (!errorText) return null;
  if (/rate[\s_-]?limit|quota|temporarily unavailable|high demand|\b429\b|\b503\b|\b502\b|\b504\b/i.test(errorText)) {
    return null;
  }
  const looksLikeKeyError =
    /missing_api_key|missing_groq_key|api[\s_-]?key.*(invalid|rejected|revoked|permission|missing)|invalid.*key|unauthorized|\b401\b|\b403\b/i.test(
      errorText
    );
  if (!looksLikeKeyError) return null;

  const mentionsGroq = /\bgroq\b/i.test(errorText);
  const mentionsGemini = /\bgemini\b/i.test(errorText);
  if (mentionsGroq && !mentionsGemini) return "groq";
  if (mentionsGemini && !mentionsGroq) return "gemini";
  return "both";
}

export function isDriveExpiredErrorMessage(errorText: string | null | undefined): boolean {
  if (!errorText) return false;
  return /google drive session expired|token_expired|reconnect drive/i.test(errorText);
}

/**
 * Determines whether a stored error should clear automatically when `updatedProvider` gets a
 * newly verified key.
 * - Never clears Google Drive session-expired messages.
 * - Groq-only errors clear when Groq is updated (not when only Gemini changes).
 * - Gemini-only errors clear when Gemini is updated (not when only Groq changes).
 * - "both" or unattributed errors clear when either key is updated.
 */
export function shouldClearErrorOnKeyUpdate(
  errorProvider: RejectedKeyProvider | null,
  errorText: string | null | undefined,
  updatedProvider: "gemini" | "groq"
): boolean {
  if (!errorText) return false;
  if (isDriveExpiredErrorMessage(errorText)) return false;

  if (errorProvider === "both") return true;
  if (errorProvider === "gemini" || errorProvider === "groq") {
    return errorProvider === updatedProvider;
  }

  const mentionsGroq = /\bgroq\b/i.test(errorText);
  const mentionsGemini = /\bgemini\b/i.test(errorText);
  if (mentionsGroq && !mentionsGemini) return updatedProvider === "groq";
  if (mentionsGemini && !mentionsGroq) return updatedProvider === "gemini";
  return true;
}
