"use client";

import { useEffect, useRef, useState } from "react";
import { AlertTriangle, FileUp, Loader2, Paperclip, Plus, ScanText, X } from "lucide-react";
import { BracketButton } from "@/components/ui/BracketButton";
import { ModalPortal } from "@/components/ui/ModalPortal";
import { UPLOAD_LIMITS } from "@/config/limits";
import { downloadJsonFile, findPdfInFolderByName, uploadPdfToDrive } from "@/lib/drive/client";
import { useDrive } from "@/lib/drive/context";
import { createGraphBundleInDrive, saveAttachedSliceBundle } from "@/lib/drive/sync";
import { mergeGraphsInWaves, type CachedMergeWave } from "@/lib/merge-waves";
import {
  inspectPdfFile,
  sliceAndExtractPdfPages,
  splitPagesIntoChunks,
  type SlicedPdfPage,
} from "@/lib/pdf-client";
import { SAGE_PALETTE } from "@/styles/sage-tokens";
import {
  DriveGraphFileSchema,
  type DriveIndexGraphEntry,
  type ExtractResponse,
  type MergeResponse,
  type SourcePdfMeta,
} from "@/types/drive";
import type { ConceptGraph, DocumentChunk } from "@/types/graph";

interface LimitsShape {
  AUTO_CHUNK_MAX_PAGES: number;
  AUTO_CHUNK_MAX_CHARS: number;
  MAX_TOTAL_PAGES_PER_RUN: number;
  BYOK_MAX_OCR_PAGES_PER_SLICE: number;
  MAX_OCR_BATCH_IMAGES: number;
  MAX_OCR_IMAGE_KB: number;
  OCR_AUTO_DETECT_MIN_CHARS: number;
  OCR_AUTO_DETECT_MIN_WORDS: number;
  MAX_MERGE_DOCS: number;
}

interface PdfModalProps {
  mode: "new" | "attach";
  targetEntry?: DriveIndexGraphEntry;
  /** Pinned target subject folder ID for creating a new graph (never changes while processing). */
  subjectFolderId?: string;
  subjectFolderName?: string;
  onClose: () => void;
  onSuccess: (graphId: string) => void;
}

interface CompletedChunk {
  chunkKey: string;
  startPage: number;
  endPage: number;
  sourceId: string;
  graph: ConceptGraph;
  chunks: DocumentChunk[];
}

interface ResumeState {
  runKey: string;
  extractedPages: Map<number, SlicedPdfPage>;
  completedChunks: Map<string, CompletedChunk>;
  completedMergeWaves: Map<string, CachedMergeWave>;
}

function makeShortId(prefix?: string): string {
  const rand =
    typeof crypto !== "undefined" && crypto.randomUUID
      ? crypto.randomUUID().slice(0, 8)
      : Math.random().toString(36).slice(2, 10);
  return prefix ? `${prefix}_${rand}` : rand;
}

async function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function formatApiError(res: Response, label: string): Promise<string> {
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

async function postJsonWithRetry<T>(params: {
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

    throw new Error(await formatApiError(res, params.label));
  }

  throw new Error(`${params.label} failed after ${maxAttempts} attempts.`);
}

export function PdfIngestModal({
  mode,
  targetEntry,
  subjectFolderId,
  subjectFolderName,
  onClose,
  onSuccess,
}: PdfModalProps) {
  const {
    folderId,
    indexFileId,
    driveIndex,
    geminiApiKey,
    openKeyModal,
    updateLocalIndex,
    setSyncStatus,
    markSyncedNow,
    runWithDriveErrorHandling,
  } = useDrive();

  // Pin destination folder when modal opens so switching folders during processing can never retarget it
  const pinnedSubjectFolderIdRef = useRef<string | undefined>(subjectFolderId);
  const pinnedSubjectFolderNameRef = useRef<string | undefined>(subjectFolderName);

  const [limits, setLimits] = useState<LimitsShape>({
    AUTO_CHUNK_MAX_PAGES: UPLOAD_LIMITS.AUTO_CHUNK_MAX_PAGES,
    AUTO_CHUNK_MAX_CHARS: UPLOAD_LIMITS.AUTO_CHUNK_MAX_CHARS,
    MAX_TOTAL_PAGES_PER_RUN: UPLOAD_LIMITS.MAX_TOTAL_PAGES_PER_RUN,
    BYOK_MAX_OCR_PAGES_PER_SLICE: UPLOAD_LIMITS.BYOK_MAX_OCR_PAGES_PER_SLICE,
    MAX_OCR_BATCH_IMAGES: UPLOAD_LIMITS.MAX_OCR_BATCH_IMAGES,
    MAX_OCR_IMAGE_KB: UPLOAD_LIMITS.MAX_OCR_IMAGE_KB,
    OCR_AUTO_DETECT_MIN_CHARS: UPLOAD_LIMITS.OCR_AUTO_DETECT_MIN_CHARS,
    OCR_AUTO_DETECT_MIN_WORDS: UPLOAD_LIMITS.OCR_AUTO_DETECT_MIN_WORDS,
    MAX_MERGE_DOCS: UPLOAD_LIMITS.MAX_MERGE_DOCS,
  });

  const [file, setFile] = useState<File | null>(null);
  const [totalPages, setTotalPages] = useState<number>(0);
  const [title, setTitle] = useState(mode === "attach" ? targetEntry?.title ?? "" : "");
  const [startPage, setStartPage] = useState(1);
  const [endPage, setEndPage] = useState(1);
  const [forceOcr, setForceOcr] = useState(false);

  const [inspecting, setInspecting] = useState(false);
  const [running, setRunning] = useState(false);
  const [progressText, setProgressText] = useState("");
  const [progressPct, setProgressPct] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [hasResumableState, setHasResumableState] = useState(false);

  const resumeRef = useRef<ResumeState | null>(null);
  const submittingRef = useRef(false);

  useEffect(() => {
    fetch("/api/limits")
      .then((res) => res.json())
      .then((data: { limits?: Partial<LimitsShape> }) => {
        if (data.limits) {
          setLimits((prev) => ({ ...prev, ...data.limits }));
        }
      })
      .catch(() => {});
  }, []);

  const handleFileChange = async (selected: File | null) => {
    if (running || submittingRef.current) return;
    setError(null);
    setHasResumableState(false);
    resumeRef.current = null;
    setFile(selected);
    setTotalPages(0);
    if (!selected) return;

    if (mode === "new" && !title.trim()) {
      setTitle(selected.name.replace(/\.pdf$/i, "").slice(0, 120));
    }

    setInspecting(true);
    try {
      const info = await inspectPdfFile(selected);
      setTotalPages(info.numPages);
      setStartPage(1);
      setEndPage(Math.min(info.numPages, 13));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not read PDF file.");
      setFile(null);
    } finally {
      setInspecting(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (running || submittingRef.current) return;
    setError(null);

    if (!geminiApiKey) {
      openKeyModal();
      return;
    }

    if (!file || !folderId || !indexFileId || !driveIndex) {
      setError("Select a PDF file and ensure Google Drive is connected.");
      return;
    }

    const sliceCount = endPage - startPage + 1;
    if (startPage < 1 || endPage < startPage || (totalPages > 0 && endPage > totalPages)) {
      setError("Enter a valid page range within the PDF.");
      return;
    }
    if (sliceCount > limits.MAX_TOTAL_PAGES_PER_RUN) {
      setError(
        `Selected range (${sliceCount} pages) exceeds the ${limits.MAX_TOTAL_PAGES_PER_RUN}-page safety limit per run. Select a smaller range first.`
      );
      return;
    }

    const runKey = `${file.name}:${file.size}:${file.lastModified}:${startPage}-${endPage}:${forceOcr}`;
    if (!resumeRef.current || resumeRef.current.runKey !== runKey) {
      resumeRef.current = {
        runKey,
        extractedPages: new Map<number, SlicedPdfPage>(),
        completedChunks: new Map<string, CompletedChunk>(),
        completedMergeWaves: new Map<string, CachedMergeWave>(),
      };
    }
    const resumeState = resumeRef.current;

    const graphId = mode === "attach" && targetEntry ? targetEntry.id : makeShortId();
    const pinnedFolderId = pinnedSubjectFolderIdRef.current;
    if (mode === "new" && !pinnedFolderId) {
      setError("Select or create a subject folder before creating a graph.");
      return;
    }
    const targetPdfFolderId =
      mode === "attach" ? (targetEntry?.subjectFolderId ?? folderId) : pinnedFolderId!;
    const effectiveTitle = (title.trim() || file.name.replace(/\.pdf$/i, "")).slice(0, 200);

    submittingRef.current = true;
    setRunning(true);
    setSyncStatus("syncing");

    try {
      // 1. Read PDF pages (digital text first; OCR only truly scanned pages; reuses cached pages on retry)
      const sliced = await sliceAndExtractPdfPages({
        file,
        startPage,
        endPage,
        forceOcr,
        geminiApiKey,
        existingPages: resumeState.extractedPages,
        onProgress: (status, pct) => {
          setProgressText(status);
          setProgressPct(Math.round(pct * 0.45));
        },
        limits: {
          maxPagesPerSlice: limits.MAX_TOTAL_PAGES_PER_RUN,
          maxOcrPagesPerSlice: limits.BYOK_MAX_OCR_PAGES_PER_SLICE,
          maxOcrBatchImages: limits.MAX_OCR_BATCH_IMAGES,
          maxOcrImageKb: limits.MAX_OCR_IMAGE_KB,
          ocrAutoDetectMinChars: limits.OCR_AUTO_DETECT_MIN_CHARS,
          ocrAutoDetectMinWords: limits.OCR_AUTO_DETECT_MIN_WORDS,
        },
      });

      // 2. Auto-split into strictly disjoint chunks (<= 13 pages AND <= 42k chars) — zero overlapping boundary pages
      const pageChunks = splitPagesIntoChunks(
        sliced.pages,
        limits.AUTO_CHUNK_MAX_PAGES,
        limits.AUTO_CHUNK_MAX_CHARS
      );

      // 3. Process chunks sequentially; skip chunks already finished in resumeState
      const orderedCompleted: CompletedChunk[] = [];
      for (let i = 0; i < pageChunks.length; i++) {
        const chunk = pageChunks[i];
        const chunkKey = `${chunk.startPage}-${chunk.endPage}`;
        const existingDone = resumeState.completedChunks.get(chunkKey);
        const pctBase = 45 + Math.round((i / pageChunks.length) * 35);

        if (existingDone) {
          orderedCompleted.push(existingDone);
          continue;
        }

        // Skip blank / sub-50-char chunks (e.g. blank trailing page in a 200-page scan)
        const combinedTextLen = chunk.pages.map((p) => p.text).join("\n").trim().length;
        if (combinedTextLen < 50) {
          continue;
        }

        const sourceId = makeShortId("src");
        const chunkLabel =
          pageChunks.length > 1
            ? `Chunk ${i + 1}/${pageChunks.length} (p.${chunk.startPage}–${chunk.endPage})`
            : `Pages ${chunk.startPage}–${chunk.endPage}`;

        setProgressText(`Extracting ${chunkLabel}...`);
        setProgressPct(pctBase);

        const extracted = await postJsonWithRetry<ExtractResponse>({
          url: "/api/extract",
          apiKey: geminiApiKey,
          label: chunkLabel,
          onStatus: (msg) => setProgressText(msg),
          body: {
            title: effectiveTitle,
            pages: chunk.pages.map((p) => ({ pageNumber: p.pageNumber, text: p.text })),
            pageRange: {
              startPage: chunk.startPage,
              endPage: chunk.endPage,
              totalDocumentPages: totalPages || endPage,
            },
            sourceId,
          },
        });

        const completed: CompletedChunk = {
          chunkKey,
          startPage: chunk.startPage,
          endPage: chunk.endPage,
          sourceId,
          graph: extracted.graph,
          chunks: extracted.chunks,
        };
        resumeState.completedChunks.set(chunkKey, completed);
        orderedCompleted.push(completed);
        setHasResumableState(true);
      }

      if (orderedCompleted.length === 0) {
        throw new Error("No extractable text (at least 50 characters) was found in the selected pages.");
      }

      // 4. Combine/Merge extracted chunks in bounded waves (nodes+edges only on /api/merge)
      let finalGraph: ConceptGraph;
      let finalChunks: DocumentChunk[] = orderedCompleted.flatMap((c) => c.chunks);
      let nodeIdRedirects: Record<string, string> = {};

      const sliceGraphs = orderedCompleted.map((c, idx) => ({
        id: c.sourceId,
        sourceId: c.sourceId,
        title:
          mode === "new"
            ? `${effectiveTitle} (Part ${idx + 1}: p.${c.startPage}–${c.endPage})`
            : `${file.name} (p.${c.startPage}–${c.endPage})`,
        pageRange: {
          startPage: c.startPage,
          endPage: c.endPage,
          totalDocumentPages: totalPages || endPage,
        },
        nodes: c.graph.nodes,
        edges: c.graph.edges,
      }));

      let baseGraph: { id: string; title: string; nodes: ConceptGraph["nodes"]; edges: ConceptGraph["edges"] } | undefined;
      if (mode === "attach") {
        if (!targetEntry) {
          throw new Error("Missing target graph to attach PDF to.");
        }
        setProgressText("Loading existing graph from Drive...");
        setProgressPct(80);
        const existingGraphFile = await runWithDriveErrorHandling(() =>
          downloadJsonFile(targetEntry.graphFileId, DriveGraphFileSchema)
        );
        baseGraph = {
          id: existingGraphFile.id,
          title: existingGraphFile.title,
          nodes: existingGraphFile.graph.nodes,
          edges: existingGraphFile.graph.edges,
        };
      }

      const mergeResult = await mergeGraphsInWaves({
        mode: mode === "new" ? "combine" : "attach",
        baseGraph,
        sliceGraphs,
        waveSize: limits.MAX_MERGE_DOCS,
        completedWaves: resumeState.completedMergeWaves,
        onWaveStart: (waveIdx, totalWaves, count) => {
          setProgressText(
            totalWaves > 1
              ? `Merging wave ${waveIdx}/${totalWaves} (${count} graphs)...`
              : mode === "attach"
                ? "Merging new pages into existing graph..."
                : `Merging ${count} chunks into one graph...`
          );
          setProgressPct(82 + Math.round(((waveIdx - 1) / totalWaves) * 5));
        },
        postMerge: (body, label) =>
          postJsonWithRetry<MergeResponse>({
            url: "/api/merge",
            apiKey: geminiApiKey,
            label,
            onStatus: (msg) => setProgressText(msg),
            body,
          }),
      });
      finalGraph = mergeResult.graph;
      nodeIdRedirects = mergeResult.nodeIdRedirects;

      // 5. Upload source PDF strictly inside folderId ONLY after extraction & merge succeed (reuses existing file name)
      const primarySourceId = orderedCompleted[0].sourceId;
      const fullPageRange = {
        startPage,
        endPage,
        totalDocumentPages: totalPages || endPage,
      };

      setProgressText("Saving source PDF in your Drive folder...");
      setProgressPct(88);
      const existingPdf = await runWithDriveErrorHandling(() =>
        findPdfInFolderByName(targetPdfFolderId, file.name)
      );
      const uploadedPdf =
        existingPdf ??
        (await runWithDriveErrorHandling(() =>
          uploadPdfToDrive({
            file,
            folderId: targetPdfFolderId,
            graphId,
            sourceId: primarySourceId,
            onProgress: (uploadPct) => {
              setProgressPct(Math.round(88 + uploadPct * 0.06));
            },
          })
        ));

      const newSourcePdf: SourcePdfMeta = {
        sourceId: primarySourceId,
        fileName: file.name,
        driveFileId: uploadedPdf.id,
        sizeBytes: file.size,
        pageRange: fullPageRange,
        addedAt: new Date().toISOString(),
      };

      if (mode === "new") {
        setProgressText("Saving graph to Google Drive...");
        setProgressPct(95);
        const { index: nextIndex } = await runWithDriveErrorHandling(() =>
          createGraphBundleInDrive({
            folderId,
            subjectFolderId: pinnedFolderId,
            indexFileId,
            currentIndex: driveIndex,
            graphId,
            title: effectiveTitle,
            sourcePdf: newSourcePdf,
            chunks: finalChunks,
            graph: finalGraph,
          })
        );
        updateLocalIndex(nextIndex);
        markSyncedNow();
        resumeRef.current = null;
        setHasResumableState(false);
        setProgressPct(100);
        onSuccess(graphId);
        return;
      }

      // ATTACH SAVE
      if (!targetEntry) {
        throw new Error("Missing target graph to attach PDF to.");
      }
      const existingGraphFile = await runWithDriveErrorHandling(() =>
        downloadJsonFile(targetEntry.graphFileId, DriveGraphFileSchema)
      );
      setProgressText("Remapping progress and saving to Drive...");
      setProgressPct(95);
      const { index: nextIndex } = await runWithDriveErrorHandling(() =>
        saveAttachedSliceBundle({
          indexFileId,
          currentIndex: driveIndex,
          entry: targetEntry,
          existingGraphFile,
          newSourcePdf,
          mergedGraph: finalGraph,
          prefixedNewChunks: finalChunks,
          nodeIdRedirects,
        })
      );

      updateLocalIndex(nextIndex);
      markSyncedNow();
      resumeRef.current = null;
      setHasResumableState(false);
      setProgressPct(100);
      onSuccess(targetEntry.id);
    } catch (err) {
      setSyncStatus("error");
      const msg = err instanceof Error ? err.message : "Failed to process PDF.";
      console.error("[PdfIngestModal]", err);
      setError(msg);
      if (
        resumeRef.current &&
        (resumeRef.current.completedChunks.size > 0 || resumeRef.current.extractedPages.size > 0)
      ) {
        setHasResumableState(true);
      }
    } finally {
      submittingRef.current = false;
      setRunning(false);
    }
  };

  const completedChunkCount = resumeRef.current?.completedChunks.size ?? 0;

  return (
    <ModalPortal onClose={onClose} preventClose={running} scrimColor="rgba(20, 24, 18, 0.48)">
      <div
        className="font-sage relative max-h-[92vh] w-full max-w-lg overflow-y-auto rounded-2xl border p-7 shadow-2xl"
        style={{
          backgroundColor: "#F6FAF3",
          borderColor: SAGE_PALETTE.hairlineStrong,
          color: SAGE_PALETTE.ink,
        }}
      >
        <button
          type="button"
          onClick={onClose}
          disabled={running}
          className="absolute top-5 right-5 rounded p-1 opacity-60 hover:opacity-100 disabled:opacity-30"
          style={{ color: SAGE_PALETTE.ink }}
          aria-label="Close modal"
        >
          <X className="h-4 w-4" />
        </button>

        <div className="mb-5 flex items-center gap-2.5">
          {mode === "attach" ? (
            <Paperclip className="h-5 w-5" style={{ color: SAGE_PALETTE.ink }} />
          ) : (
            <span
              className="flex h-7 w-7 items-center justify-center rounded-full"
              style={{ backgroundColor: SAGE_PALETTE.lime }}
            >
              <Plus className="h-4 w-4" style={{ color: SAGE_PALETTE.ink }} />
            </span>
          )}
          <h2 className="text-xl font-semibold tracking-tight">
            {mode === "attach"
              ? `Attach PDF to "${targetEntry?.title}"`
              : pinnedSubjectFolderNameRef.current
                ? `Create a new graph in "${pinnedSubjectFolderNameRef.current}"`
                : "Create a new graph"}
          </h2>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4 text-sm">
          <fieldset
            disabled={running}
            aria-busy={running}
            className="space-y-4 border-0 p-0 disabled:cursor-not-allowed"
          >
          {mode === "new" && (
            <div>
              <label
                htmlFor="graph-title"
                className="mb-1 block text-[11px] font-medium tracking-[0.06em] uppercase"
                style={{ color: SAGE_PALETTE.inkMuted }}
              >
                Graph Title
              </label>
              <input
                id="graph-title"
                type="text"
                value={title}
                onChange={(e) => {
                  if (running || submittingRef.current) return;
                  setTitle(e.target.value);
                }}
                placeholder="e.g., CS229 Machine Learning Notes"
                required
                disabled={running}
                className="w-full border-b bg-transparent py-2 text-sm outline-none focus:border-[#141812] disabled:cursor-not-allowed disabled:opacity-50"
                style={{
                  borderColor: SAGE_PALETTE.hairlineStrong,
                  color: SAGE_PALETTE.ink,
                }}
              />
            </div>
          )}

          <div>
            <label
              htmlFor="pdf-file-input"
              className="mb-1.5 block text-[11px] font-medium tracking-[0.06em] uppercase"
              style={{ color: SAGE_PALETTE.inkMuted }}
            >
              Source PDF (digital or scanned)
            </label>
            <label
              htmlFor="pdf-file-input"
              aria-disabled={running}
              onClick={(e) => {
                if (running || submittingRef.current) e.preventDefault();
              }}
              className={`flex flex-col items-center justify-center gap-1.5 rounded-xl border border-dashed px-4 py-6 text-center text-xs transition-colors ${
                running
                  ? "pointer-events-none cursor-not-allowed opacity-50"
                  : "cursor-pointer hover:bg-[#D4F57A]/20"
              }`}
              style={{
                backgroundColor: "rgba(255,255,255,0.65)",
                borderColor: SAGE_PALETTE.hairlineStrong,
                color: SAGE_PALETTE.inkMuted,
              }}
            >
              {inspecting ? (
                <Loader2 className="h-5 w-5 animate-spin" style={{ color: SAGE_PALETTE.ink }} />
              ) : (
                <FileUp className="h-5 w-5" style={{ color: SAGE_PALETTE.ink }} />
              )}
              <span className="font-medium" style={{ color: SAGE_PALETTE.ink }}>
                {file ? file.name : "Click to choose a PDF file"}
              </span>
              {totalPages > 0 && (
                <span>
                  {totalPages} page{totalPages === 1 ? "" : "s"} ·{" "}
                  {(file!.size / (1024 * 1024)).toFixed(2)} MB
                </span>
              )}
            </label>
            <input
              id="pdf-file-input"
              type="file"
              accept="application/pdf,.pdf"
              className="hidden"
              disabled={running}
              onChange={(e) => void handleFileChange(e.target.files?.[0] ?? null)}
            />
          </div>

          {totalPages > 0 && (
            <div
              className={`space-y-3 rounded-xl border p-4 transition-opacity ${
                running ? "opacity-60" : ""
              }`}
              style={{
                backgroundColor: "rgba(212, 245, 122, 0.16)",
                borderColor: SAGE_PALETTE.hairline,
              }}
            >
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="font-semibold" style={{ color: SAGE_PALETTE.ink }}>
                  Page Range
                </span>
                <span style={{ color: SAGE_PALETTE.inkMuted }}>
                  Up to 200 pages. Large scans can take 10 minutes or more.
                </span>
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="mb-1 block text-[11px]" style={{ color: SAGE_PALETTE.inkMuted }}>
                    Start page
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={totalPages}
                    value={startPage}
                    disabled={running}
                    onChange={(e) => {
                      if (running || submittingRef.current) return;
                      const v = Math.max(1, Number(e.target.value) || 1);
                      setStartPage(v);
                      setHasResumableState(false);
                      resumeRef.current = null;
                    }}
                    className="w-full border-b bg-transparent py-1.5 text-xs tabular-nums outline-none focus:border-[#141812] disabled:cursor-not-allowed disabled:opacity-50"
                    style={{
                      borderColor: SAGE_PALETTE.hairlineStrong,
                      color: SAGE_PALETTE.ink,
                    }}
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px]" style={{ color: SAGE_PALETTE.inkMuted }}>
                    End page
                  </label>
                  <input
                    type="number"
                    min={startPage}
                    max={totalPages}
                    value={endPage}
                    disabled={running}
                    onChange={(e) => {
                      if (running || submittingRef.current) return;
                      const v = Math.min(totalPages, Math.max(startPage, Number(e.target.value) || startPage));
                      setEndPage(v);
                      setHasResumableState(false);
                      resumeRef.current = null;
                    }}
                    className="w-full border-b bg-transparent py-1.5 text-xs tabular-nums outline-none focus:border-[#141812] disabled:cursor-not-allowed disabled:opacity-50"
                    style={{
                      borderColor: SAGE_PALETTE.hairlineStrong,
                      color: SAGE_PALETTE.ink,
                    }}
                  />
                </div>
              </div>

              <label
                aria-disabled={running}
                className={`flex items-center gap-2 text-xs ${
                  running ? "cursor-not-allowed opacity-60" : "cursor-pointer"
                }`}
                style={{ color: SAGE_PALETTE.inkSoft }}
              >
                <input
                  type="checkbox"
                  checked={forceOcr}
                  disabled={running}
                  onChange={(e) => {
                    if (running || submittingRef.current) return;
                    setForceOcr(e.target.checked);
                    setHasResumableState(false);
                    resumeRef.current = null;
                  }}
                  className="disabled:cursor-not-allowed"
                />
                <ScanText className="h-3.5 w-3.5" style={{ color: SAGE_PALETTE.ink }} />
                <span>Force OCR on all pages in range</span>
              </label>
            </div>
          )}
          </fieldset>

          {running && (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="flex min-w-0 items-center gap-1.5 font-medium" style={{ color: SAGE_PALETTE.ink }}>
                  <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
                  <span className="truncate">{progressText || "Processing..."}</span>
                </span>
                <span className="shrink-0 tabular-nums" style={{ color: SAGE_PALETTE.inkMuted }}>
                  {progressPct}%
                </span>
              </div>
              <div
                className="h-1.5 w-full overflow-hidden rounded-full"
                style={{ backgroundColor: "rgba(20, 24, 18, 0.1)" }}
              >
                <div
                  className="h-full rounded-full transition-all duration-300"
                  style={{ width: `${progressPct}%`, backgroundColor: SAGE_PALETTE.ink }}
                />
              </div>
            </div>
          )}

          {error && (
            <div
              className="flex items-start gap-2 border-l-2 py-1 pl-3 text-xs leading-relaxed break-words"
              style={{ borderColor: SAGE_PALETTE.error, color: SAGE_PALETTE.error }}
            >
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          <div className="flex items-center justify-end gap-3 pt-2">
            <BracketButton variant="ghost" onClick={onClose} disabled={running}>
              Cancel
            </BracketButton>
            <BracketButton type="submit" variant="primary" disabled={running || inspecting || !file}>
              {running
                ? "Working..."
                : hasResumableState && error
                  ? completedChunkCount > 0
                    ? `Resume (after chunk ${completedChunkCount})`
                    : "Retry"
                  : mode === "attach"
                    ? "Slice, Merge & Save"
                    : "Extract & Save"}
            </BracketButton>
          </div>
        </form>
      </div>
    </ModalPortal>
  );
}

interface DeleteConfirmModalProps {
  graphTitle: string;
  deleting?: boolean;
  error?: string | null;
  onCancel: () => void;
  onConfirm: () => void;
}

export function DeleteConfirmModal({
  graphTitle,
  deleting = false,
  error = null,
  onCancel,
  onConfirm,
}: DeleteConfirmModalProps) {
  return (
    <ModalPortal onClose={onCancel} preventClose={deleting} scrimColor="rgba(20, 24, 18, 0.48)">
      <div
        className="font-sage relative w-full max-w-sm rounded-2xl border p-7 shadow-2xl"
        style={{
          backgroundColor: "#F6FAF3",
          borderColor: SAGE_PALETTE.hairlineStrong,
          color: SAGE_PALETTE.ink,
        }}
      >
        <button
          type="button"
          onClick={onCancel}
          disabled={deleting}
          className="absolute top-5 right-5 rounded p-1 opacity-60 hover:opacity-100 disabled:opacity-30"
          style={{ color: SAGE_PALETTE.ink }}
          aria-label="Close modal"
        >
          <X className="h-4 w-4" />
        </button>

        <h2 className="text-xl font-semibold tracking-tight">Delete graph?</h2>
        <p className="mt-2 text-sm leading-relaxed" style={{ color: SAGE_PALETTE.inkSoft }}>
          Remove <strong style={{ color: SAGE_PALETTE.ink }}>&ldquo;{graphTitle}&rdquo;</strong> from
          your dashboard? Its saved study chats will be deleted. Your source PDF in Google Drive
          will remain untouched.
        </p>

        {error && (
          <p className="mt-3 text-xs leading-relaxed" style={{ color: SAGE_PALETTE.error }}>
            {error}
          </p>
        )}

        <div className="mt-6 flex items-center justify-end gap-3">
          <BracketButton variant="ghost" onClick={onCancel} disabled={deleting}>
            Cancel
          </BracketButton>
          <button
            type="button"
            onClick={onConfirm}
            disabled={deleting}
            className="font-sage inline-flex items-center gap-2 rounded border px-4 py-2 text-xs font-semibold transition-opacity hover:opacity-90 disabled:opacity-50"
            style={{
              backgroundColor: SAGE_PALETTE.error,
              borderColor: SAGE_PALETTE.error,
              color: "#FFFFFF",
            }}
          >
            {deleting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            Delete
          </button>
        </div>
      </div>
    </ModalPortal>
  );
}
