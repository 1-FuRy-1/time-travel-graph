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
  createSubfolderInFolder,
  deleteDriveFile,
  downloadJsonFile,
  DriveApiError,
  getFileMetadata,
  listAppDataFilesByName,
  listAppFilesInFolder,
  listSubjectFoldersInDrive,
  moveDriveFileToFolder,
  renameDriveFile,
  trashDriveFile,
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
  type DriveSubjectFolder,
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
  const targetFolderId = entry.subjectFolderId ?? folderId;

  if (entry.chatsFileId) {
    const merged = await saveChatsMerged(entry.chatsFileId, initialChats);
    return { chatsFileId: entry.chatsFileId, index: currentIndex, entry, chats: merged };
  }

  const existingChatsFiles = await listAppFilesInFolder(targetFolderId, "chats");
  let match = existingChatsFiles.find((f) => f.appProperties?.graphId === entry.id);
  if (!match && targetFolderId !== folderId) {
    const mainChatsFiles = await listAppFilesInFolder(folderId, "chats");
    match = mainChatsFiles.find((f) => f.appProperties?.graphId === entry.id);
  }

  let chatsFileId: string;
  let savedChats: DriveChatsFile;
  if (match) {
    chatsFileId = match.id;
    savedChats = await saveChatsMerged(chatsFileId, initialChats);
  } else {
    const fileStem = cleanGraphFileStem(entry.id);
    const meta = await createJsonFile({
      name: `chats_${fileStem}.json`,
      folderId: targetFolderId,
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

  const targetFolderId = entry.subjectFolderId ?? folderId;
  const folderChatFiles = await listAppFilesInFolder(targetFolderId, "chats");
  for (const file of folderChatFiles) {
    if (file.appProperties?.graphId === entry.id) {
      chatIds.add(file.id);
    }
  }
  if (targetFolderId !== folderId) {
    const mainChatFiles = await listAppFilesInFolder(folderId, "chats");
    for (const file of mainChatFiles) {
      if (file.appProperties?.graphId === entry.id) {
        chatIds.add(file.id);
      }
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
  subjectFolderId?: string;
  indexFileId: string;
  currentIndex: DriveIndex;
  graphId: string;
  title: string;
  sourcePdf: SourcePdfMeta;
  chunks: DocumentChunk[];
  graph: ConceptGraph;
}): Promise<{ index: DriveIndex; entry: DriveIndexGraphEntry }> {
  const now = new Date().toISOString();
  const {
    folderId,
    subjectFolderId,
    indexFileId,
    currentIndex,
    graphId,
    title,
    sourcePdf,
    chunks,
    graph,
  } = params;
  const targetFolderId = subjectFolderId ?? folderId;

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
      folderId: targetFolderId,
      data: graphData,
      appProperties: { role: "graph", graphId },
    }),
    createJsonFile({
      name: `explanations_${fileStem}.json`,
      folderId: targetFolderId,
      data: explanationsData,
      appProperties: { role: "explanations", graphId },
    }),
    createJsonFile({
      name: `progress_${fileStem}.json`,
      folderId: targetFolderId,
      data: progressData,
      appProperties: { role: "progress", graphId },
    }),
    createJsonFile({
      name: `chats_${fileStem}.json`,
      folderId: targetFolderId,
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
    ...(subjectFolderId ? { subjectFolderId } : {}),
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

  // If this graph lives in a subject folder, keep the newly attached PDF inside it too
  if (entry.subjectFolderId) {
    await moveDriveFileToFolder(newSourcePdf.driveFileId, entry.subjectFolderId);
  }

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
 * Rebuilds a corrupt/missing index.json by scanning Star Atlas files inside the main folder
 * AND every non-trashed subject folder inside it. Never moves existing graphs automatically.
 */
export async function rebuildIndexFromFolder(
  folderId: string,
  existingIndexFileId?: string
): Promise<{ fileId: string; index: DriveIndex }> {
  await verifyFolderAccessible(folderId);

  const [mainFiles, subjectFolders] = await Promise.all([
    listAppFilesInFolder(folderId),
    listSubjectFoldersInDrive(folderId),
  ]);

  const now = new Date().toISOString();
  const folders: Record<string, DriveSubjectFolder> = {};
  const scannedSources: Array<{ folderId: string; isMain: boolean; files: typeof mainFiles }> = [
    { folderId, isMain: true, files: mainFiles },
  ];

  for (const sf of subjectFolders) {
    if (sf.id === folderId) continue;
    folders[sf.id] = {
      id: sf.id,
      name: sf.name,
      createdAt: sf.modifiedTime || now,
      updatedAt: sf.modifiedTime || now,
    };
    const subFiles = await listAppFilesInFolder(sf.id);
    scannedSources.push({ folderId: sf.id, isMain: false, files: subFiles });
  }

  const graphsById = new Map<string, { fileId: string; sourceFolderId: string; isMain: boolean }>();
  const explanationsById = new Map<string, string>();
  const progressById = new Map<string, string>();
  const chatsById = new Map<string, string>();

  for (const src of scannedSources) {
    for (const file of src.files) {
      const role = file.appProperties?.role;
      const graphId = file.appProperties?.graphId;
      if (!graphId) continue;
      if (role === "graph" && !graphsById.has(graphId)) {
        graphsById.set(graphId, { fileId: file.id, sourceFolderId: src.folderId, isMain: src.isMain });
      }
      if (role === "explanations" && !explanationsById.has(graphId)) {
        explanationsById.set(graphId, file.id);
      }
      if (role === "progress" && !progressById.has(graphId)) {
        progressById.set(graphId, file.id);
      }
      if (role === "chats" && !chatsById.has(graphId)) {
        chatsById.set(graphId, file.id);
      }
    }
  }

  const graphs: Record<string, DriveIndexGraphEntry> = {};

  for (const [graphId, graphLoc] of graphsById.entries()) {
    try {
      const graphFile = await downloadJsonFile(graphLoc.fileId, DriveGraphFileSchema);

      const fileStem = cleanGraphFileStem(graphId);
      let explanationsFileId = explanationsById.get(graphId);
      if (!explanationsFileId) {
        const meta = await createJsonFile({
          name: `explanations_${fileStem}.json`,
          folderId: graphLoc.sourceFolderId,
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
          folderId: graphLoc.sourceFolderId,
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
        graphFileId: graphLoc.fileId,
        explanationsFileId,
        progressFileId,
        chatsFileId: chatsById.get(graphId),
        ...(graphLoc.isMain ? {} : { subjectFolderId: graphLoc.sourceFolderId }),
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
    ...(Object.keys(folders).length > 0 ? { folders } : {}),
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

// --- Stage 7A: Subject Folder Storage (inside main Star Atlas folder, trash only) ---

function assertNotMainFolder(mainFolderId: string, targetFolderId: string, action: string): void {
  const main = mainFolderId.trim();
  const target = targetFolderId.trim();
  if (!target || target.toLowerCase() === "root") {
    throw new DriveApiError("FOLDER_NOT_FOUND", `Invalid folder ID for ${action}.`);
  }
  if (target === main) {
    throw new DriveApiError(
      "PERMISSION_DENIED",
      `Cannot ${action} the main Star Atlas folder.`
    );
  }
}

function normalizeSubjectFolderName(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new DriveApiError("UNKNOWN", "Folder name cannot be empty.");
  }
  if (trimmed.length > 120) {
    throw new DriveApiError("UNKNOWN", "Folder name must be 120 characters or fewer.");
  }
  return trimmed;
}

export function getActiveSubjectFolders(index: DriveIndex): DriveSubjectFolder[] {
  return Object.values(index.folders ?? {})
    .filter((f) => !f.deletedAt)
    .sort((a, b) => a.name.localeCompare(b.name));
}

export function getSubjectFolderDeleteWarning(params: {
  currentIndex: DriveIndex;
  folderId: string;
}): { folderId: string; folderName: string; graphCount: number; message: string } {
  const { currentIndex, folderId } = params;
  const folderName = currentIndex.folders?.[folderId]?.name ?? "this folder";
  const graphCount = Object.values(currentIndex.graphs).filter(
    (g) => !g.deletedAt && g.subjectFolderId === folderId
  ).length;

  const message =
    graphCount > 0
      ? `Delete "${folderName}"? It contains ${graphCount} graph${graphCount === 1 ? "" : "s"}. Everything inside this folder will be moved to Google Drive trash, including any files you added by hand.`
      : `Delete "${folderName}"? It will be moved to Google Drive trash, along with any files you added by hand inside it.`;

  return { folderId, folderName, graphCount, message };
}

/**
 * Creates a subject folder inside the main Star Atlas folder.
 * Idempotent on retry: reuses an existing non-trashed Drive subject folder with the same name
 * if a previous run created the folder on Drive before `index.json` finished updating.
 */
export async function createSubjectFolder(params: {
  mainFolderId: string;
  indexFileId: string;
  currentIndex: DriveIndex;
  name: string;
}): Promise<{ index: DriveIndex; folder: DriveSubjectFolder }> {
  const { mainFolderId, indexFileId, currentIndex } = params;
  const cleanName = normalizeSubjectFolderName(params.name);

  await verifyFolderAccessible(mainFolderId);
  const existingFolders = await listSubjectFoldersInDrive(mainFolderId);
  const matching = existingFolders.find(
    (f) => f.id !== mainFolderId && f.name.trim().toLowerCase() === cleanName.toLowerCase()
  );

  const now = new Date().toISOString();
  const folderMeta =
    matching ??
    (await createSubfolderInFolder(mainFolderId, cleanName, { role: "subject-folder" }));

  const folder: DriveSubjectFolder = {
    id: folderMeta.id,
    name: folderMeta.name || cleanName,
    createdAt: currentIndex.folders?.[folderMeta.id]?.createdAt ?? now,
    updatedAt: now,
  };

  const nextIndex = await saveIndexMerged(indexFileId, {
    ...currentIndex,
    updatedAt: now,
    folders: {
      ...(currentIndex.folders ?? {}),
      [folder.id]: folder,
    },
  });

  return { index: nextIndex, folder };
}

/**
 * Renames a subject folder on Drive and updates index.json. Never renames the main folder.
 */
export async function renameSubjectFolder(params: {
  mainFolderId: string;
  indexFileId: string;
  currentIndex: DriveIndex;
  folderId: string;
  newName: string;
}): Promise<{ index: DriveIndex; folder: DriveSubjectFolder }> {
  const { mainFolderId, indexFileId, currentIndex, folderId } = params;
  assertNotMainFolder(mainFolderId, folderId, "rename");
  const cleanName = normalizeSubjectFolderName(params.newName);

  await verifyFolderAccessible(folderId);

  const duplicate = getActiveSubjectFolders(currentIndex).find(
    (f) => f.id !== folderId && f.name.trim().toLowerCase() === cleanName.toLowerCase()
  );
  if (duplicate) {
    throw new DriveApiError("UNKNOWN", `A folder named "${cleanName}" already exists.`);
  }

  await renameDriveFile(folderId, cleanName);

  const now = new Date().toISOString();
  const existing = currentIndex.folders?.[folderId];
  const folder: DriveSubjectFolder = {
    id: folderId,
    name: cleanName,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  };

  const nextIndex = await saveIndexMerged(indexFileId, {
    ...currentIndex,
    updatedAt: now,
    folders: {
      ...(currentIndex.folders ?? {}),
      [folderId]: folder,
    },
  });

  return { index: nextIndex, folder };
}

/**
 * Moves a graph and all of its exclusive Star Atlas files (graph, explanations, progress, chats,
 * and source PDFs) to a subject folder — or back to the main folder when `targetSubjectFolderId`
 * is null/undefined.
 *
 * Halfway-failure safe:
 * - Each file move checks current Drive parents first (idempotent retry).
 * - Does not update `entry.subjectFolderId` in index.json until every file move succeeds, so a
 *   partial failure never hides, duplicates, or loses the graph.
 * - Leaves any PDF shared with another active graph untouched and reports its ID in `skippedSharedPdfIds`.
 */
export async function moveGraphToFolder(params: {
  mainFolderId: string;
  indexFileId: string;
  currentIndex: DriveIndex;
  graphId: string;
  targetSubjectFolderId: string | null | undefined;
}): Promise<{
  index: DriveIndex;
  entry: DriveIndexGraphEntry;
  movedFileIds: string[];
  skippedSharedPdfIds: string[];
}> {
  const { mainFolderId, indexFileId, currentIndex, graphId } = params;
  const entry = currentIndex.graphs[graphId];
  if (!entry || entry.deletedAt) {
    throw new DriveApiError("FILE_NOT_FOUND", "Graph not found in your Drive index.");
  }

  const normalizedTarget =
    params.targetSubjectFolderId && params.targetSubjectFolderId.trim() !== mainFolderId.trim()
      ? params.targetSubjectFolderId.trim()
      : undefined;
  const destinationFolderId = normalizedTarget ?? mainFolderId;

  if (normalizedTarget) {
    assertNotMainFolder(mainFolderId, normalizedTarget, "move into");
    await verifyFolderAccessible(normalizedTarget);
  } else {
    await verifyFolderAccessible(mainFolderId);
  }

  // Detect PDFs shared with any other active graph by exact Drive file ID
  const otherPdfIds = new Set<string>();
  for (const other of Object.values(currentIndex.graphs)) {
    if (other.id === entry.id || other.deletedAt) continue;
    for (const pdf of other.sourcePdfs) {
      otherPdfIds.add(pdf.driveFileId);
    }
  }

  const fileIdsToMove = new Set<string>([
    entry.graphFileId,
    entry.explanationsFileId,
    entry.progressFileId,
  ]);
  if (entry.chatsFileId) {
    fileIdsToMove.add(entry.chatsFileId);
  }

  // Also capture any unlinked role=chats file matching this graph in its current/main folder
  const sourceFolderId = entry.subjectFolderId ?? mainFolderId;
  const searchFolders = new Set<string>([sourceFolderId, mainFolderId]);
  for (const sf of searchFolders) {
    const chatsInFolder = await listAppFilesInFolder(sf, "chats");
    for (const f of chatsInFolder) {
      if (f.appProperties?.graphId === entry.id) {
        fileIdsToMove.add(f.id);
      }
    }
  }

  const skippedSharedPdfIds: string[] = [];
  for (const pdf of entry.sourcePdfs) {
    if (otherPdfIds.has(pdf.driveFileId)) {
      skippedSharedPdfIds.push(pdf.driveFileId);
    } else {
      fileIdsToMove.add(pdf.driveFileId);
    }
  }

  const movedFileIds: string[] = [];
  const failed: Array<{ fileId: string; message: string }> = [];

  for (const fileId of fileIdsToMove) {
    try {
      await moveDriveFileToFolder(fileId, destinationFolderId);
      movedFileIds.push(fileId);
    } catch (err) {
      failed.push({
        fileId,
        message: err instanceof Error ? err.message : "Failed to move file.",
      });
    }
  }

  if (failed.length > 0) {
    throw new DriveApiError(
      "UNKNOWN",
      `Moved ${movedFileIds.length} of ${fileIdsToMove.size} files; ${failed.length} failed (${failed[0].message}). Your graph is still intact — retry to finish moving.`
    );
  }

  const now = new Date().toISOString();
  const updatedEntry: DriveIndexGraphEntry = {
    ...entry,
    subjectFolderId: normalizedTarget,
    updatedAt: now,
  };
  if (!normalizedTarget) {
    delete updatedEntry.subjectFolderId;
  }

  const nextIndex = await saveIndexMerged(indexFileId, {
    ...currentIndex,
    updatedAt: now,
    graphs: {
      ...currentIndex.graphs,
      [entry.id]: updatedEntry,
    },
  });

  return { index: nextIndex, entry: updatedEntry, movedFileIds, skippedSharedPdfIds };
}

/**
 * Moves a subject folder (and everything inside it) to Google Drive trash (`trashed: true`),
 * then marks the folder and its tracked graphs deleted in index.json.
 * Never permanently deletes, and strictly refuses to trash the main Star Atlas folder.
 *
 * Shared-PDF safety: before trashing the folder, checks every PDF referenced by surviving
 * active graphs outside this folder. If any such PDF still sits inside `folderId`, it is
 * moved to a surviving owner's folder first; if rescuing fails, trashing aborts so no
 * surviving graph can lose its PDF.
 */
export async function trashSubjectFolder(params: {
  mainFolderId: string;
  indexFileId: string;
  currentIndex: DriveIndex;
  folderId: string;
}): Promise<{ index: DriveIndex; trashedGraphIds: string[]; rescuedSharedPdfIds: string[] }> {
  const { mainFolderId, indexFileId, currentIndex, folderId } = params;
  assertNotMainFolder(mainFolderId, folderId, "delete");

  const graphsInFolder = Object.values(currentIndex.graphs).filter(
    (g) => !g.deletedAt && g.subjectFolderId === folderId
  );
  const survivingGraphs = Object.values(currentIndex.graphs).filter(
    (g) => !g.deletedAt && g.subjectFolderId !== folderId
  );

  // Rescue any PDF still physically inside `folderId` that is referenced by a surviving graph
  const survivingOwnerByPdfId = new Map<string, string>();
  for (const g of survivingGraphs) {
    const ownerDest = g.subjectFolderId ?? mainFolderId;
    for (const pdf of g.sourcePdfs) {
      if (!survivingOwnerByPdfId.has(pdf.driveFileId)) {
        survivingOwnerByPdfId.set(pdf.driveFileId, ownerDest);
      }
    }
  }

  const rescuedSharedPdfIds: string[] = [];
  for (const [pdfId, ownerDest] of survivingOwnerByPdfId.entries()) {
    let meta;
    try {
      meta = await getFileMetadata(pdfId);
    } catch (err) {
      if (err instanceof DriveApiError && err.code === "FILE_NOT_FOUND") {
        continue;
      }
      throw err;
    }
    if (!meta.trashed && (meta.parents ?? []).includes(folderId)) {
      const safeDest = ownerDest === folderId ? mainFolderId : ownerDest;
      await moveDriveFileToFolder(pdfId, safeDest);
      rescuedSharedPdfIds.push(pdfId);
    }
  }

  // Move the folder to Drive Trash FIRST (never permanent DELETE).
  // If index save fails afterward, retrying is idempotent and the folder is safely recoverable.
  await trashDriveFile(folderId);

  // If any graph in this folder had a file left outside (e.g. an earlier partial move), trash it too.
  for (const g of graphsInFolder) {
    const candidateIds = [g.graphFileId, g.explanationsFileId, g.progressFileId];
    if (g.chatsFileId) candidateIds.push(g.chatsFileId);
    for (const fileId of candidateIds) {
      try {
        const meta = await getFileMetadata(fileId);
        if (!meta.trashed && !(meta.parents ?? []).includes(folderId)) {
          await trashDriveFile(fileId);
        }
      } catch (err) {
        if (!(err instanceof DriveApiError && err.code === "FILE_NOT_FOUND")) {
          throw err;
        }
      }
    }
  }

  const now = new Date().toISOString();
  const nextGraphs = { ...currentIndex.graphs };
  const trashedGraphIds: string[] = [];
  for (const g of graphsInFolder) {
    nextGraphs[g.id] = {
      ...g,
      updatedAt: now,
      deletedAt: now,
    };
    trashedGraphIds.push(g.id);
  }

  const existingFolder = currentIndex.folders?.[folderId];
  const nextIndex = await saveIndexMerged(indexFileId, {
    ...currentIndex,
    updatedAt: now,
    graphs: nextGraphs,
    folders: {
      ...(currentIndex.folders ?? {}),
      [folderId]: {
        id: folderId,
        name: existingFolder?.name ?? "Deleted folder",
        createdAt: existingFolder?.createdAt ?? now,
        updatedAt: now,
        deletedAt: now,
      },
    },
  });

  return { index: nextIndex, trashedGraphIds, rescuedSharedPdfIds };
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
