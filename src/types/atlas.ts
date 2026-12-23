export interface AtlasNodeLayout {
  nodeId: string;
  clusterId: string;
  x: number;
  y: number;
  z: number;
  radius: number;
  angle: number;
  depth: number;
  /** Platform grid coordinate (0..gridSize-1) for square-platform layout */
  gx?: number;
  gz?: number;
  /** Radial distance from platform center in world units */
  radialDist?: number;
}

export interface PlatformTile {
  index: number;
  /** World X offset relative to platform center */
  x: number;
  /** World Z offset relative to platform center */
  z: number;
  /** Resting split Y plane (depth * yStep) */
  baseY: number;
  /** Compact platform ordinal (0 = bottom) */
  depthIndex: number;
  /** Actual topological depth value */
  depth: number;
  gx: number;
  gz: number;
  /** Distance from center (0,0) in world units */
  radialDist: number;
  isConcept: boolean;
  isExternal: boolean;
  nodeId: string | null;
  /** Subtle deterministic height variation for architectural glass feel */
  heightFactor: number;
  /** Subtle per-tile phase variation (0..1) */
  shimmerSeed: number;
}

export interface PlatformLayoutResult {
  positions: Record<string, AtlasNodeLayout>;
  tiles: PlatformTile[];
  conceptTiles: PlatformTile[];
  depthLevels: number[];
  gridSize: number;
  gridWorldSize: number;
  yStep: number;
  maxDepth: number;
  maxRadius: number;
  totalHeight: number;
}

export interface AtlasLayoutResult {
  positions: Record<string, AtlasNodeLayout>;
  maxRadius: number;
  maxDepth: number;
}

export interface AtlasViewState {
  viewMode: "tower" | "list";
  selectedNodeId: string | null;
  hoveredNodeId: string | null;
  understoodNodeIds: string[];
}

export interface SyncPayload {
  docId: string;
  fingerprint: string;
  bitmask: string;
}
