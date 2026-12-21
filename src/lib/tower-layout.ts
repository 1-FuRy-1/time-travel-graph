import { TOWER_GEOMETRY } from "@/styles/atlas-tokens";
import type { AtlasLayoutResult, AtlasNodeLayout } from "@/types/atlas";
import type { StoredDocument } from "@/types/graph";

function hashString(str: string): number {
  let hash = 2166136261;
  for (let i = 0; i < str.length; i++) {
    hash ^= str.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

/**
 * Deterministic 3D inverted-cone tower layout:
 * - Foundations (depth 0) sit at the bottom (y = 0).
 * - Height grows with topological depth: y = depth * yStep.
 * - Ring radius grows with height: r = r0 + depth * rStep (r0 > 0).
 * - Angle groups concepts by deterministic topic cluster (primary source sectionTitle).
 */
export function computeTowerLayout(doc: StoredDocument): AtlasLayoutResult {
  const chunkSectionById = new Map<string, string>();
  for (const chunk of doc.chunks) {
    chunkSectionById.set(chunk.id, chunk.sectionTitle);
  }

  const byDepth = new Map<number, Array<{ id: string; clusterId: string }>>();
  let maxDepth = 0;

  for (const node of doc.graph.nodes) {
    maxDepth = Math.max(maxDepth, node.depth);
    const firstChunkId = node.sourceChunkIds[0];
    const clusterId = (firstChunkId && chunkSectionById.get(firstChunkId)) || "General";

    const list = byDepth.get(node.depth) ?? [];
    list.push({ id: node.id, clusterId });
    byDepth.set(node.depth, list);
  }

  // Deterministic global cluster ordering for angular consistency across rings
  const clusterOrder = Array.from(
    new Set(
      Array.from(byDepth.values())
        .flat()
        .map((item) => item.clusterId)
    )
  ).sort((a, b) => a.localeCompare(b));

  const clusterIndex = new Map<string, number>();
  clusterOrder.forEach((cid, idx) => clusterIndex.set(cid, idx));
  const totalClusters = Math.max(clusterOrder.length, 1);

  const positions: Record<string, AtlasNodeLayout> = {};
  const { innerRadius, radiusStep, yStep } = TOWER_GEOMETRY;
  const maxRadius = innerRadius + maxDepth * radiusStep;

  for (const [depth, items] of byDepth.entries()) {
    // Sort deterministically by cluster sector, then node ID
    items.sort((a, b) => {
      const ca = clusterIndex.get(a.clusterId) ?? 0;
      const cb = clusterIndex.get(b.clusterId) ?? 0;
      if (ca !== cb) return ca - cb;
      const ha = hashString(a.id);
      const hb = hashString(b.id);
      if (ha !== hb) return ha - hb;
      return a.id.localeCompare(b.id);
    });

    const r = innerRadius + depth * radiusStep;
    const y = depth * yStep;
    const ringCount = items.length;

    // Slight base offset per depth derived from cluster average keeps related nodes aligned vertically
    const baseOffset = (depth % 2) * (Math.PI / Math.max(ringCount * 2, 6));

    items.forEach((item, idx) => {
      const cIdx = clusterIndex.get(item.clusterId) ?? 0;
      const clusterAngle = (cIdx / totalClusters) * Math.PI * 2;
      const slotAngle = baseOffset + (idx / ringCount) * Math.PI * 2;
      // Blend toward cluster sector while guaranteeing even angular spacing around the ring
      const angle = ringCount <= 2 ? clusterAngle + idx * Math.PI : slotAngle;

      positions[item.id] = {
        nodeId: item.id,
        clusterId: item.clusterId,
        x: Math.cos(angle) * r,
        y,
        z: Math.sin(angle) * r,
        radius: r,
        angle,
        depth,
      };
    });
  }

  return { positions, maxRadius, maxDepth };
}
