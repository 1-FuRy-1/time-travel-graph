import { randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { UPLOAD_LIMITS } from "@/config/limits";
import { chunkDocument, chunkPages } from "@/lib/chunker";
import { buildValidDAG } from "@/lib/graph";
import { extractConceptGraph } from "@/lib/llm";
import { checkAndConsumeQuota } from "@/lib/quota";
import { findDocumentByHash, hashContent, listDocuments, saveDocument } from "@/lib/store";
import { IngestDocumentSchema, type StoredDocument } from "@/types/graph";

export const maxDuration = 60;

export async function GET() {
  try {
    const documents = await listDocuments();
    return NextResponse.json({ documents, limits: UPLOAD_LIMITS }, { status: 200 });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Failed to list documents";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const rawBody: unknown = await req.json();
    const parsed = IngestDocumentSchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Invalid document payload", details: parsed.error.flatten() },
        { status: 400 }
      );
    }

    const { title, content, pageRange, pages } = parsed.data;
    const userApiKey = req.headers.get("x-user-api-key") ?? undefined;
    const isByok = Boolean(userApiKey?.trim());

    const maxChars = isByok
      ? UPLOAD_LIMITS.BYOK_MAX_CHARS_PER_SLICE
      : UPLOAD_LIMITS.FREE_MAX_CHARS_PER_SLICE;
    const maxPages = isByok
      ? UPLOAD_LIMITS.BYOK_MAX_PAGES_PER_SLICE
      : UPLOAD_LIMITS.FREE_MAX_PAGES_PER_SLICE;

    if (content.length > maxChars) {
      return NextResponse.json(
        {
          code: "SLICE_LIMIT_EXCEEDED",
          error: `Slice content exceeds the ${maxChars.toLocaleString()} character limit.`,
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
      if (slicePageCount > maxPages) {
        return NextResponse.json(
          {
            code: "SLICE_LIMIT_EXCEEDED",
            error: `Slice page count (${slicePageCount}) exceeds the ${maxPages} page limit.`,
            limits: UPLOAD_LIMITS,
          },
          { status: 413 }
        );
      }
    }

    const contentHash = hashContent(content);
    const existing = await findDocumentByHash(contentHash);
    if (existing) {
      return NextResponse.json({ ...existing, cached: true }, { status: 200 });
    }

    if (!isByok) {
      const quota = await checkAndConsumeQuota("extract");
      if (!quota.allowed) {
        return NextResponse.json(
          {
            code: "QUOTA_EXCEEDED",
            error: "Daily extraction quota exceeded. Provide your own Gemini API key via x-user-api-key.",
            remaining: quota.remaining,
          },
          { status: 429 }
        );
      }
    }

    const chunks = pages?.length
      ? chunkPages(pages)
      : chunkDocument(content, 1500, pageRange?.startPage);

    const rawGraph = await extractConceptGraph(chunks, userApiKey);
    const graph = buildValidDAG(rawGraph.nodes, rawGraph.edges);

    const doc: StoredDocument = {
      id: `doc-${randomUUID()}`,
      title,
      contentHash,
      pageRange,
      createdAt: new Date().toISOString(),
      chunks,
      graph,
      explanationCache: {},
    };

    await saveDocument(doc);
    return NextResponse.json(doc, { status: 201 });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Failed to ingest document";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
