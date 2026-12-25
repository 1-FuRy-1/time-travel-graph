import { NextRequest, NextResponse } from "next/server";
import { GEMINI_EXPLAIN_MODEL_CHAIN } from "@/config/gemini";
import { GROQ_EXPLAIN_MODEL } from "@/config/groq";
import { UPLOAD_LIMITS } from "@/config/limits";
import {
  computeExplainCacheKey,
  deleteCachedExplanation,
  getCachedExplanation,
  saveCachedExplanation,
} from "@/lib/cache";
import { getAncestorIds } from "@/lib/graph";
import { generateGroqExplanation, GroqApiError } from "@/lib/groq";
import {
  GeminiApiError,
  generateConstrainedExplanation,
  MissingApiKeyError,
} from "@/lib/llm";
import { sanitizeExplanationText } from "@/lib/math-render";
import {
  computeGroqSourceCharBudget,
  EXPLANATION_PROMPT_VERSION,
  trimSourceChunksForGroq,
} from "@/lib/prompts";
import {
  checkBurstRateLimit,
  getRequiredUserApiKey,
  getRequiredUserGroqApiKey,
  isRequestBodyTooLarge,
} from "@/lib/rate-limit";
import { fetchWikipediaSummary } from "@/lib/wikipedia";
import { ExplainRequestSchema } from "@/types/drive";
import type { ConceptGraph, ConceptNode, DocumentChunk, ExplainResponse } from "@/types/graph";

export const maxDuration = 240;

export async function POST(req: NextRequest) {
  const groqApiKey = getRequiredUserGroqApiKey(req);
  const geminiApiKey = getRequiredUserApiKey(req);
  if (!groqApiKey && !geminiApiKey) {
    return NextResponse.json(
      { code: "MISSING_API_KEY", provider: "both", error: "MISSING_API_KEY" },
      { status: 401 }
    );
  }

  const rate = await checkBurstRateLimit(req, "explain", geminiApiKey ?? groqApiKey);
  if (!rate.allowed) {
    return NextResponse.json(
      { code: "RATE_LIMITED", error: "Too many explanation requests. Please slow down." },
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
          error: `Explain payload exceeds ${UPLOAD_LIMITS.MAX_REQUEST_BODY_MB} MB limit.`,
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

    const parsed = ExplainRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Invalid explain request body", details: parsed.error.flatten() },
        { status: 400 }
      );
    }

    const {
      targetNode: rawTarget,
      topology,
      knownNodeIds,
      sourceChunks: rawChunks,
      bypassCache,
    } = parsed.data;

    const targetNode: ConceptNode = {
      ...rawTarget,
      depth: rawTarget.depth ?? 0,
    };

    const topologyGraph: ConceptGraph = {
      nodes: topology.nodes.map((n) => ({ ...n, depth: n.depth ?? 0 })),
      edges: topology.edges.map((e, idx) => ({
        id: e.id ?? `edge-${idx}`,
        source: e.source,
        target: e.target,
        weight: e.weight ?? 1,
        reason: e.reason ?? "",
      })),
    };

    const nodeById = new Map<string, ConceptNode>(topologyGraph.nodes.map((n) => [n.id, n]));
    if (!nodeById.has(targetNode.id)) {
      nodeById.set(targetNode.id, targetNode);
      topologyGraph.nodes.push(targetNode);
    }

    // Intersect knownNodeIds strictly with topological ancestors server-side
    const knownIdSet = new Set(knownNodeIds);
    const ancestorIds = getAncestorIds(topologyGraph, targetNode.id);
    const relevantKnownIds = ancestorIds.filter((aid) => knownIdSet.has(aid)).sort();
    const missingIds = ancestorIds.filter((aid) => !knownIdSet.has(aid)).sort();

    const knownNodes = relevantKnownIds
      .map((nid) => nodeById.get(nid))
      .filter((n): n is ConceptNode => Boolean(n));
    const missingNodes = missingIds
      .map((nid) => nodeById.get(nid))
      .filter((n): n is ConceptNode => Boolean(n));

    // Direct downstream concepts enabled by this concept
    const downstreamIds = Array.from(
      new Set(
        topologyGraph.edges
          .filter((e) => e.source === targetNode.id)
          .map((e) => e.target)
      )
    ).sort();
    const downstreamNodes = downstreamIds
      .map((nid) => nodeById.get(nid))
      .filter((n): n is ConceptNode => Boolean(n));

    // Keep full chunks referenced by targetNode.sourceChunkIds, sibling chunks on those pages,
    // and adjacent pages (p - 1, p + 1) when provided so spanning definitions/examples stay intact.
    const referencedChunkIds = new Set(targetNode.sourceChunkIds);
    const linkedChunks = rawChunks.filter((c) => referencedChunkIds.has(c.id));
    const expandedPages = new Set<number>();
    for (const c of linkedChunks) {
      if (typeof c.pageNumber === "number") {
        expandedPages.add(c.pageNumber - 1);
        expandedPages.add(c.pageNumber);
        expandedPages.add(c.pageNumber + 1);
      }
    }
    const sourceChunks =
      expandedPages.size > 0
        ? rawChunks.filter(
            (c) =>
              referencedChunkIds.has(c.id) ||
              (c.pageNumber !== undefined && expandedPages.has(c.pageNumber))
          )
        : linkedChunks;

    const externalReference =
      targetNode.origin === "external"
        ? await fetchWikipediaSummary(targetNode.wikiQuery || targetNode.label)
        : null;

    // Cache strictly by server-computed SHA-256 of provider, model, prompt version, and all inputs
    const makeExplainCacheKey = (
      provider: "groq" | "gemini",
      model: string,
      chunksUsed: DocumentChunk[]
    ) =>
      computeExplainCacheKey({
        provider,
        model,
        promptVersion: EXPLANATION_PROMPT_VERSION,
        targetNode: {
          id: targetNode.id,
          label: targetNode.label,
          shortSummary: targetNode.shortSummary,
          difficulty: targetNode.difficulty,
          origin: targetNode.origin,
          wikiQuery: targetNode.wikiQuery ?? null,
          depth: targetNode.depth,
          sourceChunkIds: [...targetNode.sourceChunkIds],
        },
        knownNodes: knownNodes.map((n) => ({
          id: n.id,
          label: n.label,
          shortSummary: n.shortSummary,
        })),
        missingNodes: missingNodes.map((n) => ({
          id: n.id,
          label: n.label,
          shortSummary: n.shortSummary,
        })),
        downstreamNodes: downstreamNodes.map((n) => ({
          id: n.id,
          label: n.label,
          shortSummary: n.shortSummary,
        })),
        sourceChunks: chunksUsed.map((c) => ({
          id: c.id,
          docId: c.docId,
          index: c.index,
          sectionTitle: c.sectionTitle,
          pageNumber: c.pageNumber ?? null,
          content: c.content,
        })),
        externalReference: externalReference
          ? {
              title: externalReference.title,
              summary: externalReference.summary,
              url: externalReference.url,
            }
          : null,
      });

    let groqError: GroqApiError | null = null;
    let groqCacheKeyForInvalidation: string | null = null;

    // 1. Primary path: Groq (trimmed to stay safely inside free-tier per-minute token limits)
    if (groqApiKey) {
      const groqBudgetChars = computeGroqSourceCharBudget({
        targetNode,
        knownNodes,
        missingNodes,
        downstreamNodes,
        externalReference,
      });
      const groqTrim = trimSourceChunksForGroq(
        sourceChunks,
        targetNode.sourceChunkIds,
        groqBudgetChars
      );
      const groqCacheKey = makeExplainCacheKey("groq", GROQ_EXPLAIN_MODEL, groqTrim.chunks);
      groqCacheKeyForInvalidation = groqCacheKey;

      if (!bypassCache) {
        const cachedGroq = await getCachedExplanation(groqCacheKey);
        if (cachedGroq) {
          return NextResponse.json(
            {
              ...cachedGroq,
              explanation: sanitizeExplanationText(cachedGroq.explanation),
              analogy: sanitizeExplanationText(cachedGroq.analogy),
              provider: cachedGroq.provider ?? "groq",
              model: cachedGroq.model ?? GROQ_EXPLAIN_MODEL,
              promptVersion: cachedGroq.promptVersion ?? EXPLANATION_PROMPT_VERSION,
              cached: true,
            },
            { status: 200 }
          );
        }
      }

      try {
        const groqOutput = await generateGroqExplanation({
          targetNode,
          knownNodes,
          missingNodes,
          downstreamNodes,
          sourceChunks: groqTrim.chunks,
          externalReference,
          sourceTrimmed: groqTrim.trimmed,
          apiKey: groqApiKey,
          model: GROQ_EXPLAIN_MODEL,
        });

        const result: ExplainResponse = {
          targetNodeId: targetNode.id,
          targetLabel: targetNode.label,
          origin: targetNode.origin,
          explanation: groqOutput.explanation,
          analogy: groqOutput.analogy,
          knownPrereqsUsed: groqOutput.knownPrereqsUsed,
          missingPrereqsFlagged: groqOutput.missingPrereqsFlagged,
          sourceChunks: groqTrim.chunks,
          externalReference,
          provider: "groq",
          model: groqOutput.model,
          promptVersion: EXPLANATION_PROMPT_VERSION,
          sourceTrimmed: groqTrim.trimmed,
          cached: false,
        };

        await saveCachedExplanation(groqCacheKey, result);
        return NextResponse.json(result, { status: 200 });
      } catch (err) {
        if (err instanceof GroqApiError) {
          if (!err.shouldFallbackToGemini) {
            return NextResponse.json(
              { error: err.message, retryable: err.retryable, provider: "groq" },
              { status: err.status }
            );
          }
          groqError = err;
          if (!geminiApiKey) {
            return NextResponse.json(
              { error: err.message, retryable: err.retryable, provider: "groq" },
              { status: err.status }
            );
          }
          console.warn(
            `[explain] Falling back from Groq to Gemini status=${err.status}`
          );
        } else {
          if (!geminiApiKey) {
            return NextResponse.json(
              { error: "Groq is temporarily unavailable right now. Please try again shortly.", retryable: true },
              { status: 503 }
            );
          }
          groqError = new GroqApiError(
            503,
            "Groq is temporarily unavailable right now. Please try again shortly.",
            { retryable: true, shouldFallbackToGemini: true }
          );
          console.warn("[explain] Falling back from Groq to Gemini status=503");
        }
      }
    }

    // 2. Fallback path: Gemini (uses existing 15 req/min pacer and GEMINI_EXPLAIN_MODEL_CHAIN)
    if (!geminiApiKey) {
      return NextResponse.json(
        { code: "MISSING_API_KEY", provider: "gemini", error: "MISSING_API_KEY" },
        { status: 401 }
      );
    }

    const primaryGeminiCacheKey = makeExplainCacheKey(
      "gemini",
      GEMINI_EXPLAIN_MODEL_CHAIN[0],
      sourceChunks
    );

    if (!bypassCache) {
      const cachedGemini = await getCachedExplanation(primaryGeminiCacheKey);
      if (cachedGemini) {
        return NextResponse.json(
          {
            ...cachedGemini,
            explanation: sanitizeExplanationText(cachedGemini.explanation),
            analogy: sanitizeExplanationText(cachedGemini.analogy),
            provider: cachedGemini.provider ?? "gemini",
            model: cachedGemini.model ?? GEMINI_EXPLAIN_MODEL_CHAIN[0],
            promptVersion: cachedGemini.promptVersion ?? EXPLANATION_PROMPT_VERSION,
            cached: true,
          },
          { status: 200 }
        );
      }
    }

    try {
      const llmOutput = await generateConstrainedExplanation({
        targetNode,
        knownNodes,
        missingNodes,
        downstreamNodes,
        sourceChunks,
        externalReference,
        apiKey: geminiApiKey,
      });

      const result: ExplainResponse = {
        targetNodeId: targetNode.id,
        targetLabel: targetNode.label,
        origin: targetNode.origin,
        explanation: llmOutput.explanation,
        analogy: llmOutput.analogy,
        knownPrereqsUsed: llmOutput.knownPrereqsUsed,
        missingPrereqsFlagged: llmOutput.missingPrereqsFlagged,
        sourceChunks,
        externalReference,
        provider: "gemini",
        model: llmOutput.model,
        promptVersion: EXPLANATION_PROMPT_VERSION,
        sourceTrimmed: false,
        cached: false,
      };

      const geminiCacheKey = makeExplainCacheKey("gemini", llmOutput.model, sourceChunks);
      if (bypassCache) {
        if (groqCacheKeyForInvalidation) {
          await deleteCachedExplanation(groqCacheKeyForInvalidation);
        }
        if (geminiCacheKey !== primaryGeminiCacheKey) {
          await deleteCachedExplanation(primaryGeminiCacheKey);
        }
      }
      await saveCachedExplanation(geminiCacheKey, result);
      return NextResponse.json(result, { status: 200 });
    } catch (geminiErr) {
      if (geminiErr instanceof MissingApiKeyError) {
        return NextResponse.json(
          { code: "MISSING_API_KEY", provider: "gemini", error: "MISSING_API_KEY" },
          { status: 401 }
        );
      }
      if (geminiErr instanceof GeminiApiError) {
        if (geminiErr.status === 401 || geminiErr.status === 403) {
          return NextResponse.json(
            { error: geminiErr.message, retryable: false, provider: "gemini" },
            { status: geminiErr.status }
          );
        }
        if (groqError) {
          const bothRateLimited = groqError.status === 429 && geminiErr.status === 429;
          return NextResponse.json(
            {
              error: bothRateLimited
                ? "Both Groq and Gemini rate limits are reached right now. Please try again shortly."
                : "Both Groq and Gemini are temporarily unavailable right now. Please try again shortly.",
              retryable: true,
            },
            { status: bothRateLimited ? 429 : 503 }
          );
        }
        return NextResponse.json(
          { error: geminiErr.message, retryable: geminiErr.retryable, provider: "gemini" },
          { status: geminiErr.status }
        );
      }

      // Invalid/unparseable Gemini JSON or schema mismatch — never cached
      console.warn("[explain] Gemini returned an unreadable explanation.");
      if (groqError) {
        return NextResponse.json(
          {
            error: "Both Groq and Gemini are temporarily unavailable right now. Please try again shortly.",
            retryable: true,
          },
          { status: 503 }
        );
      }
      return NextResponse.json(
        { error: "Could not parse the AI explanation. Please retry.", retryable: true },
        { status: 502 }
      );
    }
  } catch (error) {
    if (error instanceof MissingApiKeyError) {
      return NextResponse.json(
        { code: "MISSING_API_KEY", provider: "both", error: "MISSING_API_KEY" },
        { status: 401 }
      );
    }
    console.error("[api/explain] Unexpected error:", error instanceof Error ? error.name : "UnknownError");
    return NextResponse.json(
      { error: "Failed to generate explanation. Please retry.", retryable: true },
      { status: 500 }
    );
  }
}
