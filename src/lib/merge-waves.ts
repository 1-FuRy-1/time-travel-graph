import type { MergeGraphInput, MergeResponse } from "@/types/drive";
import type { ConceptGraph } from "@/types/graph";

export const DEFAULT_MERGE_WAVE_SIZE = 16;

export interface MergeWaveResult {
  graph: ConceptGraph;
  nodeIdRedirects: Record<string, string>;
  waveCount: number;
}

export interface CachedMergeWave {
  graph: ConceptGraph;
  redirects: Record<string, string>;
}

function composeRedirects(
  prev: Record<string, string>,
  next: Record<string, string>
): Record<string, string> {
  const out: Record<string, string> = {};
  const resolve = (id: string): string => {
    let current = id;
    const seen = new Set<string>();
    while (next[current] && !seen.has(current)) {
      seen.add(current);
      current = next[current];
    }
    return current;
  };
  for (const [oldId, midId] of Object.entries(prev)) {
    out[oldId] = resolve(midId);
  }
  for (const [droppedId, keptId] of Object.entries(next)) {
    out[droppedId] = resolve(keptId);
  }
  return out;
}

/**
 * Merges an arbitrary number of extracted chunk graphs in bounded waves (default <= 16 graphs per
 * `/api/merge` call) so 200-page PDFs (including dense char-split runs > 16 chunks) never hit
 * `MAX_MERGE_DOCS` or prompt size limits.
 *
 * - Wave 1 uses `combine` (for new graphs) or `attach` (with `baseGraph` at index 0).
 * - Wave 2+ always uses `attach` with the previous wave's merged graph at index 0 so surviving
 *   node IDs and `sourceChunkIds` are never double-prefixed.
 * - Completed waves are stored in `completedWaves` so in-modal retries skip already-merged waves.
 */
export async function mergeGraphsInWaves(params: {
  mode: "combine" | "attach";
  baseGraph?: MergeGraphInput;
  sliceGraphs: MergeGraphInput[];
  waveSize?: number;
  completedWaves?: Map<string, CachedMergeWave>;
  onWaveStart?: (waveIndex: number, totalWaves: number, graphCount: number) => void;
  postMerge: (body: { mode: "combine" | "attach"; graphs: MergeGraphInput[] }, label: string) => Promise<MergeResponse>;
}): Promise<MergeWaveResult> {
  const { mode, baseGraph, sliceGraphs, completedWaves, onWaveStart, postMerge } = params;
  const waveSize = Math.max(2, Math.min(params.waveSize ?? DEFAULT_MERGE_WAVE_SIZE, DEFAULT_MERGE_WAVE_SIZE));

  if (sliceGraphs.length === 0) {
    throw new Error("No extracted graphs available to merge.");
  }

  if (mode === "combine" && sliceGraphs.length === 1) {
    const only = sliceGraphs[0];
    return {
      graph: {
        nodes: only.nodes.map((n) => ({ ...n, depth: n.depth ?? 0 })),
        edges: only.edges.map((e) => ({ ...e })),
      },
      nodeIdRedirects: {},
      waveCount: 0,
    };
  }

  // Partition slice graphs into waves respecting waveSize (leaving slot 0 for existing/accumulator graph)
  const waves: Array<{ waveMode: "combine" | "attach"; slices: MergeGraphInput[] }> = [];
  let cursor = 0;

  if (mode === "combine") {
    const first = sliceGraphs.slice(0, waveSize);
    waves.push({ waveMode: "combine", slices: first });
    cursor = first.length;
  } else {
    if (!baseGraph) {
      throw new Error("Missing base graph for attach merge.");
    }
    const first = sliceGraphs.slice(0, waveSize - 1);
    waves.push({ waveMode: "attach", slices: first });
    cursor = first.length;
  }

  while (cursor < sliceGraphs.length) {
    const nextSlices = sliceGraphs.slice(cursor, cursor + waveSize - 1);
    waves.push({ waveMode: "attach", slices: nextSlices });
    cursor += nextSlices.length;
  }

  let currentGraph: ConceptGraph | null = null;
  let allRedirects: Record<string, string> = {};
  const accId = baseGraph?.id ?? sliceGraphs[0].id;
  const accTitle = baseGraph?.title ?? sliceGraphs[0].title;

  for (let i = 0; i < waves.length; i++) {
    const wave = waves[i];
    const waveKey = `${mode}:w${i}:${wave.slices.map((s) => s.id).join(",")}`;
    const cachedWave = completedWaves?.get(waveKey);

    if (cachedWave) {
      currentGraph = cachedWave.graph;
      allRedirects = composeRedirects(allRedirects, cachedWave.redirects);
      continue;
    }

    const graphsForWave: MergeGraphInput[] =
      wave.waveMode === "combine"
        ? wave.slices
        : [
            currentGraph
              ? {
                  id: accId,
                  title: accTitle,
                  nodes: currentGraph.nodes,
                  edges: currentGraph.edges,
                }
              : baseGraph!,
            ...wave.slices,
          ];

    onWaveStart?.(i + 1, waves.length, graphsForWave.length);
    const label = waves.length > 1 ? `Merge wave ${i + 1}/${waves.length}` : mode === "attach" ? "Attach merge" : "Chunk merge";
    const merged = await postMerge({ mode: wave.waveMode, graphs: graphsForWave }, label);

    completedWaves?.set(waveKey, {
      graph: merged.mergedGraph,
      redirects: merged.nodeIdRedirects,
    });
    currentGraph = merged.mergedGraph;
    allRedirects = composeRedirects(allRedirects, merged.nodeIdRedirects);
  }

  return {
    graph: currentGraph!,
    nodeIdRedirects: allRedirects,
    waveCount: waves.length,
  };
}
