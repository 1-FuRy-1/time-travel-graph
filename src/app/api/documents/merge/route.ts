import { randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { UPLOAD_LIMITS } from "@/config/limits";
import { applyMergePlan } from "@/lib/graph";
import { generateMergePlan } from "@/lib/llm";
import { checkAndConsumeQuota } from "@/lib/quota";
import { findDocumentByHash, getDocument, hashContent, saveDocument } from "@/lib/store";
import type { StoredDocument } from "@/types/graph";

export const maxDuration = 60;

const MergeDocumentsSchema = z.object({
  title: z.string().min(1).max(200),
  documentIds: z.array(z.string().min(1)).min(2).max(UPLOAD_LIMITS.MAX_MERGE_DOCS),
});

export async function POST(req: NextRequest) {
  try {
    const rawBody: unknown = await req.json();
    const parsed = MergeDocumentsSchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Invalid merge request body", details: parsed.error.flatten() },
        { status: 400 }
      );
    }

    const { title, documentIds } = parsed.data;
    const userApiKey = req.headers.get("x-user-api-key") ?? undefined;
    const isByok = Boolean(userApiKey?.trim());

    const docs: StoredDocument[] = [];
    for (const docId of documentIds) {
      const doc = await getDocument(docId);
      if (!doc) {
        return NextResponse.json({ error: `Document not found: ${docId}` }, { status: 404 });
      }
      docs.push(doc);
    }

    const mergeHash = hashContent(`merge::${[...documentIds].sort().join(",")}`);
    const existing = await findDocumentByHash(mergeHash);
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

    const plan = await generateMergePlan(docs, userApiKey);
    const { chunks, graph } = applyMergePlan(docs, plan);

    const mergedDoc: StoredDocument = {
      id: `merged-${randomUUID()}`,
      title,
      contentHash: mergeHash,
      isMerged: true,
      mergedFromDocIds: documentIds,
      createdAt: new Date().toISOString(),
      chunks,
      graph,
      explanationCache: {},
    };

    await saveDocument(mergedDoc);
    return NextResponse.json(mergedDoc, { status: 201 });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Failed to merge documents";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
