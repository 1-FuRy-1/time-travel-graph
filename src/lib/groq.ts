const GROQ_MODELS_URL = "https://api.groq.com/openai/v1/models";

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
