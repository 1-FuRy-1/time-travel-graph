import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getAncestorIds } from "@/lib/graph";
import { generateConstrainedExplanation } from "@/lib/llm";
import { checkAndConsumeQuota } from "@/lib/quota";
import { getDocument, saveCachedExplanation } from "@/lib/store";
import { fetchWikipediaSummary } from "@/lib/wikipedia";
import type { ExplainResponse } from "@/types/graph";

export const maxDuration = 60;

const ExplainRequestSchema = z.object({
  targetNodeId: z.string().min(1),
  knownNodeIds: z.array(z.string()).default([]),
});

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const rawBody: unknown = await req.json();
    const parsed = ExplainRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Invalid explain request body", details: parsed.error.flatten() },
        { status: 400 }
      );
    }

    const { targetNodeId, knownNodeIds } = parsed.data;
    const userApiKey = req.headers.get("x-user-api-key") ?? undefined;
    const isByok = Boolean(userApiKey?.trim());

    const doc = await getDocument(id);
    if (!doc) {
      return NextResponse.json({ error: "Document not found" }, { status: 404 });
    }

    const targetNode = doc.graph.nodes.find((n) => n.id === targetNodeId);
    if (!targetNode) {
      return NextResponse.json({ error: "Target concept node not found" }, { status: 404 });
    }

    const knownIdSet = new Set(knownNodeIds);
    const ancestorIds = getAncestorIds(doc.graph, targetNodeId);
    const relevantKnownIds = ancestorIds.filter((aid) => knownIdSet.has(aid)).sort();
    const missingIds = ancestorIds.filter((aid) => !knownIdSet.has(aid));

    const cacheKey = `${targetNodeId}::${relevantKnownIds.join(",")}`;
    const cached = doc.explanationCache[cacheKey];
    if (cached) {
      return NextResponse.json({ ...cached, cached: true }, { status: 200 });
    }

    if (!isByok) {
      const quota = await checkAndConsumeQuota("explain");
      if (!quota.allowed) {
        return NextResponse.json(
          {
            code: "QUOTA_EXCEEDED",
            error: "Daily explanation quota exceeded. Provide your own Gemini API key via x-user-api-key.",
            remaining: quota.remaining,
          },
          { status: 429 }
        );
      }
    }

    const nodeById = new Map(doc.graph.nodes.map((n) => [n.id, n]));
    const knownNodes = relevantKnownIds
      .map((nid) => nodeById.get(nid))
      .filter((n): n is NonNullable<typeof n> => Boolean(n));
    const missingNodes = missingIds
      .map((nid) => nodeById.get(nid))
      .filter((n): n is NonNullable<typeof n> => Boolean(n));

    const sourceChunkIdSet = new Set(targetNode.sourceChunkIds);
    const sourceChunks = doc.chunks.filter((c) => sourceChunkIdSet.has(c.id));

    const externalReference =
      targetNode.origin === "external"
        ? await fetchWikipediaSummary(targetNode.wikiQuery || targetNode.label)
        : null;

    const llmOutput = await generateConstrainedExplanation({
      targetNode,
      knownNodes,
      missingNodes,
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

    await saveCachedExplanation(id, cacheKey, result);
    return NextResponse.json(result, { status: 200 });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Failed to generate explanation";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
