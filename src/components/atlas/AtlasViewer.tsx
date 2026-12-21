"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { KeyRound, Loader2, Sparkles } from "lucide-react";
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
  onRequestExplain?: (nodeId: string) => Promise<ExplainResponse | null>;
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
  const [explainError, setExplainError] = useState<string | null>(null);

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
    // Prefer exact match with current understood ancestors if available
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
  };

  const handleExplainClick = async () => {
    if (!selectedNodeId || !onRequestExplain) return;
    if (!hasGeminiKey) {
      onOpenKeyModal?.();
      return;
    }
    setExplaining(true);
    setExplainError(null);
    try {
      await onRequestExplain(selectedNodeId);
    } catch (err) {
      setExplainError(err instanceof Error ? err.message : "Failed to generate explanation.");
    } finally {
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
          {/* Keep ReadingPanel.tsx 100% visually unchanged; live explain / demo prompt sits cleanly above it */}
          {selectedNode && !activeExplanation && (
            <div
              className="font-atlas-sans shrink-0 border-b border-l px-4 py-2.5 text-xs"
              style={{
                backgroundColor: ATLAS_PALETTE.panelSurface,
                borderColor: ATLAS_PALETTE.panelBorder,
                color: ATLAS_PALETTE.text,
              }}
            >
              {mode === "demo" ? (
                <div className="flex items-center justify-between gap-2">
                  <span style={{ color: ATLAS_PALETTE.textMuted }}>
                    Uncached demo node — sign in &amp; add a free Gemini key for live explanations.
                  </span>
                  <Link
                    href="/"
                    className="shrink-0 rounded border px-2.5 py-1 font-semibold"
                    style={{
                      backgroundColor: ATLAS_PALETTE.goldBg,
                      borderColor: ATLAS_PALETTE.goldBorder,
                      color: ATLAS_PALETTE.gold,
                    }}
                  >
                    Sign In
                  </Link>
                </div>
              ) : (
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <span style={{ color: ATLAS_PALETTE.textMuted }}>
                      {hasGeminiKey
                        ? "Generate a tailored explanation from your known concepts."
                        : "Add your free Gemini key to generate live explanations."}
                    </span>
                    <button
                      type="button"
                      onClick={() => void handleExplainClick()}
                      disabled={explaining}
                      className="inline-flex shrink-0 items-center gap-1.5 rounded border px-2.5 py-1 font-semibold disabled:opacity-60"
                      style={{
                        backgroundColor: ATLAS_PALETTE.goldBg,
                        borderColor: ATLAS_PALETTE.gold,
                        color: ATLAS_PALETTE.gold,
                      }}
                    >
                      {explaining ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : hasGeminiKey ? (
                        <Sparkles className="h-3.5 w-3.5" />
                      ) : (
                        <KeyRound className="h-3.5 w-3.5" />
                      )}
                      {explaining ? "Explaining..." : hasGeminiKey ? "Explain" : "Add Key"}
                    </button>
                  </div>
                  {explainError && (
                    <p style={{ color: ATLAS_PALETTE.coral }}>{explainError}</p>
                  )}
                </div>
              )}
            </div>
          )}

          <div className="min-h-0 flex-1">
            <ReadingPanel
              node={selectedNode}
              explanation={activeExplanation}
              chunksById={chunksById}
              isUnderstood={selectedNode ? understoodIds.includes(selectedNode.id) : false}
              onToggleUnderstood={onToggleUnderstood}
              onSelectNode={handleSelectNode}
            />
          </div>
        </section>
      </main>
    </div>
  );
}
