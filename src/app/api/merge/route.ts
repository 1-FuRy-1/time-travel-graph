import { NextRequest, NextResponse } from "next/server";
import { UPLOAD_LIMITS } from "@/config/limits";
import {
  computeMergeCacheKey,
  getCachedMergePlan,
  saveCachedMergePlan,
} from "@/lib/cache";
import { applyStatelessMergePlan } from "@/lib/graph";
import { GeminiApiError, generateMergePlan, MissingApiKeyError } from "@/lib/llm";
import {
  checkBurstRateLimit,
  getRequiredUserApiKey,
  isRequestBodyTooLarge,
} from "@/lib/rate-limit";
import { MergeRequestSchema } from "@/types/drive";

export const maxDuration = 180;

export async function POST(req: NextRequest) {
  const userApiKey = getRequiredUserApiKey(req);
  if (!userApiKey) {
    return NextResponse.json(
      { code: "MISSING_API_KEY", provider: "gemini", error: "MISSING_API_KEY" },
      { status: 401 }
    );
  }

  const rate = await checkBurstRateLimit(req, "merge");
  if (!rate.allowed) {
    return NextResponse.json(
      { code: "RATE_LIMITED", error: "Too many merge requests. Please slow down." },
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
          error: `Merge payload exceeds ${UPLOAD_LIMITS.MAX_REQUEST_BODY_MB} MB limit (send nodes and edges only, no raw chunk text).`,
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

    const parsed = MergeRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Invalid merge payload", details: parsed.error.flatten() },
        { status: 400 }
      );
    }

    const { mode, graphs } = parsed.data;

    // Cache strictly by server-computed SHA-256 of canonicalized mode + all graph inputs
    const cacheKey = computeMergeCacheKey({
      mode,
      graphs: graphs.map((g, idx) => ({
        id: g.id,
        role: mode === "attach" && idx === 0 ? "existing" : "slice",
        prefix: mode === "attach" && idx === 0 ? "" : g.sourceId || g.id,
        sourceId: g.sourceId ?? null,
        title: g.title,
        pageRange: g.pageRange ?? null,
        nodes: g.nodes.map((n) => ({
          id: n.id,
          label: n.label,
          shortSummary: n.shortSummary,
          difficulty: n.difficulty,
          origin: n.origin,
          wikiQuery: n.wikiQuery ?? null,
          depth: n.depth ?? null,
          sourceChunkIds: [...n.sourceChunkIds],
        })),
        edges: g.edges.map((e) => ({
          id: e.id,
          source: e.source,
          target: e.target,
          weight: e.weight,
          reason: e.reason,
        })),
      })),
    });

    let plan = await getCachedMergePlan(cacheKey);
    let cached = false;

    if (plan) {
      cached = true;
    } else {
      const chunkLabel = `${mode}:${graphs
        .map((g) => (g.pageRange ? `p.${g.pageRange.startPage}-${g.pageRange.endPage}` : "existing"))
        .join("+")}`;
      plan = await generateMergePlan(graphs, mode, userApiKey, chunkLabel);
      await saveCachedMergePlan(cacheKey, plan);
    }

    const { graph: mergedGraph, nodeIdRedirects } = applyStatelessMergePlan(graphs, plan, mode);

    return NextResponse.json(
      {
        plan,
        mergedGraph,
        nodeIdRedirects,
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
        ? "INVALID_MERGE_JSON"
        : error?.constructor?.name === "ZodError"
          ? "MERGE_SCHEMA_MISMATCH"
          : "MERGE_ERROR";
    console.error(`[api/merge] ${code}:`, error);
    return NextResponse.json(
      {
        code,
        error: `Merge error (${code}): ${detail}`,
        retryable: code === "INVALID_MERGE_JSON" || code === "MERGE_SCHEMA_MISMATCH",
      },
      { status: code === "MERGE_ERROR" ? 500 : 502 }
    );
  }
}
