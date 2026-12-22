"use client";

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

export interface SlicePdfOptions {
  file: File;
  startPage: number;
  endPage: number;
  forceOcr: boolean;
  geminiApiKey: string;
  onProgress?: (status: string, percent: number) => void;
  limits?: {
    maxPagesPerSlice: number;
    maxCharsPerSlice: number;
    maxOcrPagesPerSlice: number;
    maxOcrBatchImages: number;
    maxOcrImageKb: number;
    ocrAutoDetectMinChars: number;
  };
}

interface PdfJsModule {
  GlobalWorkerOptions: { workerSrc: string };
  OPS: Record<string, number>;
  getDocument: (params: { data: ArrayBuffer | Uint8Array }) => {
    promise: Promise<PdfJsDocument>;
  };
}

interface PdfJsDocument {
  numPages: number;
  getPage: (pageNum: number) => Promise<PdfJsPage>;
  destroy: () => Promise<void>;
}

interface PdfJsPage {
  getTextContent: () => Promise<{ items: Array<{ str?: string }> }>;
  getOperatorList: () => Promise<{ fnArray: number[] }>;
  getViewport: (params: { scale: number }) => { width: number; height: number };
  render: (params: {
    canvasContext: CanvasRenderingContext2D;
    viewport: { width: number; height: number };
    canvas?: HTMLCanvasElement;
  }) => { promise: Promise<void> };
}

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
    pdfJsPromise = import("pdfjs-dist").then((mod) => {
      const pdfjs = mod as unknown as PdfJsModule;
      pdfjs.GlobalWorkerOptions.workerSrc = "/pdf.worker.min.mjs";
      return pdfjs;
    });
  }

  return pdfJsPromise;
}

export async function inspectPdfFile(file: File): Promise<PdfInspectionResult> {
  const pdfjs = await loadPdfJs();
  const buffer = new Uint8Array(await file.arrayBuffer());
  const doc = await pdfjs.getDocument({ data: buffer }).promise;
  try {
    return {
      numPages: doc.numPages,
      fileName: file.name,
      sizeBytes: file.size,
    };
  } finally {
    await doc.destroy().catch(() => {});
  }
}

function pageHasImageOps(fnArray: number[], ops: Record<string, number>): boolean {
  const imageOpCodes = new Set<number>(
    [
      ops.paintImageXObject,
      ops.paintInlineImageXObject,
      ops.paintImageMaskXObject,
      ops.paintJpegXObject,
      ops.paintImageXObjectRepeat,
      ops.paintImageMaskXObjectRepeat,
      ops.paintInlineImageXObjectGroup,
    ].filter((code): code is number => typeof code === "number")
  );
  return fnArray.some((fn) => imageOpCodes.has(fn));
}

async function renderPageToCompressedBase64(
  page: PdfJsPage,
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
      canvasContext: ctx,
      viewport,
      canvas,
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

async function postOcrBatchWithRetry(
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

    if (res.status === 429 && attempt < maxAttempts) {
      const retryHeader = Number(res.headers.get("Retry-After"));
      const delayMs =
        Number.isFinite(retryHeader) && retryHeader > 0
          ? retryHeader * 1000
          : Math.min(16_000, 1500 * Math.pow(2, attempt - 1));
      onProgress?.(
        `Gemini rate limit hit (429). Retrying OCR batch in ${Math.round(delayMs / 1000)}s...`
      );
      await sleep(delayMs);
      continue;
    }

    let message = `OCR failed (${res.status})`;
    try {
      const errJson = (await res.json()) as { error?: string };
      if (errJson.error) message = errJson.error;
    } catch {
      // Keep fallback message
    }
    throw new Error(message);
  }

  throw new Error("OCR batch failed after repeated rate-limit retries.");
}

/**
 * Slices a PDF locally in the browser, extracts digital text, auto-detects handwritten/scanned
 * pages (text < 250 chars AND image ops present), renders flagged pages to compressed JPEG
 * images, and calls POST /api/ocr sequentially in batches of <= MAX_OCR_BATCH_IMAGES (2).
 */
export async function sliceAndExtractPdfPages(
  options: SlicePdfOptions
): Promise<{ pages: SlicedPdfPage[]; ocrPageCount: number; totalChars: number }> {
  const { file, startPage, endPage, forceOcr, geminiApiKey, onProgress } = options;

  const maxPages = options.limits?.maxPagesPerSlice ?? UPLOAD_LIMITS.BYOK_MAX_PAGES_PER_SLICE;
  const maxChars = options.limits?.maxCharsPerSlice ?? UPLOAD_LIMITS.BYOK_MAX_CHARS_PER_SLICE;
  const maxOcrPages =
    options.limits?.maxOcrPagesPerSlice ?? UPLOAD_LIMITS.BYOK_MAX_OCR_PAGES_PER_SLICE;
  const batchSize = options.limits?.maxOcrBatchImages ?? UPLOAD_LIMITS.MAX_OCR_BATCH_IMAGES;
  const maxImageKb = options.limits?.maxOcrImageKb ?? UPLOAD_LIMITS.MAX_OCR_IMAGE_KB;
  const minTextChars =
    options.limits?.ocrAutoDetectMinChars ?? UPLOAD_LIMITS.OCR_AUTO_DETECT_MIN_CHARS;

  if (endPage < startPage) {
    throw new Error("End page must be greater than or equal to start page.");
  }

  const pageCount = endPage - startPage + 1;
  if (pageCount > maxPages) {
    throw new Error(
      `Selected slice has ${pageCount} pages, exceeding the ${maxPages}-page limit. Slice your PDF chapter by chapter.`
    );
  }

  onProgress?.("Opening PDF in browser...", 5);
  const pdfjs = await loadPdfJs();
  const buffer = new Uint8Array(await file.arrayBuffer());
  const doc = await pdfjs.getDocument({ data: buffer }).promise;

  try {
    const safeEnd = Math.min(endPage, doc.numPages);
    const pageTexts = new Map<number, string>();
    const ocrQueue: number[] = [];

    // Pass 1: Extract digital text and auto-detect handwritten/scanned pages
    for (let p = startPage; p <= safeEnd; p++) {
      const idx = p - startPage + 1;
      onProgress?.(
        `Reading page ${p} (${idx}/${safeEnd - startPage + 1})...`,
        Math.round(5 + (idx / pageCount) * 30)
      );

      const page = await doc.getPage(p);
      const textContent = await page.getTextContent();
      const extractedText = textContent.items
        .map((item) => item.str ?? "")
        .join(" ")
        .replace(/\s+/g, " ")
        .trim();

      if (forceOcr) {
        ocrQueue.push(p);
      } else if (extractedText.length < minTextChars) {
        const ops = await page.getOperatorList();
        if (pageHasImageOps(ops.fnArray, pdfjs.OPS)) {
          ocrQueue.push(p);
        } else {
          pageTexts.set(p, extractedText);
        }
      } else {
        pageTexts.set(p, extractedText);
      }
    }

    if (ocrQueue.length > maxOcrPages) {
      throw new Error(
        `This slice has ${ocrQueue.length} scanned/handwritten pages needing OCR, exceeding the ${maxOcrPages}-page OCR limit per slice. Select a smaller page range.`
      );
    }

    // Pass 2: Render flagged pages & OCR sequentially in batches of <= MAX_OCR_BATCH_IMAGES (2)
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
            `Rendering scanned page ${p} for OCR...`,
            Math.round(35 + (i / ocrQueue.length) * 35)
          );
          const page = await doc.getPage(p);
          const rendered = await renderPageToCompressedBase64(page, maxImageKb);
          batchImages.push({ pageNumber: p, ...rendered });
        }

        onProgress?.(
          `Transcribing handwritten pages ${batchPageNums.join(", ")} (${Math.min(
            i + batchSize,
            ocrQueue.length
          )}/${ocrQueue.length})...`,
          Math.round(35 + ((i + batchSize) / ocrQueue.length) * 45)
        );

        const transcribed = await postOcrBatchWithRetry(batchImages, geminiApiKey, (msg) =>
          onProgress?.(msg, Math.round(35 + (i / ocrQueue.length) * 45))
        );
        for (const item of transcribed) {
          ocrResults.set(item.pageNumber, item.text);
        }
      }
    }

    const pages: SlicedPdfPage[] = [];
    let totalChars = 0;

    for (let p = startPage; p <= safeEnd; p++) {
      const usedOcr = ocrResults.has(p);
      const text = (usedOcr ? ocrResults.get(p) : pageTexts.get(p)) ?? "";
      totalChars += text.length;
      pages.push({
        pageNumber: p,
        text,
        usedOcr,
        charCount: text.length,
      });
    }

    if (totalChars > maxChars) {
      throw new Error(
        `Extracted slice contains ${totalChars.toLocaleString()} characters, exceeding the ${maxChars.toLocaleString()} character limit. Choose fewer pages.`
      );
    }

    onProgress?.("PDF slice ready for concept extraction.", 85);
    return {
      pages,
      ocrPageCount: ocrQueue.length,
      totalChars,
    };
  } finally {
    await doc.destroy().catch(() => {});
  }
}
