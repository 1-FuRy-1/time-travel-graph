"use client";

import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { AlertTriangle, Loader2, RefreshCw } from "lucide-react";
import { AtlasViewer } from "@/components/atlas/AtlasViewer";
import { GeminiKeyModal, ReconnectDriveBanner } from "@/components/drive/DriveGate";
import {
  ApiKeyRejectedError,
  detectRejectedKeyProvider,
  formatKeyRejectedMessage,
  shouldClearErrorOnKeyUpdate,
  type RejectedKeyProvider,
} from "@/lib/api-key-errors";
import { saveReturnRoute } from "@/lib/drive/auth";
import { getAncestorIds } from "@/lib/graph";
import { getUnderstoodCount, getUnderstoodNodeIds, mergeChatsFiles } from "@/lib/drive-merge";
import { createProgressQueue } from "@/lib/progress-queue";
import { findChatPriorityChunkIds } from "@/lib/prompts";
import { useDrive } from "@/lib/drive/context";
import {
  ensureChatsFileForGraph,
  loadGraphBundle,
  loadIndexFile,
  makeEmptyChats,
  saveChatsMerged,
  saveExplanationsMerged,
  saveProgressMerged,
} from "@/lib/drive/sync";
import { ATLAS_PALETTE } from "@/styles/atlas-tokens";
import type {
  ChatMessage,
  ChatResponse,
  DriveChatsFile,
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
    geminiKeyVersion,
    groqKeyVersion,
    syncStatus,
    reconnectDrive,
    openKeyModal,
    markGeminiKeyRejected,
    markGroqKeyRejected,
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
  const [chatsFile, setChatsFile] = useState<DriveChatsFile | null>(null);
  const [chatsCorrupt, setChatsCorrupt] = useState(false);
  const [explainSaveFailedByConcept, setExplainSaveFailedByConcept] = useState<Record<string, boolean>>({});
  const [explainSavingByConcept, setExplainSavingByConcept] = useState<Record<string, boolean>>({});
  const [chatPendingByConcept, setChatPendingByConcept] = useState<Record<string, boolean>>({});
  const [chatErrorByConcept, setChatErrorByConcept] = useState<Record<string, string | null>>({});
  const [chatErrorProviderByConcept, setChatErrorProviderByConcept] = useState<
    Record<string, RejectedKeyProvider | null>
  >({});
  const [chatSaveFailedByConcept, setChatSaveFailedByConcept] = useState<Record<string, boolean>>({});
  const [chatSavingByConcept, setChatSavingByConcept] = useState<Record<string, boolean>>({});
  const [warnings, setWarnings] = useState<string[]>([]);

  const explanationsFileRef = useRef<DriveExplanationsFile | null>(null);
  explanationsFileRef.current = explanationsFile;
  const pendingUnsavedExplanationsRef = useRef<
    Map<string, { cacheKey: string; explanation: ExplainResponse }>
  >(new Map());
  const chatsFileRef = useRef<DriveChatsFile | null>(null);
  const chatsCorruptRef = useRef(false);
  const loadedGraphIdRef = useRef<string | null>(null);
  const chatSaveChainsRef = useRef<Map<string, Promise<void>>>(new Map());
  const pendingChatSnapshotsRef = useRef<Map<string, DriveChatsFile>>(new Map());
  const lastChatTsRef = useRef(0);
  const lastSeenGeminiKeyVersionRef = useRef(geminiKeyVersion);
  const lastSeenGroqKeyVersionRef = useRef(groqKeyVersion);
  const chatErrorProviderRef = useRef<Record<string, RejectedKeyProvider | null>>({});
  chatErrorProviderRef.current = chatErrorProviderByConcept;

  // Clear old chat errors immediately when the matching key is updated without requiring reload
  useEffect(() => {
    const geminiUpdated = geminiKeyVersion !== lastSeenGeminiKeyVersionRef.current;
    const groqUpdated = groqKeyVersion !== lastSeenGroqKeyVersionRef.current;
    if (!geminiUpdated && !groqUpdated) return;
    lastSeenGeminiKeyVersionRef.current = geminiKeyVersion;
    lastSeenGroqKeyVersionRef.current = groqKeyVersion;

    const updatedProviders: Array<"gemini" | "groq"> = [];
    if (geminiUpdated) updatedProviders.push("gemini");
    if (groqUpdated) updatedProviders.push("groq");

    setChatErrorByConcept((prev) => {
      let changed = false;
      const next = { ...prev };
      for (const [conceptId, errMsg] of Object.entries(prev)) {
        if (!errMsg) continue;
        const errProvider = chatErrorProviderRef.current[conceptId] ?? null;
        if (updatedProviders.some((u) => shouldClearErrorOnKeyUpdate(errProvider, errMsg, u))) {
          next[conceptId] = null;
          changed = true;
        }
      }
      return changed ? next : prev;
    });
    setChatErrorProviderByConcept((prev) => {
      let changed = false;
      const next = { ...prev };
      for (const [conceptId, errProvider] of Object.entries(prev)) {
        if (!errProvider) continue;
        if (
          errProvider === "both" ||
          updatedProviders.includes(errProvider)
        ) {
          next[conceptId] = null;
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [geminiKeyVersion, groqKeyVersion]);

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
        loadedGraphIdRef.current = bundle.graphFile.id;
        explanationsFileRef.current = bundle.explanationsFile;
        pendingUnsavedExplanationsRef.current.clear();
        chatsFileRef.current = bundle.chatsFile;
        chatsCorruptRef.current = bundle.chatsCorrupt;
        setGraphFile(bundle.graphFile);
        setExplanationsFile(bundle.explanationsFile);
        setProgressFile(bundle.progressFile);
        setChatsFile(bundle.chatsFile);
        setChatsCorrupt(bundle.chatsCorrupt);
        setExplainSaveFailedByConcept({});
        setExplainSavingByConcept({});
        setChatPendingByConcept({});
        setChatErrorByConcept({});
        setChatErrorProviderByConcept({});
        setChatSaveFailedByConcept({});
        setChatSavingByConcept({});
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
        const errBody = (await res.json().catch(() => ({}))) as {
          error?: string;
          code?: string;
          provider?: string;
        };
        const rejected = detectRejectedKeyProvider({
          status: res.status,
          code: errBody.code,
          error: errBody.error,
          provider: errBody.provider,
        });
        if (rejected) {
          const msg = errBody.error?.trim() && rejected !== "both"
            ? errBody.error
            : formatKeyRejectedMessage(rejected);
          if (rejected === "gemini") markGeminiKeyRejected(msg);
          else if (rejected === "groq") markGroqKeyRejected(msg);
          else {
            markGeminiKeyRejected(formatKeyRejectedMessage("gemini"));
            markGroqKeyRejected(formatKeyRejectedMessage("groq"));
          }
          throw new ApiKeyRejectedError(rejected, res.status, errBody.code ?? "", msg);
        }
        throw new Error(errBody.error || `Explain request failed (${res.status})`);
      }

      const explanation = (await res.json()) as ExplainResponse;
      const now = new Date().toISOString();
      const stampedExplanation: ExplainResponse = {
        ...explanation,
        savedAt: now,
      };
      const baseExplanations = explanationsFileRef.current ?? explanationsFile;
      const nextExplanations: DriveExplanationsFile = {
        ...baseExplanations,
        updatedAt: now,
        entries: {
          ...baseExplanations.entries,
          [cacheKey]: stampedExplanation,
        },
      };

      // Persist to explanations_<id>.json FIRST; only replace the displayed saved explanation
      // once Google Drive confirms the save succeeded.
      setExplainSavingByConcept((prev) => ({ ...prev, [nodeId]: true }));
      setSyncStatus("syncing");
      try {
        await runWithDriveErrorHandling(async () => {
          const merged = await saveExplanationsMerged(
            currentEntry.explanationsFileId,
            nextExplanations
          );
          explanationsFileRef.current = merged;
          setExplanationsFile(merged);
          pendingUnsavedExplanationsRef.current.delete(nodeId);
          setExplainSaveFailedByConcept((prev) => ({ ...prev, [nodeId]: false }));
          markSyncedNow();
        });
      } catch {
        // Keep the previous saved explanation intact and offer Retry save without re-calling AI
        pendingUnsavedExplanationsRef.current.set(nodeId, {
          cacheKey,
          explanation: stampedExplanation,
        });
        setExplainSaveFailedByConcept((prev) => ({ ...prev, [nodeId]: true }));
      } finally {
        setExplainSavingByConcept((prev) => ({ ...prev, [nodeId]: false }));
      }

      return stampedExplanation;
    },
    [
      explanationsFile,
      geminiApiKey,
      groqApiKey,
      graphFile,
      markGeminiKeyRejected,
      markGroqKeyRejected,
      markSyncedNow,
      openKeyModal,
      runWithDriveErrorHandling,
      setSyncStatus,
      understoodIds,
    ]
  );

  const handleRetryExplainSave = useCallback(
    async (nodeId: string) => {
      const currentEntry = entryRef.current;
      const pending = pendingUnsavedExplanationsRef.current.get(nodeId);
      const baseExplanations = explanationsFileRef.current;
      if (!currentEntry || !pending || !baseExplanations) return;

      const now = new Date().toISOString();
      const nextExplanations: DriveExplanationsFile = {
        ...baseExplanations,
        updatedAt: now,
        entries: {
          ...baseExplanations.entries,
          [pending.cacheKey]: {
            ...pending.explanation,
            savedAt: pending.explanation.savedAt ?? now,
          },
        },
      };

      setExplainSavingByConcept((prev) => ({ ...prev, [nodeId]: true }));
      setSyncStatus("syncing");
      try {
        await runWithDriveErrorHandling(async () => {
          const merged = await saveExplanationsMerged(
            currentEntry.explanationsFileId,
            nextExplanations
          );
          explanationsFileRef.current = merged;
          setExplanationsFile(merged);
          pendingUnsavedExplanationsRef.current.delete(nodeId);
          setExplainSaveFailedByConcept((prev) => ({ ...prev, [nodeId]: false }));
          markSyncedNow();
        });
      } catch {
        setExplainSaveFailedByConcept((prev) => ({ ...prev, [nodeId]: true }));
      } finally {
        setExplainSavingByConcept((prev) => ({ ...prev, [nodeId]: false }));
      }
    },
    [markSyncedNow, runWithDriveErrorHandling, setSyncStatus]
  );

  const nextMonotonicIso = () => {
    const nowMs = Math.max(Date.now(), lastChatTsRef.current + 1);
    lastChatTsRef.current = nowMs;
    return new Date(nowMs).toISOString();
  };

  const makeChatMsgId = (prefix: string) =>
    `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

  /**
   * Serialized per-graph chat save queue.
   * - Never overwrites a corrupt Drive chat file.
   * - Always merges against the latest remote Drive state via `saveChatsMerged`.
   * - If a save fails, earlier history stays untouched on Drive and the new messages stay on screen.
   */
  const enqueueChatSave = useCallback(
    (params: {
      originGraphId: string;
      originEntry: DriveIndexGraphEntry;
      originFolderId: string;
      conceptId: string;
      snapshot: DriveChatsFile;
      corrupt: boolean;
    }) => {
      const { originGraphId, originEntry, originFolderId, conceptId, snapshot, corrupt } = params;
      if (corrupt) {
        if (loadedGraphIdRef.current === originGraphId) {
          setChatSaveFailedByConcept((prev) => ({ ...prev, [conceptId]: true }));
        }
        return;
      }

      const prevPending = pendingChatSnapshotsRef.current.get(originGraphId);
      const mergedPending = mergeChatsFiles(prevPending ?? null, snapshot);
      pendingChatSnapshotsRef.current.set(originGraphId, mergedPending);

      if (loadedGraphIdRef.current === originGraphId) {
        setChatSavingByConcept((prev) => ({ ...prev, [conceptId]: true }));
      }

      const prevChain = chatSaveChainsRef.current.get(originGraphId) ?? Promise.resolve();
      const nextChain = prevChain
        .catch(() => undefined)
        .then(async () => {
          const latestSnapshot = pendingChatSnapshotsRef.current.get(originGraphId) ?? mergedPending;
          setSyncStatus("syncing");
          try {
            await runWithDriveErrorHandling(async () => {
              const latestIndex = driveIndexRef.current;
              const liveEntry =
                (latestIndex ? findMatchingEntry(latestIndex.graphs, originEntry.id) : undefined) ??
                originEntry;

              if (liveEntry.chatsFileId) {
                const merged = await saveChatsMerged(liveEntry.chatsFileId, latestSnapshot);
                if (loadedGraphIdRef.current === originGraphId) {
                  const reconciled = mergeChatsFiles(merged, chatsFileRef.current ?? latestSnapshot);
                  chatsFileRef.current = reconciled;
                  setChatsFile(reconciled);
                  setChatSaveFailedByConcept({});
                }
              } else if (latestIndex && indexFileId) {
                const ensured = await ensureChatsFileForGraph({
                  folderId: originFolderId,
                  indexFileId,
                  currentIndex: latestIndex,
                  entry: liveEntry,
                  initialChats: latestSnapshot,
                });
                updateLocalIndex(ensured.index);
                driveIndexRef.current = ensured.index;
                if (entryRef.current?.id === ensured.entry.id) {
                  entryRef.current = ensured.entry;
                }
                if (loadedGraphIdRef.current === originGraphId) {
                  const reconciled = mergeChatsFiles(ensured.chats, chatsFileRef.current ?? latestSnapshot);
                  chatsFileRef.current = reconciled;
                  setChatsFile(reconciled);
                  setChatSaveFailedByConcept({});
                }
              } else {
                throw new Error("Drive index unavailable for saving chat.");
              }
              markSyncedNow();
            });
          } catch {
            if (loadedGraphIdRef.current === originGraphId) {
              setChatSaveFailedByConcept((prev) => ({ ...prev, [conceptId]: true }));
            }
          } finally {
            if (loadedGraphIdRef.current === originGraphId) {
              setChatSavingByConcept((prev) => ({ ...prev, [conceptId]: false }));
            }
          }
        });

      chatSaveChainsRef.current.set(originGraphId, nextChain);
    },
    [indexFileId, markSyncedNow, runWithDriveErrorHandling, setSyncStatus, updateLocalIndex]
  );

  const handleSendChatMessage = useCallback(
    async (conceptId: string, question: string): Promise<boolean> => {
      const originGraph = graphFile;
      const originEntry = entryRef.current;
      const originFolderId = folderId;
      if (!originGraph || !originEntry || !originFolderId) return false;

      if (!groqApiKey && !geminiApiKey) {
        openKeyModal();
        return false;
      }

      const targetNode = originGraph.graph.nodes.find((n) => n.id === conceptId);
      if (!targetNode) return false;

      const originGraphId = originGraph.id;
      const originCorrupt = chatsCorruptRef.current;
      const existingList = chatsFileRef.current?.concepts[conceptId] ?? [];
      const recentMessages = existingList.slice(-8).map((m) => ({
        role: m.role,
        content: m.content,
      }));

      // Send chunks linked to the current concept or any concept named in the question (+ adjacent pages)
      const priorityChunkIds = findChatPriorityChunkIds(originGraph.graph.nodes, targetNode, question);
      const prioritySet = new Set(priorityChunkIds);
      const linkedChunks = originGraph.chunks.filter((c) => prioritySet.has(c.id));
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
          ? originGraph.chunks.filter(
              (c) => prioritySet.has(c.id) || (c.pageNumber !== undefined && pageNums.has(c.pageNumber))
            )
          : linkedChunks;

      setChatPendingByConcept((prev) => ({ ...prev, [conceptId]: true }));
      setChatErrorByConcept((prev) => ({ ...prev, [conceptId]: null }));
      setChatErrorProviderByConcept((prev) => ({ ...prev, [conceptId]: null }));

      const userMsg: ChatMessage = {
        id: makeChatMsgId("u"),
        role: "user",
        content: question,
        createdAt: nextMonotonicIso(),
      };

      try {
        const headers: Record<string, string> = { "Content-Type": "application/json" };
        if (groqApiKey) headers["x-user-groq-key"] = groqApiKey;
        if (geminiApiKey) headers["x-user-api-key"] = geminiApiKey;

        const res = await fetch("/api/chat", {
          method: "POST",
          headers,
          body: JSON.stringify({
            targetNode,
            topology: {
              nodes: originGraph.graph.nodes.map((n) => ({
                id: n.id,
                label: n.label,
                shortSummary: n.shortSummary,
                difficulty: n.difficulty,
                origin: n.origin,
                wikiQuery: n.wikiQuery,
                depth: n.depth,
                sourceChunkIds: n.sourceChunkIds,
              })),
              edges: originGraph.graph.edges.map((e) => ({
                id: e.id,
                source: e.source,
                target: e.target,
                weight: e.weight,
                reason: e.reason,
              })),
            },
            knownNodeIds: understoodIds,
            sourceChunks,
            recentMessages,
            question,
          }),
        });

        if (!res.ok) {
          const errBody = (await res.json().catch(() => ({}))) as {
            error?: string;
            code?: string;
            provider?: string;
          };
          const rejected = detectRejectedKeyProvider({
            status: res.status,
            code: errBody.code,
            error: errBody.error,
            provider: errBody.provider,
          });
          if (rejected) {
            const msg = errBody.error?.trim() && rejected !== "both"
              ? errBody.error
              : formatKeyRejectedMessage(rejected);
            if (rejected === "gemini") markGeminiKeyRejected(msg);
            else if (rejected === "groq") markGroqKeyRejected(msg);
            else {
              markGeminiKeyRejected(formatKeyRejectedMessage("gemini"));
              markGroqKeyRejected(formatKeyRejectedMessage("groq"));
            }
            throw new ApiKeyRejectedError(rejected, res.status, errBody.code ?? "", msg);
          }
          throw new Error(errBody.error || `Chat request failed (${res.status})`);
        }

        const data = (await res.json()) as ChatResponse;
        const assistantMsg: ChatMessage = {
          id: makeChatMsgId("a"),
          role: "assistant",
          content: data.reply,
          createdAt: nextMonotonicIso(),
          provider: data.provider,
          model: data.model,
          promptVersion: data.promptVersion,
          refused: data.refused,
        };

        // Always bind the reply strictly to (originGraphId, conceptId), never whatever the user switched to
        const baseChats =
          loadedGraphIdRef.current === originGraphId
            ? (chatsFileRef.current ?? makeEmptyChats(originGraphId))
            : (pendingChatSnapshotsRef.current.get(originGraphId) ?? makeEmptyChats(originGraphId));
        const nextSnapshot = mergeChatsFiles(baseChats, {
          schemaVersion: 1,
          graphId: originGraphId,
          updatedAt: assistantMsg.createdAt,
          concepts: {
            [conceptId]: [userMsg, assistantMsg],
          },
        });

        if (loadedGraphIdRef.current === originGraphId) {
          chatsFileRef.current = nextSnapshot;
          setChatsFile(nextSnapshot);
        }

        enqueueChatSave({
          originGraphId,
          originEntry,
          originFolderId,
          conceptId,
          snapshot: nextSnapshot,
          corrupt: originCorrupt,
        });
        return true;
      } catch (err) {
        if (loadedGraphIdRef.current === originGraphId) {
          if (err instanceof ApiKeyRejectedError) {
            setChatErrorProviderByConcept((prev) => ({ ...prev, [conceptId]: err.provider }));
          } else {
            setChatErrorProviderByConcept((prev) => ({ ...prev, [conceptId]: null }));
          }
          setChatErrorByConcept((prev) => ({
            ...prev,
            [conceptId]: err instanceof Error ? err.message : "Could not reply right now. Please retry.",
          }));
        }
        return false;
      } finally {
        if (loadedGraphIdRef.current === originGraphId) {
          setChatPendingByConcept((prev) => ({ ...prev, [conceptId]: false }));
        }
      }
    },
    [
      enqueueChatSave,
      folderId,
      geminiApiKey,
      graphFile,
      groqApiKey,
      markGeminiKeyRejected,
      markGroqKeyRejected,
      openKeyModal,
      understoodIds,
    ]
  );

  const handleRetryChatSave = useCallback(
    (conceptId: string) => {
      const originGraph = graphFile;
      const originEntry = entryRef.current;
      const originFolderId = folderId;
      const snapshot = chatsFileRef.current;
      if (!originGraph || !originEntry || !originFolderId || !snapshot) return;
      enqueueChatSave({
        originGraphId: originGraph.id,
        originEntry,
        originFolderId,
        conceptId,
        snapshot,
        corrupt: chatsCorruptRef.current,
      });
    },
    [enqueueChatSave, folderId, graphFile]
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
        geminiKeyVersion={geminiKeyVersion}
        groqKeyVersion={groqKeyVersion}
        onOpenKeyModal={openKeyModal}
        onRequestExplain={handleRequestExplain}
        explainSaveFailedByConcept={explainSaveFailedByConcept}
        explainSavingByConcept={explainSavingByConcept}
        onRetryExplainSave={(nodeId) => void handleRetryExplainSave(nodeId)}
        chatMessagesByConcept={chatsFile?.concepts ?? {}}
        chatPendingByConcept={chatPendingByConcept}
        chatErrorByConcept={chatErrorByConcept}
        chatErrorProviderByConcept={chatErrorProviderByConcept}
        chatSaveFailedByConcept={chatSaveFailedByConcept}
        chatSavingByConcept={chatSavingByConcept}
        chatsCorrupt={chatsCorrupt}
        onSendChatMessage={handleSendChatMessage}
        onRetryChatSave={handleRetryChatSave}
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
