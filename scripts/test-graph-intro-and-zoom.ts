import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { computeStaircaseLayout } from "../src/lib/staircase-layout";
import {
  clampCameraPan,
  computeZoomLimits,
  DEFAULT_MAX_ZOOM,
  DEFAULT_MIN_ZOOM,
  LARGE_GRAPH_MIN_DIST,
} from "../src/lib/staircase-zoom";
import type { ConceptNode, StoredDocument } from "../src/types/graph";

function buildSyntheticDoc(id: string, count: number): StoredDocument {
  const nodes: ConceptNode[] = [];
  const edges = [];
  for (let i = 0; i < count; i++) {
    const depth = Math.floor(i / 8); // 136 concepts -> 17 steps, 8 per step (wraps to 2 rows)
    nodes.push({
      id: `n_${i}`,
      label: `Concept Number ${i + 1}`,
      shortSummary: `Summary for concept ${i + 1}.`,
      difficulty: "intermediate",
      origin: i % 11 === 0 ? "external" : "in_document",
      depth,
      sourceChunkIds: [`c_${i}`],
    });
    if (i > 0 && depth > 0) {
      edges.push({
        id: `e_${i}`,
        source: `n_${Math.max(0, i - 8)}`,
        target: `n_${i}`,
        weight: 1,
        reason: "Prerequisite",
      });
    }
  }
  return {
    id,
    title: `Synthetic ${count}`,
    contentHash: id,
    createdAt: "2026-12-25T00:00:00.000Z",
    chunks: nodes.map((n, idx) => ({
      id: `c_${idx}`,
      docId: id,
      index: idx,
      sectionTitle: "Section",
      pageNumber: Math.floor(idx / 3) + 1,
      content: "Notes content.",
    })),
    graph: { nodes, edges },
    explanationCache: {},
  };
}

function testSmallGraphsUnchanged() {
  const smallLimits = computeZoomLimits(14, 45);
  assert.equal(smallLimits.minZoom, DEFAULT_MIN_ZOOM);
  assert.equal(smallLimits.maxZoom, DEFAULT_MAX_ZOOM);

  const sixtyLimits = computeZoomLimits(60, 90);
  assert.equal(sixtyLimits.minZoom, DEFAULT_MIN_ZOOM);
  assert.equal(sixtyLimits.maxZoom, DEFAULT_MAX_ZOOM);

  const smallPan = clampCameraPan({
    targetX: 12,
    targetY: 5,
    targetZ: -4,
    minX: -10,
    maxX: 10,
    minPanY: 0.8,
    maxPanY: 8,
    minZ: -12,
    maxZ: 2,
    nodeCount: 38,
  });
  assert.equal(smallPan.targetX, 0, "Small graphs must keep horizontal lock");
}

function testLargeGraph136ZoomAndPan() {
  const doc136 = buildSyntheticDoc("doc_136", 136);
  const layout = computeStaircaseLayout(doc136);
  assert.equal(layout.nodes.length, 136);

  // With baseDist capped at 115 on large graphs, minZoom lets user zoom down to ~14 units
  const baseDist = 115;
  const limits = computeZoomLimits(layout.nodes.length, baseDist);
  const minActualDist = baseDist * limits.minZoom;
  assert.ok(limits.minZoom < DEFAULT_MIN_ZOOM, "Large graph must allow much closer zoom than 0.42");
  assert.ok(
    Math.abs(minActualDist - LARGE_GRAPH_MIN_DIST) < 0.5,
    `Expected closest zoom ~${LARGE_GRAPH_MIN_DIST}, got ${minActualDist}`
  );

  // Project adjacent star spacing on a 640x700 left pane at FOV=30°
  const fovRad = (30 * Math.PI) / 180;
  const paneW = 640;
  const paneH = 700;
  const aspect = paneW / paneH;
  const visibleWorldW = 2 * minActualDist * Math.tan(fovRad / 2) * aspect;
  const pxPerUnit = paneW / visibleWorldW;
  // Adjacent stars on the same row are 4.0 units apart (labels >= 22 chars) or 3.0 units apart
  const minStarGapWorld = 3.0;
  const pxBetweenStars = minStarGapWorld * pxPerUnit;
  assert.ok(
    pxBetweenStars > 220,
    `Neighbouring stars must be well separated at max zoom (got ${pxBetweenStars.toFixed(0)}px)`
  );

  // Every single node in the 136-concept graph must be reachable via clampCameraPan
  for (const n of layout.nodes) {
    const clamped = clampCameraPan({
      targetX: n.x,
      targetY: n.y,
      targetZ: n.z,
      minX: layout.minX,
      maxX: layout.maxX,
      minPanY: layout.minPanY,
      maxPanY: layout.maxPanY,
      minZ: layout.minZ,
      maxZ: layout.maxZ,
      nodeCount: layout.nodes.length,
    });
    assert.ok(Math.abs(clamped.targetX - n.x) < 0.01, `Star ${n.nodeId} unreachable in X`);
    assert.ok(Math.abs(clamped.targetY - n.y) < 0.01, `Star ${n.nodeId} unreachable in Y`);
    assert.ok(Math.abs(clamped.targetZ - n.z) < 0.01, `Star ${n.nodeId} unreachable in Z`);
  }
}

async function testIntroReplayAndCameraWiring() {
  const cwd = process.cwd();
  const viewerSrc = await fs.readFile(path.join(cwd, "src", "components", "atlas", "AtlasViewer.tsx"), "utf8");
  assert.ok(
    viewerSrc.includes("[doc.id, doc.graph, doc.chunks]"),
    "AtlasViewer must NOT recompute layout when doc.explanationCache changes"
  );
  assert.ok(
    !viewerSrc.includes("computeStaircaseLayout(doc), [doc]"),
    "Old [doc] layout memo dependency must be removed"
  );

  const canvasSrc = await fs.readFile(path.join(cwd, "src", "components", "atlas", "StaircaseCanvas.tsx"), "utf8");
  assert.ok(
    canvasSrc.includes("lastIntroGraphIdRef"),
    "StaircaseCanvas must gate intro replay strictly on graph ID change"
  );
  assert.ok(
    canvasSrc.includes("computeZoomLimits(") && canvasSrc.includes("clampCameraPan("),
    "StaircaseCanvas must use pure computeZoomLimits and clampCameraPan helpers"
  );
  assert.ok(
    canvasSrc.includes("targetX"),
    "StaircaseCanvas must support horizontal panning when zoomed into large graphs"
  );
  assert.ok(
    canvasSrc.includes("dCameraTarget"),
    "Large graphs must show nearby labels around the viewed camera target when panned away from selection"
  );
}

async function main() {
  testSmallGraphsUnchanged();
  testLargeGraph136ZoomAndPan();
  await testIntroReplayAndCameraWiring();
  console.log("ALL GRAPH INTRO-STABILITY & LARGE-GRAPH ZOOM/PAN TESTS PASSED");
}

void main();
