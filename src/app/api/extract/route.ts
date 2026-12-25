import { NextRequest, NextResponse } from "next/server";
import { UPLOAD_LIMITS } from "@/config/limits";
import {
  computeExtractCacheKey,
  getCachedExtraction,
  saveCachedExtraction,
} from "@/lib/cache";
import { chunkDocument, chunkPages } from "@/lib/chunker";
import { buildValidDAG, prefixSliceGraph } from "@/lib/graph";
import { extractConceptGraph, GeminiApiError, MissingApiKeyError } from "@/lib/llm";
import {
  checkBurstRateLimit,
  getRequiredUserApiKey,
  isRequestBodyTooLarge,
} from "@/lib/rate-limit";
import { ExtractRequestSchema } from "@/types/drive";

export const maxDuration = 180;

export async function POST(req: NextRequest) {
  const userApiKey = getRequiredUserApiKey(req);
  if (!userApiKey) {
    return NextResponse.json(
      { code: "MISSING_API_KEY", provider: "gemini", error: "MISSING_API_KEY" },
      { status: 401 }
    );
  }

  const rate = await checkBurstRateLimit(req, "extract");
  if (!rate.allowed) {
    return NextResponse.json(
      { code: "RATE_LIMITED", error: "Too many extraction requests. Please slow down." },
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
          error: `Request body exceeds ${UPLOAD_LIMITS.MAX_REQUEST_BODY_MB} MB limit.`,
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

    const parsed = ExtractRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Invalid extract payload", details: parsed.error.flatten() },
        { status: 400 }
      );
    }

    const { title, content, pages, pageRange, sourceId } = parsed.data;
    const totalChars = pages?.length
      ? pages.reduce((sum, p) => sum + p.text.length, 0)
      : (content?.length ?? 0);

    if (totalChars > UPLOAD_LIMITS.BYOK_MAX_CHARS_PER_SLICE) {
      return NextResponse.json(
        {
          code: "SLICE_LIMIT_EXCEEDED",
          error: `Slice content exceeds the ${UPLOAD_LIMITS.BYOK_MAX_CHARS_PER_SLICE.toLocaleString()} character limit.`,
          limits: UPLOAD_LIMITS,
        },
        { status: 413 }
      );
    }

    if (pageRange) {
      if (pageRange.endPage < pageRange.startPage) {
        return NextResponse.json(
          { error: "pageRange.endPage must be greater than or equal to pageRange.startPage" },
          { status: 400 }
        );
      }

      const slicePageCount = pageRange.endPage - pageRange.startPage + 1;
      if (slicePageCount > UPLOAD_LIMITS.BYOK_MAX_PAGES_PER_SLICE) {
        return NextResponse.json(
          {
            code: "SLICE_LIMIT_EXCEEDED",
            error: `Slice page count (${slicePageCount}) exceeds the ${UPLOAD_LIMITS.BYOK_MAX_PAGES_PER_SLICE} page limit.`,
            limits: UPLOAD_LIMITS,
          },
          { status: 413 }
        );
      }
    }

    const chunks = pages?.length
      ? chunkPages(pages)
      : chunkDocument(content ?? "", 1500, pageRange?.startPage);

    if (chunks.length === 0) {
      return NextResponse.json(
        { error: "No extractable text chunks found in this slice." },
        { status: 400 }
      );
    }

    // Cache strictly by server-computed SHA-256 of canonicalized chunk payloads (never client hashes)
    const cacheKey = computeExtractCacheKey({
      chunks: chunks.map((c) => ({
        pageNumber: c.pageNumber ?? null,
        sectionTitle: c.sectionTitle,
        content: c.content,
      })),
    });

    let canonicalResult = await getCachedExtraction(cacheKey);
    let cached = false;

    if (canonicalResult) {
      cached = true;
    } else {
      const chunkLabel = pageRange ? `p.${pageRange.startPage}-${pageRange.endPage}` : "unknown";
      const rawGraph = await extractConceptGraph(chunks, userApiKey, chunkLabel);
      const graph = buildValidDAG(rawGraph.nodes, rawGraph.edges);
      canonicalResult = { graph, chunks };
      await saveCachedExtraction(cacheKey, canonicalResult);
    }

    // Prefix IDs AFTER cache lookup/save so identical slices hit the shared cache across users
    const output = sourceId
      ? prefixSliceGraph(canonicalResult.graph, canonicalResult.chunks, sourceId)
      : canonicalResult;

    return NextResponse.json(
      {
        title,
        graph: output.graph,
        chunks: output.chunks,
        pageRange,
        sourceId,
        cached,
      },
      { status: 200 }
    );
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
        ? "INVALID_LLM_JSON"
        : error?.constructor?.name === "ZodError"
          ? "LLM_SCHEMA_MISMATCH"
          : "EXTRACT_ERROR";
    console.error(`[api/extract] ${code}:`, error);
    return NextResponse.json(
      {
        code,
        error: `Extraction error (${code}): ${detail}`,
        retryable: code === "INVALID_LLM_JSON" || code === "LLM_SCHEMA_MISMATCH",
      },
      { status: code === "EXTRACT_ERROR" ? 500 : 502 }
    );
  }
}
