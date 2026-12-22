"use client";

import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { AlertTriangle, Loader2 } from "lucide-react";
import { AtlasViewer } from "@/components/atlas/AtlasViewer";
import { GeminiKeyModal, ReconnectDriveBanner } from "@/components/drive/DriveGate";
import { getAncestorIds } from "@/lib/graph";
import { getUnderstoodCount, getUnderstoodNodeIds } from "@/lib/drive-merge";
import { useDrive } from "@/lib/drive/context";
import {
  loadGraphBundle,
  saveExplanationsMerged,
  saveProgressMerged,
} from "@/lib/drive/sync";
import { ATLAS_PALETTE } from "@/styles/atlas-tokens";
import type {
  DriveExplanationsFile,
  DriveGraphFile,
  DriveProgressFile,
} from "@/types/drive";
import type { ExplainResponse, StoredDocument } from "@/types/graph";

function AtlasByIdInner() {
  const params = useParams<{ id: string }>();
  const graphId = decodeURIComponent(params.id ?? "");

  const {
    authStatus,
    driveIndex,
    geminiApiKey,
    syncStatus,
    reconnectDrive,
    openKeyModal,
    saveIndexUpdate,
    setSyncStatus,
    markSyncedNow,
    runWithDriveErrorHandling,
  } = useDrive();

  const entry = driveIndex?.graphs[graphId];

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [graphFile, setGraphFile] = useState<DriveGraphFile | null>(null);
  const [explanationsFile, setExplanationsFile] = useState<DriveExplanationsFile | null>(null);
  const [progressFile, setProgressFile] = useState<DriveProgressFile | null>(null);
  const [warnings, setWarnings] = useState<string[]>([]);

  const debounceRef = useRef<number | null>(null);

  useEffect(() => {
    if (!entry || authStatus === "signed_out") {
      setLoading(false);
      return;
    }

    let active = true;
    setLoading(true);
    setLoadError(null);

    loadGraphBundle(entry)
      .then((bundle) => {
        if (!active) return;
        setGraphFile(bundle.graphFile);
        setExplanationsFile(bundle.explanationsFile);
        setProgressFile(bundle.progressFile);
        setWarnings(bundle.warnings.map((w) => w.message));
      })
      .catch((err) => {
        if (!active) return;
        setLoadError(err instanceof Error ? err.message : "Failed to load graph from Google Drive.");
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [authStatus, entry]);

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
      if (!entry || !driveIndex) return;
      setSyncStatus("syncing");
      await runWithDriveErrorHandling(async () => {
        const merged = await saveProgressMerged(entry.progressFileId, nextProgress);
        setProgressFile(merged);

        const nextCount = getUnderstoodCount(merged);
        if (nextCount !== entry.understoodCount) {
          await saveIndexUpdate({
            ...driveIndex,
            updatedAt: new Date().toISOString(),
            graphs: {
              ...driveIndex.graphs,
              [entry.id]: {
                ...entry,
                understoodCount: nextCount,
                updatedAt: new Date().toISOString(),
              },
            },
          });
        }
        markSyncedNow();
      });
    },
    [driveIndex, entry, markSyncedNow, runWithDriveErrorHandling, saveIndexUpdate, setSyncStatus]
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
    async (nodeId: string): Promise<ExplainResponse | null> => {
      if (!graphFile || !explanationsFile || !entry) return null;
      if (!geminiApiKey) {
        openKeyModal();
        return null;
      }

      const targetNode = graphFile.graph.nodes.find((n) => n.id === nodeId);
      if (!targetNode) return null;

      const chunkIdSet = new Set(targetNode.sourceChunkIds);
      const sourceChunks = graphFile.chunks.filter((c) => chunkIdSet.has(c.id));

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
      await runWithDriveErrorHandling(async () => {
        const merged = await saveExplanationsMerged(entry.explanationsFileId, nextExplanations);
        setExplanationsFile(merged);
        markSyncedNow();
      });

      return explanation;
    },
    [
      entry,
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

  if (!entry) {
    return (
      <div
        className="flex h-screen w-screen flex-col items-center justify-center p-6 text-center"
        style={{ backgroundColor: ATLAS_PALETTE.background, color: ATLAS_PALETTE.text }}
      >
        <h1 className="font-atlas-serif text-2xl font-semibold">Graph not found</h1>
        <Link
          href="/dashboard"
          className="font-atlas-sans mt-4 rounded-md border px-4 py-2 text-sm font-semibold"
          style={{
            backgroundColor: ATLAS_PALETTE.goldBg,
            borderColor: ATLAS_PALETTE.goldBorder,
            color: ATLAS_PALETTE.gold,
          }}
        >
          Back to Dashboard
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
          <Link
            href="/dashboard"
            className="font-atlas-sans mt-5 rounded-md border px-4 py-2 text-sm font-semibold"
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
