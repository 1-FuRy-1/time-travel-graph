"use client";

import {
  getUnderstoodCount,
  mergeChatsFiles,
  mergeExplanationsFiles,
  mergeIndexFiles,
  mergeProgressFiles,
  remapChatsWithRedirects,
  remapExplanationsWithRedirects,
  remapProgressWithRedirects,
} from "@/lib/drive-merge";
import {
  createAppDataJsonFile,
  createJsonFile,
  deleteDriveFile,
  downloadJsonFile,
  DriveApiError,
  listAppDataFilesByName,
  listAppFilesInFolder,
  updateJsonFile,
  verifyFolderAccessible,
} from "@/lib/drive/client";
import {
  DRIVE_GEMINI_KEY_FILENAME,
  DRIVE_GROQ_KEY_FILENAME,
  DriveChatsFileSchema,
  DriveExplanationsFileSchema,
  DriveGeminiKeyFileSchema,
  DriveGroqKeyFileSchema,
  DriveGraphFileSchema,
  DriveIndexSchema,
  DriveProgressFileSchema,
  type DriveChatsFile,
  type DriveExplanationsFile,
  type DriveGeminiKeyFile,
  type DriveGroqKeyFile,
  type DriveGraphFile,
  type DriveIndex,
  type DriveIndexGraphEntry,
  type DriveProgressFile,
  type SourcePdfMeta,
} from "@/types/drive";
import type { ConceptGraph, DocumentChunk } from "@/types/graph";

export function makeEmptyIndex(folderId: string): DriveIndex {
  return {
    schemaVersion: 1,
    folderId,
    updatedAt: new Date().toISOString(),
    graphs: {},
  };
}

export function makeEmptyProgress(graphId: string): DriveProgressFile {
  return {
    schemaVersion: 1,
    graphId,
    updatedAt: new Date().toISOString(),
    concepts: {},
  };
}

export function makeEmptyExplanations(graphId: string): DriveExplanationsFile {
  return {
    schemaVersion: 1,
    graphId,
    updatedAt: new Date().toISOString(),
    entries: {},
  };
}

export function makeEmptyChats(graphId: string): DriveChatsFile {
  return {
    schemaVersion: 1,
    graphId,
    updatedAt: new Date().toISOString(),
    concepts: {},
  };
}

export async function createInitialIndexFile(
  folderId: string
): Promise<{ fileId: string; index: DriveIndex }> {
  const index = makeEmptyIndex(folderId);
  const meta = await createJsonFile({
    name: "index.json",
    folderId,
    data: index,
    appProperties: { role: "index" },
  });
  return { fileId: meta.id, index };
}

export async function loadIndexFile(fileId: string): Promise<DriveIndex> {
  const index = await downloadJsonFile(fileId, DriveIndexSchema);
  await verifyFolderAccessible(index.folderId);
  return index;
}

/**
 * Read-Merge-Write for index.json so concurrent updates across laptop and phone never overwrite.
 */
export async function saveIndexMerged(indexFileId: string, local: DriveIndex): Promise<DriveIndex> {
  let remote: DriveIndex | null = null;
  try {
    remote = await downloadJsonFile(indexFileId, DriveIndexSchema);
  } catch (err) {
    if (err instanceof DriveApiError && err.code === "CORRUPT_JSON") {
      remote = null;
    } else if (err instanceof DriveApiError && err.code === "FILE_NOT_FOUND") {
      throw err;
    } else {
      throw err;
    }
  }

  const merged = mergeIndexFiles(remote, {
    ...local,
    updatedAt: new Date().toISOString(),
  });
  await updateJsonFile(indexFileId, merged);
  return merged;
}

/**
 * Read-Merge-Write for progress_<id>.json with per-concept LWW timestamps.
 */
export async function saveProgressMerged(
  progressFileId: string,
  local: DriveProgressFile
): Promise<DriveProgressFile> {
  let remote: DriveProgressFile | null = null;
  try {
    remote = await downloadJsonFile(progressFileId, DriveProgressFileSchema);
  } catch (err) {
    if (err instanceof DriveApiError && err.code === "CORRUPT_JSON") {
      remote = null;
    } else {
      throw err;
    }
  }

  const merged = mergeProgressFiles(remote, {
    ...local,
    updatedAt: new Date().toISOString(),
  });
  if (process.env.NODE_ENV !== "production") {
    console.debug("[drive-progress-sync]", {
      progressFileId,
      remoteCount: remote ? Object.keys(remote.concepts).length : 0,
      localCount: Object.keys(local.concepts).length,
      mergedCount: Object.keys(merged.concepts).length,
      mergedUpdatedAt: merged.updatedAt,
    });
  }
  await updateJsonFile(progressFileId, merged);
  return merged;
}

/**
 * Read-Merge-Write for explanations_<id>.json so concurrent explanation lookups union cleanly.
 */
export async function saveExplanationsMerged(
  explanationsFileId: string,
  local: DriveExplanationsFile
): Promise<DriveExplanationsFile> {
  let remote: DriveExplanationsFile | null = null;
  try {
    remote = await downloadJsonFile(explanationsFileId, DriveExplanationsFileSchema);
  } catch (err) {
    if (err instanceof DriveApiError && err.code === "CORRUPT_JSON") {
      remote = null;
    } else {
      throw err;
    }
  }

  const merged = mergeExplanationsFiles(remote, {
    ...local,
    updatedAt: new Date().toISOString(),
  });
  await updateJsonFile(explanationsFileId, merged);
  return merged;
}

/**
 * Read-Merge-Write for chats_<id>.json.
 * Strictly fails without overwriting if downloading remote throws ANY error (including
 * CORRUPT_JSON) so a failed or partial read/save can never erase earlier chat history.
 */
export async function saveChatsMerged(
  chatsFileId: string,
  local: DriveChatsFile
): Promise<DriveChatsFile> {
  const remote = await downloadJsonFile(chatsFileId, DriveChatsFileSchema);
  const merged = mergeChatsFiles(remote, {
    ...local,
    updatedAt: new Date().toISOString(),
  });
  await updateJsonFile(chatsFileId, merged);
  return merged;
}

/**
 * Ensures a chats_<id>.json file exists for an older graph lacking `chatsFileId`.
 * Checks existing `role=chats` files in the folder first so concurrent tabs do not duplicate it.
 */
export async function ensureChatsFileForGraph(params: {
  folderId: string;
  indexFileId: string;
  currentIndex: DriveIndex;
  entry: DriveIndexGraphEntry;
  initialChats: DriveChatsFile;
}): Promise<{ chatsFileId: string; index: DriveIndex; entry: DriveIndexGraphEntry; chats: DriveChatsFile }> {
  const { folderId, indexFileId, currentIndex, entry, initialChats } = params;

  if (entry.chatsFileId) {
    const merged = await saveChatsMerged(entry.chatsFileId, initialChats);
    return { chatsFileId: entry.chatsFileId, index: currentIndex, entry, chats: merged };
  }

  const existingChatsFiles = await listAppFilesInFolder(folderId, "chats");
  const match = existingChatsFiles.find((f) => f.appProperties?.graphId === entry.id);

  let chatsFileId: string;
  let savedChats: DriveChatsFile;
  if (match) {
    chatsFileId = match.id;
    savedChats = await saveChatsMerged(chatsFileId, initialChats);
  } else {
    const fileStem = cleanGraphFileStem(entry.id);
    const meta = await createJsonFile({
      name: `chats_${fileStem}.json`,
      folderId,
      data: initialChats,
      appProperties: { role: "chats", graphId: entry.id },
    });
    chatsFileId = meta.id;
    savedChats = initialChats;
  }

  const now = new Date().toISOString();
  const updatedEntry: DriveIndexGraphEntry = {
    ...entry,
    chatsFileId,
    updatedAt: now,
  };
  const nextIndex = await saveIndexMerged(indexFileId, {
    ...currentIndex,
    updatedAt: now,
    graphs: {
      ...currentIndex.graphs,
      [entry.id]: updatedEntry,
    },
  });

  return { chatsFileId, index: nextIndex, entry: updatedEntry, chats: savedChats };
}

/**
 * Deletes a graph's chat file(s) from Google Drive and then marks the graph deleted in index.json.
 * Source PDFs remain untouched. Fails before hiding the graph if chat deletion fails.
 */
export async function deleteGraphAndChatsFromDrive(params: {
  folderId: string;
  indexFileId: string;
  currentIndex: DriveIndex;
  entry: DriveIndexGraphEntry;
}): Promise<DriveIndex> {
  const { folderId, indexFileId, currentIndex, entry } = params;
  const chatIds = new Set<string>();
  if (entry.chatsFileId) {
    chatIds.add(entry.chatsFileId);
  }

  const folderChatFiles = await listAppFilesInFolder(folderId, "chats");
  for (const file of folderChatFiles) {
    if (file.appProperties?.graphId === entry.id) {
      chatIds.add(file.id);
    }
  }

  for (const chatId of chatIds) {
    await deleteDriveFile(chatId);
  }

  const now = new Date().toISOString();
  return saveIndexMerged(indexFileId, {
    ...currentIndex,
    updatedAt: now,
    graphs: {
      ...currentIndex.graphs,
      [entry.id]: {
        ...entry,
        updatedAt: now,
        deletedAt: now,
      },
    },
  });
}

export async function loadGraphBundle(entry: DriveIndexGraphEntry): Promise<{
  graphFile: DriveGraphFile;
  explanationsFile: DriveExplanationsFile;
  progressFile: DriveProgressFile;
  chatsFile: DriveChatsFile;
  chatsCorrupt: boolean;
  warnings: Array<{ file: "explanations" | "progress" | "chats"; message: string }>;
}> {
  const warnings: Array<{ file: "explanations" | "progress" | "chats"; message: string }> = [];

  const graphFile = await downloadJsonFile(entry.graphFileId, DriveGraphFileSchema);

  let explanationsFile: DriveExplanationsFile;
  try {
    explanationsFile = await downloadJsonFile(
      entry.explanationsFileId,
      DriveExplanationsFileSchema
    );
  } catch (err) {
    if (err instanceof DriveApiError && err.code === "CORRUPT_JSON") {
      warnings.push({
        file: "explanations",
        message: "Cached explanations file was corrupted; starting fresh without touching your graph.",
      });
      explanationsFile = makeEmptyExplanations(entry.id);
    } else {
      throw err;
    }
  }

  let progressFile: DriveProgressFile;
  try {
    progressFile = await downloadJsonFile(entry.progressFileId, DriveProgressFileSchema);
  } catch (err) {
    if (err instanceof DriveApiError && err.code === "CORRUPT_JSON") {
      warnings.push({
        file: "progress",
        message: "Progress file was corrupted; you can reset progress without losing your graph.",
      });
      progressFile = makeEmptyProgress(entry.id);
    } else {
      throw err;
    }
  }

  let chatsFile: DriveChatsFile = makeEmptyChats(entry.id);
  let chatsCorrupt = false;
  if (entry.chatsFileId) {
    try {
      chatsFile = await downloadJsonFile(entry.chatsFileId, DriveChatsFileSchema);
    } catch (err) {
      if (err instanceof DriveApiError && err.code === "CORRUPT_JSON") {
        chatsCorrupt = true;
        warnings.push({
          file: "chats",
          message:
            "Study chat file could not be read cleanly; keeping it untouched on Drive so earlier messages are not overwritten.",
        });
        chatsFile = makeEmptyChats(entry.id);
      } else {
        throw err;
      }
    }
  }

  return { graphFile, explanationsFile, progressFile, chatsFile, chatsCorrupt, warnings };
}

function cleanGraphFileStem(graphId: string): string {
  return graphId.startsWith("graph_") ? graphId.slice("graph_".length) : graphId;
}

export async function createGraphBundleInDrive(params: {
  folderId: string;
  indexFileId: string;
  currentIndex: DriveIndex;
  graphId: string;
  title: string;
  sourcePdf: SourcePdfMeta;
  chunks: DocumentChunk[];
  graph: ConceptGraph;
}): Promise<{ index: DriveIndex; entry: DriveIndexGraphEntry }> {
  const now = new Date().toISOString();
  const { folderId, indexFileId, currentIndex, graphId, title, sourcePdf, chunks, graph } = params;

  const graphData: DriveGraphFile = {
    schemaVersion: 1,
    id: graphId,
    title,
    sourcePdfs: [sourcePdf],
    chunks,
    graph,
    createdAt: now,
    updatedAt: now,
  };
  const explanationsData = makeEmptyExplanations(graphId);
  const progressData = makeEmptyProgress(graphId);
  const chatsData = makeEmptyChats(graphId);

  const fileStem = cleanGraphFileStem(graphId);
  const [graphMeta, explanationsMeta, progressMeta, chatsMeta] = await Promise.all([
    createJsonFile({
      name: `graph_${fileStem}.json`,
      folderId,
      data: graphData,
      appProperties: { role: "graph", graphId },
    }),
    createJsonFile({
      name: `explanations_${fileStem}.json`,
      folderId,
      data: explanationsData,
      appProperties: { role: "explanations", graphId },
    }),
    createJsonFile({
      name: `progress_${fileStem}.json`,
      folderId,
      data: progressData,
      appProperties: { role: "progress", graphId },
    }),
    createJsonFile({
      name: `chats_${fileStem}.json`,
      folderId,
      data: chatsData,
      appProperties: { role: "chats", graphId },
    }),
  ]);

  const entry: DriveIndexGraphEntry = {
    id: graphId,
    title,
    graphFileId: graphMeta.id,
    explanationsFileId: explanationsMeta.id,
    progressFileId: progressMeta.id,
    chatsFileId: chatsMeta.id,
    sourcePdfs: [sourcePdf],
    nodeCount: graph.nodes.length,
    understoodCount: 0,
    updatedAt: now,
  };

  const nextIndex = await saveIndexMerged(indexFileId, {
    ...currentIndex,
    updatedAt: now,
    graphs: {
      ...currentIndex.graphs,
      [graphId]: entry,
    },
  });

  return { index: nextIndex, entry };
}

/**
 * Saves an attached PDF slice into an existing graph bundle:
 * - Writes updated graph_<id>.json
 * - Remaps & read-merge-writes progress_<id>.json and explanations_<id>.json using nodeIdRedirects
 * - Read-merge-writes index.json with refreshed metadata & understoodCount
 */
export async function saveAttachedSliceBundle(params: {
  indexFileId: string;
  currentIndex: DriveIndex;
  entry: DriveIndexGraphEntry;
  existingGraphFile: DriveGraphFile;
  newSourcePdf: SourcePdfMeta;
  mergedGraph: ConceptGraph;
  prefixedNewChunks: DocumentChunk[];
  nodeIdRedirects: Record<string, string>;
}): Promise<{ index: DriveIndex; entry: DriveIndexGraphEntry }> {
  const {
    indexFileId,
    currentIndex,
    entry,
    existingGraphFile,
    newSourcePdf,
    mergedGraph,
    prefixedNewChunks,
    nodeIdRedirects,
  } = params;

  const now = new Date().toISOString();

  // 1. Read current progress & explanations from Drive before remapping
  const [remoteProgress, remoteExplanations] = await Promise.all([
    downloadJsonFile(entry.progressFileId, DriveProgressFileSchema).catch((err) => {
      if (err instanceof DriveApiError && err.code === "CORRUPT_JSON") {
        return makeEmptyProgress(entry.id);
      }
      throw err;
    }),
    downloadJsonFile(entry.explanationsFileId, DriveExplanationsFileSchema).catch((err) => {
      if (err instanceof DriveApiError && err.code === "CORRUPT_JSON") {
        return makeEmptyExplanations(entry.id);
      }
      throw err;
    }),
  ]);

  const remappedProgress = remapProgressWithRedirects(remoteProgress, nodeIdRedirects, now);
  const remappedExplanations = remapExplanationsWithRedirects(
    remoteExplanations,
    nodeIdRedirects,
    now
  );

  // 2. Write updated graph_<id>.json (existing + prefixed new chunks, merged DAG)
  const updatedGraphFile: DriveGraphFile = {
    schemaVersion: 1,
    id: existingGraphFile.id,
    title: existingGraphFile.title,
    sourcePdfs: [...existingGraphFile.sourcePdfs, newSourcePdf],
    chunks: [...existingGraphFile.chunks, ...prefixedNewChunks],
    graph: mergedGraph,
    createdAt: existingGraphFile.createdAt,
    updatedAt: now,
  };

  const saves: Promise<unknown>[] = [
    updateJsonFile(entry.graphFileId, updatedGraphFile),
    saveProgressMerged(entry.progressFileId, remappedProgress),
    saveExplanationsMerged(entry.explanationsFileId, remappedExplanations),
  ];

  // Remap chats_<id>.json when present and readable (never overwrite a corrupt chat file)
  if (entry.chatsFileId && Object.keys(nodeIdRedirects).length > 0) {
    try {
      const remoteChats = await downloadJsonFile(entry.chatsFileId, DriveChatsFileSchema);
      const remappedChats = remapChatsWithRedirects(remoteChats, nodeIdRedirects, now);
      saves.push(updateJsonFile(entry.chatsFileId, remappedChats));
    } catch (err) {
      if (!(err instanceof DriveApiError && err.code === "CORRUPT_JSON")) {
        throw err;
      }
    }
  }

  await Promise.all(saves);

  const updatedEntry: DriveIndexGraphEntry = {
    ...entry,
    sourcePdfs: updatedGraphFile.sourcePdfs,
    nodeCount: mergedGraph.nodes.length,
    understoodCount: getUnderstoodCount(remappedProgress),
    updatedAt: now,
  };

  const nextIndex = await saveIndexMerged(indexFileId, {
    ...currentIndex,
    updatedAt: now,
    graphs: {
      ...currentIndex.graphs,
      [entry.id]: updatedEntry,
    },
  });

  return { index: nextIndex, entry: updatedEntry };
}

/**
 * Rebuilds a corrupt/missing index.json by scanning all Star Atlas graph files inside `folderId`.
 */
export async function rebuildIndexFromFolder(
  folderId: string,
  existingIndexFileId?: string
): Promise<{ fileId: string; index: DriveIndex }> {
  await verifyFolderAccessible(folderId);
  const files = await listAppFilesInFolder(folderId);

  const graphsById = new Map<string, string>();
  const explanationsById = new Map<string, string>();
  const progressById = new Map<string, string>();
  const chatsById = new Map<string, string>();

  for (const file of files) {
    const role = file.appProperties?.role;
    const graphId = file.appProperties?.graphId;
    if (!graphId) continue;
    if (role === "graph") graphsById.set(graphId, file.id);
    if (role === "explanations") explanationsById.set(graphId, file.id);
    if (role === "progress") progressById.set(graphId, file.id);
    if (role === "chats") chatsById.set(graphId, file.id);
  }

  const now = new Date().toISOString();
  const graphs: Record<string, DriveIndexGraphEntry> = {};

  for (const [graphId, graphFileId] of graphsById.entries()) {
    try {
      const graphFile = await downloadJsonFile(graphFileId, DriveGraphFileSchema);

      const fileStem = cleanGraphFileStem(graphId);
      let explanationsFileId = explanationsById.get(graphId);
      if (!explanationsFileId) {
        const meta = await createJsonFile({
          name: `explanations_${fileStem}.json`,
          folderId,
          data: makeEmptyExplanations(graphId),
          appProperties: { role: "explanations", graphId },
        });
        explanationsFileId = meta.id;
      }

      let progressFileId = progressById.get(graphId);
      let understoodCount = 0;
      if (!progressFileId) {
        const meta = await createJsonFile({
          name: `progress_${fileStem}.json`,
          folderId,
          data: makeEmptyProgress(graphId),
          appProperties: { role: "progress", graphId },
        });
        progressFileId = meta.id;
      } else {
        try {
          const prog = await downloadJsonFile(progressFileId, DriveProgressFileSchema);
          understoodCount = getUnderstoodCount(prog);
        } catch {
          understoodCount = 0;
        }
      }

      graphs[graphId] = {
        id: graphId,
        title: graphFile.title,
        graphFileId,
        explanationsFileId,
        progressFileId,
        chatsFileId: chatsById.get(graphId),
        sourcePdfs: graphFile.sourcePdfs,
        nodeCount: graphFile.graph.nodes.length,
        understoodCount,
        updatedAt: graphFile.updatedAt || now,
      };
    } catch {
      // Skip unreadable individual graph files during rebuild
    }
  }

  const rebuilt: DriveIndex = {
    schemaVersion: 1,
    folderId,
    updatedAt: now,
    graphs,
  };

  if (existingIndexFileId) {
    await updateJsonFile(existingIndexFileId, rebuilt);
    return { fileId: existingIndexFileId, index: rebuilt };
  }

  const meta = await createJsonFile({
    name: "index.json",
    folderId,
    data: rebuilt,
    appProperties: { role: "index" },
  });
  return { fileId: meta.id, index: rebuilt };
}

// --- Saved Gemini API key in hidden Drive appDataFolder (never logged) ---

export async function loadSavedGeminiKey(): Promise<{ fileId: string; apiKey: string } | null> {
  const files = await listAppDataFilesByName(DRIVE_GEMINI_KEY_FILENAME);
  const file = files[0];
  if (!file) return null;

  const data = await downloadJsonFile(file.id, DriveGeminiKeyFileSchema);
  const apiKey = data.apiKey.trim();
  if (!apiKey) return null;
  return { fileId: file.id, apiKey };
}

export async function saveGeminiKeyToAppData(
  apiKey: string,
  existingFileId?: string | null
): Promise<string> {
  const payload: DriveGeminiKeyFile = {
    schemaVersion: 1,
    apiKey: apiKey.trim(),
    updatedAt: new Date().toISOString(),
  };

  if (existingFileId) {
    try {
      const updated = await updateJsonFile(existingFileId, payload);
      return updated.id || existingFileId;
    } catch (err) {
      if (!(err instanceof DriveApiError && err.code === "FILE_NOT_FOUND")) {
        throw err;
      }
    }
  }

  const existing = await listAppDataFilesByName(DRIVE_GEMINI_KEY_FILENAME);
  if (existing[0]) {
    const updated = await updateJsonFile(existing[0].id, payload);
    return updated.id || existing[0].id;
  }

  const created = await createAppDataJsonFile(DRIVE_GEMINI_KEY_FILENAME, payload);
  return created.id;
}

export async function deleteSavedGeminiKey(existingFileId?: string | null): Promise<void> {
  const ids = new Set<string>();
  if (existingFileId) ids.add(existingFileId);

  const files = await listAppDataFilesByName(DRIVE_GEMINI_KEY_FILENAME);
  for (const f of files) {
    ids.add(f.id);
  }

  for (const id of ids) {
    await deleteDriveFile(id);
  }
}

// --- Saved Groq API key in separate appDataFolder file (never overwrites gemini-key.json, never logged) ---

export async function loadSavedGroqKey(): Promise<{ fileId: string; apiKey: string } | null> {
  const files = await listAppDataFilesByName(DRIVE_GROQ_KEY_FILENAME);
  const file = files[0];
  if (!file) return null;

  const data = await downloadJsonFile(file.id, DriveGroqKeyFileSchema);
  const apiKey = data.apiKey.trim();
  if (!apiKey) return null;
  return { fileId: file.id, apiKey };
}

export async function saveGroqKeyToAppData(
  apiKey: string,
  existingFileId?: string | null
): Promise<string> {
  const payload: DriveGroqKeyFile = {
    schemaVersion: 1,
    apiKey: apiKey.trim(),
    updatedAt: new Date().toISOString(),
  };

  if (existingFileId) {
    try {
      const updated = await updateJsonFile(existingFileId, payload);
      return updated.id || existingFileId;
    } catch (err) {
      if (!(err instanceof DriveApiError && err.code === "FILE_NOT_FOUND")) {
        throw err;
      }
    }
  }

  const existing = await listAppDataFilesByName(DRIVE_GROQ_KEY_FILENAME);
  if (existing[0]) {
    const updated = await updateJsonFile(existing[0].id, payload);
    return updated.id || existing[0].id;
  }

  const created = await createAppDataJsonFile(DRIVE_GROQ_KEY_FILENAME, payload);
  return created.id;
}

export async function deleteSavedGroqKey(existingFileId?: string | null): Promise<void> {
  const ids = new Set<string>();
  if (existingFileId) ids.add(existingFileId);

  const files = await listAppDataFilesByName(DRIVE_GROQ_KEY_FILENAME);
  for (const f of files) {
    ids.add(f.id);
  }

  for (const id of ids) {
    await deleteDriveFile(id);
  }
}
