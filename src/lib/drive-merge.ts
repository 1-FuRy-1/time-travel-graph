import type {
  ConceptProgressEntry,
  DriveExplanationsFile,
  DriveIndex,
  DriveProgressFile,
} from "@/types/drive";

function compareIsoTimestamps(a: string, b: string): number {
  const ta = Date.parse(a);
  const tb = Date.parse(b);
  if (Number.isFinite(ta) && Number.isFinite(tb) && ta !== tb) {
    return ta - tb;
  }
  return a.localeCompare(b);
}

/**
 * Last-Write-Wins merge for two timestamped concept progress entries.
 * Tie-breaks deterministically so concurrent updates converge cleanly.
 */
function pickNewerConceptEntry(
  remote: ConceptProgressEntry,
  local: ConceptProgressEntry
): ConceptProgressEntry {
  const cmp = compareIsoTimestamps(local.updatedAt, remote.updatedAt);
  if (cmp > 0) return local;
  if (cmp < 0) return remote;
  // On exact timestamp tie, prefer the latest local action on this device rather than biasing true
  return local;
}

export function getUnderstoodNodeIds(progress: DriveProgressFile): string[] {
  return Object.entries(progress.concepts)
    .filter(([, entry]) => entry.understood)
    .map(([nodeId]) => nodeId);
}

export function getUnderstoodCount(progress: DriveProgressFile): number {
  let count = 0;
  for (const entry of Object.values(progress.concepts)) {
    if (entry.understood) count += 1;
  }
  return count;
}

/**
 * Union-merges remote and local progress files using per-concept LWW timestamps.
 * Ensures both marking and unmarking sync properly across devices (laptop & phone).
 */
export function mergeProgressFiles(
  remote: DriveProgressFile | null,
  local: DriveProgressFile
): DriveProgressFile {
  if (!remote) {
    return local;
  }

  const mergedConcepts: Record<string, ConceptProgressEntry> = { ...remote.concepts };
  for (const [nodeId, localEntry] of Object.entries(local.concepts)) {
    const remoteEntry = mergedConcepts[nodeId];
    mergedConcepts[nodeId] = remoteEntry
      ? pickNewerConceptEntry(remoteEntry, localEntry)
      : localEntry;
  }

  const updatedAt =
    compareIsoTimestamps(remote.updatedAt, local.updatedAt) >= 0
      ? remote.updatedAt
      : local.updatedAt;

  return {
    schemaVersion: 1,
    graphId: local.graphId,
    updatedAt,
    concepts: mergedConcepts,
  };
}

/**
 * Union-merges remote and local index.json files by newer entry updatedAt (including deletedAt tombstones).
 */
export function mergeIndexFiles(remote: DriveIndex | null, local: DriveIndex): DriveIndex {
  if (!remote) {
    return local;
  }

  const mergedGraphs = { ...remote.graphs };
  for (const [id, localEntry] of Object.entries(local.graphs)) {
    const remoteEntry = mergedGraphs[id];
    if (!remoteEntry) {
      mergedGraphs[id] = localEntry;
      continue;
    }

    const remoteStamp = remoteEntry.deletedAt
      ? compareIsoTimestamps(remoteEntry.deletedAt, remoteEntry.updatedAt) >= 0
        ? remoteEntry.deletedAt
        : remoteEntry.updatedAt
      : remoteEntry.updatedAt;
    const localStamp = localEntry.deletedAt
      ? compareIsoTimestamps(localEntry.deletedAt, localEntry.updatedAt) >= 0
        ? localEntry.deletedAt
        : localEntry.updatedAt
      : localEntry.updatedAt;

    const cmp = compareIsoTimestamps(localStamp, remoteStamp);
    if (cmp >= 0) {
      mergedGraphs[id] = localEntry;
    }
  }

  const updatedAt =
    compareIsoTimestamps(remote.updatedAt, local.updatedAt) >= 0
      ? remote.updatedAt
      : local.updatedAt;

  return {
    schemaVersion: 1,
    folderId: local.folderId || remote.folderId,
    updatedAt,
    graphs: mergedGraphs,
  };
}

/**
 * Union-merges remote and local explanations_<id>.json entries maps so concurrent
 * explanation lookups across laptop and phone never overwrite each other.
 */
export function mergeExplanationsFiles(
  remote: DriveExplanationsFile | null,
  local: DriveExplanationsFile
): DriveExplanationsFile {
  if (!remote) {
    return local;
  }

  const entries = {
    ...remote.entries,
    ...local.entries,
  };

  const updatedAt =
    compareIsoTimestamps(remote.updatedAt, local.updatedAt) >= 0
      ? remote.updatedAt
      : local.updatedAt;

  return {
    schemaVersion: 1,
    graphId: local.graphId,
    updatedAt,
    entries,
  };
}

/**
 * Remaps progress node IDs using merge `nodeIdRedirects` (`droppedId -> keptId`).
 * On collision, keeps the entry with the newer `updatedAt` timestamp.
 */
export function remapProgressWithRedirects(
  progress: DriveProgressFile,
  nodeIdRedirects: Record<string, string>,
  nowIso = new Date().toISOString()
): DriveProgressFile {
  const resolveId = (id: string): string => {
    let current = id;
    const seen = new Set<string>();
    while (nodeIdRedirects[current] && !seen.has(current)) {
      seen.add(current);
      current = nodeIdRedirects[current];
    }
    return current;
  };

  const remapped: Record<string, ConceptProgressEntry> = {};
  for (const [nodeId, entry] of Object.entries(progress.concepts)) {
    const targetId = resolveId(nodeId);
    const existing = remapped[targetId];
    remapped[targetId] = existing ? pickNewerConceptEntry(existing, entry) : entry;
  }

  return {
    schemaVersion: 1,
    graphId: progress.graphId,
    updatedAt: nowIso,
    concepts: remapped,
  };
}

/**
 * Remaps or drops cached explanation keys affected by nodeIdRedirects after an attach merge.
 * Keys have the format `${targetNodeId}::${sortedKnownAncestorIds.join(",")}`.
 */
export function remapExplanationsWithRedirects(
  explanations: DriveExplanationsFile,
  nodeIdRedirects: Record<string, string>,
  nowIso = new Date().toISOString()
): DriveExplanationsFile {
  if (Object.keys(nodeIdRedirects).length === 0) {
    return explanations;
  }

  const resolveId = (id: string): string => {
    let current = id;
    const seen = new Set<string>();
    while (nodeIdRedirects[current] && !seen.has(current)) {
      seen.add(current);
      current = nodeIdRedirects[current];
    }
    return current;
  };

  const remappedEntries: DriveExplanationsFile["entries"] = {};
  for (const [rawKey, value] of Object.entries(explanations.entries)) {
    const sepIdx = rawKey.indexOf("::");
    if (sepIdx === -1) continue;

    const rawTarget = rawKey.slice(0, sepIdx);
    const rawKnown = rawKey.slice(sepIdx + 2);
    const mappedTarget = resolveId(rawTarget);
    const mappedKnown = rawKnown
      ? Array.from(new Set(rawKnown.split(",").filter(Boolean).map(resolveId))).sort()
      : [];

    const nextKey = `${mappedTarget}::${mappedKnown.join(",")}`;
    // Preserve existing canonical entry when target wasn't dropped
    if (!remappedEntries[nextKey] || rawTarget === mappedTarget) {
      remappedEntries[nextKey] = {
        ...value,
        targetNodeId: mappedTarget,
      };
    }
  }

  return {
    schemaVersion: 1,
    graphId: explanations.graphId,
    updatedAt: nowIso,
    entries: remappedEntries,
  };
}
