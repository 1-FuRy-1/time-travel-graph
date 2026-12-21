import { NextRequest, NextResponse } from "next/server";
import { UPLOAD_LIMITS } from "@/config/limits";
import { transcribeHandwrittenPages } from "@/lib/llm";
import { checkAndConsumeQuota } from "@/lib/quota";
import { getCachedOcrPage, hashContent, saveCachedOcrPage } from "@/lib/store";
import { OcrRequestSchema, type OcrPageResult } from "@/types/graph";

export const maxDuration = 60;

export async function POST(req: NextRequest) {
  try {
    const rawBody: unknown = await req.json();
    const parsed = OcrRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Invalid OCR request body", details: parsed.error.flatten() },
        { status: 400 }
      );
    }

    const body = parsed.data;
    const userApiKey = req.headers.get("x-user-api-key") ?? undefined;
    const isByok = Boolean(userApiKey?.trim());

    const maxBytes = UPLOAD_LIMITS.MAX_OCR_IMAGE_KB * 1024;
    for (const page of body.pages) {
      const approxBytes = Math.ceil((page.imageBase64.length * 3) / 4);
      if (approxBytes > maxBytes) {
        return NextResponse.json(
          {
            code: "IMAGE_TOO_LARGE",
            error: `Page ${page.pageNumber} exceeds the ${UPLOAD_LIMITS.MAX_OCR_IMAGE_KB} KB compressed image limit.`,
            limits: UPLOAD_LIMITS,
          },
          { status: 413 }
        );
      }
    }

    const cachedResults: OcrPageResult[] = [];
    const uncachedPages: Array<{
      pageNumber: number;
      mimeType: "image/jpeg" | "image/webp" | "image/png";
      imageBase64: string;
      cacheKey: string;
    }> = [];

    for (const page of body.pages) {
      const cacheKey = body.documentHash
        ? `${body.documentHash}:page_${page.pageNumber}`
        : hashContent(page.imageBase64);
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
      if (!isByok) {
        const quota = await checkAndConsumeQuota("ocr", uncachedPages.length);
        if (!quota.allowed) {
          return NextResponse.json(
            {
              code: "OCR_QUOTA_EXCEEDED",
              error: "Daily OCR page quota exceeded. Provide your own Gemini API key via x-user-api-key.",
              remaining: quota.remaining,
            },
            { status: 429 }
          );
        }
      }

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
    const message = error instanceof Error ? error.message : "Failed to transcribe pages";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
