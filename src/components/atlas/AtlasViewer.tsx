"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { ReconnectDriveBanner } from "@/components/drive/DriveGate";
import { StarAtlasCanvas } from "@/components/atlas/StarAtlasCanvas";
import { ReadingPanel } from "@/components/panel/ReadingPanel";
import { TopBar } from "@/components/panel/TopBar";
import { computeTowerLayout } from "@/lib/tower-layout";
import { ATLAS_PALETTE } from "@/styles/atlas-tokens";
import type { DocumentChunk, ExplainResponse, StoredDocument } from "@/types/graph";

interface AtlasViewerProps {
  doc: StoredDocument;
  understoodIds: string[];
  onToggleUnderstood: (nodeId: string) => void;
  defaultSelectedNodeId?: string | null;
  mode: "demo" | "drive";
  backHref?: string;
  backLabel?: string;
  syncStatus?: "idle" | "syncing" | "synced" | "error";
  isTokenExpired?: boolean;
  onReconnectDrive?: () => void;
  hasGeminiKey?: boolean;
  onOpenKeyModal?: () => void;
  onRequestExplain?: (nodeId: string, options?: { bypassCache?: boolean }) => Promise<ExplainResponse | null>;
}

function getActivePrerequisitePath(
  doc: StoredDocument,
  selectedNodeId: string | null
): { nodeIds: Set<string>; edgeIds: Set<string> } {
  const nodeIds = new Set<string>();
  const edgeIds = new Set<string>();
  if (!selectedNodeId) return { nodeIds, edgeIds };

  const incomingByTarget = new Map<string, typeof doc.graph.edges>();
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
      edgeIds.add(edge.id);
      if (!nodeIds.has(edge.source)) {
        nodeIds.add(edge.source);
        queue.push(edge.source);
      }
    }
  }

  return { nodeIds, edgeIds };
}

export function AtlasViewer({
  doc,
  understoodIds,
  onToggleUnderstood,
  defaultSelectedNodeId,
  mode,
  backHref,
  backLabel,
  syncStatus = "idle",
  isTokenExpired = false,
  onReconnectDrive,
  hasGeminiKey = false,
  onOpenKeyModal,
  onRequestExplain,
}: AtlasViewerProps) {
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

  const [explaining, setExplaining] = useState(false);
  const [explainStatus, setExplainStatus] = useState<string | null>(null);
  const [explainError, setExplainError] = useState<string | null>(null);
  const slowTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (slowTimerRef.current !== null) {
        window.clearTimeout(slowTimerRef.current);
      }
    };
  }, []);

  const layout = useMemo(() => computeTowerLayout(doc), [doc]);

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

  const activeExplanation: ExplainResponse | null = useMemo(() => {
    if (!selectedNodeId) return null;
    const matches = Object.values(doc.explanationCache).filter(
      (resp) => resp.targetNodeId === selectedNodeId
    );
    return matches[matches.length - 1] ?? null;
  }, [doc.explanationCache, selectedNodeId]);

  const activePath = useMemo(
    () => getActivePrerequisitePath(doc, selectedNodeId),
    [doc, selectedNodeId]
  );

  const handleSelectNode = (nodeId: string) => {
    setSelectedNodeId(nodeId);
    setExplainError(null);
    setExplainStatus(null);
  };

  const handleExplainClick = async (bypassCache = false) => {
    if (!selectedNodeId || !onRequestExplain) return;
    if (!hasGeminiKey) {
      onOpenKeyModal?.();
      return;
    }
    setExplaining(true);
    setExplainError(null);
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
      className="flex h-screen w-screen flex-col overflow-hidden"
      style={{ backgroundColor: ATLAS_PALETTE.background }}
    >
      <TopBar
        docTitle={doc.title}
        understoodCount={understoodIds.length}
        totalCount={doc.graph.nodes.length}
        backHref={backHref}
        backLabel={backLabel}
        mode={mode}
        syncStatus={syncStatus}
        isTokenExpired={isTokenExpired}
        onReconnectDrive={onReconnectDrive}
        hasGeminiKey={hasGeminiKey}
        onOpenKeyModal={onOpenKeyModal}
      />

      {mode === "drive" && <ReconnectDriveBanner />}

      <main className="flex min-h-0 flex-1 overflow-hidden">
        <section className="h-full w-2/3 min-w-0">
          <StarAtlasCanvas
            doc={doc}
            layout={layout}
            understoodNodeIds={understoodIds}
            selectedNodeId={selectedNodeId}
            activePathNodeIds={activePath.nodeIds}
            activeEdgeIds={activePath.edgeIds}
            onSelectNode={handleSelectNode}
          />
        </section>

        <section className="flex h-full w-1/3 min-w-[340px] max-w-[520px] flex-col">
          <ReadingPanel
            node={selectedNode}
            explanation={activeExplanation}
            chunksById={chunksById}
            isUnderstood={selectedNode ? understoodIds.includes(selectedNode.id) : false}
            onToggleUnderstood={onToggleUnderstood}
            onSelectNode={handleSelectNode}
            mode={mode}
            hasGeminiKey={hasGeminiKey}
            explaining={explaining}
            explainStatus={explainStatus}
            explainError={explainError}
            onGenerateExplain={
              mode === "drive" && onRequestExplain
                ? () => void handleExplainClick(Boolean(activeExplanation))
                : undefined
            }
            onOpenKeyModal={onOpenKeyModal}
          />
        </section>
      </main>
    </div>
  );
}
