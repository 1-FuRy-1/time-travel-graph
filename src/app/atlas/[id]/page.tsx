"use client";

import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { AlertTriangle, Loader2, RefreshCw } from "lucide-react";
import { AtlasViewer } from "@/components/atlas/AtlasViewer";
import { GeminiKeyModal, ReconnectDriveBanner } from "@/components/drive/DriveGate";
import { saveReturnRoute } from "@/lib/drive/auth";
import { getAncestorIds } from "@/lib/graph";
import { getUnderstoodCount, getUnderstoodNodeIds } from "@/lib/drive-merge";
import { useDrive } from "@/lib/drive/context";
import {
  loadGraphBundle,
  loadIndexFile,
  saveExplanationsMerged,
  saveProgressMerged,
} from "@/lib/drive/sync";
import { ATLAS_PALETTE } from "@/styles/atlas-tokens";
import type {
  DriveExplanationsFile,
  DriveGraphFile,
  DriveIndexGraphEntry,
  DriveProgressFile,
} from "@/types/drive";
import type { ExplainResponse, StoredDocument } from "@/types/graph";

function findMatchingEntry(
  graphs: Record<string, DriveIndexGraphEntry> | undefined,
  graphId: string
): DriveIndexGraphEntry | undefined {
  if (!graphs || !graphId) return undefined;
  if (graphs[graphId]) return graphs[graphId];
  // Match legacy `graph_<id>` vs stripped `<id>` transparently
  if (graphId.startsWith("graph_")) {
    const stripped = graphId.slice("graph_".length);
    if (graphs[stripped]) return graphs[stripped];
  } else {
    const prefixed = `graph_${graphId}`;
    if (graphs[prefixed]) return graphs[prefixed];
  }
  return undefined;
}

function AtlasByIdInner() {
  const params = useParams<{ id: string }>();
  const graphId = decodeURIComponent(params.id ?? "");

  const {
    authStatus,
    hydrating,
    folderId,
    indexFileId,
    driveIndex,
    geminiApiKey,
    syncStatus,
    reconnectDrive,
    openKeyModal,
    updateLocalIndex,
    saveIndexUpdate,
    setSyncStatus,
    markSyncedNow,
    runWithDriveErrorHandling,
  } = useDrive();

  const entry = findMatchingEntry(driveIndex?.graphs, graphId);
  const entryRef = useRef(entry);
  entryRef.current = entry;
  const driveIndexRef = useRef(driveIndex);
  driveIndexRef.current = driveIndex;

  // Set ONLY after a load succeeds so React Strict Mode double-mount never deadlocks on a spinner.
  // Once loaded for (folderId, graphId), background saves never reset `loading` or unmount the 3D scene.
  const loadedKeyRef = useRef<string | null>(null);

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [notFound, setNotFound] = useState(false);
  const [retryToken, setRetryToken] = useState(0);

  const [graphFile, setGraphFile] = useState<DriveGraphFile | null>(null);
  const [explanationsFile, setExplanationsFile] = useState<DriveExplanationsFile | null>(null);
  const [progressFile, setProgressFile] = useState<DriveProgressFile | null>(null);
  const [warnings, setWarnings] = useState<string[]>([]);

  const debounceRef = useRef<number | null>(null);

  useEffect(() => {
    if (hydrating) return;

    if (authStatus === "signed_out") {
      setLoading(false);
      return;
    }

    if (!folderId) {
      setLoading(false);
      return;
    }

    const loadKey = `${folderId}::${graphId}`;
    if (loadedKeyRef.current === loadKey) {
      // Already loaded & mounted — never wipe the 3D canvas on background state updates
      setLoading(false);
      return;
    }

    let cancelled = false;
    setLoading(true);
    setLoadError(null);
    setNotFound(false);

    const resolveEntryAndLoad = async () => {
      try {
        let targetEntry = findMatchingEntry(driveIndexRef.current?.graphs, graphId);

        // If missing from in-memory index (e.g. just created / direct URL), fetch fresh index.json from Drive
        if (!targetEntry && indexFileId) {
          for (let attempt = 1; attempt <= 2; attempt++) {
            const freshIndex = await loadIndexFile(indexFileId);
            if (cancelled) return;
            updateLocalIndex(freshIndex);
            driveIndexRef.current = freshIndex;
            targetEntry = findMatchingEntry(freshIndex.graphs, graphId);
            if (targetEntry) break;
            if (attempt < 2) {
              await new Promise((resolve) => setTimeout(resolve, 600));
              if (cancelled) return;
            }
          }
        }

        if (!targetEntry) {
          if (!cancelled) {
            setNotFound(true);
            setLoading(false);
          }
          return;
        }

        entryRef.current = targetEntry;
        const bundle = await loadGraphBundle(targetEntry);
        if (cancelled) return;

        loadedKeyRef.current = loadKey;
        setGraphFile(bundle.graphFile);
        setExplanationsFile(bundle.explanationsFile);
        setProgressFile(bundle.progressFile);
        setWarnings(bundle.warnings.map((w) => w.message));
        setLoading(false);
      } catch (err) {
        console.error("[atlas/[id]] Failed to load graph from Google Drive:", err);
        if (!cancelled) {
          setLoadError(
            err instanceof Error ? err.message : "Failed to load graph from Google Drive."
          );
          setLoading(false);
        }
      }
    };

    void resolveEntryAndLoad();

    return () => {
      cancelled = true;
    };
  }, [authStatus, folderId, graphId, hydrating, indexFileId, retryToken, updateLocalIndex]);

  useEffect(() => {
    return () => {
      if (debounceRef.current !== null) {
        window.clearTimeout(debounceRef.current);
      }
    };
  }, []);

  const understoodIds = useMemo(
    () => (progressFile ? getUnderstoodNodeIds(progressFile) : []),
    [progressFile]
  );

  const viewerDoc: StoredDocument | null = useMemo(() => {
    if (!graphFile) return null;
    return {
      id: graphFile.id,
      title: graphFile.title,
      contentHash: graphFile.id,
      createdAt: graphFile.createdAt,
      chunks: graphFile.chunks,
      graph: graphFile.graph,
      explanationCache: explanationsFile?.entries ?? {},
    };
  }, [explanationsFile, graphFile]);

  const flushProgressToDrive = useCallback(
    async (nextProgress: DriveProgressFile) => {
      const currentEntry = entryRef.current;
      const currentIndex = driveIndexRef.current;
      if (!currentEntry || !currentIndex) return;
      setSyncStatus("syncing");
      try {
        await runWithDriveErrorHandling(async () => {
          const merged = await saveProgressMerged(currentEntry.progressFileId, nextProgress);
          setProgressFile(merged);

          const nextCount = getUnderstoodCount(merged);
          if (nextCount !== currentEntry.understoodCount) {
            await saveIndexUpdate({
              ...currentIndex,
              updatedAt: new Date().toISOString(),
              graphs: {
                ...currentIndex.graphs,
                [currentEntry.id]: {
                  ...currentEntry,
                  understoodCount: nextCount,
                  updatedAt: new Date().toISOString(),
                },
              },
            });
          }
          markSyncedNow();
        });
      } catch {
        // Error banner handled by context; keep local state optimistic without unmounting canvas
      }
    },
    [markSyncedNow, runWithDriveErrorHandling, saveIndexUpdate, setSyncStatus]
  );

  const handleToggleUnderstood = useCallback(
    (nodeId: string) => {
      if (!progressFile) return;
      const now = new Date().toISOString();
      const currentlyUnderstood = progressFile.concepts[nodeId]?.understood === true;

      const nextProgress: DriveProgressFile = {
        ...progressFile,
        updatedAt: now,
        concepts: {
          ...progressFile.concepts,
          [nodeId]: {
            understood: !currentlyUnderstood,
            updatedAt: now,
          },
        },
      };

      setProgressFile(nextProgress);

      if (debounceRef.current !== null) {
        window.clearTimeout(debounceRef.current);
      }
      debounceRef.current = window.setTimeout(() => {
        void flushProgressToDrive(nextProgress);
      }, 800);
    },
    [flushProgressToDrive, progressFile]
  );

  const handleRequestExplain = useCallback(
    async (
      nodeId: string,
      options?: { bypassCache?: boolean }
    ): Promise<ExplainResponse | null> => {
      const currentEntry = entryRef.current;
      if (!graphFile || !explanationsFile || !currentEntry) return null;
      if (!geminiApiKey) {
        openKeyModal();
        return null;
      }

      const targetNode = graphFile.graph.nodes.find((n) => n.id === nodeId);
      if (!targetNode) return null;

      const chunkIdSet = new Set(targetNode.sourceChunkIds);
      const linkedChunks = graphFile.chunks.filter((c) => chunkIdSet.has(c.id));
      // Include full referenced PDF pages + adjacent pages (p - 1, p + 1) so spanning definitions/examples stay complete
      const pageNums = new Set<number>();
      for (const c of linkedChunks) {
        if (typeof c.pageNumber === "number") {
          pageNums.add(c.pageNumber - 1);
          pageNums.add(c.pageNumber);
          pageNums.add(c.pageNumber + 1);
        }
      }
      const sourceChunks =
        pageNums.size > 0
          ? graphFile.chunks.filter(
              (c) => chunkIdSet.has(c.id) || (c.pageNumber !== undefined && pageNums.has(c.pageNumber))
            )
          : linkedChunks;

      const knownIdSet = new Set(understoodIds);
      const ancestorIds = getAncestorIds(graphFile.graph, targetNode.id);
      const relevantKnownIds = ancestorIds.filter((aid) => knownIdSet.has(aid)).sort();
      const cacheKey = `${targetNode.id}::${relevantKnownIds.join(",")}`;

      const res = await fetch("/api/explain", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-user-api-key": geminiApiKey,
        },
        body: JSON.stringify({
          targetNode,
          topology: {
            nodes: graphFile.graph.nodes.map((n) => ({
              id: n.id,
              label: n.label,
              shortSummary: n.shortSummary,
              difficulty: n.difficulty,
              origin: n.origin,
              wikiQuery: n.wikiQuery,
              depth: n.depth,
              sourceChunkIds: n.sourceChunkIds,
            })),
            edges: graphFile.graph.edges.map((e) => ({
              id: e.id,
              source: e.source,
              target: e.target,
              weight: e.weight,
              reason: e.reason,
            })),
          },
          knownNodeIds: understoodIds,
          sourceChunks,
          bypassCache: options?.bypassCache,
        }),
      });

      if (!res.ok) {
        const errBody = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(errBody.error || `Explain request failed (${res.status})`);
      }

      const explanation = (await res.json()) as ExplainResponse;
      const now = new Date().toISOString();
      const nextExplanations: DriveExplanationsFile = {
        ...explanationsFile,
        updatedAt: now,
        entries: {
          ...explanationsFile.entries,
          [cacheKey]: explanation,
        },
      };

      setExplanationsFile(nextExplanations);

      // Persist separately in explanations_<id>.json via read-merge-write (never rewrites graph)
      setSyncStatus("syncing");
      try {
        await runWithDriveErrorHandling(async () => {
          const merged = await saveExplanationsMerged(
            currentEntry.explanationsFileId,
            nextExplanations
          );
          setExplanationsFile(merged);
          markSyncedNow();
        });
      } catch {
        // Keep freshly generated explanation visible locally; reconnect banner will prompt retry
      }

      return explanation;
    },
    [
      explanationsFile,
      geminiApiKey,
      graphFile,
      markSyncedNow,
      openKeyModal,
      runWithDriveErrorHandling,
      setSyncStatus,
      understoodIds,
    ]
  );

  const handleRetryLoad = () => {
    loadedKeyRef.current = null;
    setRetryToken((t) => t + 1);
  };

  if (hydrating) {
    return (
      <div
        className="font-atlas-sans flex h-screen w-screen flex-col items-center justify-center gap-3"
        style={{ backgroundColor: ATLAS_PALETTE.background, color: ATLAS_PALETTE.textMuted }}
      >
        <Loader2 className="h-6 w-6 animate-spin" style={{ color: ATLAS_PALETTE.gold }} />
        <span className="text-sm">Restoring your Google Drive session...</span>
      </div>
    );
  }

  if (authStatus === "signed_out" || !driveIndex) {
    return (
      <div
        className="flex h-screen w-screen flex-col items-center justify-center p-6 text-center"
        style={{ backgroundColor: ATLAS_PALETTE.background, color: ATLAS_PALETTE.text }}
      >
        <h1 className="font-atlas-serif text-2xl font-semibold">Sign in required</h1>
        <p className="font-atlas-sans mt-2 max-w-sm text-sm" style={{ color: ATLAS_PALETTE.textMuted }}>
          Sign in with Google to open graphs saved in your Drive folder.
        </p>
        <Link
          href="/"
          onClick={() => saveReturnRoute(`/atlas/${encodeURIComponent(graphId)}`)}
          className="font-atlas-sans mt-5 rounded-md border px-4 py-2 text-sm font-semibold"
          style={{
            backgroundColor: ATLAS_PALETTE.gold,
            borderColor: ATLAS_PALETTE.gold,
            color: "#070B16",
          }}
        >
          Go to Sign In
        </Link>
      </div>
    );
  }

  if (loading) {
    return (
      <div
        className="font-atlas-sans flex h-screen w-screen flex-col items-center justify-center gap-3"
        style={{ backgroundColor: ATLAS_PALETTE.background, color: ATLAS_PALETTE.textMuted }}
      >
        <Loader2 className="h-6 w-6 animate-spin" style={{ color: ATLAS_PALETTE.gold }} />
        <span className="text-sm">Loading graph from your Google Drive...</span>
      </div>
    );
  }

  if (notFound) {
    return (
      <div
        className="flex h-screen w-screen flex-col items-center justify-center p-6 text-center"
        style={{ backgroundColor: ATLAS_PALETTE.background, color: ATLAS_PALETTE.text }}
      >
        <h1 className="font-atlas-serif text-2xl font-semibold">Graph not found</h1>
        <p className="font-atlas-sans mt-2 max-w-sm text-sm" style={{ color: ATLAS_PALETTE.textMuted }}>
          Could not locate graph <code>{graphId}</code> in your active Drive folder&apos;s manifest.
        </p>
        <div className="mt-5 flex items-center gap-3">
          <button
            type="button"
            onClick={handleRetryLoad}
            className="font-atlas-sans inline-flex items-center gap-1.5 rounded-md border px-4 py-2 text-sm font-semibold"
            style={{
              backgroundColor: ATLAS_PALETTE.goldBg,
              borderColor: ATLAS_PALETTE.goldBorder,
              color: ATLAS_PALETTE.gold,
            }}
          >
            <RefreshCw className="h-4 w-4" />
            Retry
          </button>
          <Link
            href="/dashboard"
            className="font-atlas-sans rounded-md border px-4 py-2 text-sm font-medium"
            style={{
              backgroundColor: ATLAS_PALETTE.panelSurface,
              borderColor: ATLAS_PALETTE.panelBorder,
              color: ATLAS_PALETTE.text,
            }}
          >
            Back to Dashboard
          </Link>
        </div>
      </div>
    );
  }

  if (loadError || !viewerDoc) {
    return (
      <div
        className="flex h-screen w-screen flex-col"
        style={{ backgroundColor: ATLAS_PALETTE.background, color: ATLAS_PALETTE.text }}
      >
        <ReconnectDriveBanner />
        <div className="flex flex-1 flex-col items-center justify-center p-6 text-center">
          <AlertTriangle className="mb-3 h-8 w-8" style={{ color: ATLAS_PALETTE.coral }} />
          <h1 className="font-atlas-serif text-xl font-semibold">Could not open graph</h1>
          <p className="font-atlas-sans mt-2 max-w-md text-sm" style={{ color: ATLAS_PALETTE.textMuted }}>
            {loadError || "The graph file in Drive could not be loaded or validated."}
          </p>
          <div className="mt-5 flex items-center gap-3">
            <button
              type="button"
              onClick={handleRetryLoad}
              className="font-atlas-sans inline-flex items-center gap-1.5 rounded-md border px-4 py-2 text-sm font-semibold"
              style={{
                backgroundColor: ATLAS_PALETTE.goldBg,
                borderColor: ATLAS_PALETTE.goldBorder,
                color: ATLAS_PALETTE.gold,
              }}
            >
              <RefreshCw className="h-4 w-4" />
              Retry
            </button>
            <Link
              href="/dashboard"
              className="font-atlas-sans rounded-md border px-4 py-2 text-sm font-medium"
              style={{
                backgroundColor: ATLAS_PALETTE.panelSurface,
                borderColor: ATLAS_PALETTE.panelBorder,
                color: ATLAS_PALETTE.text,
              }}
            >
              Back to Dashboard
            </Link>
          </div>
        </div>
      </div>
    );
  }

  return (
    <>
      {warnings.length > 0 && (
        <div
          className="font-atlas-sans fixed bottom-4 right-4 z-40 max-w-sm rounded border px-3 py-2 text-xs shadow-lg"
          style={{
            backgroundColor: "#261816",
            borderColor: ATLAS_PALETTE.coralBorder,
            color: ATLAS_PALETTE.text,
          }}
        >
          {warnings.map((w, i) => (
            <div key={i}>{w}</div>
          ))}
        </div>
      )}

      <AtlasViewer
        doc={viewerDoc}
        understoodIds={understoodIds}
        onToggleUnderstood={handleToggleUnderstood}
        mode="drive"
        backHref="/dashboard"
        backLabel="Dashboard"
        syncStatus={syncStatus}
        isTokenExpired={authStatus === "expired"}
        onReconnectDrive={() => void reconnectDrive()}
        hasGeminiKey={Boolean(geminiApiKey)}
        onOpenKeyModal={openKeyModal}
        onRequestExplain={handleRequestExplain}
      />
      <GeminiKeyModal />
    </>
  );
}

export default function AtlasByIdPage() {
  return (
    <Suspense
      fallback={
        <div
          className="flex h-screen w-screen items-center justify-center"
          style={{ backgroundColor: ATLAS_PALETTE.background }}
        >
          <Loader2 className="h-6 w-6 animate-spin" style={{ color: ATLAS_PALETTE.gold }} />
        </div>
      }
    >
      <AtlasByIdInner />
    </Suspense>
  );
}
