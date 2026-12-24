import { getActiveSubjectFolders } from "@/lib/drive/sync";
import type { DriveIndex, DriveIndexGraphEntry, DriveSubjectFolder } from "@/types/drive";

export type FolderSelection =
  | { kind: "folder"; folderId: string }
  | { kind: "ungrouped" }
  | null;

export type FolderListItem =
  | { kind: "folder"; key: string; folder: DriveSubjectFolder; graphCount: number }
  | { kind: "ungrouped"; key: "__ungrouped__"; label: "Ungrouped"; graphCount: number }
  | { kind: "create"; key: "__create_folder__"; label: "Create folder" };

export interface MoveDestinationOption {
  id: string | null; // null = move to main folder ("Ungrouped")
  label: string;
}

export function getActiveGraphs(index: DriveIndex | null, folderId: string | null): DriveIndexGraphEntry[] {
  if (!index || !folderId || index.folderId !== folderId) return [];
  return Object.values(index.graphs)
    .filter((g) => !g.deletedAt)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

/**
 * Builds the ordered rolling list for the left half of the dashboard:
 * - Active subject folders (sorted alphabetically)
 * - "Ungrouped" ONLY if at least one active graph lives in the main folder
 * - "Create folder" always last
 */
export function buildFolderListItems(
  index: DriveIndex | null,
  mainFolderId: string | null
): FolderListItem[] {
  if (!index || !mainFolderId || index.folderId !== mainFolderId) {
    return [{ kind: "create", key: "__create_folder__", label: "Create folder" }];
  }

  const activeGraphs = getActiveGraphs(index, mainFolderId);
  const folders = getActiveSubjectFolders(index);
  const activeFolderIds = new Set(folders.map((f) => f.id));

  const countsByFolder = new Map<string, number>();
  let ungroupedCount = 0;

  for (const g of activeGraphs) {
    if (g.subjectFolderId && activeFolderIds.has(g.subjectFolderId)) {
      countsByFolder.set(g.subjectFolderId, (countsByFolder.get(g.subjectFolderId) ?? 0) + 1);
    } else {
      ungroupedCount += 1;
    }
  }

  const items: FolderListItem[] = folders.map((folder) => ({
    kind: "folder",
    key: folder.id,
    folder,
    graphCount: countsByFolder.get(folder.id) ?? 0,
  }));

  if (ungroupedCount > 0) {
    items.push({
      kind: "ungrouped",
      key: "__ungrouped__",
      label: "Ungrouped",
      graphCount: ungroupedCount,
    });
  }

  items.push({
    kind: "create",
    key: "__create_folder__",
    label: "Create folder",
  });

  return items;
}

export function getGraphsForSelection(
  index: DriveIndex | null,
  mainFolderId: string | null,
  selection: FolderSelection
): DriveIndexGraphEntry[] {
  if (!index || !mainFolderId || !selection || index.folderId !== mainFolderId) return [];
  const activeGraphs = getActiveGraphs(index, mainFolderId);
  const activeFolderIds = new Set(getActiveSubjectFolders(index).map((f) => f.id));

  if (selection.kind === "folder") {
    return activeGraphs.filter((g) => g.subjectFolderId === selection.folderId);
  }
  return activeGraphs.filter(
    (g) => !g.subjectFolderId || !activeFolderIds.has(g.subjectFolderId)
  );
}

/**
 * New graphs can ONLY be created inside a subject folder (never when nothing or "Ungrouped" is selected).
 */
export function canCreateGraphInSelection(selection: FolderSelection): boolean {
  return selection?.kind === "folder";
}

export function getMoveDestinations(
  index: DriveIndex,
  entry: DriveIndexGraphEntry
): MoveDestinationOption[] {
  const folders = getActiveSubjectFolders(index);
  const options: MoveDestinationOption[] = [];

  for (const folder of folders) {
    if (folder.id === entry.subjectFolderId) continue;
    options.push({ id: folder.id, label: folder.name });
  }

  if (entry.subjectFolderId) {
    options.push({ id: null, label: "Ungrouped (main folder)" });
  }

  return options;
}

export function getNoFoldersPromptState(index: DriveIndex | null, mainFolderId: string | null): {
  hasFolders: boolean;
  needsFolderFirst: boolean;
} {
  if (!index || !mainFolderId || index.folderId !== mainFolderId) {
    return { hasFolders: false, needsFolderFirst: true };
  }
  const hasFolders = getActiveSubjectFolders(index).length > 0;
  return { hasFolders, needsFolderFirst: !hasFolders };
}

export function selectionMatchesKey(selection: FolderSelection, itemKey: string): boolean {
  if (!selection) return false;
  if (selection.kind === "ungrouped") return itemKey === "__ungrouped__";
  return selection.folderId === itemKey;
}
