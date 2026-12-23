import { NextRequest, NextResponse } from "next/server";
import { UPLOAD_LIMITS } from "@/config/limits";
import {
  computeExplainCacheKey,
  getCachedExplanation,
  saveCachedExplanation,
} from "@/lib/cache";
import { getAncestorIds } from "@/lib/graph";
import {
  GeminiApiError,
  generateConstrainedExplanation,
  MissingApiKeyError,
} from "@/lib/llm";
import { sanitizeExplanationText } from "@/lib/math-render";
import {
  checkBurstRateLimit,
  getRequiredUserApiKey,
  isRequestBodyTooLarge,
} from "@/lib/rate-limit";
import { fetchWikipediaSummary } from "@/lib/wikipedia";
import { ExplainRequestSchema } from "@/types/drive";
import type { ConceptGraph, ConceptNode, ExplainResponse } from "@/types/graph";

export const maxDuration = 60;

export async function POST(req: NextRequest) {
  const userApiKey = getRequiredUserApiKey(req);
  if (!userApiKey) {
    return NextResponse.json({ error: "MISSING_API_KEY" }, { status: 401 });
  }

  const rate = checkBurstRateLimit(req, "explain");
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

    // Cache strictly by server-computed SHA-256 of every explanation input and output-affecting field
    const cacheKey = computeExplainCacheKey({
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
      sourceChunks: sourceChunks.map((c) => ({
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

    if (!bypassCache) {
      const cached = await getCachedExplanation(cacheKey);
      if (cached) {
        return NextResponse.json(
          {
            ...cached,
            explanation: sanitizeExplanationText(cached.explanation),
            analogy: sanitizeExplanationText(cached.analogy),
            cached: true,
          },
          { status: 200 }
        );
      }
    }

    const llmOutput = await generateConstrainedExplanation({
      targetNode,
      knownNodes,
      missingNodes,
      downstreamNodes,
      sourceChunks,
      externalReference,
      apiKey: userApiKey,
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
      cached: false,
    };

    await saveCachedExplanation(cacheKey, result);
    return NextResponse.json(result, { status: 200 });
  } catch (error) {
    if (error instanceof MissingApiKeyError) {
      return NextResponse.json({ error: "MISSING_API_KEY" }, { status: 401 });
    }
    if (error instanceof GeminiApiError) {
      return NextResponse.json(
        { error: error.message, retryable: error.retryable },
        { status: error.status }
      );
    }
    console.error("[api/explain] Unexpected error:", error);
    return NextResponse.json(
      { error: "Failed to generate explanation. Please retry.", retryable: true },
      { status: 500 }
    );
  }
}
