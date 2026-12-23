import assert from "node:assert/strict";
import {
  mergeExplanationsFiles,
  mergeIndexFiles,
  mergeProgressFiles,
  remapExplanationsWithRedirects,
  remapProgressWithRedirects,
} from "../src/lib/drive-merge";
import {
  applyMergePlan,
  applyStatelessMergePlan,
  buildValidDAG,
  getAncestorIds,
  prefixSliceGraph,
} from "../src/lib/graph";
import { sanitizeExplanationText } from "../src/lib/math-render";
import { splitPagesIntoChunks } from "../src/lib/pdf-client";
import type {
  DriveExplanationsFile,
  DriveIndex,
  DriveProgressFile,
  MergeGraphInput,
} from "../src/types/drive";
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

function testAttachMergePreservesExistingIdsAndRedirects(): void {
  const existing: MergeGraphInput = {
    id: "graph-main",
    title: "Main Course Notes",
    nodes: [
      {
        id: "vectors",
        label: "Vectors",
        shortSummary: "Vector fundamentals",
        difficulty: "beginner",
        origin: "in_document",
        sourceChunkIds: ["chunk-0"],
      },
      {
        id: "dot-product",
        label: "Dot Product",
        shortSummary: "Inner product",
        difficulty: "beginner",
        origin: "external",
        wikiQuery: "Dot product",
        sourceChunkIds: ["chunk-0"],
      },
    ],
    edges: [
      { id: "e-existing-1", source: "vectors", target: "dot-product", weight: 0.9, reason: "prereq" },
    ],
  };

  // New slice already prefixed by extract endpoint (idempotency check)
  const prefixed = prefixSliceGraph(
    {
      nodes: [
        {
          id: "dot-dup",
          label: "Dot Product",
          shortSummary: "Dot product revisited in Ch 2",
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
          sourceChunkIds: ["chunk-1"],
        },
      ],
      edges: [
        { id: "e-1", source: "dot-dup", target: "attention", weight: 0.95, reason: "uses dot" },
      ],
    },
    [
      { id: "chunk-0", index: 0, sectionTitle: "Ch2 Intro", content: "Dot product" },
      { id: "chunk-1", index: 1, sectionTitle: "Ch2 Attention", content: "Attention" },
    ],
    "src_ch2"
  );

  assert.equal(prefixed.chunks[0].id, "src_ch2__chunk-0");
  assert.equal(prefixed.graph.nodes[0].id, "src_ch2__dot-dup");

  const newSlice: MergeGraphInput = {
    id: "slice-2",
    sourceId: "src_ch2",
    title: "Chapter 2",
    nodes: prefixed.graph.nodes,
    edges: prefixed.graph.edges,
  };

  // Intentionally flip keepNodeId / dropNodeId to verify invariant enforcement
  const flippedPlan: MergePlan = {
    merges: [
      {
        keepNodeId: "src_ch2__dot-dup",
        dropNodeId: "dot-product",
        reason: "Duplicate Dot Product concept",
      },
    ],
    crossEdges: [
      {
        source: "vectors",
        target: "src_ch2__attention",
        weight: 0.7,
        reason: "Attention operates on vectors",
      },
    ],
  };

  const { graph, nodeIdRedirects } = applyStatelessMergePlan(
    [existing, newSlice],
    flippedPlan,
    "attach"
  );

  // Existing IDs must win and stay unprefixed
  const nodeById = new Map(graph.nodes.map((n) => [n.id, n]));
  assert.ok(nodeById.has("vectors"), "Expected existing 'vectors' ID to stay intact");
  assert.ok(nodeById.has("dot-product"), "Expected existing 'dot-product' ID to win");
  assert.equal(nodeById.has("src_ch2__dot-dup"), false, "Expected duplicate new-slice ID dropped");
  assert.ok(nodeById.has("src_ch2__attention"), "Expected non-duplicate new node prefixed");

  // Merged node should combine source chunks and upgrade origin to in_document
  const mergedDot = nodeById.get("dot-product")!;
  assert.equal(mergedDot.origin, "in_document");
  assert.deepEqual(mergedDot.sourceChunkIds.sort(), ["chunk-0", "src_ch2__chunk-0"]);

  // Redirect map should point dropped new-slice ID -> surviving existing ID
  assert.deepEqual(nodeIdRedirects, { "src_ch2__dot-dup": "dot-product" });
}

function testTimestampedProgressAndDriveMerges(): void {
  const laptop: DriveProgressFile = {
    schemaVersion: 1,
    graphId: "g1",
    updatedAt: "2026-12-21T10:05:00.000Z",
    concepts: {
      a: { understood: true, updatedAt: "2026-12-21T10:00:00.000Z" },
      b: { understood: false, updatedAt: "2026-12-21T10:05:00.000Z" }, // unmarked later
      c: { understood: true, updatedAt: "2026-12-21T10:02:00.000Z" },
    },
  };

  const phone: DriveProgressFile = {
    schemaVersion: 1,
    graphId: "g1",
    updatedAt: "2026-12-21T10:04:00.000Z",
    concepts: {
      a: { understood: false, updatedAt: "2026-12-21T10:04:00.000Z" }, // unmarked later on phone
      b: { understood: true, updatedAt: "2026-12-21T10:01:00.000Z" },  // older mark
      d: { understood: true, updatedAt: "2026-12-21T10:03:00.000Z" },
    },
  };

  const merged = mergeProgressFiles(laptop, phone);
  assert.equal(merged.concepts.a.understood, false, "Phone newer unmark must win");
  assert.equal(merged.concepts.b.understood, false, "Laptop newer unmark must win");
  assert.equal(merged.concepts.c.understood, true, "Laptop-only concept preserved");
  assert.equal(merged.concepts.d.understood, true, "Phone-only concept preserved");

  // Progress remap after merge collision picks newer timestamp
  const remapped = remapProgressWithRedirects(
    {
      schemaVersion: 1,
      graphId: "g1",
      updatedAt: "2026-12-21T10:05:00.000Z",
      concepts: {
        "dot-product": { understood: false, updatedAt: "2026-12-21T10:00:00.000Z" },
        "src_ch2__dot-dup": { understood: true, updatedAt: "2026-12-21T10:06:00.000Z" },
      },
    },
    { "src_ch2__dot-dup": "dot-product" },
    "2026-12-21T10:07:00.000Z"
  );
  assert.equal(remapped.concepts["src_ch2__dot-dup"], undefined);
  assert.equal(remapped.concepts["dot-product"].understood, true, "Newer timestamp wins collision");

  // Index merge respects tombstones
  const remoteIdx: DriveIndex = {
    schemaVersion: 1,
    folderId: "folder-1",
    updatedAt: "2026-12-21T10:02:00.000Z",
    graphs: {
      g1: {
        id: "g1",
        title: "Graph 1",
        graphFileId: "gf1",
        explanationsFileId: "ef1",
        progressFileId: "pf1",
        sourcePdfs: [],
        nodeCount: 10,
        understoodCount: 2,
        updatedAt: "2026-12-21T10:02:00.000Z",
        deletedAt: "2026-12-21T10:03:00.000Z",
      },
    },
  };
  const localIdx: DriveIndex = {
    schemaVersion: 1,
    folderId: "folder-1",
    updatedAt: "2026-12-21T10:01:00.000Z",
    graphs: {
      g1: {
        id: "g1",
        title: "Graph 1",
        graphFileId: "gf1",
        explanationsFileId: "ef1",
        progressFileId: "pf1",
        sourcePdfs: [],
        nodeCount: 10,
        understoodCount: 3,
        updatedAt: "2026-12-21T10:01:00.000Z",
      },
    },
  };
  const mergedIdx = mergeIndexFiles(remoteIdx, localIdx);
  assert.ok(mergedIdx.graphs.g1.deletedAt, "Newer remote tombstone must be preserved");

  // Explanations merge unions entries & remaps redirect keys
  const remoteExp: DriveExplanationsFile = {
    schemaVersion: 1,
    graphId: "g1",
    updatedAt: "2026-12-21T10:00:00.000Z",
    entries: {
      "a::": {
        targetNodeId: "a",
        targetLabel: "A",
        origin: "in_document",
        explanation: "Exp A",
        analogy: "Analogy A",
        knownPrereqsUsed: [],
        missingPrereqsFlagged: [],
        sourceChunks: [],
      },
    },
  };
  const localExp: DriveExplanationsFile = {
    schemaVersion: 1,
    graphId: "g1",
    updatedAt: "2026-12-21T10:01:00.000Z",
    entries: {
      "b::src_ch2__dot-dup": {
        targetNodeId: "b",
        targetLabel: "B",
        origin: "in_document",
        explanation: "Exp B",
        analogy: "Analogy B",
        knownPrereqsUsed: [],
        missingPrereqsFlagged: [],
        sourceChunks: [],
      },
    },
  };
  const mergedExp = mergeExplanationsFiles(remoteExp, localExp);
  assert.ok(mergedExp.entries["a::"]);
  assert.ok(mergedExp.entries["b::src_ch2__dot-dup"]);

  const remappedExp = remapExplanationsWithRedirects(mergedExp, {
    "src_ch2__dot-dup": "dot-product",
  });
  assert.ok(remappedExp.entries["b::dot-product"]);
  assert.equal(remappedExp.entries["b::src_ch2__dot-dup"], undefined);
}

function testExplanationSanitizer(): void {
  const dirty =
    "Builds on Graph Theory (src_27e398b0_graph_theory) and Network Diagrams (src_27e398b0_network_diagram), plus `ext_ab12_set_theory` and bare src_27e398b0__chunk_4. Keep $x_i + y_j = 1$ intact.";
  const clean = sanitizeExplanationText(dirty);
  assert.equal(clean.includes("src_27e398b0"), false, "Should strip src_ internal IDs");
  assert.equal(clean.includes("ext_ab12"), false, "Should strip ext_ internal IDs");
  assert.ok(clean.includes("Graph Theory and Network Diagrams"), "Should preserve clean titles");
  assert.ok(clean.includes("$x_i + y_j = 1$"), "Should preserve KaTeX subscripts");
}

function testPdfAutoChunkingDisjoint(): void {
  const pages30 = Array.from({ length: 30 }, (_, i) => ({
    pageNumber: i + 1,
    text: `Page ${i + 1} content`,
    usedOcr: false,
    charCount: 1000,
  }));
  const chunks = splitPagesIntoChunks(pages30, 13, 42_000);
  assert.equal(chunks.length, 3, "30 pages should split into 3 chunks");
  assert.deepEqual(
    chunks.map((c) => [c.startPage, c.endPage]),
    [
      [1, 13],
      [14, 26],
      [27, 30],
    ],
    "Chunks must be strictly disjoint with no overlapping boundary page"
  );

  // Respect char limit too (10k chars/page with 25k limit -> max 2 pages/chunk)
  const heavyPages = Array.from({ length: 5 }, (_, i) => ({
    pageNumber: i + 1,
    text: "x".repeat(10_000),
    usedOcr: false,
    charCount: 10_000,
  }));
  const charChunks = splitPagesIntoChunks(heavyPages, 13, 25_000);
  assert.deepEqual(
    charChunks.map((c) => [c.startPage, c.endPage]),
    [
      [1, 2],
      [3, 4],
      [5, 5],
    ],
    "Chunks must split when character limit would be exceeded"
  );
}

try {
  testCyclicGraph();
  testApplyMergePlan();
  testAttachMergePreservesExistingIdsAndRedirects();
  testTimestampedProgressAndDriveMerges();
  testExplanationSanitizer();
  testPdfAutoChunkingDisjoint();
  console.log("ALL GRAPH & DRIVE MERGE TESTS PASSED");
  process.exit(0);
} catch (error) {
  console.error("GRAPH TEST FAILED:", error);
  process.exit(1);
}
