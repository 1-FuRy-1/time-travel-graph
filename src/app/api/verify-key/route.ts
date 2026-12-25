import { NextRequest, NextResponse } from "next/server";
import { verifyGeminiApiKey } from "@/lib/llm";
import { checkBurstRateLimit, getRequiredUserApiKey } from "@/lib/rate-limit";

export const maxDuration = 60;

export async function POST(req: NextRequest) {
  const userApiKey = getRequiredUserApiKey(req);
  if (!userApiKey) {
    return NextResponse.json({ valid: false, error: "MISSING_API_KEY" }, { status: 401 });
  }

  const rate = await checkBurstRateLimit(req, "verify-key");
  if (!rate.allowed) {
    return NextResponse.json(
      { valid: false, error: "Too many key verification attempts. Please wait a moment." },
      {
        status: 429,
        headers: { "Retry-After": String(rate.retryAfterSec) },
      }
    );
  }

  const result = await verifyGeminiApiKey(userApiKey);
  if (!result.valid) {
    const retryable = result.status === 429 || result.status === 503;
    return NextResponse.json(
      { valid: false, error: result.error, retryable },
      { status: result.status }
    );
  }

  return NextResponse.json({ valid: true }, { status: 200 });
}
