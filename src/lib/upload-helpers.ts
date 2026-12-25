import {
  ApiKeyRejectedError,
  detectRejectedKeyProvider,
  formatKeyRejectedMessage,
} from "@/lib/api-key-errors";
import type {
  ResumablePdfUploadSession,
  UploadPdfProgressInfo,
} from "@/lib/drive/client";
import type {
  DriveGraphFile,
  DriveIndex,
  DriveIndexGraphEntry,
  SourcePdfMeta,
} from "@/types/drive";
import type { ConceptGraph, DocumentChunk, PageRange } from "@/types/graph";

export interface PreparedDriveSave {
  mode: "new" | "attach";
  graphId: string;
  effectiveTitle: string;
  finalGraph: ConceptGraph;
  finalChunks: DocumentChunk[];
  nodeIdRedirects: Record<string, string>;
  primarySourceId: string;
  fullPageRange: PageRange;
  targetPdfFolderId: string;
  pinnedSubjectFolderId?: string;
  uploadedPdf: { id: string } | null;
  resumableUploadSession?: ResumablePdfUploadSession | null;
}

/**
 * Returns true when closing or reloading the tab would lose active or interrupted upload progress.
 */
export function shouldWarnBeforeUnload(state: {
  running: boolean;
  hasInterruptedDriveUpload: boolean;
}): boolean {
  return state.running || state.hasInterruptedDriveUpload;
}

/**
 * Attaches a `beforeunload` warning listener when `active` is true and returns a cleanup function
 * that removes it. Safe for unit testing with minimal window stubs.
 */
export function attachBeforeUnloadGuard(
  target: Pick<Window, "addEventListener" | "removeEventListener">,
  active: boolean
): () => void {
  if (!active) {
    return () => {};
  }
  const handler = (event: BeforeUnloadEvent) => {
    event.preventDefault();
    event.returnValue = "";
  };
  target.addEventListener("beforeunload", handler);
  return () => {
    target.removeEventListener("beforeunload", handler);
  };
}

export function formatBytesMb(bytes: number): string {
  return `${(Math.max(0, bytes) / (1024 * 1024)).toFixed(1)} MB`;
}

async function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function getDefaultPageRange(
  numPages: number,
  maxPagesPerRun = 200
): { startPage: number; endPage: number; hasRemainingPages: boolean } {
  const safeTotal = Math.max(0, Math.floor(numPages));
  const safeMax = Math.max(1, Math.floor(maxPagesPerRun));
  if (safeTotal === 0) {
    return { startPage: 1, endPage: 1, hasRemainingPages: false };
  }
  const endPage = Math.min(safeTotal, safeMax);
  return {
    startPage: 1,
    endPage,
    hasRemainingPages: safeTotal > safeMax,
  };
}

export type PageRangeValidationResult =
  | { valid: true; startPage: number; endPage: number }
  | { valid: false; error: string };

export function validatePageRangeInputs(params: {
  startInput: string;
  endInput: string;
  totalPages: number;
  maxPagesPerRun: number;
}): PageRangeValidationResult {
  const { startInput, endInput, totalPages, maxPagesPerRun } = params;
  const startRaw = startInput.trim();
  const endRaw = endInput.trim();

  if (!startRaw || !/^\d+$/.test(startRaw)) {
    return { valid: false, error: "Enter a whole number for the start page." };
  }
  if (!endRaw || !/^\d+$/.test(endRaw)) {
    return { valid: false, error: "Enter a whole number for the end page." };
  }

  const startPage = Number(startRaw);
  const endPage = Number(endRaw);

  if (startPage < 1 || (totalPages > 0 && startPage > totalPages)) {
    return {
      valid: false,
      error:
        totalPages > 0
          ? `Start page must be between 1 and ${totalPages}.`
          : "Start page must be at least 1.",
    };
  }
  if (endPage < 1 || (totalPages > 0 && endPage > totalPages)) {
    return {
      valid: false,
      error:
        totalPages > 0
          ? `End page must be between 1 and ${totalPages}.`
          : "End page must be at least 1.",
    };
  }
  if (endPage < startPage) {
    return {
      valid: false,
      error: "End page must be greater than or equal to the start page.",
    };
  }

  const sliceCount = endPage - startPage + 1;
  if (sliceCount > maxPagesPerRun) {
    return {
      valid: false,
      error: `Selected range (${sliceCount} pages) exceeds the ${maxPagesPerRun}-page limit per run. Select a smaller range first.`,
    };
  }

  return { valid: true, startPage, endPage };
}

export async function formatApiError(res: Response, label: string): Promise<string> {
  let code = "";
  let detail = "";
  try {
    const body = (await res.json()) as { code?: string; error?: string; message?: string };
    code = body.code ?? "";
    detail = body.error || body.message || "";
  } catch {
    detail = res.statusText || "";
  }
  const codePart = code ? ` (${code})` : "";
  return `${label} failed [HTTP ${res.status}${codePart}]${detail ? `: ${detail}` : ""}`;
}

export async function postJsonWithRetry<T>(params: {
  url: string;
  body: unknown;
  apiKey: string;
  label: string;
  onStatus?: (msg: string) => void;
  maxAttempts?: number;
}): Promise<T> {
  const maxAttempts = params.maxAttempts ?? 4;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const res = await fetch(params.url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-user-api-key": params.apiKey,
      },
      body: JSON.stringify(params.body),
    });

    if (res.ok) {
      return (await res.json()) as T;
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

    const retryable =
      res.status === 429 ||
      res.status === 503 ||
      res.status === 502 ||
      res.status === 504 ||
      res.status === 500;

    if (retryable && attempt < maxAttempts) {
      const retryHeader = Number(res.headers.get("Retry-After"));
      const delayMs =
        Number.isFinite(retryHeader) && retryHeader > 0
          ? retryHeader * 1000
          : Math.min(24_000, 3000 * Math.pow(2, attempt - 1)) + Math.floor(Math.random() * 800);
      params.onStatus?.(
        `${params.label}: HTTP ${res.status}, waiting ${Math.round(delayMs / 1000)}s before retry ${attempt + 1}/${maxAttempts}...`
      );
      await sleep(delayMs);
      continue;
    }

    const codePart = code ? ` (${code})` : "";
    throw new Error(`${params.label} failed [HTTP ${res.status}${codePart}]${detail ? `: ${detail}` : ""}`);
  }

  throw new Error(`${params.label} failed after ${maxAttempts} attempts.`);
}

export interface SavePreparedGraphDeps {
  findPdfInFolderByName: (folderId: string, fileName: string) => Promise<{ id: string } | null>;
  uploadPdfToDrive: (params: {
    file: File;
    folderId: string;
    graphId: string;
    sourceId: string;
    onProgress?: (percent: number, info?: UploadPdfProgressInfo) => void;
    resumableSession?: ResumablePdfUploadSession | null;
    onResumableSessionChange?: (session: ResumablePdfUploadSession | null) => void;
    onFindExistingPdf?: () => Promise<{ id: string } | null>;
  }) => Promise<{ id: string }>;
  createGraphBundleInDrive: (params: {
    folderId: string;
    subjectFolderId?: string;
    indexFileId: string;
    currentIndex: DriveIndex;
    graphId: string;
    title: string;
    sourcePdf: SourcePdfMeta;
    chunks: DocumentChunk[];
    graph: ConceptGraph;
  }) => Promise<{ index: DriveIndex }>;
  downloadExistingGraphFile: (graphFileId: string) => Promise<DriveGraphFile>;
  saveAttachedSliceBundle: (params: {
    indexFileId: string;
    currentIndex: DriveIndex;
    entry: DriveIndexGraphEntry;
    existingGraphFile: DriveGraphFile;
    newSourcePdf: SourcePdfMeta;
    mergedGraph: ConceptGraph;
    prefixedNewChunks: DocumentChunk[];
    nodeIdRedirects: Record<string, string>;
  }) => Promise<{ index: DriveIndex }>;
  runWithDriveErrorHandling: <T>(fn: () => Promise<T>) => Promise<T>;
}

/**
 * Persists already-extracted and already-merged graph work to Google Drive without making any
 * AI calls. Caches `prepared.uploadedPdf` as soon as PDF upload finishes so a later retry
 * (e.g. after a Drive token expiration) never re-uploads the PDF either.
 */
export async function savePreparedGraphToDrive(params: {
  prepared: PreparedDriveSave;
  file: File;
  folderId: string;
  indexFileId: string;
  driveIndex: DriveIndex;
  targetEntry?: DriveIndexGraphEntry;
  onStatus?: (text: string) => void;
  onProgress?: (pct: number) => void;
  deps: SavePreparedGraphDeps;
}): Promise<{ graphId: string; index: DriveIndex }> {
  const {
    prepared,
    file,
    folderId,
    indexFileId,
    driveIndex,
    targetEntry,
    onStatus,
    onProgress,
    deps,
  } = params;

  let uploadedPdf = prepared.uploadedPdf;
  if (!uploadedPdf) {
    const activeSession = prepared.resumableUploadSession ?? null;
    onStatus?.(
      activeSession && activeSession.bytesUploaded > 0
        ? `Resuming PDF upload in Drive (${formatBytesMb(activeSession.bytesUploaded)} / ${formatBytesMb(file.size)})...`
        : "Saving source PDF in your Drive folder..."
    );
    onProgress?.(
      activeSession && file.size > 0
        ? Math.round(88 + Math.min(99, (activeSession.bytesUploaded / file.size) * 100) * 0.06)
        : 88
    );

    const findExisting = () =>
      deps.runWithDriveErrorHandling(() =>
        deps.findPdfInFolderByName(prepared.targetPdfFolderId, file.name)
      );

    // If a resumable session URI is already saved, probe & resume it directly before checking
    // folder listings; duplicate-PDF check still runs if no session exists or if Drive returns 404/410.
    const existingPdf = activeSession ? null : await findExisting();
    uploadedPdf =
      existingPdf ??
      (await deps.runWithDriveErrorHandling(() =>
        deps.uploadPdfToDrive({
          file,
          folderId: prepared.targetPdfFolderId,
          graphId: prepared.graphId,
          sourceId: prepared.primarySourceId,
          resumableSession: activeSession,
          onResumableSessionChange: (nextSession) => {
            prepared.resumableUploadSession = nextSession;
          },
          onFindExistingPdf: findExisting,
          onProgress: (uploadPct, info) => {
            if (info && info.totalBytes > 0) {
              const verb = info.resuming ? "Resuming PDF upload in Drive" : "Uploading PDF to Drive";
              onStatus?.(
                `${verb} (${formatBytesMb(info.bytesUploaded)} / ${formatBytesMb(info.totalBytes)})...`
              );
            }
            onProgress?.(Math.round(88 + uploadPct * 0.06));
          },
        })
      ));
    prepared.resumableUploadSession = null;
    prepared.uploadedPdf = { id: uploadedPdf.id };
  }

  const newSourcePdf: SourcePdfMeta = {
    sourceId: prepared.primarySourceId,
    fileName: file.name,
    driveFileId: uploadedPdf.id,
    sizeBytes: file.size,
    pageRange: prepared.fullPageRange,
    addedAt: new Date().toISOString(),
  };

  if (prepared.mode === "new") {
    onStatus?.("Saving graph to Google Drive...");
    onProgress?.(95);
    const { index: nextIndex } = await deps.runWithDriveErrorHandling(() =>
      deps.createGraphBundleInDrive({
        folderId,
        subjectFolderId: prepared.pinnedSubjectFolderId,
        indexFileId,
        currentIndex: driveIndex,
        graphId: prepared.graphId,
        title: prepared.effectiveTitle,
        sourcePdf: newSourcePdf,
        chunks: prepared.finalChunks,
        graph: prepared.finalGraph,
      })
    );
    return { graphId: prepared.graphId, index: nextIndex };
  }

  if (!targetEntry) {
    throw new Error("Missing target graph to attach PDF to.");
  }
  const existingGraphFile = await deps.runWithDriveErrorHandling(() =>
    deps.downloadExistingGraphFile(targetEntry.graphFileId)
  );
  onStatus?.("Remapping progress and saving to Drive...");
  onProgress?.(95);
  const { index: nextIndex } = await deps.runWithDriveErrorHandling(() =>
    deps.saveAttachedSliceBundle({
      indexFileId,
      currentIndex: driveIndex,
      entry: targetEntry,
      existingGraphFile,
      newSourcePdf,
      mergedGraph: prepared.finalGraph,
      prefixedNewChunks: prepared.finalChunks,
      nodeIdRedirects: prepared.nodeIdRedirects,
    })
  );
  return { graphId: targetEntry.id, index: nextIndex };
}
