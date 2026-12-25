"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { ReconnectDriveBanner } from "@/components/drive/DriveGate";
import { AtlasListView } from "@/components/atlas/AtlasListView";
import { StaircaseCanvas } from "@/components/atlas/StaircaseCanvas";
import { ReadingPanel } from "@/components/panel/ReadingPanel";
import { TopBar } from "@/components/panel/TopBar";
import {
  ApiKeyRejectedError,
  shouldClearErrorOnKeyUpdate,
  type RejectedKeyProvider,
} from "@/lib/api-key-errors";
import { findSavedExplanationForNode } from "@/lib/explanation-lookup";
import { EXPLANATION_PROMPT_VERSION } from "@/lib/prompts";
import { computeStaircaseLayout } from "@/lib/staircase-layout";
import { ATLAS_PALETTE } from "@/styles/atlas-tokens";
import type { ChatMessage } from "@/types/drive";
import type { ConceptEdge, DocumentChunk, ExplainResponse, StoredDocument } from "@/types/graph";

interface AtlasViewerProps {
  doc: StoredDocument;
  understoodIds: string[];
  onToggleUnderstood: (nodeId: string) => void;
  defaultSelectedNodeId?: string | null;
  backHref?: string;
  backLabel?: string;
  syncStatus?: "idle" | "syncing" | "synced" | "error";
  isTokenExpired?: boolean;
  onReconnectDrive?: () => void;
  hasGeminiKey?: boolean;
  hasGroqKey?: boolean;
  geminiKeyVersion?: number;
  groqKeyVersion?: number;
  onOpenKeyModal?: () => void;
  onRequestExplain?: (nodeId: string, options?: { bypassCache?: boolean }) => Promise<ExplainResponse | null>;
  explainSaveFailedByConcept?: Record<string, boolean>;
  explainSavingByConcept?: Record<string, boolean>;
  onRetryExplainSave?: (nodeId: string) => void;
  chatMessagesByConcept?: Record<string, ChatMessage[]>;
  chatPendingByConcept?: Record<string, boolean>;
  chatErrorByConcept?: Record<string, string | null>;
  chatErrorProviderByConcept?: Record<string, RejectedKeyProvider | null>;
  chatSaveFailedByConcept?: Record<string, boolean>;
  chatSavingByConcept?: Record<string, boolean>;
  chatsCorrupt?: boolean;
  onSendChatMessage?: (conceptId: string, question: string) => Promise<boolean>;
  onRetryChatSave?: (conceptId: string) => void;
}

function getActivePrerequisitePath(
  doc: StoredDocument,
  selectedNodeId: string | null,
  understoodSet: Set<string>
): { nodeIds: Set<string>; missingNodeIds: Set<string>; edges: ConceptEdge[] } {
  const nodeIds = new Set<string>();
  const missingNodeIds = new Set<string>();
  const edges: ConceptEdge[] = [];
  if (!selectedNodeId) return { nodeIds, missingNodeIds, edges };

  const incomingByTarget = new Map<string, ConceptEdge[]>();
  for (const edge of doc.graph.edges) {
    const list = incomingByTarget.get(edge.target) ?? [];
    list.push(edge);
    incomingByTarget.set(edge.target, list);
  }

  const queue: string[] = [selectedNodeId];
  nodeIds.add(selectedNodeId);

  while (queue.length > 0) {
    const current = queue.shift()!;
    for (const edge of incomingByTarget.get(current) ?? []) {
      edges.push(edge);
      if (!understoodSet.has(edge.source)) {
        missingNodeIds.add(edge.source);
      }
      if (!nodeIds.has(edge.source)) {
        nodeIds.add(edge.source);
        queue.push(edge.source);
      }
    }
  }

  return { nodeIds, missingNodeIds, edges };
}

export function AtlasViewer({
  doc,
  understoodIds,
  onToggleUnderstood,
  defaultSelectedNodeId,
  backHref,
  backLabel,
  syncStatus = "idle",
  isTokenExpired = false,
  onReconnectDrive,
  hasGeminiKey = false,
  hasGroqKey = false,
  geminiKeyVersion = 0,
  groqKeyVersion = 0,
  onOpenKeyModal,
  onRequestExplain,
  explainSaveFailedByConcept = {},
  explainSavingByConcept = {},
  onRetryExplainSave,
  chatMessagesByConcept = {},
  chatPendingByConcept = {},
  chatErrorByConcept = {},
  chatErrorProviderByConcept = {},
  chatSaveFailedByConcept = {},
  chatSavingByConcept = {},
  chatsCorrupt = false,
  onSendChatMessage,
  onRetryChatSave,
}: AtlasViewerProps) {
  const [viewMode, setViewMode] = useState<"staircase" | "list">("staircase");
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(() => {
    if (defaultSelectedNodeId && doc.graph.nodes.some((n) => n.id === defaultSelectedNodeId)) {
      return defaultSelectedNodeId;
    }
    if (doc.graph.nodes.some((n) => n.id === "scaled-dot-product-attention")) {
      return "scaled-dot-product-attention";
    }
    const firstCached = Object.values(doc.explanationCache)[0];
    if (firstCached && doc.graph.nodes.some((n) => n.id === firstCached.targetNodeId)) {
      return firstCached.targetNodeId;
    }
    return doc.graph.nodes[0]?.id ?? null;
  });

  const [focusNonce, setFocusNonce] = useState(0);
  const [explaining, setExplaining] = useState(false);
  const [explainStatus, setExplainStatus] = useState<string | null>(null);
  const [explainError, setExplainError] = useState<string | null>(null);
  const [explainErrorProvider, setExplainErrorProvider] = useState<RejectedKeyProvider | null>(null);
  const slowTimerRef = useRef<number | null>(null);
  const lastSeenGeminiKeyVersionRef = useRef(geminiKeyVersion);
  const lastSeenGroqKeyVersionRef = useRef(groqKeyVersion);

  // Clear stale explanation errors immediately when the relevant API key is updated without reload
  useEffect(() => {
    const geminiUpdated = geminiKeyVersion !== lastSeenGeminiKeyVersionRef.current;
    const groqUpdated = groqKeyVersion !== lastSeenGroqKeyVersionRef.current;
    if (!geminiUpdated && !groqUpdated) return;
    lastSeenGeminiKeyVersionRef.current = geminiKeyVersion;
    lastSeenGroqKeyVersionRef.current = groqKeyVersion;

    const updatedProviders: Array<"gemini" | "groq"> = [];
    if (geminiUpdated) updatedProviders.push("gemini");
    if (groqUpdated) updatedProviders.push("groq");

    if (
      explainError &&
      updatedProviders.some((u) => shouldClearErrorOnKeyUpdate(explainErrorProvider, explainError, u))
    ) {
      setExplainError(null);
      setExplainErrorProvider(null);
    }
  }, [explainError, explainErrorProvider, geminiKeyVersion, groqKeyVersion]);

  useEffect(() => {
    return () => {
      if (slowTimerRef.current !== null) {
        window.clearTimeout(slowTimerRef.current);
      }
    };
  }, []);

  // Depend strictly on graph identity & structure (never `doc` or `explanationCache`),
  // so generating/saving an explanation never rebuilds layout or restarts the intro animation.
  const layout = useMemo(
    () => computeStaircaseLayout(doc),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [doc.id, doc.graph, doc.chunks]
  );
  const understoodSet = useMemo(() => new Set(understoodIds), [understoodIds]);

  const chunksById = useMemo(() => {
    const map = new Map<string, DocumentChunk>();
    for (const chunk of doc.chunks) {
      map.set(chunk.id, chunk);
    }
    return map;
  }, [doc.chunks]);

  const selectedNode = useMemo(
    () => doc.graph.nodes.find((n) => n.id === selectedNodeId) ?? null,
    [doc.graph.nodes, selectedNodeId]
  );

  const canExplain = Boolean(hasGroqKey || hasGeminiKey);

  const resolvedExplanation = useMemo(
    () =>
      findSavedExplanationForNode({
        explanationCache: doc.explanationCache,
        graph: doc.graph,
        selectedNodeId,
        understoodSet,
        currentPromptVersion: EXPLANATION_PROMPT_VERSION,
      }),
    [doc.explanationCache, doc.graph, selectedNodeId, understoodSet]
  );

  const activeExplanation: ExplainResponse | null = resolvedExplanation?.explanation ?? null;

  const activePath = useMemo(
    () => getActivePrerequisitePath(doc, selectedNodeId, understoodSet),
    [doc, selectedNodeId, understoodSet]
  );

  const handleSelectNode = (nodeId: string) => {
    setSelectedNodeId(nodeId);
    setExplainError(null);
    setExplainErrorProvider(null);
    setExplainStatus(null);
  };

  const handleSelectFromSearchOrList = (nodeId: string) => {
    handleSelectNode(nodeId);
    setFocusNonce((n) => n + 1);
  };

  const handleExplainClick = async (bypassCache = false) => {
    if (!selectedNodeId || !onRequestExplain) return;
    if (!canExplain) {
      onOpenKeyModal?.();
      return;
    }
    setExplaining(true);
    setExplainError(null);
    setExplainErrorProvider(null);
    setExplainStatus(bypassCache ? "Regenerating explanation..." : "Generating explanation...");

    if (slowTimerRef.current !== null) {
      window.clearTimeout(slowTimerRef.current);
    }
    slowTimerRef.current = window.setTimeout(() => {
      setExplainStatus("Primary model busy, retrying...");
    }, 3500);

    try {
      await onRequestExplain(selectedNodeId, { bypassCache });
      setExplainStatus(null);
    } catch (err) {
      if (err instanceof ApiKeyRejectedError) {
        setExplainErrorProvider(err.provider);
      } else {
        setExplainErrorProvider(null);
      }
      setExplainError(
        err instanceof Error
          ? err.message
          : "Could not generate an explanation right now. Please retry."
      );
      setExplainStatus(null);
    } finally {
      if (slowTimerRef.current !== null) {
        window.clearTimeout(slowTimerRef.current);
        slowTimerRef.current = null;
      }
      setExplaining(false);
    }
  };

  return (
    <div
      className="font-sage flex h-screen h-[100dvh] w-screen flex-col overflow-hidden"
      style={{ background: ATLAS_PALETTE.backdropGradient }}
    >
      <TopBar
        docTitle={doc.title}
        understoodCount={understoodIds.length}
        totalCount={doc.graph.nodes.length}
        nodes={doc.graph.nodes}
        viewMode={viewMode}
        onChangeViewMode={setViewMode}
        onSelectSearchResult={handleSelectFromSearchOrList}
        backHref={backHref}
        backLabel={backLabel}
        syncStatus={syncStatus}
        isTokenExpired={isTokenExpired}
        onReconnectDrive={onReconnectDrive}
      />

      <ReconnectDriveBanner theme="sage" />

      <main className="flex min-h-0 flex-1 flex-col overflow-hidden md:flex-row">
        <section className="min-h-0 w-full min-w-0 flex-1 basis-1/2 md:h-full md:w-1/2 md:flex-none md:basis-auto">
          {viewMode === "staircase" ? (
            <StaircaseCanvas
              doc={doc}
              layout={layout}
              understoodSet={understoodSet}
              selectedNodeId={selectedNodeId}
              missingNodeIds={activePath.missingNodeIds}
              activePathNodeIds={activePath.nodeIds}
              activePathEdges={activePath.edges}
              focusNonce={focusNonce}
              onSelectNode={handleSelectNode}
            />
          ) : (
            <AtlasListView
              nodes={doc.graph.nodes}
              understoodSet={understoodSet}
              selectedNodeId={selectedNodeId}
              missingNodeIds={activePath.missingNodeIds}
              onSelectNode={handleSelectFromSearchOrList}
              onToggleUnderstood={onToggleUnderstood}
            />
          )}
        </section>

        <section className="flex min-h-0 w-full min-w-0 flex-1 basis-1/2 flex-col md:h-full md:w-1/2 md:flex-none md:basis-auto">
          <ReadingPanel
            node={selectedNode}
            explanation={activeExplanation}
            explanationNotice={resolvedExplanation?.notice ?? null}
            explainSaveFailed={selectedNodeId ? Boolean(explainSaveFailedByConcept[selectedNodeId]) : false}
            explainSaving={selectedNodeId ? Boolean(explainSavingByConcept[selectedNodeId]) : false}
            onRetryExplainSave={
              onRetryExplainSave && selectedNodeId
                ? () => onRetryExplainSave(selectedNodeId)
                : undefined
            }
            chunksById={chunksById}
            isUnderstood={selectedNode ? understoodSet.has(selectedNode.id) : false}
            onToggleUnderstood={onToggleUnderstood}
            onSelectNode={handleSelectFromSearchOrList}
            hasGeminiKey={hasGeminiKey}
            hasGroqKey={hasGroqKey}
            explaining={explaining}
            explainStatus={explainStatus}
            explainError={explainError}
            explainErrorProvider={explainErrorProvider}
            onGenerateExplain={
              onRequestExplain
                ? () => void handleExplainClick(Boolean(activeExplanation))
                : undefined
            }
            onOpenKeyModal={onOpenKeyModal}
            chatMessages={selectedNodeId ? (chatMessagesByConcept[selectedNodeId] ?? []) : []}
            chatPending={selectedNodeId ? Boolean(chatPendingByConcept[selectedNodeId]) : false}
            chatError={selectedNodeId ? (chatErrorByConcept[selectedNodeId] ?? null) : null}
            chatErrorProvider={selectedNodeId ? (chatErrorProviderByConcept[selectedNodeId] ?? null) : null}
            chatSaveFailed={selectedNodeId ? Boolean(chatSaveFailedByConcept[selectedNodeId]) : false}
            chatSaving={selectedNodeId ? Boolean(chatSavingByConcept[selectedNodeId]) : false}
            chatsCorrupt={chatsCorrupt}
            onSendChatMessage={onSendChatMessage}
            onRetryChatSave={onRetryChatSave}
          />
        </section>
      </main>
    </div>
  );
}
