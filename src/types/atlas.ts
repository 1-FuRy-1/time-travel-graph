export interface AtlasNodeLayout {
  nodeId: string;
  clusterId: string;
  x: number;
  y: number;
  z: number;
  radius: number;
  angle: number;
  depth: number;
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
