"use client";

import type {
  PDFDocumentLoadingTask,
  PDFPageProxy,
} from "pdfjs-dist/types/src/display/api";
import {
  ApiKeyRejectedError,
  detectRejectedKeyProvider,
  formatKeyRejectedMessage,
} from "@/lib/api-key-errors";
import { UPLOAD_LIMITS } from "@/config/limits";
import type { OcrPageResult } from "@/types/graph";

export interface PdfInspectionResult {
  numPages: number;
  fileName: string;
  sizeBytes: number;
}

export interface SlicedPdfPage {
  pageNumber: number;
  text: string;
  usedOcr: boolean;
  charCount: number;
}

export interface PageChunk {
  startPage: number;
  endPage: number;
  pages: SlicedPdfPage[];
  charCount: number;
}

export interface SlicePdfOptions {
  file: File;
  startPage: number;
  endPage: number;
  forceOcr: boolean;
  geminiApiKey: string;
  existingPages?: Map<number, SlicedPdfPage>;
  onProgress?: (status: string, percent: number) => void;
  limits?: {
    maxPagesPerSlice?: number;
    maxCharsPerSlice?: number;
    maxOcrPagesPerSlice?: number;
    maxOcrBatchImages?: number;
    maxOcrImageKb?: number;
    ocrAutoDetectMinChars?: number;
    ocrAutoDetectMinWords?: number;
  };
}

type PdfJsModule = typeof import("pdfjs-dist");

let pdfJsPromise: Promise<PdfJsModule> | null = null;

/**
 * Dynamically imports pdfjs-dist strictly in the browser (never during SSR)
 * and points the worker to the locally copied /pdf.worker.min.mjs file.
 */
async function loadPdfJs(): Promise<PdfJsModule> {
  if (typeof window === "undefined") {
    throw new Error("PDF parsing can only run in the browser.");
  }

  if (!pdfJsPromise) {
    pdfJsPromise = import("pdfjs-dist").then((pdfjs) => {
      pdfjs.GlobalWorkerOptions.workerSrc = "/pdf.worker.min.mjs";
      return pdfjs;
    });
  }

  return pdfJsPromise;
}

export async function inspectPdfFile(file: File): Promise<PdfInspectionResult> {
  const pdfjs = await loadPdfJs();
  const buffer = await file.arrayBuffer();
  const loadingTask: PDFDocumentLoadingTask = pdfjs.getDocument({
    data: new Uint8Array(buffer),
  });
  try {
    const doc = await loadingTask.promise;
    return {
      numPages: doc.numPages,
      fileName: file.name,
      sizeBytes: file.size,
    };
  } finally {
    await loadingTask.destroy().catch(() => {});
  }
}

function pageHasImageOps(fnArray: number[], ops: PdfJsModule["OPS"]): boolean {
  const imageOpCodes = new Set<number>([
    ops.paintImageXObject,
    ops.paintInlineImageXObject,
    ops.paintImageMaskXObject,
    ops.paintImageMaskXObjectGroup,
    ops.paintImageXObjectRepeat,
    ops.paintImageMaskXObjectRepeat,
    ops.paintInlineImageXObjectGroup,
  ]);
  return fnArray.some((fn) => imageOpCodes.has(fn));
}

function classifyPageForOcr(params: {
  pageNumber: number;
  extractedText: string;
  hasImages: boolean;
  forceOcr: boolean;
  minChars: number;
  minWords: number;
}): { sendToOcr: boolean; reason: string; charCount: number; wordCount: number } {
  const { extractedText, hasImages, forceOcr, minChars, minWords } = params;
  const charCount = extractedText.length;
  const wordCount = (extractedText.match(/[A-Za-z0-9]{2,}/g) ?? []).length;

  if (forceOcr) {
    return { sendToOcr: true, reason: "manual force OCR enabled", charCount, wordCount };
  }
  // Pages with real selectable text must NOT be sent to OCR just because they contain graphs/charts.
  if (charCount >= minChars && wordCount >= minWords) {
    return {
      sendToOcr: false,
      reason: "has selectable text (skipping OCR despite any graphs/images)",
      charCount,
      wordCount,
    };
  }
  if (!hasImages) {
    return {
      sendToOcr: false,
      reason: "no embedded images detected",
      charCount,
      wordCount,
    };
  }
  return {
    sendToOcr: true,
    reason:
      charCount === 0
        ? "image-only scanned page (0 chars)"
        : `low text (${charCount} chars, ${wordCount} words) with embedded image`,
    charCount,
    wordCount,
  };
}

/**
 * Splits extracted pages sequentially into strictly disjoint chunks respecting BOTH
 * maxPages (default 13) and maxChars (default 42,000). Never duplicates boundary pages.
 */
export function splitPagesIntoChunks(
  pages: SlicedPdfPage[],
  maxPages: number = UPLOAD_LIMITS.AUTO_CHUNK_MAX_PAGES,
  maxChars: number = UPLOAD_LIMITS.AUTO_CHUNK_MAX_CHARS
): PageChunk[] {
  const sorted = [...pages].sort((a, b) => a.pageNumber - b.pageNumber);
  const chunks: PageChunk[] = [];
  let current: SlicedPdfPage[] = [];
  let currentChars = 0;

  for (const page of sorted) {
    const wouldExceedPages = current.length >= maxPages;
    const wouldExceedChars = current.length > 0 && currentChars + page.text.length > maxChars;

    if (wouldExceedPages || wouldExceedChars) {
      chunks.push({
        startPage: current[0].pageNumber,
        endPage: current[current.length - 1].pageNumber,
        pages: current,
        charCount: currentChars,
      });
      current = [];
      currentChars = 0;
    }

    current.push(page);
    currentChars += page.text.length;
  }

  if (current.length > 0) {
    chunks.push({
      startPage: current[0].pageNumber,
      endPage: current[current.length - 1].pageNumber,
      pages: current,
      charCount: currentChars,
    });
  }

  return chunks;
}

async function renderPageToCompressedBase64(
  page: PDFPageProxy,
  maxKb: number
): Promise<{ mimeType: "image/jpeg" | "image/webp"; imageBase64: string }> {
  const maxBytes = maxKb * 1024;
  const scales = [1.8, 1.5, 1.25, 1.0, 0.8];
  const qualities = [0.82, 0.72, 0.6, 0.48];
  const mimeType: "image/jpeg" = "image/jpeg";

  for (const scale of scales) {
    const viewport = page.getViewport({ scale });
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.floor(viewport.width));
    canvas.height = Math.max(1, Math.floor(viewport.height));
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      throw new Error("Could not create 2D canvas context for OCR rendering.");
    }

    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    await page.render({
      canvas,
      canvasContext: ctx,
      viewport,
    }).promise;

    for (const quality of qualities) {
      const dataUrl = canvas.toDataURL(mimeType, quality);
      const base64 = dataUrl.slice(dataUrl.indexOf(",") + 1);
      const approxBytes = Math.ceil((base64.length * 3) / 4);
      if (approxBytes <= maxBytes) {
        canvas.width = 0;
        canvas.height = 0;
        return { mimeType, imageBase64: base64 };
      }
    }

    canvas.width = 0;
    canvas.height = 0;
  }

  throw new Error(`Could not compress scanned page below ${maxKb} KB limit.`);
}

async function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function postOcrBatchWithRetry(
  pages: Array<{ pageNumber: number; mimeType: "image/jpeg" | "image/webp"; imageBase64: string }>,
  geminiApiKey: string,
  onProgress?: (status: string) => void
): Promise<OcrPageResult[]> {
  const maxAttempts = 4;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const res = await fetch("/api/ocr", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-user-api-key": geminiApiKey,
      },
      body: JSON.stringify({ pages }),
    });

    if (res.ok) {
      const json = (await res.json()) as { pages: OcrPageResult[] };
      return json.pages;
    }

    let code = "";
    let detail = "";
    let provider: string | undefined;
    try {
      const body = (await res.json()) as {
        code?: string;
        error?: string;
        message?: string;
        provider?: string;
      };
      code = body.code ?? "";
      detail = body.error || body.message || "";
      provider = body.provider;
    } catch {
      detail = res.statusText || "";
    }

    const rejectedProvider = detectRejectedKeyProvider({
      status: res.status,
      code,
      error: detail,
      provider,
      defaultProvider: "gemini",
    });
    if (rejectedProvider) {
      throw new ApiKeyRejectedError(
        rejectedProvider,
        res.status,
        code,
        formatKeyRejectedMessage(rejectedProvider)
      );
    }

    const isRetryable =
      res.status === 429 ||
      res.status === 503 ||
      res.status === 502 ||
      res.status === 504 ||
      res.status === 500;

    if (isRetryable && attempt < maxAttempts) {
      const retryHeader = Number(res.headers.get("Retry-After"));
      const delayMs =
        Number.isFinite(retryHeader) && retryHeader > 0
          ? retryHeader * 1000
          : Math.min(20_000, 2500 * Math.pow(2, attempt - 1)) + Math.floor(Math.random() * 600);
      onProgress?.(
        `Reading scanned pages — HTTP ${res.status}, retrying in ${Math.round(delayMs / 1000)}s (attempt ${attempt + 1}/${maxAttempts})...`
      );
      await sleep(delayMs);
      continue;
    }

    const codePart = code ? ` (${code})` : "";
    const fallbackLabel = `Scanning pages ${pages.map((p) => p.pageNumber).join(", ")}`;
    throw new Error(`${fallbackLabel} failed [HTTP ${res.status}${codePart}]${detail ? `: ${detail}` : ""}`);
  }

  throw new Error("Reading scanned pages failed after repeated rate-limit retries.");
}

/**
 * Slices a PDF locally in the browser, extracts digital text, logs each page's OCR decision,
 * skips OCR on pages with real text even if they contain graphs/images, and transcribes
 * only truly scanned pages in batches of <= MAX_OCR_BATCH_IMAGES (2).
 * Reuses `existingPages` when resuming after a retry.
 */
export async function sliceAndExtractPdfPages(
  options: SlicePdfOptions
): Promise<{ pages: SlicedPdfPage[]; ocrPageCount: number; totalChars: number }> {
  const { file, startPage, endPage, forceOcr, geminiApiKey, existingPages, onProgress } = options;

  const maxTotalPages = options.limits?.maxPagesPerSlice ?? UPLOAD_LIMITS.MAX_TOTAL_PAGES_PER_RUN;
  const maxOcrPages =
    options.limits?.maxOcrPagesPerSlice ?? UPLOAD_LIMITS.BYOK_MAX_OCR_PAGES_PER_SLICE;
  const batchSize = options.limits?.maxOcrBatchImages ?? UPLOAD_LIMITS.MAX_OCR_BATCH_IMAGES;
  const maxImageKb = options.limits?.maxOcrImageKb ?? UPLOAD_LIMITS.MAX_OCR_IMAGE_KB;
  const minChars =
    options.limits?.ocrAutoDetectMinChars ?? UPLOAD_LIMITS.OCR_AUTO_DETECT_MIN_CHARS;
  const minWords =
    options.limits?.ocrAutoDetectMinWords ?? UPLOAD_LIMITS.OCR_AUTO_DETECT_MIN_WORDS;

  if (endPage < startPage) {
    throw new Error("End page must be greater than or equal to start page.");
  }

  const pageCount = endPage - startPage + 1;
  if (pageCount > maxTotalPages) {
    throw new Error(
      `Selected range (${pageCount} pages) exceeds the ${maxTotalPages}-page safety limit per run. Split it into smaller ranges.`
    );
  }

  onProgress?.("Opening PDF in browser...", 5);
  const pdfjs = await loadPdfJs();
  const buffer = await file.arrayBuffer();
  const loadingTask: PDFDocumentLoadingTask = pdfjs.getDocument({
    data: new Uint8Array(buffer),
  });

  try {
    const doc = await loadingTask.promise;
    const safeEnd = Math.min(endPage, doc.numPages);
    const pageTexts = new Map<number, string>();
    const ocrQueue: number[] = [];
    let reusedOcrCount = 0;

    // Pass 1: Extract digital text and log every page's OCR decision
    for (let p = startPage; p <= safeEnd; p++) {
      const cached = existingPages?.get(p);
      if (cached) {
        pageTexts.set(p, cached.text);
        if (cached.usedOcr) reusedOcrCount += 1;
        continue;
      }

      const idx = p - startPage + 1;
      onProgress?.(
        `Reading page ${p} (${idx}/${safeEnd - startPage + 1})...`,
        Math.round(5 + (idx / pageCount) * 28)
      );

      const page = await doc.getPage(p);
      const textContent = await page.getTextContent();
      const extractedText = textContent.items
        .map((item) => ("str" in item ? item.str : ""))
        .join(" ")
        .replace(/\s+/g, " ")
        .trim();

      let hasImages = false;
      if (forceOcr || extractedText.length < minChars || (extractedText.match(/[A-Za-z0-9]{2,}/g) ?? []).length < minWords) {
        const ops = await page.getOperatorList();
        hasImages = pageHasImageOps(ops.fnArray, pdfjs.OPS);
      }

      const decision = classifyPageForOcr({
        pageNumber: p,
        extractedText,
        hasImages,
        forceOcr,
        minChars,
        minWords,
      });

      if (process.env.NODE_ENV !== "production") {
        console.info("[pdf-ocr-check]", {
          page: p,
          charCount: decision.charCount,
          wordCount: decision.wordCount,
          hasImages,
          sentToOcr: decision.sendToOcr,
          reason: decision.reason,
        });
      }

      if (decision.sendToOcr) {
        ocrQueue.push(p);
      } else {
        pageTexts.set(p, extractedText);
      }
    }

    if (ocrQueue.length > maxOcrPages) {
      throw new Error(
        `This range has ${ocrQueue.length} scanned pages needing OCR (limit is ${maxOcrPages} per run). Select a smaller page range.`
      );
    }

    // Pass 2: Render & transcribe ONLY truly scanned pages in sequential batches of <= 2
    const ocrResults = new Map<number, string>();
    if (ocrQueue.length > 0) {
      for (let i = 0; i < ocrQueue.length; i += batchSize) {
        const batchPageNums = ocrQueue.slice(i, i + batchSize);
        const batchImages: Array<{
          pageNumber: number;
          mimeType: "image/jpeg" | "image/webp";
          imageBase64: string;
        }> = [];

        for (const p of batchPageNums) {
          onProgress?.(
            `Reading scanned pages (${p})...`,
            Math.round(33 + (i / ocrQueue.length) * 30)
          );
          const page = await doc.getPage(p);
          const rendered = await renderPageToCompressedBase64(page, maxImageKb);
          batchImages.push({ pageNumber: p, ...rendered });
        }

        onProgress?.(
          `Reading scanned pages ${batchPageNums.join(", ")} (${Math.min(
            i + batchSize,
            ocrQueue.length
          )}/${ocrQueue.length})...`,
          Math.round(33 + ((i + batchSize) / ocrQueue.length) * 40)
        );

        const transcribed = await postOcrBatchWithRetry(batchImages, geminiApiKey, (msg) =>
          onProgress?.(msg, Math.round(33 + (i / ocrQueue.length) * 40))
        );
        for (const item of transcribed) {
          ocrResults.set(item.pageNumber, item.text);
          // Populate cache incrementally so retry resumes cleanly without re-OCR'ing completed batches
          if (existingPages) {
            existingPages.set(item.pageNumber, {
              pageNumber: item.pageNumber,
              text: item.text,
              usedOcr: true,
              charCount: item.text.length,
            });
          }
        }
      }
    }

    const pages: SlicedPdfPage[] = [];
    let totalChars = 0;

    for (let p = startPage; p <= safeEnd; p++) {
      const cached = existingPages?.get(p);
      const usedOcr = ocrResults.has(p) || cached?.usedOcr === true;
      const text = (ocrResults.has(p) ? ocrResults.get(p) : pageTexts.get(p)) ?? "";
      const charCount = text.length;
      totalChars += charCount;
      const entry: SlicedPdfPage = { pageNumber: p, text, usedOcr, charCount };
      if (existingPages) existingPages.set(p, entry);
      pages.push(entry);
    }

    onProgress?.("PDF pages ready for concept extraction.", 75);
    return {
      pages,
      ocrPageCount: ocrQueue.length + reusedOcrCount,
      totalChars,
    };
  } finally {
    await loadingTask.destroy().catch(() => {});
  }
}
