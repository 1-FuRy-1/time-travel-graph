"use client";

import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { AlertTriangle, Loader2, RefreshCw } from "lucide-react";
import { AtlasViewer } from "@/components/atlas/AtlasViewer";
import { GeminiKeyModal, ReconnectDriveBanner } from "@/components/drive/DriveGate";
import { saveReturnRoute } from "@/lib/drive/auth";
import { getAncestorIds } from "@/lib/graph";
import { getUnderstoodCount, getUnderstoodNodeIds } from "@/lib/drive-merge";
import { createProgressQueue } from "@/lib/progress-queue";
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
  const router = useRouter();
  const graphId = decodeURIComponent(params.id ?? "");

  const {
    authStatus,
    hydrating,
    folderId,
    indexFileId,
    driveIndex,
    geminiApiKey,
    groqApiKey,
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

  const progressQueueRef = useRef<ReturnType<typeof createProgressQueue> | null>(null);
  const progressGraphIdRef = useRef<string | null>(null);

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
      progressQueueRef.current?.dispose();
      progressQueueRef.current = null;
      progressGraphIdRef.current = null;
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

  // Initialize single-flight progress queue once per loaded graph (never resets on toggles!)
  useEffect(() => {
    if (!progressFile || !graphFile) return;
    if (progressGraphIdRef.current === graphFile.id && progressQueueRef.current) {
      return;
    }

    progressQueueRef.current?.dispose();
    progressGraphIdRef.current = graphFile.id;

    progressQueueRef.current = createProgressQueue({
      initialProgress: progressFile,
      debounceMs: 600,
      onStateChange: (next) => {
        setProgressFile(next);
      },
      saveToDrive: async (snapshot) => {
        const currentEntry = entryRef.current;
        if (!currentEntry) return snapshot;
        setSyncStatus("syncing");
        let saved: DriveProgressFile = snapshot;
        await runWithDriveErrorHandling(async () => {
          saved = await saveProgressMerged(currentEntry.progressFileId, snapshot);

          const latestIndex = driveIndexRef.current;
          const latestEntry = latestIndex
            ? findMatchingEntry(latestIndex.graphs, currentEntry.id)
            : undefined;
          const nextCount = getUnderstoodCount(saved);
          if (latestIndex && latestEntry && nextCount !== latestEntry.understoodCount) {
            const nowIso = new Date().toISOString();
            await saveIndexUpdate({
              ...latestIndex,
              updatedAt: nowIso,
              graphs: {
                ...latestIndex.graphs,
                [latestEntry.id]: {
                  ...latestEntry,
                  understoodCount: nextCount,
                  updatedAt: nowIso,
                },
              },
            });
          }
          markSyncedNow();
        });
        return saved;
      },
      logger:
        process.env.NODE_ENV !== "production"
          ? {
              onToggle: (info) => console.debug("[progress-toggle]", info),
              onSaveStart: (info) => console.debug("[progress-save:start]", info),
              onSaveMerged: (info) =>
                console.debug("[progress-save:merged]", {
                  seq: info.seq,
                  hadNewerLocalChanges: info.hadNewerLocalChanges,
                  updatedAt: info.reconciled.updatedAt,
                }),
              onSaveError: (info) => console.debug("[progress-save:error]", info),
            }
          : undefined,
    });
  }, [graphFile, markSyncedNow, progressFile, runWithDriveErrorHandling, saveIndexUpdate, setSyncStatus]);

  const handleToggleUnderstood = useCallback((nodeId: string) => {
    const queue = progressQueueRef.current;
    if (!queue) return;
    queue.toggle(nodeId, "button-click");
  }, []);

  const handleRequestExplain = useCallback(
    async (
      nodeId: string,
      options?: { bypassCache?: boolean }
    ): Promise<ExplainResponse | null> => {
      const currentEntry = entryRef.current;
      if (!graphFile || !explanationsFile || !currentEntry) return null;
      if (!groqApiKey && !geminiApiKey) {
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
      const missingIds = ancestorIds.filter((aid) => !knownIdSet.has(aid)).sort();
      const cacheKey = `${targetNode.id}::k:${relevantKnownIds.join(",")}::m:${missingIds.join(",")}`;

      const headers: Record<string, string> = { "Content-Type": "application/json" };
      if (groqApiKey) headers["x-user-groq-key"] = groqApiKey;
      if (geminiApiKey) headers["x-user-api-key"] = geminiApiKey;

      const res = await fetch("/api/explain", {
        method: "POST",
        headers,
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
      groqApiKey,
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

  const shouldRedirectToLanding =
    !hydrating && (authStatus === "signed_out" || (authStatus !== "expired" && !driveIndex));

  useEffect(() => {
    if (!shouldRedirectToLanding) return;
    saveReturnRoute(`/atlas/${encodeURIComponent(graphId)}`);
    router.replace("/");
  }, [graphId, router, shouldRedirectToLanding]);

  if (hydrating || shouldRedirectToLanding) {
    return (
      <div
        className="font-sage flex h-screen w-screen flex-col items-center justify-center gap-3"
        style={{ background: ATLAS_PALETTE.backdropGradient, color: ATLAS_PALETTE.textMuted }}
      >
        <Loader2 className="h-6 w-6 animate-spin" style={{ color: ATLAS_PALETTE.text }} />
        <span className="text-sm">
          {hydrating ? "Restoring your Google Drive session..." : "Redirecting..."}
        </span>
      </div>
    );
  }

  if (!driveIndex) {
    return (
      <div
        className="font-sage flex h-screen w-screen flex-col"
        style={{ background: ATLAS_PALETTE.backdropGradient, color: ATLAS_PALETTE.text }}
      >
        <ReconnectDriveBanner theme="sage" />
        <div className="flex flex-1 flex-col items-center justify-center p-6 text-center">
          <h1 className="text-2xl font-semibold">Google Drive connection expired</h1>
          <p className="mt-2 max-w-sm text-sm" style={{ color: ATLAS_PALETTE.textMuted }}>
            Use Reconnect Drive above to resume loading this graph.
          </p>
        </div>
      </div>
    );
  }

  if (loading) {
    return (
      <div
        className="font-sage flex h-screen w-screen flex-col items-center justify-center gap-3"
        style={{ background: ATLAS_PALETTE.backdropGradient, color: ATLAS_PALETTE.textMuted }}
      >
        <Loader2 className="h-6 w-6 animate-spin" style={{ color: ATLAS_PALETTE.text }} />
        <span className="text-sm">Loading graph from your Google Drive...</span>
      </div>
    );
  }

  if (notFound) {
    return (
      <div
        className="font-sage flex h-screen w-screen flex-col items-center justify-center p-6 text-center"
        style={{ background: ATLAS_PALETTE.backdropGradient, color: ATLAS_PALETTE.text }}
      >
        <h1 className="text-2xl font-semibold">Graph not found</h1>
        <p className="mt-2 max-w-sm text-sm" style={{ color: ATLAS_PALETTE.textMuted }}>
          Could not locate graph <code>{graphId}</code> in your active Drive folder&apos;s manifest.
        </p>
        <div className="mt-5 flex items-center gap-3">
          <button
            type="button"
            onClick={handleRetryLoad}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border px-4 py-2 text-sm font-semibold"
            style={{
              backgroundColor: ATLAS_PALETTE.limeBg,
              borderColor: ATLAS_PALETTE.limeBorder,
              color: ATLAS_PALETTE.limeText,
            }}
          >
            <RefreshCw className="h-4 w-4" />
            Retry
          </button>
          <Link
            href="/dashboard"
            className="rounded-md border px-4 py-2 text-sm font-medium"
            style={{
              backgroundColor: ATLAS_PALETTE.panelBgSolid,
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
        className="font-sage flex h-screen w-screen flex-col"
        style={{ background: ATLAS_PALETTE.backdropGradient, color: ATLAS_PALETTE.text }}
      >
        <ReconnectDriveBanner theme="sage" />
        <div className="flex flex-1 flex-col items-center justify-center p-6 text-center">
          <AlertTriangle className="mb-3 h-8 w-8" style={{ color: ATLAS_PALETTE.coralDark }} />
          <h1 className="text-xl font-semibold">Could not open graph</h1>
          <p className="mt-2 max-w-md text-sm" style={{ color: ATLAS_PALETTE.textMuted }}>
            {loadError || "The graph file in Drive could not be loaded or validated."}
          </p>
          <div className="mt-5 flex items-center gap-3">
            <button
              type="button"
              onClick={handleRetryLoad}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border px-4 py-2 text-sm font-semibold"
              style={{
                backgroundColor: ATLAS_PALETTE.limeBg,
                borderColor: ATLAS_PALETTE.limeBorder,
                color: ATLAS_PALETTE.limeText,
              }}
            >
              <RefreshCw className="h-4 w-4" />
              Retry
            </button>
            <Link
              href="/dashboard"
              className="rounded-md border px-4 py-2 text-sm font-medium"
              style={{
                backgroundColor: ATLAS_PALETTE.panelBgSolid,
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
          className="font-sage fixed bottom-4 right-4 z-40 max-w-sm rounded-lg border px-3 py-2 text-xs shadow-sm"
          style={{
            backgroundColor: ATLAS_PALETTE.panelBgSolid,
            borderColor: ATLAS_PALETTE.coralBorder,
            color: ATLAS_PALETTE.coralDark,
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
        backHref="/dashboard"
        backLabel="Dashboard"
        syncStatus={syncStatus}
        isTokenExpired={authStatus === "expired"}
        onReconnectDrive={() => void reconnectDrive()}
        hasGeminiKey={Boolean(geminiApiKey)}
        hasGroqKey={Boolean(groqApiKey)}
        onOpenKeyModal={openKeyModal}
        onRequestExplain={handleRequestExplain}
      />
      <GeminiKeyModal theme="sage" />
    </>
  );
}

export default function AtlasByIdPage() {
  return (
    <Suspense
      fallback={
        <div
          className="flex h-screen w-screen items-center justify-center"
          style={{ background: ATLAS_PALETTE.backdropGradient }}
        >
          <Loader2 className="h-6 w-6 animate-spin" style={{ color: ATLAS_PALETTE.text }} />
        </div>
      }
    >
      <AtlasByIdInner />
    </Suspense>
  );
}
