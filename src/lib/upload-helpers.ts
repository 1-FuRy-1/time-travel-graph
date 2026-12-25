import {
  ApiKeyRejectedError,
  detectRejectedKeyProvider,
  formatKeyRejectedMessage,
} from "@/lib/api-key-errors";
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
}

async function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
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
    onProgress?: (percent: number) => void;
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
    onStatus?.("Saving source PDF in your Drive folder...");
    onProgress?.(88);
    const existingPdf = await deps.runWithDriveErrorHandling(() =>
      deps.findPdfInFolderByName(prepared.targetPdfFolderId, file.name)
    );
    uploadedPdf =
      existingPdf ??
      (await deps.runWithDriveErrorHandling(() =>
        deps.uploadPdfToDrive({
          file,
          folderId: prepared.targetPdfFolderId,
          graphId: prepared.graphId,
          sourceId: prepared.primarySourceId,
          onProgress: (uploadPct) => {
            onProgress?.(Math.round(88 + uploadPct * 0.06));
          },
        })
      ));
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
