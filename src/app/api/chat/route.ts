import { NextRequest, NextResponse } from "next/server";
import { GROQ_EXPLAIN_MODEL } from "@/config/groq";
import { UPLOAD_LIMITS } from "@/config/limits";
import { getAncestorIds } from "@/lib/graph";
import { generateGroqChatReply, GroqApiError } from "@/lib/groq";
import {
  GeminiApiError,
  generateGeminiChatReply,
  MissingApiKeyError,
} from "@/lib/llm";
import {
  CHAT_PROMPT_VERSION,
  computeGroqChatSourceCharBudget,
  findChatPriorityChunkIds,
  isChatRefusalReply,
  trimSourceChunksForGroq,
} from "@/lib/prompts";
import {
  checkBurstRateLimit,
  getRequiredUserApiKey,
  getRequiredUserGroqApiKey,
  isRequestBodyTooLarge,
} from "@/lib/rate-limit";
import { ChatRequestSchema, type ChatResponse } from "@/types/drive";
import type { ConceptGraph, ConceptNode } from "@/types/graph";

export const maxDuration = 240;

/**
 * Stateless study chat endpoint.
 * - Never reads or writes any shared server cache (cache-*.json).
 * - Groq primary (trimmed to free-tier TPM budget), automatic Gemini fallback (15 RPM pacer + model order).
 * - Never logs keys, PDF text, or chat messages.
 */
export async function POST(req: NextRequest) {
  const groqApiKey = getRequiredUserGroqApiKey(req);
  const geminiApiKey = getRequiredUserApiKey(req);
  if (!groqApiKey && !geminiApiKey) {
    return NextResponse.json(
      { code: "MISSING_API_KEY", provider: "both", error: "MISSING_API_KEY" },
      { status: 401 }
    );
  }

  const rate = await checkBurstRateLimit(req, "chat", geminiApiKey ?? groqApiKey);
  if (!rate.allowed) {
    return NextResponse.json(
      { code: "RATE_LIMITED", error: "Too many chat messages. Please slow down." },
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
          error: `Chat payload exceeds ${UPLOAD_LIMITS.MAX_REQUEST_BODY_MB} MB limit.`,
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

    const parsed = ChatRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Invalid chat request body", details: parsed.error.flatten() },
        { status: 400 }
      );
    }

    const {
      targetNode: rawTarget,
      topology,
      knownNodeIds,
      sourceChunks: rawChunks,
      recentMessages,
      question,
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

    const knownIdSet = new Set(knownNodeIds);
    const ancestorIds = getAncestorIds(topologyGraph, targetNode.id);
    const knownNodes = ancestorIds
      .filter((aid) => knownIdSet.has(aid))
      .sort()
      .map((nid) => nodeById.get(nid))
      .filter((n): n is ConceptNode => Boolean(n));
    const missingNodes = ancestorIds
      .filter((aid) => !knownIdSet.has(aid))
      .sort()
      .map((nid) => nodeById.get(nid))
      .filter((n): n is ConceptNode => Boolean(n));

    // Include chunks linked to the current concept OR any other graph concept named in the question
    const priorityChunkIds = findChatPriorityChunkIds(topologyGraph.nodes, targetNode, question);
    const prioritySet = new Set(priorityChunkIds);
    const linkedChunks = rawChunks.filter((c) => prioritySet.has(c.id));
    const expandedPages = new Set<number>();
    for (const c of linkedChunks) {
      if (typeof c.pageNumber === "number") {
        expandedPages.add(c.pageNumber - 1);
        expandedPages.add(c.pageNumber);
        expandedPages.add(c.pageNumber + 1);
      }
    }
    const relevantChunks =
      expandedPages.size > 0
        ? rawChunks.filter(
            (c) =>
              prioritySet.has(c.id) ||
              (c.pageNumber !== undefined && expandedPages.has(c.pageNumber))
          )
        : linkedChunks;

    let groqError: GroqApiError | null = null;

    // 1. Primary path: Groq (trimmed strictly within free-tier TPM budget)
    if (groqApiKey) {
      const budgetChars = computeGroqChatSourceCharBudget({
        targetNode,
        graphNodes: topologyGraph.nodes,
        knownNodes,
        missingNodes,
        recentMessages,
        question,
      });
      const groqTrim = trimSourceChunksForGroq(relevantChunks, priorityChunkIds, budgetChars);

      try {
        const groqReply = await generateGroqChatReply({
          targetNode,
          graphNodes: topologyGraph.nodes,
          knownNodes,
          missingNodes,
          sourceChunks: groqTrim.chunks,
          recentMessages,
          question,
          sourceTrimmed: groqTrim.trimmed,
          apiKey: groqApiKey,
          model: GROQ_EXPLAIN_MODEL,
        });

        const payload: ChatResponse = {
          reply: groqReply.reply,
          provider: "groq",
          model: groqReply.model,
          promptVersion: CHAT_PROMPT_VERSION,
          refused: isChatRefusalReply(groqReply.reply),
          sourceTrimmed: groqTrim.trimmed,
        };
        return NextResponse.json(payload, { status: 200 });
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
          console.warn(`[chat] Falling back from Groq to Gemini status=${err.status}`);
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
          console.warn("[chat] Falling back from Groq to Gemini status=503");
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

    try {
      const geminiReply = await generateGeminiChatReply({
        targetNode,
        graphNodes: topologyGraph.nodes,
        knownNodes,
        missingNodes,
        sourceChunks: relevantChunks,
        recentMessages,
        question,
        apiKey: geminiApiKey,
      });

      const payload: ChatResponse = {
        reply: geminiReply.reply,
        provider: "gemini",
        model: geminiReply.model,
        promptVersion: CHAT_PROMPT_VERSION,
        refused: isChatRefusalReply(geminiReply.reply),
        sourceTrimmed: false,
      };
      return NextResponse.json(payload, { status: 200 });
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

      console.warn("[chat] Gemini returned an unreadable chat reply.");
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
        { error: "Could not parse the AI reply. Please retry.", retryable: true },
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
    console.error("[api/chat] Unexpected error:", error instanceof Error ? error.name : "UnknownError");
    return NextResponse.json(
      { error: "Failed to answer right now. Please retry.", retryable: true },
      { status: 500 }
    );
  }
}
