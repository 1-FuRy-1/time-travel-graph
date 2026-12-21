import assert from "node:assert/strict";
import { applyMergePlan, buildValidDAG, getAncestorIds } from "../src/lib/graph";
import type { ConceptEdge, ConceptNode, MergePlan, StoredDocument } from "../src/types/graph";

function testCyclicGraph(): void {
  const nodes: Omit<ConceptNode, "depth">[] = [
    {
      id: "A",
      label: "Node A",
      shortSummary: "Summary A",
      difficulty: "beginner",
      origin: "in_document",
      sourceChunkIds: ["chunk-0"],
    },
    {
      id: "B",
      label: "Node B",
      shortSummary: "Summary B",
      difficulty: "intermediate",
      origin: "in_document",
      sourceChunkIds: ["chunk-0"],
    },
    {
      id: "C",
      label: "Node C",
      shortSummary: "Summary C",
      difficulty: "advanced",
      origin: "in_document",
      sourceChunkIds: ["chunk-1"],
    },
  ];

  const edges: ConceptEdge[] = [
    { id: "e1", source: "A", target: "B", weight: 0.9, reason: "A before B" },
    { id: "e2", source: "B", target: "C", weight: 0.8, reason: "B before C" },
    { id: "e3", source: "C", target: "A", weight: 0.2, reason: "weak back-edge" },
  ];

  const dag = buildValidDAG(nodes, edges);

  // Weakest edge C -> A must be removed
  assert.equal(dag.edges.length, 2, "Expected exactly 2 edges after cycle breaking");
  assert.equal(
    dag.edges.some((e) => e.source === "C" && e.target === "A"),
    false,
    "Expected C -> A edge to be removed"
  );

  // Depths must be 0, 1, 2
  const depthById = new Map(dag.nodes.map((n) => [n.id, n.depth]));
  assert.equal(depthById.get("A"), 0, "Expected A depth to be 0");
  assert.equal(depthById.get("B"), 1, "Expected B depth to be 1");
  assert.equal(depthById.get("C"), 2, "Expected C depth to be 2");

  // Ancestors of C must be ["B", "A"]
  const ancestors = getAncestorIds(dag, "C");
  assert.deepEqual(ancestors, ["B", "A"], "Expected ancestors of C to be ['B', 'A']");
}

function makeSliceDoc(
  id: string,
  chunkId: string,
  nodes: ConceptNode[],
  edges: ConceptEdge[]
): StoredDocument {
  return {
    id,
    title: `Slice ${id}`,
    contentHash: `hash-${id}`,
    createdAt: "2026-01-01T00:00:00.000Z",
    chunks: [
      {
        id: chunkId,
        index: 0,
        sectionTitle: `Section ${id}`,
        content: `Content for ${id}`,
      },
    ],
    graph: { nodes, edges },
    explanationCache: {},
  };
}

function testApplyMergePlan(): void {
  const doc1 = makeSliceDoc(
    "doc1",
    "chunk-0",
    [
      {
        id: "vectors",
        label: "Vectors",
        shortSummary: "Basic vector representation",
        difficulty: "beginner",
        origin: "in_document",
        depth: 0,
        sourceChunkIds: ["chunk-0"],
      },
      {
        id: "dot",
        label: "Dot Product",
        shortSummary: "Inner product of vectors",
        difficulty: "beginner",
        origin: "external",
        wikiQuery: "Dot product",
        depth: 1,
        sourceChunkIds: ["chunk-0"],
      },
    ],
    [{ id: "e1", source: "vectors", target: "dot", weight: 0.9, reason: "dot uses vectors" }]
  );

  const doc2 = makeSliceDoc(
    "doc2",
    "chunk-0",
    [
      {
        id: "dot_dup",
        label: "Dot Product",
        shortSummary: "Dot product defined in doc2",
        difficulty: "beginner",
        origin: "in_document",
        depth: 0,
        sourceChunkIds: ["chunk-0"],
      },
      {
        id: "attention",
        label: "Self-Attention",
        shortSummary: "Scaled dot-product attention",
        difficulty: "intermediate",
        origin: "in_document",
        depth: 1,
        sourceChunkIds: ["chunk-0"],
      },
    ],
    [{ id: "e1", source: "dot_dup", target: "attention", weight: 0.9, reason: "attention uses dot" }]
  );

  const doc3 = makeSliceDoc(
    "doc3",
    "chunk-0",
    [
      {
        id: "attention_dup",
        label: "Self-Attention",
        shortSummary: "Self-attention recap",
        difficulty: "intermediate",
        origin: "in_document",
        depth: 0,
        sourceChunkIds: ["chunk-0"],
      },
      {
        id: "transformer",
        label: "Transformer",
        shortSummary: "Full transformer architecture",
        difficulty: "advanced",
        origin: "in_document",
        depth: 1,
        sourceChunkIds: ["chunk-0"],
      },
    ],
    [
      {
        id: "e1",
        source: "attention_dup",
        target: "transformer",
        weight: 0.95,
        reason: "transformer uses self-attention",
      },
    ]
  );

  const plan: MergePlan = {
    merges: [
      {
        keepNodeId: "doc1__dot",
        dropNodeId: "doc2__dot_dup",
        reason: "Same Dot Product concept",
      },
      {
        keepNodeId: "doc2__attention",
        dropNodeId: "doc3__attention_dup",
        reason: "Same Self-Attention concept",
      },
    ],
    crossEdges: [
      {
        source: "doc1__vectors",
        target: "doc2__attention",
        weight: 0.6,
        reason: "Attention operates on vectors",
      },
      {
        source: "doc1__dot",
        target: "doc3__transformer",
        weight: 0.5,
        reason: "Transformer relies on dot product similarity",
      },
    ],
  };

  const { chunks, graph } = applyMergePlan([doc1, doc2, doc3], plan);

  // 3 slices x 1 chunk = 3 chunks, tagged with docId
  assert.equal(chunks.length, 3, "Expected 3 combined chunks");
  assert.deepEqual(
    chunks.map((c) => c.docId),
    ["doc1", "doc2", "doc3"],
    "Expected chunks to carry their source docId"
  );

  // 6 original nodes - 2 merged duplicates = 4 nodes
  assert.equal(graph.nodes.length, 4, "Expected 4 deduplicated nodes");
  const nodeById = new Map(graph.nodes.map((n) => [n.id, n]));

  // Merged dot product node should combine sourceChunkIds and prefer in_document origin
  const mergedDot = nodeById.get("doc1__dot");
  assert.ok(mergedDot, "Expected doc1__dot to be kept");
  assert.equal(mergedDot.origin, "in_document", "Expected origin to prefer in_document");
  assert.deepEqual(
    mergedDot.sourceChunkIds.sort(),
    ["doc1__chunk-0", "doc2__chunk-0"],
    "Expected combined sourceChunkIds on merged dot node"
  );

  // Merged attention node should combine sourceChunkIds
  const mergedAttention = nodeById.get("doc2__attention");
  assert.ok(mergedAttention, "Expected doc2__attention to be kept");
  assert.deepEqual(
    mergedAttention.sourceChunkIds.sort(),
    ["doc2__chunk-0", "doc3__chunk-0"],
    "Expected combined sourceChunkIds on merged attention node"
  );

  // Valid topological depths: vectors(0) -> dot(1) -> attention(2) -> transformer(3)
  assert.equal(nodeById.get("doc1__vectors")?.depth, 0);
  assert.equal(nodeById.get("doc1__dot")?.depth, 1);
  assert.equal(nodeById.get("doc2__attention")?.depth, 2);
  assert.equal(nodeById.get("doc3__transformer")?.depth, 3);
}

try {
  testCyclicGraph();
  testApplyMergePlan();
  console.log("ALL GRAPH TESTS PASSED");
  process.exit(0);
} catch (error) {
  console.error("GRAPH TEST FAILED:", error);
  process.exit(1);
}
