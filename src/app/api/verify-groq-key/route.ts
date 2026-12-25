import { NextRequest, NextResponse } from "next/server";
import { verifyGroqApiKey } from "@/lib/groq";
import { checkBurstRateLimit, getRequiredUserGroqApiKey } from "@/lib/rate-limit";

export const maxDuration = 30;

export async function POST(req: NextRequest) {
  const groqApiKey = getRequiredUserGroqApiKey(req);
  if (!groqApiKey) {
    return NextResponse.json({ valid: false, error: "MISSING_GROQ_KEY" }, { status: 401 });
  }

  const rate = await checkBurstRateLimit(req, "verify-groq-key", groqApiKey);
  if (!rate.allowed) {
    return NextResponse.json(
      { valid: false, error: "Too many key verification attempts. Please wait a moment.", retryable: true },
      {
        status: 429,
        headers: { "Retry-After": String(rate.retryAfterSec) },
      }
    );
  }

  const result = await verifyGroqApiKey(groqApiKey);
  if (!result.valid) {
    const retryable = result.status === 429 || result.status === 503;
    return NextResponse.json(
      { valid: false, error: result.error, retryable },
      { status: result.status }
    );
  }

  return NextResponse.json({ valid: true }, { status: 200 });
}
