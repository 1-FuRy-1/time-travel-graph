"use client";

import { useMemo, useState } from "react";
import { StarAtlasCanvas } from "@/components/atlas/StarAtlasCanvas";
import { ReadingPanel } from "@/components/panel/ReadingPanel";
import { TopBar } from "@/components/panel/TopBar";
import sample40Data from "@/fixtures/sample-40.json";
import { computeTowerLayout } from "@/lib/tower-layout";
import { ATLAS_PALETTE } from "@/styles/atlas-tokens";
import type { DocumentChunk, ExplainResponse, StoredDocument } from "@/types/graph";

const SAMPLE_DOC = sample40Data as unknown as StoredDocument;

const INITIAL_UNDERSTOOD_IDS = [
  "dot-product",
  "matrix-multiplication",
  "probability-distribution",
  "vector-space",
  "softmax",
  "linear-projection",
  "cosine-similarity",
  "subword-tokenization",
  "byte-pair-encoding",
  "token-embeddings",
];

function getDefaultSelectedNodeId(doc: StoredDocument): string | null {
  if (doc.graph.nodes.some((n) => n.id === "scaled-dot-product-attention")) {
    return "scaled-dot-product-attention";
  }
  const firstCached = Object.values(doc.explanationCache)[0];
  if (firstCached && doc.graph.nodes.some((n) => n.id === firstCached.targetNodeId)) {
    return firstCached.targetNodeId;
  }
  return doc.graph.nodes[0]?.id ?? null;
}

/**
 * Collects all prerequisite nodes and edges leading into `selectedNodeId`
 * (traversing `source -> target` edges backwards).
 */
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

export default function HomePage() {
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(() =>
    getDefaultSelectedNodeId(SAMPLE_DOC)
  );
  const [understoodIds, setUnderstoodIds] = useState<string[]>(INITIAL_UNDERSTOOD_IDS);

  const layout = useMemo(() => computeTowerLayout(SAMPLE_DOC), []);

  const chunksById = useMemo(() => {
    const map = new Map<string, DocumentChunk>();
    for (const chunk of SAMPLE_DOC.chunks) {
      map.set(chunk.id, chunk);
    }
    return map;
  }, []);

  const selectedNode = useMemo(
    () => SAMPLE_DOC.graph.nodes.find((n) => n.id === selectedNodeId) ?? null,
    [selectedNodeId]
  );

  const activeExplanation: ExplainResponse | null = useMemo(() => {
    if (!selectedNodeId) return null;
    for (const resp of Object.values(SAMPLE_DOC.explanationCache)) {
      if (resp.targetNodeId === selectedNodeId) return resp;
    }
    return null;
  }, [selectedNodeId]);

  const activePath = useMemo(
    () => getActivePrerequisitePath(SAMPLE_DOC, selectedNodeId),
    [selectedNodeId]
  );

  const handleToggleUnderstood = (nodeId: string) => {
    setUnderstoodIds((prev) =>
      prev.includes(nodeId) ? prev.filter((id) => id !== nodeId) : [...prev, nodeId]
    );
  };

  return (
    <div
      className="flex h-screen w-screen flex-col overflow-hidden"
      style={{ backgroundColor: ATLAS_PALETTE.background }}
    >
      <TopBar
        docTitle={SAMPLE_DOC.title}
        understoodCount={understoodIds.length}
        totalCount={SAMPLE_DOC.graph.nodes.length}
      />
      <main className="flex min-h-0 flex-1 overflow-hidden">
        <section className="h-full w-2/3 min-w-0">
          <StarAtlasCanvas
            doc={SAMPLE_DOC}
            layout={layout}
            understoodNodeIds={understoodIds}
            selectedNodeId={selectedNodeId}
            activePathNodeIds={activePath.nodeIds}
            activeEdgeIds={activePath.edgeIds}
            onSelectNode={setSelectedNodeId}
          />
        </section>
        <section className="h-full w-1/3 min-w-[340px] max-w-[520px]">
          <ReadingPanel
            node={selectedNode}
            explanation={activeExplanation}
            chunksById={chunksById}
            isUnderstood={selectedNode ? understoodIds.includes(selectedNode.id) : false}
            onToggleUnderstood={handleToggleUnderstood}
            onSelectNode={setSelectedNodeId}
          />
        </section>
      </main>
    </div>
  );
}
