import { NextRequest, NextResponse } from "next/server";
import { UPLOAD_LIMITS } from "@/config/limits";
import { computeOcrCacheKey, getCachedOcrPage, saveCachedOcrPage } from "@/lib/cache";
import { GeminiApiError, MissingApiKeyError, transcribeHandwrittenPages } from "@/lib/llm";
import {
  checkBurstRateLimit,
  getRequiredUserApiKey,
  isRequestBodyTooLarge,
} from "@/lib/rate-limit";
import { OcrRequestSchema, type OcrPageResult } from "@/types/graph";

export const maxDuration = 180;

export async function POST(req: NextRequest) {
  const userApiKey = getRequiredUserApiKey(req);
  if (!userApiKey) {
    return NextResponse.json(
      { code: "MISSING_API_KEY", provider: "gemini", error: "MISSING_API_KEY" },
      { status: 401 }
    );
  }

  const rate = await checkBurstRateLimit(req, "ocr");
  if (!rate.allowed) {
    return NextResponse.json(
      { code: "RATE_LIMITED", error: "Too many OCR requests. Please slow down." },
      {
        status: 429,
        headers: { "Retry-After": String(rate.retryAfterSec) },
      }
    );
  }

  try {
    const rawText = await req.text();
    if (isRequestBodyTooLarge(Buffer.byteLength(rawText, "utf8"))) {
      return NextResponse.json(
        {
          code: "PAYLOAD_TOO_LARGE",
          error: `OCR request body exceeds ${UPLOAD_LIMITS.MAX_REQUEST_BODY_MB} MB limit.`,
        },
        { status: 413 }
      );
    }

    let rawBody: unknown;
    try {
      rawBody = JSON.parse(rawText);
    } catch {
      return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
    }

    const parsed = OcrRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Invalid OCR request body", details: parsed.error.flatten() },
        { status: 400 }
      );
    }

    const body = parsed.data;
    const maxBytes = UPLOAD_LIMITS.MAX_OCR_IMAGE_KB * 1024;
    const cachedResults: OcrPageResult[] = [];
    const uncachedPages: Array<{
      pageNumber: number;
      mimeType: "image/jpeg" | "image/webp" | "image/png";
      imageBase64: string;
      cacheKey: string;
    }> = [];

    for (const page of body.pages) {
      const rawBytes = Buffer.from(page.imageBase64, "base64");
      if (rawBytes.byteLength > maxBytes) {
        return NextResponse.json(
          {
            code: "IMAGE_TOO_LARGE",
            error: `Page ${page.pageNumber} exceeds the ${UPLOAD_LIMITS.MAX_OCR_IMAGE_KB} KB compressed image limit.`,
            limits: UPLOAD_LIMITS,
          },
          { status: 413 }
        );
      }

      // Cache strictly by server-computed SHA-256 of mimeType + actual decoded image bytes
      const cacheKey = computeOcrCacheKey(page.mimeType, rawBytes);
      const cached = await getCachedOcrPage(cacheKey);
      if (cached !== null) {
        cachedResults.push({
          pageNumber: page.pageNumber,
          text: cached,
          cached: true,
        });
      } else {
        uncachedPages.push({
          pageNumber: page.pageNumber,
          mimeType: page.mimeType,
          imageBase64: page.imageBase64,
          cacheKey,
        });
      }
    }

    const freshResults: OcrPageResult[] = [];
    if (uncachedPages.length > 0) {
      const transcribed = await transcribeHandwrittenPages(
        uncachedPages.map(({ pageNumber, mimeType, imageBase64 }) => ({
          pageNumber,
          mimeType,
          imageBase64,
        })),
        userApiKey
      );

      const cacheKeyByPage = new Map(uncachedPages.map((p) => [p.pageNumber, p.cacheKey]));
      for (const result of transcribed) {
        const cacheKey = cacheKeyByPage.get(result.pageNumber);
        if (cacheKey) {
          await saveCachedOcrPage(cacheKey, result.text);
        }
        freshResults.push({
          pageNumber: result.pageNumber,
          text: result.text,
          cached: false,
        });
      }
    }

    const pages = [...cachedResults, ...freshResults].sort(
      (a, b) => a.pageNumber - b.pageNumber
    );

    return NextResponse.json({ pages }, { status: 200 });
  } catch (error) {
    if (error instanceof MissingApiKeyError) {
      return NextResponse.json(
        { code: "MISSING_API_KEY", provider: "gemini", error: "MISSING_API_KEY" },
        { status: 401 }
      );
    }
    if (error instanceof GeminiApiError) {
      return NextResponse.json(
        {
          code: `GEMINI_${error.status}`,
          provider: "gemini",
          error: error.message,
          retryable: error.retryable,
        },
        { status: error.status }
      );
    }
    const detail = error instanceof Error ? error.message.slice(0, 300) : String(error).slice(0, 300);
    const code =
      error instanceof SyntaxError
        ? "INVALID_OCR_JSON"
        : error?.constructor?.name === "ZodError"
          ? "OCR_SCHEMA_MISMATCH"
          : "OCR_ERROR";
    console.error(`[api/ocr] ${code}:`, error);
    return NextResponse.json(
      {
        code,
        error: `OCR error (${code}): ${detail}`,
        retryable: code === "INVALID_OCR_JSON" || code === "OCR_SCHEMA_MISMATCH",
      },
      { status: code === "OCR_ERROR" ? 500 : 502 }
    );
  }
}
