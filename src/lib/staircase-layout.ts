import type { ConceptNode, StoredDocument } from "@/types/graph";

export interface StaircaseNodeLayout {
  nodeId: string;
  label: string;
  depth: number;
  depthIndex: number; // 0 = bottom foundation step
  rowInStep: number;
  colInRow: number;
  rowCountInStep: number;
  x: number;
  y: number;
  z: number;
  flatX: number;
  flatY: number;
  flatZ: number;
  isExternal: boolean;
}

export interface StaircaseTileData {
  /** Initial resting position on the unified flat sheet (pitch = 1.0, zero holes!). */
  flatX: number;
  flatY: number;
  flatZ: number;
  /** Final position (equals flat position for background sheet tiles). */
  homeX: number;
  homeY: number;
  homeZ: number;
  /** Radial distance from sheet center for the centre-out pond ripple. */
  r: number;
  /** -1 = stays on grounded base sheet; >= 0 = lifts into staircase step depthIndex. */
  stepIndex: number;
}

export interface StaircaseStepMeta {
  depth: number;
  depthIndex: number;
  rowCount: number;
  widthTiles: number;
  depthTiles: number;
  y: number;
  z: number;
}

export interface StaircaseLayoutResult {
  nodes: StaircaseNodeLayout[];
  byId: Record<string, StaircaseNodeLayout>;
  steps: StaircaseStepMeta[];
  /** Unified tile list: BOTH background sheet tiles AND step-strip tiles that lift out of the sheet! */
  tiles: StaircaseTileData[];
  center: [number, number, number];
  maxDepthIndex: number;
  maxRowWidth: number;
  totalHeight: number;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  minPanY: number;
  maxPanY: number;
  isTall: boolean;
  sheetMaxRadius: number;
  introStaggerPerStep: number;
  introEndSec: number;
  /** Default camera elevation matching the preview's higher isometric angle. */
  defaultPolar: number;
  /** Exact world half-extents for fitting the whole staircase + labels on screen. */
  fitHalfW: number;
  fitHalfH: number;
  fitHalfD: number;
}

export const TILE_SIZE = 0.9;
export const TILE_HEIGHT = 0.08;
export const TILE_PITCH = 1.0;

const MAX_PER_ROW = 5;
const STEP_SLAB_Y_OFFSET = 0.09; // Half-thickness offset below star plane baseline
const BASE_SHEET_Y = -0.5;
const STAR_LIFT_ABOVE_STEP = 0.98;
const STAR_BASE_Z_GAP = 1.0; // Empty tile gap between consecutive steps on the sheet & staircase

function hashString(str: string): number {
  let hash = 2166136261;
  for (let i = 0; i < str.length; i++) {
    hash ^= str.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

/**
 * Deterministic tiled-staircase layout:
 * - Every step is a strip made of the EXACT same 0.9x0.08x0.9 tiles (pitch 1.0) as the base sheet.
 * - Background tiles and step-strip tiles live in ONE continuous flat sheet with ZERO holes.
 * - After the centre-out ripple, step strips lift straight out of the sheet into the staircase,
 *   and then the faceted stars spin out and rise from their steps.
 * - Spacing adapts gently to the graph's longest concept names so stars and labels never overlap
 *   or hide behind steps (with wrapped rows up to 5 per row on the same step).
 */
export function computeStaircaseLayout(doc: StoredDocument): StaircaseLayoutResult {
  const chunkSectionById = new Map<string, string>();
  for (const chunk of doc.chunks) {
    chunkSectionById.set(chunk.id, chunk.sectionTitle);
  }

  const byDepth = new Map<number, Array<{ node: ConceptNode; clusterId: string }>>();
  let maxLabelLen = 10;
  for (const node of doc.graph.nodes) {
    maxLabelLen = Math.max(maxLabelLen, node.label.length);
    const firstChunkId = node.sourceChunkIds[0];
    const clusterId = (firstChunkId && chunkSectionById.get(firstChunkId)) || "General";
    const list = byDepth.get(node.depth) ?? [];
    list.push({ node, clusterId });
    byDepth.set(node.depth, list);
  }

  const depthLevels = Array.from(byDepth.keys()).sort((a, b) => a - b);
  if (depthLevels.length === 0) depthLevels.push(0);

  const clusterOrder = Array.from(
    new Set(
      Array.from(byDepth.values())
        .flat()
        .map((item) => item.clusterId)
    )
  ).sort((a, b) => a.localeCompare(b));
  const clusterIndex = new Map<string, number>();
  clusterOrder.forEach((c, i) => clusterIndex.set(c, i));

  // Determine widest column count (capped at 5 per row)
  let maxCols = 1;
  for (const depth of depthLevels) {
    const count = byDepth.get(depth)?.length ?? 0;
    maxCols = Math.max(maxCols, Math.min(MAX_PER_ROW, Math.max(1, count)));
  }

  // Space stars generously using integer tile multiples so stars align squarely onto tile strips
  // and longest wrapped names never touch each other.
  const starSpacingX = maxLabelLen >= 22 ? 4.0 : 3.0; // integer tile pitch!
  const rowSpacingZ = 3.0; // 3 tile pitches between wrapped rows on the same step
  const stepHeightY = doc.graph.nodes.length <= 25 ? 2.0 : 1.72;
  const wrappedRowLiftY = 0.62; // Rear wrapped rows rise clearly above front stars & labels

  const widthTilesRaw = Math.max(11, (maxCols - 1) * starSpacingX + 3);
  const widthTiles = widthTilesRaw % 2 === 1 ? widthTilesRaw : widthTilesRaw + 1; // odd = centered on 0
  const maxStepWidth = widthTiles * TILE_PITCH;

  const nodes: StaircaseNodeLayout[] = [];
  const byId: Record<string, StaircaseNodeLayout> = {};
  const steps: StaircaseStepMeta[] = [];

  // Allocate every step's tile strip contiguously in the flat sheet Z band (zero overlap, zero holes!)
  let stairFrontZ = 0; // most-positive tile row center of current staircase step
  let minZ = 0;
  let maxZ = 0;
  let maxY = 0;
  const maxDepthIndex = Math.max(0, depthLevels.length - 1);

  // First pass: calculate depthTiles per step so we know total flat sheet rows
  const stepDepthTilesList = depthLevels.map((depth) => {
    const count = byDepth.get(depth)?.length ?? 0;
    const rowCount = Math.max(1, Math.ceil(count / MAX_PER_ROW));
    return (rowCount - 1) * rowSpacingZ + 2; // 2 tiles deep per single row, +3 per extra wrapped row
  });

  // Pack all step strips sequentially in the flat sheet centered around flatCenterZ = -3
  const totalFlatRows = stepDepthTilesList.reduce((sum, n) => sum + n, 0);
  const flatSheetMinZ = -Math.floor(totalFlatRows * 0.5) - 1;
  const flatRowOwner = new Map<number, { stepIndex: number; localRow: number; depthTiles: number }>();

  let flatCursorZ = flatSheetMinZ + totalFlatRows - 1; // foundation step starts at front (+Z)
  const stepFlatStartZ: number[] = [];

  depthLevels.forEach((_, depthIndex) => {
    const dTiles = stepDepthTilesList[depthIndex];
    stepFlatStartZ.push(flatCursorZ);
    for (let lr = 0; lr < dTiles; lr++) {
      const zInt = flatCursorZ - lr;
      flatRowOwner.set(zInt, { stepIndex: depthIndex, localRow: lr, depthTiles: dTiles });
    }
    flatCursorZ -= dTiles;
  });

  // Walk depths from bottom (0) to top, placing staircase step strips & stars
  depthLevels.forEach((depth, depthIndex) => {
    const group = (byDepth.get(depth) ?? []).slice();
    group.sort((a, b) => {
      const ca = clusterIndex.get(a.clusterId) ?? 0;
      const cb = clusterIndex.get(b.clusterId) ?? 0;
      if (ca !== cb) return ca - cb;
      const ha = hashString(a.node.id);
      const hb = hashString(b.node.id);
      if (ha !== hb) return ha - hb;
      return a.node.id.localeCompare(b.node.id);
    });

    const rowCount = Math.max(1, Math.ceil(group.length / MAX_PER_ROW));
    const depthTiles = stepDepthTilesList[depthIndex];
    const stepTopY = depthIndex * stepHeightY;
    const stepHomeY = stepTopY - STEP_SLAB_Y_OFFSET;
    const stepCenterZ = stairFrontZ - (depthTiles - 1) * 0.5 * TILE_PITCH;

    steps.push({
      depth,
      depthIndex,
      rowCount,
      widthTiles,
      depthTiles,
      y: stepHomeY,
      z: stepCenterZ,
    });

    minZ = Math.min(minZ, stepCenterZ - depthTiles * 0.5);
    maxZ = Math.max(maxZ, stepCenterZ + depthTiles * 0.5);

    const flatFront = stepFlatStartZ[depthIndex];
    const flatCenterZ = flatFront - (depthTiles - 1) * 0.5;

    for (let idx = 0; idx < group.length; idx++) {
      const rowInStep = Math.floor(idx / MAX_PER_ROW);
      const colInRow = idx % MAX_PER_ROW;
      const rowStart = rowInStep * MAX_PER_ROW;
      const itemsInRow = Math.min(MAX_PER_ROW, group.length - rowStart);

      const x = (colInRow - (itemsInRow - 1) * 0.5) * starSpacingX;
      const rowOffsetZ = ((rowCount - 1) * 0.5 - rowInStep) * rowSpacingZ;
      const rowLiftY = rowInStep * wrappedRowLiftY;
      const z = stepCenterZ + rowOffsetZ;
      const y = stepTopY + STAR_LIFT_ABOVE_STEP + rowLiftY;
      maxY = Math.max(maxY, y);

      const item = group[idx];
      const layoutNode: StaircaseNodeLayout = {
        nodeId: item.node.id,
        label: item.node.label,
        depth,
        depthIndex,
        rowInStep,
        colInRow,
        rowCountInStep: rowCount,
        x,
        y,
        z,
        flatX: x,
        flatY: BASE_SHEET_Y + 0.12,
        flatZ: flatCenterZ + (rowInStep - (rowCount - 1) * 0.5) * 0.85,
        isExternal: item.node.origin === "external",
      };

      nodes.push(layoutNode);
      byId[item.node.id] = layoutNode;
    }

    stairFrontZ = stairFrontZ - depthTiles - STAR_BASE_Z_GAP;
  });

  // Build ONE unified tile sheet covering the entire step-strip footprint + clean margin border
  const halfStepX = Math.floor(widthTiles * 0.5);
  const sheetHalfX = halfStepX + 2;
  const sheetMinZ = Math.min(-7, flatCursorZ - 1);
  const sheetMaxZ = Math.max(5, flatSheetMinZ + totalFlatRows + 1);
  const sheetCenterZ = (sheetMinZ + sheetMaxZ) * 0.5;

  const tiles: StaircaseTileData[] = [];
  let sheetMaxRadius = 0;

  for (let xInt = -sheetHalfX; xInt <= sheetHalfX; xInt++) {
    for (let zInt = sheetMinZ; zInt <= sheetMaxZ; zInt++) {
      const r = Math.hypot(xInt, zInt - sheetCenterZ);
      sheetMaxRadius = Math.max(sheetMaxRadius, r);

      const owner = flatRowOwner.get(zInt);
      const insideStripWidth = Math.abs(xInt) <= halfStepX;

      if (owner && insideStripWidth) {
        const step = steps[owner.stepIndex];
        const stepFrontZ = step.z + (owner.depthTiles - 1) * 0.5;
        tiles.push({
          flatX: xInt,
          flatY: BASE_SHEET_Y,
          flatZ: zInt,
          homeX: xInt,
          homeY: step.y,
          homeZ: stepFrontZ - owner.localRow,
          r,
          stepIndex: owner.stepIndex,
        });
      } else {
        tiles.push({
          flatX: xInt,
          flatY: BASE_SHEET_Y,
          flatZ: zInt,
          homeX: xInt,
          homeY: BASE_SHEET_Y,
          homeZ: zInt,
          r,
          stepIndex: -1,
        });
      }
    }
  }

  const centerY = maxY * 0.48;
  const centerZ = (minZ + maxZ) * 0.5;
  const isTall = depthLevels.length > 9 || maxY > 17;
  const introStaggerPerStep =
    depthLevels.length <= 7 ? 0.11 : Math.max(0.03, 0.78 / Math.max(1, depthLevels.length));
  // Intro timeline:
  //   0.0 - 2.3s : dull sheet + centre-out glowing ripple
  //   2.1 - 3.6s : tiled step strips lift out of the sheet into the staircase
  //   2.9 - 4.4s : stars spin out & rise from their steps
  const introEndSec = 2.9 + maxDepthIndex * introStaggerPerStep + 1.05;

  const halfXBound = Math.max(maxStepWidth * 0.5, sheetHalfX + 0.5);
  const fitHalfW = Math.max(maxStepWidth * 0.5 + 0.9, 8.2);
  const fitHalfH = isTall ? 7.6 : Math.max(5.5, (maxY + 1.2) * 0.56);
  const fitHalfD = isTall ? 9.5 : Math.max(5.8, (maxZ - minZ) * 0.52);

  return {
    nodes,
    byId,
    steps,
    tiles,
    center: [0, centerY, centerZ],
    maxDepthIndex,
    maxRowWidth: maxStepWidth,
    totalHeight: maxY,
    minX: -halfXBound,
    maxX: halfXBound,
    minZ,
    maxZ,
    minPanY: 0.8,
    maxPanY: Math.max(centerY, maxY - 0.6),
    isTall,
    sheetMaxRadius,
    introStaggerPerStep,
    introEndSec,
    defaultPolar: 0.68, // Higher isometric angle matching the approved preview
    fitHalfW,
    fitHalfH,
    fitHalfD,
  };
}
