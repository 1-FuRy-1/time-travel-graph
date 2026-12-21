import type { MergeGraphInput } from "@/types/drive";
import type {
  ConceptEdge,
  ConceptGraph,
  ConceptNode,
  DocumentChunk,
  MergePlan,
  StoredDocument,
} from "@/types/graph";

type Color = "unvisited" | "visiting" | "visited";

function findCycleEdges(nodeIds: string[], edges: ConceptEdge[]): ConceptEdge[] | null {
  const outgoing = new Map<string, ConceptEdge[]>();
  for (const id of nodeIds) {
    outgoing.set(id, []);
  }
  for (const edge of edges) {
    outgoing.get(edge.source)?.push(edge);
  }

  const color = new Map<string, Color>();
  for (const id of nodeIds) {
    color.set(id, "unvisited");
  }

  const edgeStack: ConceptEdge[] = [];

  function dfs(u: string): ConceptEdge[] | null {
    color.set(u, "visiting");
    const neighbors = outgoing.get(u) ?? [];

    for (const edge of neighbors) {
      const v = edge.target;
      const vColor = color.get(v);

      if (vColor === "visiting") {
        // Back-edge found: collect all edges in the cycle
        const cycle: ConceptEdge[] = [edge];
        for (let i = edgeStack.length - 1; i >= 0; i--) {
          cycle.push(edgeStack[i]);
          if (edgeStack[i].source === v) {
            break;
          }
        }
        return cycle;
      }

      if (vColor === "unvisited") {
        edgeStack.push(edge);
        const found = dfs(v);
        edgeStack.pop();
        if (found) {
          return found;
        }
      }
    }

    color.set(u, "visited");
    return null;
  }

  for (const id of nodeIds) {
    if (color.get(id) === "unvisited") {
      const cycle = dfs(id);
      if (cycle) {
        return cycle;
      }
    }
  }

  return null;
}

export function buildValidDAG(
  rawNodes: Omit<ConceptNode, "depth">[],
  rawEdges: ConceptEdge[]
): ConceptGraph {
  // 1. Sanitize: deduplicate nodes by id, remove self-loops, unknown endpoints, and duplicate edges (keep highest weight)
  const nodeMap = new Map<string, Omit<ConceptNode, "depth">>();
  for (const node of rawNodes) {
    if (!nodeMap.has(node.id)) {
      nodeMap.set(node.id, { ...node });
    }
  }
  const nodeIds = Array.from(nodeMap.keys());

  const bestEdgeByPair = new Map<string, ConceptEdge>();
  for (const edge of rawEdges) {
    if (edge.source === edge.target) continue;
    if (!nodeMap.has(edge.source) || !nodeMap.has(edge.target)) continue;

    const pairKey = `${edge.source}->${edge.target}`;
    const existing = bestEdgeByPair.get(pairKey);
    if (!existing || edge.weight > existing.weight) {
      bestEdgeByPair.set(pairKey, { ...edge });
    }
  }

  let acyclicEdges = Array.from(bestEdgeByPair.values());

  // 2. Break Cycles (3-color DFS): remove the lowest-weight edge in each detected cycle
  while (true) {
    const cycleEdges = findCycleEdges(nodeIds, acyclicEdges);
    if (!cycleEdges) break;

    let weakest = cycleEdges[0];
    for (let i = 1; i < cycleEdges.length; i++) {
      if (cycleEdges[i].weight < weakest.weight) {
        weakest = cycleEdges[i];
      }
    }

    acyclicEdges = acyclicEdges.filter(
      (e) => !(e.source === weakest.source && e.target === weakest.target && e.id === weakest.id)
    );
  }

  // 3. Compute Topological Depth (Kahn's Algorithm)
  const inDegree = new Map<string, number>();
  const depth = new Map<string, number>();
  const adjacency = new Map<string, string[]>();

  for (const id of nodeIds) {
    inDegree.set(id, 0);
    depth.set(id, 0);
    adjacency.set(id, []);
  }

  for (const edge of acyclicEdges) {
    adjacency.get(edge.source)!.push(edge.target);
    inDegree.set(edge.target, (inDegree.get(edge.target) ?? 0) + 1);
  }

  const queue: string[] = [];
  for (const id of nodeIds) {
    if ((inDegree.get(id) ?? 0) === 0) {
      queue.push(id);
    }
  }

  while (queue.length > 0) {
    const u = queue.shift()!;
    const uDepth = depth.get(u) ?? 0;

    for (const v of adjacency.get(u) ?? []) {
      depth.set(v, Math.max(depth.get(v) ?? 0, uDepth + 1));
      const nextInDegree = (inDegree.get(v) ?? 0) - 1;
      inDegree.set(v, nextInDegree);
      if (nextInDegree === 0) {
        queue.push(v);
      }
    }
  }

  const nodesWithDepth: ConceptNode[] = nodeIds.map((id) => ({
    ...nodeMap.get(id)!,
    depth: depth.get(id) ?? 0,
  }));

  return { nodes: nodesWithDepth, edges: acyclicEdges };
}

export function getAncestorIds(graph: ConceptGraph, targetNodeId: string): string[] {
  const parentsMap = new Map<string, string[]>();
  for (const edge of graph.edges) {
    const parents = parentsMap.get(edge.target) ?? [];
    parents.push(edge.source);
    parentsMap.set(edge.target, parents);
  }

  const visited = new Set<string>();
  const queue: string[] = [...(parentsMap.get(targetNodeId) ?? [])];
  const ancestors: string[] = [];

  while (queue.length > 0) {
    const current = queue.shift()!;
    if (current === targetNodeId || visited.has(current)) continue;

    visited.add(current);
    ancestors.push(current);

    for (const parent of parentsMap.get(current) ?? []) {
      if (!visited.has(parent) && parent !== targetNodeId) {
        queue.push(parent);
      }
    }
  }

  return ancestors;
}

export function applyMergePlan(
  docs: StoredDocument[],
  plan: MergePlan
): { chunks: DocumentChunk[]; graph: ConceptGraph } {
  const combinedChunks: DocumentChunk[] = [];
  const nodeMap = new Map<string, Omit<ConceptNode, "depth">>();
  let combinedEdges: ConceptEdge[] = [];

  // 1 & 2. Prefix every node ID and chunk ID with `${doc.id}__`, combine chunks tagging `docId`
  let chunkIndex = 0;
  for (const doc of docs) {
    const prefix = `${doc.id}__`;

    for (const chunk of doc.chunks) {
      combinedChunks.push({
        ...chunk,
        id: `${prefix}${chunk.id}`,
        docId: doc.id,
        index: chunkIndex++,
      });
    }

    for (const node of doc.graph.nodes) {
      const prefixedId = `${prefix}${node.id}`;
      nodeMap.set(prefixedId, {
        id: prefixedId,
        label: node.label,
        shortSummary: node.shortSummary,
        difficulty: node.difficulty,
        origin: node.origin,
        wikiQuery: node.wikiQuery,
        sourceChunkIds: node.sourceChunkIds.map((cid) => `${prefix}${cid}`),
      });
    }

    for (const edge of doc.graph.edges) {
      combinedEdges.push({
        ...edge,
        id: `${prefix}${edge.id}`,
        source: `${prefix}${edge.source}`,
        target: `${prefix}${edge.target}`,
      });
    }
  }

  // 3. Apply plan.merges
  const redirectMap = new Map<string, string>();

  const resolveId = (id: string): string => {
    let current = id;
    const seen = new Set<string>();
    while (redirectMap.has(current) && !seen.has(current)) {
      seen.add(current);
      current = redirectMap.get(current)!;
    }
    return current;
  };

  for (const merge of plan.merges) {
    const keepId = resolveId(merge.keepNodeId);
    const dropId = resolveId(merge.dropNodeId);
    if (keepId === dropId) continue;

    const keepNode = nodeMap.get(keepId);
    const dropNode = nodeMap.get(dropId);
    if (!keepNode || !dropNode) continue;

    // Merge sourceChunkIds (deduplicated)
    const mergedChunkIds = Array.from(
      new Set([...keepNode.sourceChunkIds, ...dropNode.sourceChunkIds])
    );

    // Prefer origin: "in_document" if either node is "in_document"
    const mergedOrigin =
      keepNode.origin === "in_document" || dropNode.origin === "in_document"
        ? "in_document"
        : "external";

    nodeMap.set(keepId, {
      ...keepNode,
      origin: mergedOrigin,
      sourceChunkIds: mergedChunkIds,
      wikiQuery: keepNode.wikiQuery ?? dropNode.wikiQuery,
    });

    // Rewrite all edges referencing dropId to keepId
    combinedEdges = combinedEdges.map((edge) => ({
      ...edge,
      source: edge.source === dropId ? keepId : edge.source,
      target: edge.target === dropId ? keepId : edge.target,
    }));

    nodeMap.delete(dropId);
    redirectMap.set(dropId, keepId);
  }

  // 4. Append plan.crossEdges with unique IDs
  plan.crossEdges.forEach((ce, idx) => {
    combinedEdges.push({
      id: `cross-edge-${idx}`,
      source: resolveId(ce.source),
      target: resolveId(ce.target),
      weight: ce.weight,
      reason: ce.reason,
    });
  });

  // 5. Run buildValidDAG to guarantee a 100% acyclic master DAG with fresh topological depths
  const graph = buildValidDAG(Array.from(nodeMap.values()), combinedEdges);

  return { chunks: combinedChunks, graph };
}

function prefixId(id: string, prefix: string): string {
  return id.startsWith(prefix) ? id : `${prefix}${id}`;
}

/**
 * Idempotently prefixes all node IDs, edge IDs, edge endpoints, and chunk IDs
 * in an extracted slice with `${sourceId}__` so attached PDFs never collide.
 */
export function prefixSliceGraph(
  graph: ConceptGraph,
  chunks: DocumentChunk[],
  sourceId: string
): { graph: ConceptGraph; chunks: DocumentChunk[] } {
  const prefix = `${sourceId}__`;

  const prefixedChunks: DocumentChunk[] = chunks.map((chunk) => ({
    ...chunk,
    id: prefixId(chunk.id, prefix),
    docId: sourceId,
  }));

  const prefixedNodes: ConceptNode[] = graph.nodes.map((node) => ({
    ...node,
    id: prefixId(node.id, prefix),
    sourceChunkIds: node.sourceChunkIds.map((cid) => prefixId(cid, prefix)),
  }));

  const prefixedEdges: ConceptEdge[] = graph.edges.map((edge) => ({
    ...edge,
    id: prefixId(edge.id, prefix),
    source: prefixId(edge.source, prefix),
    target: prefixId(edge.target, prefix),
  }));

  return {
    graph: { nodes: prefixedNodes, edges: prefixedEdges },
    chunks: prefixedChunks,
  };
}

/**
 * Applies a MergePlan to lightweight graph inputs (nodes + edges only, no raw chunk text).
 * - In `attach` mode: `graphs[0]` is treated as the existing graph whose node/edge/chunk IDs
 *   remain untouched. Subsequent graphs (`i >= 1`) are prefixed by `${sourceId || id}__`.
 *   If a merge pair selects a new-slice node over an existing node, the pair is automatically
 *   flipped so the existing node ID always wins.
 * - In `combine` mode: every graph is prefixed by `${sourceId || id}__`.
 * - Returns `{ graph, nodeIdRedirects }` where `nodeIdRedirects` maps every dropped node ID
 *   directly to its final surviving canonical node ID (for progress/explanation remapping).
 */
export function applyStatelessMergePlan(
  graphs: MergeGraphInput[],
  plan: MergePlan,
  mode: "attach" | "combine"
): { graph: ConceptGraph; nodeIdRedirects: Record<string, string> } {
  const existingNodeIds = new Set<string>();
  const nodeMap = new Map<string, Omit<ConceptNode, "depth">>();
  let combinedEdges: ConceptEdge[] = [];

  graphs.forEach((g, idx) => {
    const keepUnprefixed = mode === "attach" && idx === 0;
    const prefix = `${g.sourceId || g.id}__`;

    for (const node of g.nodes) {
      const nextId = keepUnprefixed ? node.id : prefixId(node.id, prefix);
      if (keepUnprefixed) {
        existingNodeIds.add(nextId);
      }

      nodeMap.set(nextId, {
        id: nextId,
        label: node.label,
        shortSummary: node.shortSummary,
        difficulty: node.difficulty,
        origin: node.origin,
        wikiQuery: node.wikiQuery,
        sourceChunkIds: keepUnprefixed
          ? [...node.sourceChunkIds]
          : node.sourceChunkIds.map((cid) => prefixId(cid, prefix)),
      });
    }

    for (const edge of g.edges) {
      combinedEdges.push({
        id: keepUnprefixed ? edge.id : prefixId(edge.id, prefix),
        source: keepUnprefixed ? edge.source : prefixId(edge.source, prefix),
        target: keepUnprefixed ? edge.target : prefixId(edge.target, prefix),
        weight: edge.weight,
        reason: edge.reason,
      });
    }
  });

  const redirectMap = new Map<string, string>();
  const resolveId = (id: string): string => {
    let current = id;
    const seen = new Set<string>();
    while (redirectMap.has(current) && !seen.has(current)) {
      seen.add(current);
      current = redirectMap.get(current)!;
    }
    return current;
  };

  for (const merge of plan.merges) {
    let keepId = resolveId(merge.keepNodeId);
    let dropId = resolveId(merge.dropNodeId);
    if (keepId === dropId) continue;

    // Enforce attach invariant: existing graph node ID always wins over a new-slice node ID
    if (mode === "attach" && !existingNodeIds.has(keepId) && existingNodeIds.has(dropId)) {
      const swap = keepId;
      keepId = dropId;
      dropId = swap;
    }

    const keepNode = nodeMap.get(keepId);
    const dropNode = nodeMap.get(dropId);
    if (!keepNode || !dropNode) continue;

    const mergedChunkIds = Array.from(
      new Set([...keepNode.sourceChunkIds, ...dropNode.sourceChunkIds])
    );

    const mergedOrigin =
      keepNode.origin === "in_document" || dropNode.origin === "in_document"
        ? "in_document"
        : "external";

    nodeMap.set(keepId, {
      ...keepNode,
      origin: mergedOrigin,
      sourceChunkIds: mergedChunkIds,
      wikiQuery: keepNode.wikiQuery ?? dropNode.wikiQuery,
    });

    combinedEdges = combinedEdges.map((edge) => ({
      ...edge,
      source: edge.source === dropId ? keepId : edge.source,
      target: edge.target === dropId ? keepId : edge.target,
    }));

    nodeMap.delete(dropId);
    redirectMap.set(dropId, keepId);
  }

  // Flatten redirect chains so every dropped ID points straight to its final surviving ID
  const nodeIdRedirects: Record<string, string> = {};
  for (const droppedId of redirectMap.keys()) {
    nodeIdRedirects[droppedId] = resolveId(droppedId);
  }

  plan.crossEdges.forEach((ce, idx) => {
    combinedEdges.push({
      id: `cross-edge-${idx}`,
      source: resolveId(ce.source),
      target: resolveId(ce.target),
      weight: ce.weight,
      reason: ce.reason,
    });
  });

  const graph = buildValidDAG(Array.from(nodeMap.values()), combinedEdges);
  return { graph, nodeIdRedirects };
}
