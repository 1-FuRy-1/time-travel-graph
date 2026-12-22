"use client";

import { useEffect, useState } from "react";
import { AlertTriangle, FileUp, Loader2, Paperclip, Plus, ScanText, X } from "lucide-react";
import { UPLOAD_LIMITS } from "@/config/limits";
import { downloadJsonFile, findPdfInFolderByName, uploadPdfToDrive } from "@/lib/drive/client";
import { useDrive } from "@/lib/drive/context";
import { createGraphBundleInDrive, saveAttachedSliceBundle } from "@/lib/drive/sync";
import { inspectPdfFile, sliceAndExtractPdfPages } from "@/lib/pdf-client";
import { ATLAS_PALETTE } from "@/styles/atlas-tokens";
import {
  DriveGraphFileSchema,
  type DriveIndexGraphEntry,
  type ExtractResponse,
  type MergeResponse,
  type SourcePdfMeta,
} from "@/types/drive";

interface LimitsShape {
  BYOK_MAX_PAGES_PER_SLICE: number;
  BYOK_MAX_CHARS_PER_SLICE: number;
  BYOK_MAX_OCR_PAGES_PER_SLICE: number;
  MAX_OCR_BATCH_IMAGES: number;
  MAX_OCR_IMAGE_KB: number;
  OCR_AUTO_DETECT_MIN_CHARS: number;
}

interface PdfModalProps {
  mode: "new" | "attach";
  targetEntry?: DriveIndexGraphEntry;
  onClose: () => void;
  onSuccess: (graphId: string) => void;
}

function makeShortId(prefix?: string): string {
  const rand =
    typeof crypto !== "undefined" && crypto.randomUUID
      ? crypto.randomUUID().slice(0, 8)
      : Math.random().toString(36).slice(2, 10);
  return prefix ? `${prefix}_${rand}` : rand;
}

export function PdfIngestModal({ mode, targetEntry, onClose, onSuccess }: PdfModalProps) {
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

  const [limits, setLimits] = useState<LimitsShape>({
    BYOK_MAX_PAGES_PER_SLICE: UPLOAD_LIMITS.BYOK_MAX_PAGES_PER_SLICE,
    BYOK_MAX_CHARS_PER_SLICE: UPLOAD_LIMITS.BYOK_MAX_CHARS_PER_SLICE,
    BYOK_MAX_OCR_PAGES_PER_SLICE: UPLOAD_LIMITS.BYOK_MAX_OCR_PAGES_PER_SLICE,
    MAX_OCR_BATCH_IMAGES: UPLOAD_LIMITS.MAX_OCR_BATCH_IMAGES,
    MAX_OCR_IMAGE_KB: UPLOAD_LIMITS.MAX_OCR_IMAGE_KB,
    OCR_AUTO_DETECT_MIN_CHARS: UPLOAD_LIMITS.OCR_AUTO_DETECT_MIN_CHARS,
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
    setError(null);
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
      setEndPage(Math.min(info.numPages, limits.BYOK_MAX_PAGES_PER_SLICE));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not read PDF file.");
      setFile(null);
    } finally {
      setInspecting(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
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
    if (sliceCount > limits.BYOK_MAX_PAGES_PER_SLICE) {
      setError(
        `Please select at most ${limits.BYOK_MAX_PAGES_PER_SLICE} pages per slice. For larger PDFs, upload one chapter at a time and attach additional chapters.`
      );
      return;
    }

    // Use clean UUID stem (no redundant "graph_" prefix) so Drive filenames are graph_<id>.json
    const graphId = mode === "attach" && targetEntry ? targetEntry.id : makeShortId();
    const sourceId = makeShortId("src");
    const effectiveTitle = (title.trim() || file.name.replace(/\.pdf$/i, "")).slice(0, 200);

    setRunning(true);
    setSyncStatus("syncing");

    try {
      // 1. Slice PDF locally in browser (digital text + auto/forced OCR batches of <= 2)
      const sliced = await sliceAndExtractPdfPages({
        file,
        startPage,
        endPage,
        forceOcr,
        geminiApiKey,
        onProgress: (status, pct) => {
          setProgressText(status);
          setProgressPct(Math.round(pct * 0.55));
        },
        limits: {
          maxPagesPerSlice: limits.BYOK_MAX_PAGES_PER_SLICE,
          maxCharsPerSlice: limits.BYOK_MAX_CHARS_PER_SLICE,
          maxOcrPagesPerSlice: limits.BYOK_MAX_OCR_PAGES_PER_SLICE,
          maxOcrBatchImages: limits.MAX_OCR_BATCH_IMAGES,
          maxOcrImageKb: limits.MAX_OCR_IMAGE_KB,
          ocrAutoDetectMinChars: limits.OCR_AUTO_DETECT_MIN_CHARS,
        },
      });

      const pageRange = {
        startPage,
        endPage,
        totalDocumentPages: totalPages || endPage,
      };

      // 2. Stateless concept extraction FIRST so retries on Gemini errors never upload duplicate PDFs
      setProgressText("Extracting concept dependency graph...");
      setProgressPct(65);
      const extractRes = await fetch("/api/extract", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-user-api-key": geminiApiKey,
        },
        body: JSON.stringify({
          title: effectiveTitle,
          pages: sliced.pages.map((p) => ({ pageNumber: p.pageNumber, text: p.text })),
          pageRange,
          sourceId,
        }),
      });

      if (!extractRes.ok) {
        const errBody = (await extractRes.json().catch(() => ({}))) as { error?: string };
        throw new Error(errBody.error || `Extraction failed (${extractRes.status})`);
      }

      const extracted = (await extractRes.json()) as ExtractResponse;

      // 3. Upload source PDF strictly inside folderId (reuse existing PDF if same name already exists)
      setProgressText("Saving source PDF in your Drive folder...");
      const existingPdf = await runWithDriveErrorHandling(() =>
        findPdfInFolderByName(folderId, file.name)
      );
      const uploadedPdf =
        existingPdf ??
        (await runWithDriveErrorHandling(() =>
          uploadPdfToDrive({
            file,
            folderId,
            graphId,
            sourceId,
            onProgress: (uploadPct) => {
              setProgressPct(Math.round(70 + uploadPct * 0.14));
            },
          })
        ));

      const newSourcePdf: SourcePdfMeta = {
        sourceId,
        fileName: file.name,
        driveFileId: uploadedPdf.id,
        sizeBytes: file.size,
        pageRange,
        addedAt: new Date().toISOString(),
      };

      if (mode === "new") {
        setProgressText("Saving graph to Google Drive...");
        setProgressPct(90);
        const { index: nextIndex } = await runWithDriveErrorHandling(() =>
          createGraphBundleInDrive({
            folderId,
            indexFileId,
            currentIndex: driveIndex,
            graphId,
            title: effectiveTitle,
            sourcePdf: newSourcePdf,
            chunks: extracted.chunks,
            graph: extracted.graph,
          })
        );
        updateLocalIndex(nextIndex);
        markSyncedNow();
        setProgressPct(100);
        onSuccess(graphId);
        return;
      }

      // ATTACH MODE: load existing graph -> /api/merge (nodes+edges only) -> remap progress & explanations -> save
      if (!targetEntry) {
        throw new Error("Missing target graph to attach PDF to.");
      }

      setProgressText("Loading existing graph from Drive...");
      setProgressPct(80);
      const existingGraphFile = await runWithDriveErrorHandling(() =>
        downloadJsonFile(targetEntry.graphFileId, DriveGraphFileSchema)
      );

      setProgressText("Merging new slice into existing graph...");
      setProgressPct(86);
      const mergeRes = await fetch("/api/merge", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-user-api-key": geminiApiKey,
        },
        body: JSON.stringify({
          mode: "attach",
          graphs: [
            {
              id: existingGraphFile.id,
              title: existingGraphFile.title,
              nodes: existingGraphFile.graph.nodes,
              edges: existingGraphFile.graph.edges,
            },
            {
              id: sourceId,
              sourceId,
              title: file.name,
              pageRange,
              nodes: extracted.graph.nodes,
              edges: extracted.graph.edges,
            },
          ],
        }),
      });

      if (!mergeRes.ok) {
        const errBody = (await mergeRes.json().catch(() => ({}))) as { error?: string };
        throw new Error(errBody.error || `Merge failed (${mergeRes.status})`);
      }

      const mergeResult = (await mergeRes.json()) as MergeResponse;

      setProgressText("Remapping progress and saving to Drive...");
      setProgressPct(94);
      const { index: nextIndex } = await runWithDriveErrorHandling(() =>
        saveAttachedSliceBundle({
          indexFileId,
          currentIndex: driveIndex,
          entry: targetEntry,
          existingGraphFile,
          newSourcePdf,
          mergedGraph: mergeResult.mergedGraph,
          prefixedNewChunks: extracted.chunks,
          nodeIdRedirects: mergeResult.nodeIdRedirects,
        })
      );

      updateLocalIndex(nextIndex);
      markSyncedNow();
      setProgressPct(100);
      onSuccess(targetEntry.id);
    } catch (err) {
      setSyncStatus("error");
      setError(err instanceof Error ? err.message : "Failed to process PDF.");
    } finally {
      setRunning(false);
    }
  };

  const selectedRangeCount = Math.max(0, endPage - startPage + 1);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4">
      <div
        className="relative w-full max-w-lg rounded-xl border p-6 shadow-2xl"
        style={{
          backgroundColor: ATLAS_PALETTE.panelBg,
          borderColor: ATLAS_PALETTE.panelBorder,
          color: ATLAS_PALETTE.text,
        }}
      >
        <button
          type="button"
          onClick={onClose}
          disabled={running}
          className="absolute top-4 right-4 rounded p-1 opacity-70 hover:opacity-100 disabled:opacity-30"
          style={{ color: ATLAS_PALETTE.textMuted }}
          aria-label="Close modal"
        >
          <X className="h-4 w-4" />
        </button>

        <div className="mb-4 flex items-center gap-2">
          {mode === "attach" ? (
            <Paperclip className="h-5 w-5" style={{ color: ATLAS_PALETTE.gold }} />
          ) : (
            <Plus className="h-5 w-5" style={{ color: ATLAS_PALETTE.gold }} />
          )}
          <h2 className="font-atlas-serif text-xl font-semibold">
            {mode === "attach" ? `Attach PDF to "${targetEntry?.title}"` : "Create New Graph"}
          </h2>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="font-atlas-sans space-y-4 text-sm">
          {mode === "new" && (
            <div>
              <label
                htmlFor="graph-title"
                className="mb-1 block text-xs font-medium"
                style={{ color: ATLAS_PALETTE.textMuted }}
              >
                Graph Title
              </label>
              <input
                id="graph-title"
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="e.g., CS229 Machine Learning Notes"
                required
                disabled={running}
                className="w-full rounded-md border px-3 py-2 text-sm outline-none"
                style={{
                  backgroundColor: ATLAS_PALETTE.background,
                  borderColor: ATLAS_PALETTE.panelBorder,
                  color: ATLAS_PALETTE.text,
                }}
              />
            </div>
          )}

          <div>
            <label
              htmlFor="pdf-file-input"
              className="mb-1 block text-xs font-medium"
              style={{ color: ATLAS_PALETTE.textMuted }}
            >
              Source PDF (digital text or handwritten notes)
            </label>
            <label
              htmlFor="pdf-file-input"
              className="flex cursor-pointer flex-col items-center justify-center gap-1.5 rounded-lg border border-dashed px-4 py-5 text-center text-xs transition-colors hover:opacity-90"
              style={{
                backgroundColor: ATLAS_PALETTE.panelSurface,
                borderColor: ATLAS_PALETTE.panelBorder,
                color: ATLAS_PALETTE.textMuted,
              }}
            >
              {inspecting ? (
                <Loader2 className="h-5 w-5 animate-spin" style={{ color: ATLAS_PALETTE.gold }} />
              ) : (
                <FileUp className="h-5 w-5" style={{ color: ATLAS_PALETTE.gold }} />
              )}
              <span style={{ color: ATLAS_PALETTE.text }}>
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
              className="space-y-3 rounded-lg border p-3.5"
              style={{
                backgroundColor: ATLAS_PALETTE.panelSurface,
                borderColor: ATLAS_PALETTE.panelBorder,
              }}
            >
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="font-medium">Page Slice Range</span>
                <span style={{ color: ATLAS_PALETTE.textMuted }}>
                  {selectedRangeCount} / {limits.BYOK_MAX_PAGES_PER_SLICE} max pages per slice
                </span>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block text-[11px]" style={{ color: ATLAS_PALETTE.textMuted }}>
                    Start page
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={totalPages}
                    value={startPage}
                    disabled={running}
                    onChange={(e) => setStartPage(Math.max(1, Number(e.target.value) || 1))}
                    className="w-full rounded border px-2.5 py-1.5 text-xs tabular-nums"
                    style={{
                      backgroundColor: ATLAS_PALETTE.background,
                      borderColor: ATLAS_PALETTE.panelBorder,
                      color: ATLAS_PALETTE.text,
                    }}
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px]" style={{ color: ATLAS_PALETTE.textMuted }}>
                    End page
                  </label>
                  <input
                    type="number"
                    min={startPage}
                    max={totalPages}
                    value={endPage}
                    disabled={running}
                    onChange={(e) =>
                      setEndPage(Math.min(totalPages, Math.max(startPage, Number(e.target.value) || startPage)))
                    }
                    className="w-full rounded border px-2.5 py-1.5 text-xs tabular-nums"
                    style={{
                      backgroundColor: ATLAS_PALETTE.background,
                      borderColor: ATLAS_PALETTE.panelBorder,
                      color: ATLAS_PALETTE.text,
                    }}
                  />
                </div>
              </div>

              {totalPages > limits.BYOK_MAX_PAGES_PER_SLICE && (
                <p className="text-[11px] leading-relaxed" style={{ color: ATLAS_PALETTE.textMuted }}>
                  Tip: For long textbooks ({totalPages} pp), extract one chapter at a time (up to{" "}
                  {limits.BYOK_MAX_PAGES_PER_SLICE} digital pages or {limits.BYOK_MAX_OCR_PAGES_PER_SLICE}{" "}
                  scanned pages) and use <strong>+ Attach PDF</strong> to merge chapters.
                </p>
              )}

              <label className="flex cursor-pointer items-center gap-2 text-xs">
                <input
                  type="checkbox"
                  checked={forceOcr}
                  disabled={running}
                  onChange={(e) => setForceOcr(e.target.checked)}
                />
                <ScanText className="h-3.5 w-3.5" style={{ color: ATLAS_PALETTE.gold }} />
                <span>Force OCR on all pages in slice (handwritten / scanned)</span>
              </label>
            </div>
          )}

          {running && (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-xs">
                <span className="flex items-center gap-1.5" style={{ color: ATLAS_PALETTE.gold }}>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  {progressText || "Processing..."}
                </span>
                <span className="tabular-nums" style={{ color: ATLAS_PALETTE.textMuted }}>
                  {progressPct}%
                </span>
              </div>
              <div
                className="h-1.5 w-full overflow-hidden rounded-full"
                style={{ backgroundColor: ATLAS_PALETTE.panelSurface }}
              >
                <div
                  className="h-full transition-all duration-300"
                  style={{ width: `${progressPct}%`, backgroundColor: ATLAS_PALETTE.gold }}
                />
              </div>
            </div>
          )}

          {error && (
            <div
              className="flex items-start gap-2 rounded border px-3 py-2 text-xs"
              style={{
                backgroundColor: ATLAS_PALETTE.coralBg,
                borderColor: ATLAS_PALETTE.coralBorder,
                color: ATLAS_PALETTE.coral,
              }}
            >
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          <div className="flex items-center justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={onClose}
              disabled={running}
              className="rounded-md border px-3.5 py-2 text-xs font-medium disabled:opacity-50"
              style={{
                backgroundColor: ATLAS_PALETTE.panelSurface,
                borderColor: ATLAS_PALETTE.panelBorder,
                color: ATLAS_PALETTE.text,
              }}
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={running || inspecting || !file}
              className="inline-flex items-center gap-1.5 rounded-md border px-4 py-2 text-xs font-semibold disabled:opacity-50"
              style={{
                backgroundColor: ATLAS_PALETTE.gold,
                borderColor: ATLAS_PALETTE.gold,
                color: "#070B16",
              }}
            >
              {running
                ? "Working..."
                : mode === "attach"
                  ? "Slice, Merge & Save"
                  : "Extract & Save"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
