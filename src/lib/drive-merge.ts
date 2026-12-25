import type {
  ChatMessage,
  ConceptProgressEntry,
  DriveChatsFile,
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

  // Union-merge subject folders with the same LWW updatedAt/deletedAt semantics as graphs
  const hasFolders = Boolean(remote.folders || local.folders);
  let mergedFolders: DriveIndex["folders"] | undefined;
  if (hasFolders) {
    const folders = { ...(remote.folders ?? {}) };
    for (const [fid, localFolder] of Object.entries(local.folders ?? {})) {
      const remoteFolder = folders[fid];
      if (!remoteFolder) {
        folders[fid] = localFolder;
        continue;
      }
      const remoteStamp = remoteFolder.deletedAt
        ? compareIsoTimestamps(remoteFolder.deletedAt, remoteFolder.updatedAt) >= 0
          ? remoteFolder.deletedAt
          : remoteFolder.updatedAt
        : remoteFolder.updatedAt;
      const localStamp = localFolder.deletedAt
        ? compareIsoTimestamps(localFolder.deletedAt, localFolder.updatedAt) >= 0
          ? localFolder.deletedAt
          : localFolder.updatedAt
        : localFolder.updatedAt;
      if (compareIsoTimestamps(localStamp, remoteStamp) >= 0) {
        folders[fid] = localFolder;
      }
    }
    mergedFolders = folders;
  }

  return {
    schemaVersion: 1,
    folderId: local.folderId || remote.folderId,
    updatedAt,
    graphs: mergedGraphs,
    ...(mergedFolders ? { folders: mergedFolders } : {}),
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

  const entries: DriveExplanationsFile["entries"] = { ...remote.entries };
  for (const [key, localEntry] of Object.entries(local.entries)) {
    const remoteEntry = entries[key];
    if (!remoteEntry) {
      entries[key] = localEntry;
      continue;
    }
    const localTs = localEntry.savedAt ?? "";
    const remoteTs = remoteEntry.savedAt ?? "";
    if (!localTs && remoteTs) {
      // Keep remote entry that has an explicit newer timestamp
      entries[key] = remoteEntry;
    } else if (localTs && remoteTs && compareIsoTimestamps(localTs, remoteTs) < 0) {
      entries[key] = remoteEntry;
    } else {
      entries[key] = localEntry;
    }
  }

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

function mergeChatMessageLists(
  remoteList: ChatMessage[] = [],
  localList: ChatMessage[] = []
): ChatMessage[] {
  const byId = new Map<string, ChatMessage>();
  for (const msg of remoteList) {
    byId.set(msg.id, msg);
  }
  for (const msg of localList) {
    if (!byId.has(msg.id)) {
      byId.set(msg.id, msg);
    }
  }
  return Array.from(byId.values()).sort((a, b) => {
    const cmp = compareIsoTimestamps(a.createdAt, b.createdAt);
    if (cmp !== 0) return cmp;
    if (a.role !== b.role) return a.role === "user" ? -1 : 1;
    return a.id.localeCompare(b.id);
  });
}

/**
 * Union-merges remote and local chats_<id>.json files per concept by message ID.
 * Never deletes earlier messages from either side so partial/failed saves or concurrent
 * tabs never erase chat history.
 */
export function mergeChatsFiles(
  remote: DriveChatsFile | null,
  local: DriveChatsFile
): DriveChatsFile {
  if (!remote) {
    return local;
  }

  const conceptIds = new Set<string>([
    ...Object.keys(remote.concepts),
    ...Object.keys(local.concepts),
  ]);
  const mergedConcepts: Record<string, ChatMessage[]> = {};
  for (const conceptId of conceptIds) {
    const list = mergeChatMessageLists(remote.concepts[conceptId], local.concepts[conceptId]);
    if (list.length > 0) {
      mergedConcepts[conceptId] = list;
    }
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
 * Remaps per-concept chat histories after an attach merge using `nodeIdRedirects`,
 * unioning histories when two concepts merge without dropping any message.
 */
export function remapChatsWithRedirects(
  chats: DriveChatsFile,
  nodeIdRedirects: Record<string, string>,
  nowIso = new Date().toISOString()
): DriveChatsFile {
  if (Object.keys(nodeIdRedirects).length === 0) {
    return chats;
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

  const remapped: Record<string, ChatMessage[]> = {};
  for (const [conceptId, list] of Object.entries(chats.concepts)) {
    const targetId = resolveId(conceptId);
    remapped[targetId] = mergeChatMessageLists(remapped[targetId], list);
  }

  return {
    schemaVersion: 1,
    graphId: chats.graphId,
    updatedAt: nowIso,
    concepts: remapped,
  };
}
