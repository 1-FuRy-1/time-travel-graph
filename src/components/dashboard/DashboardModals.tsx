"use client";

import { useEffect, useRef, useState } from "react";
import { AlertTriangle, FileUp, KeyRound, Loader2, Paperclip, Plus, RefreshCw, ScanText, X } from "lucide-react";
import { BracketButton } from "@/components/ui/BracketButton";
import { ModalPortal } from "@/components/ui/ModalPortal";
import { UPLOAD_LIMITS } from "@/config/limits";
import {
  ApiKeyRejectedError,
  formatKeyRejectedMessage,
  isDriveExpiredErrorMessage,
  type RejectedKeyProvider,
} from "@/lib/api-key-errors";
import {
  clearResumableUploadSession,
  downloadJsonFile,
  DriveApiError,
  findPdfInFolderByName,
  uploadPdfToDrive,
} from "@/lib/drive/client";
import { useDrive } from "@/lib/drive/context";
import { createGraphBundleInDrive, saveAttachedSliceBundle } from "@/lib/drive/sync";
import { mergeGraphsInWaves, type CachedMergeWave } from "@/lib/merge-waves";
import {
  inspectPdfFile,
  sliceAndExtractPdfPages,
  splitPagesIntoChunks,
  type SlicedPdfPage,
} from "@/lib/pdf-client";
import {
  attachBeforeUnloadGuard,
  formatBytesMb,
  getDefaultPageRange,
  postJsonWithRetry,
  savePreparedGraphToDrive,
  shouldWarnBeforeUnload,
  validatePageRangeInputs,
  type PreparedDriveSave,
} from "@/lib/upload-helpers";
import { SAGE_PALETTE } from "@/styles/sage-tokens";
import {
  DriveGraphFileSchema,
  type DriveIndexGraphEntry,
  type ExtractResponse,
  type MergeResponse,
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
  preparedSave: PreparedDriveSave | null;
}

function makeShortId(prefix?: string): string {
  const rand =
    typeof crypto !== "undefined" && crypto.randomUUID
      ? crypto.randomUUID().slice(0, 8)
      : Math.random().toString(36).slice(2, 10);
  return prefix ? `${prefix}_${rand}` : rand;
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
    authStatus,
    folderId,
    indexFileId,
    driveIndex,
    geminiApiKey,
    geminiKeyVersion,
    openKeyModal,
    markGeminiKeyRejected,
    reconnectDrive,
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
  const [startPageInput, setStartPageInput] = useState("1");
  const [endPageInput, setEndPageInput] = useState("1");
  const [pageRangeError, setPageRangeError] = useState<string | null>(null);
  const [forceOcr, setForceOcr] = useState(false);

  const [inspecting, setInspecting] = useState(false);
  const [running, setRunning] = useState(false);
  const [progressText, setProgressText] = useState("");
  const [progressPct, setProgressPct] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [keyRejectedProvider, setKeyRejectedProvider] = useState<RejectedKeyProvider | null>(null);
  const [hasResumableState, setHasResumableState] = useState(false);
  const [hasPreparedSave, setHasPreparedSave] = useState(false);
  const [interruptedUploadBytes, setInterruptedUploadBytes] = useState(0);
  const [driveExpiredInModal, setDriveExpiredInModal] = useState(false);
  const [reconnectingDrive, setReconnectingDrive] = useState(false);

  const hasInterruptedDriveUpload = interruptedUploadBytes > 0;
  const shouldProtectTab = shouldWarnBeforeUnload({
    running,
    hasInterruptedDriveUpload,
  });

  // Warn before closing/reloading while any ingest/upload step runs or while an interrupted Drive
  // PDF upload is waiting to resume/reconnect. Removed cleanly on finish, discard, or unmount.
  useEffect(() => {
    if (typeof window === "undefined") return;
    return attachBeforeUnloadGuard(window, shouldProtectTab);
  }, [shouldProtectTab]);

  // Discard any in-memory resumable session URL when the modal closes/unmounts
  useEffect(() => {
    return () => {
      const key = resumeRef.current?.preparedSave?.resumableUploadSession?.uploadKey;
      if (key) {
        clearResumableUploadSession(key);
      }
    };
  }, []);

  const resumeRef = useRef<ResumeState | null>(null);
  const submittingRef = useRef(false);
  const lastSeenGeminiKeyVersionRef = useRef(geminiKeyVersion);

  // Clear stale AI/key errors immediately once a new Gemini key is verified without losing PDF or progress
  useEffect(() => {
    if (geminiKeyVersion === lastSeenGeminiKeyVersionRef.current) return;
    lastSeenGeminiKeyVersionRef.current = geminiKeyVersion;
    setKeyRejectedProvider(null);
    setError((prev) => (isDriveExpiredErrorMessage(prev) ? prev : null));
  }, [geminiKeyVersion]);

  // Track Drive expiration while the upload window stays open over the page banner
  useEffect(() => {
    if (authStatus === "expired") {
      setDriveExpiredInModal(true);
    } else if (authStatus === "signed_in" && driveExpiredInModal) {
      setDriveExpiredInModal(false);
      setError((prev) => (isDriveExpiredErrorMessage(prev) ? null : prev));
    }
  }, [authStatus, driveExpiredInModal]);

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
    setKeyRejectedProvider(null);
    const prevKey = resumeRef.current?.preparedSave?.resumableUploadSession?.uploadKey;
    if (prevKey) clearResumableUploadSession(prevKey);
    setHasResumableState(false);
    setHasPreparedSave(false);
    setInterruptedUploadBytes(0);
    resumeRef.current = null;
    setFile(selected);
    setTotalPages(0);
    if (!selected) return;

    if (mode === "new" && !title.trim()) {
      setTitle(selected.name.replace(/\.pdf$/i, "").slice(0, 120));
    }

    setInspecting(true);
    setPageRangeError(null);
    try {
      const info = await inspectPdfFile(selected);
      const defaults = getDefaultPageRange(info.numPages, limits.MAX_TOTAL_PAGES_PER_RUN);
      setTotalPages(info.numPages);
      setStartPageInput(String(defaults.startPage));
      setEndPageInput(String(defaults.endPage));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not read PDF file.");
      setFile(null);
    } finally {
      setInspecting(false);
    }
  };

  const handleReconnectDrive = async () => {
    if (reconnectingDrive || running) return;
    setReconnectingDrive(true);
    try {
      await reconnectDrive({ skipPausedAction: true });
    } finally {
      setReconnectingDrive(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (running || submittingRef.current) return;
    if (authStatus === "expired" || driveExpiredInModal) {
      return;
    }
    setError(null);
    setKeyRejectedProvider(null);

    if (!file || !folderId || !indexFileId || !driveIndex) {
      setError("Select a PDF file and ensure Google Drive is connected.");
      return;
    }

    const rangeCheck = validatePageRangeInputs({
      startInput: startPageInput,
      endInput: endPageInput,
      totalPages,
      maxPagesPerRun: limits.MAX_TOTAL_PAGES_PER_RUN,
    });
    if (!rangeCheck.valid) {
      setPageRangeError(rangeCheck.error);
      setError(rangeCheck.error);
      return;
    }
    setPageRangeError(null);
    const { startPage, endPage } = rangeCheck;

    const runKey = `${file.name}:${file.size}:${file.lastModified}:${startPage}-${endPage}:${forceOcr}`;
    if (!resumeRef.current || resumeRef.current.runKey !== runKey) {
      const prevKey = resumeRef.current?.preparedSave?.resumableUploadSession?.uploadKey;
      if (prevKey) clearResumableUploadSession(prevKey);
      setInterruptedUploadBytes(0);
      resumeRef.current = {
        runKey,
        extractedPages: new Map<number, SlicedPdfPage>(),
        completedChunks: new Map<string, CompletedChunk>(),
        completedMergeWaves: new Map<string, CachedMergeWave>(),
        preparedSave: null,
      };
    }
    const resumeState = resumeRef.current;

    // Only require a Gemini key if AI work (OCR / extract / merge) still needs to run.
    // Once `preparedSave` exists, Resume saves straight to Drive with ZERO AI calls.
    if (!resumeState.preparedSave && !geminiApiKey) {
      const msg = formatKeyRejectedMessage("gemini");
      setKeyRejectedProvider("gemini");
      setError(msg);
      openKeyModal();
      return;
    }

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
      // Run AI pipeline ONLY when finished work is not already cached in `preparedSave`
      if (!resumeState.preparedSave) {
        if (!geminiApiKey) {
          throw new ApiKeyRejectedError("gemini", 401, "MISSING_API_KEY");
        }

        // 1. Read PDF pages (reuse cached pages; skip pdfjs entirely if every page is already extracted)
        const allPagesCached = (() => {
          for (let p = startPage; p <= endPage; p++) {
            if (!resumeState.extractedPages.has(p)) return false;
          }
          return true;
        })();

        const slicedPages: SlicedPdfPage[] = allPagesCached
          ? Array.from({ length: endPage - startPage + 1 }, (_, i) => resumeState.extractedPages.get(startPage + i)!)
          : (
              await sliceAndExtractPdfPages({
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
              })
            ).pages;

        // 2. Auto-split into strictly disjoint chunks (<= 13 pages AND <= 42k chars) — zero overlapping boundary pages
        const pageChunks = splitPagesIntoChunks(
          slicedPages,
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
        const finalChunks: DocumentChunk[] = orderedCompleted.flatMap((c) => c.chunks);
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

        resumeState.preparedSave = {
          mode,
          graphId,
          effectiveTitle,
          finalGraph: mergeResult.graph,
          finalChunks,
          nodeIdRedirects: mergeResult.nodeIdRedirects,
          primarySourceId: orderedCompleted[0].sourceId,
          fullPageRange: {
            startPage,
            endPage,
            totalDocumentPages: totalPages || endPage,
          },
          targetPdfFolderId,
          pinnedSubjectFolderId: pinnedFolderId,
          uploadedPdf: null,
        };
        setHasPreparedSave(true);
        setHasResumableState(true);
      }

      // 5. Persist finished work to Google Drive (Resume enters directly here — ZERO AI calls!)
      const saved = await savePreparedGraphToDrive({
        prepared: resumeState.preparedSave,
        file,
        folderId,
        indexFileId,
        driveIndex,
        targetEntry,
        onStatus: setProgressText,
        onProgress: setProgressPct,
        deps: {
          findPdfInFolderByName,
          uploadPdfToDrive,
          createGraphBundleInDrive,
          downloadExistingGraphFile: (graphFileId) =>
            downloadJsonFile(graphFileId, DriveGraphFileSchema),
          saveAttachedSliceBundle,
          runWithDriveErrorHandling,
        },
      });

      updateLocalIndex(saved.index);
      markSyncedNow();
      resumeRef.current = null;
      setHasResumableState(false);
      setHasPreparedSave(false);
      setInterruptedUploadBytes(0);
      setKeyRejectedProvider(null);
      setDriveExpiredInModal(false);
      setProgressPct(100);
      onSuccess(saved.graphId);
    } catch (err) {
      setSyncStatus("error");
      const activeSession = resumeRef.current?.preparedSave?.resumableUploadSession ?? null;
      setInterruptedUploadBytes(activeSession ? activeSession.bytesUploaded || 1 : 0);

      if (err instanceof ApiKeyRejectedError) {
        if (err.provider === "gemini") {
          markGeminiKeyRejected(err.message);
        }
        setKeyRejectedProvider(err.provider);
        setError(err.message);
      } else if (err instanceof DriveApiError && err.code === "TOKEN_EXPIRED") {
        setDriveExpiredInModal(true);
        const uploadedLabel =
          activeSession && activeSession.totalBytes > 0
            ? ` at ${formatBytesMb(activeSession.bytesUploaded)} / ${formatBytesMb(activeSession.totalBytes)}`
            : "";
        setError(
          activeSession
            ? `Google Drive session expired${uploadedLabel}. Your extraction, merge, and upload progress are safe in memory — reconnect Drive, then click Resume to continue uploading from where it stopped.`
            : resumeRef.current?.preparedSave
              ? "Google Drive session expired. Your finished work is safe in memory — reconnect Drive, then click Resume to save without calling the AI again."
              : "Google Drive session expired. Your progress is safe in memory — reconnect Drive, then click Resume to continue."
        );
      } else {
        const msg = err instanceof Error ? err.message : "Failed to process PDF.";
        console.error("[PdfIngestModal]", err);
        setError(msg);
      }

      if (
        resumeRef.current &&
        (resumeRef.current.preparedSave !== null ||
          resumeRef.current.completedMergeWaves.size > 0 ||
          resumeRef.current.completedChunks.size > 0 ||
          resumeRef.current.extractedPages.size > 0)
      ) {
        setHasResumableState(true);
      }
    } finally {
      submittingRef.current = false;
      setRunning(false);
    }
  };

  const completedChunkCount = resumeRef.current?.completedChunks.size ?? 0;
  const isDriveExpired = authStatus === "expired" || driveExpiredInModal;
  const needsGeminiKey = !hasPreparedSave && (keyRejectedProvider === "gemini" || !geminiApiKey);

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
                  Up to {limits.MAX_TOTAL_PAGES_PER_RUN} pages. Large scanned PDFs can take up to an
                  hour — please keep this tab open.
                </span>
              </div>

              {totalPages > limits.MAX_TOTAL_PAGES_PER_RUN && (
                <p
                  className="text-xs leading-relaxed"
                  style={{ color: SAGE_PALETTE.inkSoft }}
                >
                  This PDF has {totalPages} pages. Pages 1–{limits.MAX_TOTAL_PAGES_PER_RUN} are
                  selected now; remaining pages can be added afterwards with Attach PDF.
                </p>
              )}

              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label
                    htmlFor="pdf-start-page"
                    className="mb-1 block text-[11px]"
                    style={{ color: SAGE_PALETTE.inkMuted }}
                  >
                    Start page
                  </label>
                  <input
                    id="pdf-start-page"
                    type="text"
                    inputMode="numeric"
                    value={startPageInput}
                    disabled={running}
                    aria-invalid={Boolean(pageRangeError)}
                    onChange={(e) => {
                      if (running || submittingRef.current) return;
                      setStartPageInput(e.target.value);
                      setPageRangeError(null);
                      setHasResumableState(false);
                      setHasPreparedSave(false);
                      setInterruptedUploadBytes(0);
                      const prevKey = resumeRef.current?.preparedSave?.resumableUploadSession?.uploadKey;
                      if (prevKey) clearResumableUploadSession(prevKey);
                      resumeRef.current = null;
                    }}
                    onBlur={() => {
                      if (running || submittingRef.current) return;
                      const check = validatePageRangeInputs({
                        startInput: startPageInput,
                        endInput: endPageInput,
                        totalPages,
                        maxPagesPerRun: limits.MAX_TOTAL_PAGES_PER_RUN,
                      });
                      setPageRangeError(check.valid ? null : check.error);
                    }}
                    className="w-full border-b bg-transparent py-1.5 text-xs tabular-nums outline-none focus:border-[#141812] disabled:cursor-not-allowed disabled:opacity-50"
                    style={{
                      borderColor: pageRangeError ? SAGE_PALETTE.error : SAGE_PALETTE.hairlineStrong,
                      color: SAGE_PALETTE.ink,
                    }}
                  />
                </div>
                <div>
                  <label
                    htmlFor="pdf-end-page"
                    className="mb-1 block text-[11px]"
                    style={{ color: SAGE_PALETTE.inkMuted }}
                  >
                    End page
                  </label>
                  <input
                    id="pdf-end-page"
                    type="text"
                    inputMode="numeric"
                    value={endPageInput}
                    disabled={running}
                    aria-invalid={Boolean(pageRangeError)}
                    onChange={(e) => {
                      if (running || submittingRef.current) return;
                      setEndPageInput(e.target.value);
                      setPageRangeError(null);
                      setHasResumableState(false);
                      setHasPreparedSave(false);
                      setInterruptedUploadBytes(0);
                      const prevKey = resumeRef.current?.preparedSave?.resumableUploadSession?.uploadKey;
                      if (prevKey) clearResumableUploadSession(prevKey);
                      resumeRef.current = null;
                    }}
                    onBlur={() => {
                      if (running || submittingRef.current) return;
                      const check = validatePageRangeInputs({
                        startInput: startPageInput,
                        endInput: endPageInput,
                        totalPages,
                        maxPagesPerRun: limits.MAX_TOTAL_PAGES_PER_RUN,
                      });
                      setPageRangeError(check.valid ? null : check.error);
                    }}
                    className="w-full border-b bg-transparent py-1.5 text-xs tabular-nums outline-none focus:border-[#141812] disabled:cursor-not-allowed disabled:opacity-50"
                    style={{
                      borderColor: pageRangeError ? SAGE_PALETTE.error : SAGE_PALETTE.hairlineStrong,
                      color: SAGE_PALETTE.ink,
                    }}
                  />
                </div>
              </div>

              {pageRangeError && (
                <p
                  role="alert"
                  className="text-xs leading-relaxed"
                  style={{ color: SAGE_PALETTE.error }}
                >
                  {pageRangeError}
                </p>
              )}

              <p className="text-[11px] leading-relaxed" style={{ color: SAGE_PALETTE.inkMuted }}>
                Tip: For long PDFs, one graph per topic gives a clearer graph.
              </p>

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
                    setHasPreparedSave(false);
                    setInterruptedUploadBytes(0);
                    const prevKey = resumeRef.current?.preparedSave?.resumableUploadSession?.uploadKey;
                    if (prevKey) clearResumableUploadSession(prevKey);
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

          {!error && isDriveExpired && (
            <div
              className="flex items-start gap-2 border-l-2 py-1 pl-3 text-xs leading-relaxed break-words"
              style={{ borderColor: SAGE_PALETTE.error, color: SAGE_PALETTE.error }}
            >
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>
                {hasPreparedSave
                  ? "Google Drive session expired. Your finished work is safe in memory — reconnect Drive, then click Resume to save without calling the AI again."
                  : "Google Drive session expired. Reconnect Drive to continue."}
              </span>
            </div>
          )}

          {!error && !isDriveExpired && hasPreparedSave && !running && (
            <div
              className="rounded-lg border px-3 py-2 text-xs leading-relaxed"
              style={{
                backgroundColor: "rgba(212, 245, 122, 0.25)",
                borderColor: SAGE_PALETTE.hairline,
                color: SAGE_PALETTE.ink,
              }}
            >
              {hasInterruptedDriveUpload && file
                ? `PDF upload paused at ${formatBytesMb(resumeRef.current?.preparedSave?.resumableUploadSession?.bytesUploaded ?? 0)} / ${formatBytesMb(file.size)}. Click Resume to continue uploading from where it stopped without calling the AI again.`
                : "Your PDF extraction and merge are finished. Click Resume to save to Google Drive without calling the AI again."}
            </div>
          )}

          {!error && !isDriveExpired && !hasPreparedSave && completedChunkCount > 0 && !running && (
            <div
              className="rounded-lg border px-3 py-2 text-xs leading-relaxed"
              style={{
                backgroundColor: "rgba(212, 245, 122, 0.25)",
                borderColor: SAGE_PALETTE.hairline,
                color: SAGE_PALETTE.ink,
              }}
            >
              {completedChunkCount} finished chunk{completedChunkCount === 1 ? "" : "s"} kept in
              memory. Click Resume to continue from where it stopped.
            </div>
          )}

          <div className="flex items-center justify-end gap-3 pt-2">
            <BracketButton variant="ghost" onClick={onClose} disabled={running}>
              Cancel
            </BracketButton>
            {isDriveExpired ? (
              <BracketButton
                type="button"
                variant="primary"
                onClick={() => void handleReconnectDrive()}
                disabled={reconnectingDrive || running}
              >
                {reconnectingDrive ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <RefreshCw className="h-3.5 w-3.5" />
                )}
                {reconnectingDrive ? "Reconnecting..." : "Reconnect Drive"}
              </BracketButton>
            ) : needsGeminiKey ? (
              <BracketButton type="button" variant="primary" onClick={openKeyModal} disabled={running}>
                <KeyRound className="h-3.5 w-3.5" />
                Update API keys
              </BracketButton>
            ) : (
              <BracketButton type="submit" variant="primary" disabled={running || inspecting || !file}>
                {running
                  ? "Working..."
                  : hasPreparedSave
                    ? hasInterruptedDriveUpload && file && file.size > 0
                      ? `Resume PDF upload (${Math.min(
                          99,
                          Math.round(
                            ((resumeRef.current?.preparedSave?.resumableUploadSession?.bytesUploaded ?? 0) /
                              file.size) *
                              100
                          )
                        )}%)`
                      : "Resume (save to Drive)"
                    : hasResumableState && (completedChunkCount > 0 || error)
                      ? completedChunkCount > 0
                        ? `Resume (after chunk ${completedChunkCount})`
                        : "Retry"
                      : mode === "attach"
                        ? "Slice, Merge & Save"
                        : "Extract & Save"}
              </BracketButton>
            )}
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
