"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowRight,
  ExternalLink,
  FileText,
  FolderInput,
  FolderOpen,
  FolderPlus,
  Layers,
  List,
  Loader2,
  Paperclip,
  Plus,
  Settings,
  Trash2,
} from "lucide-react";
import { DashboardDeck } from "@/components/dashboard/DashboardDeck";
import { DeleteConfirmModal, PdfIngestModal } from "@/components/dashboard/DashboardModals";
import {
  DeleteFolderModal,
  FolderNameModal,
  MoveGraphModal,
} from "@/components/dashboard/FolderModals";
import { FolderRoll } from "@/components/dashboard/FolderRoll";
import {
  GeminiKeyModal,
  ReconnectDriveBanner,
} from "@/components/drive/DriveGate";
import { BracketButton } from "@/components/ui/BracketButton";
import { saveReturnRoute } from "@/lib/drive/auth";
import { useDrive } from "@/lib/drive/context";
import {
  createSubjectFolder,
  deleteGraphAndChatsFromDrive,
  getSubjectFolderDeleteWarning,
  moveGraphToFolder,
  renameSubjectFolder,
  trashSubjectFolder,
} from "@/lib/drive/sync";
import {
  buildFolderListItems,
  canCreateGraphInSelection,
  getGraphsForSelection,
  getMoveDestinations,
  getNoFoldersPromptState,
  type FolderSelection,
} from "@/lib/folder-dashboard";
import { SAGE_PALETTE } from "@/styles/sage-tokens";
import type { DriveIndexGraphEntry, DriveSubjectFolder } from "@/types/drive";

export default function DashboardPage() {
  const router = useRouter();
  const {
    authStatus,
    hydrating,
    folderId,
    indexFileId,
    driveIndex,
    geminiApiKey,
    updateLocalIndex,
    openKeyModal,
    runWithDriveErrorHandling,
  } = useDrive();

  const [viewMode, setViewMode] = useState<"deck" | "list">("deck");
  const [selection, setSelection] = useState<FolderSelection>(null);

  // Pin destination folder when opening "New Graph" so switching folders mid-processing never retargets it
  const [newModalTarget, setNewModalTarget] = useState<{ id: string; name: string } | null>(null);
  const [attachTarget, setAttachTarget] = useState<DriveIndexGraphEntry | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<DriveIndexGraphEntry | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  // Folder modals
  const [createFolderOpen, setCreateFolderOpen] = useState(false);
  const [renameFolderTarget, setRenameFolderTarget] = useState<DriveSubjectFolder | null>(null);
  const [deleteFolderTarget, setDeleteFolderTarget] = useState<DriveSubjectFolder | null>(null);
  const [moveGraphTarget, setMoveGraphTarget] = useState<DriveIndexGraphEntry | null>(null);
  const [folderActionBusy, setFolderActionBusy] = useState(false);
  const [folderActionError, setFolderActionError] = useState<string | null>(null);

  // Reset selected subject folder whenever the main Drive root folder changes
  useEffect(() => {
    setSelection(null);
    setNewModalTarget(null);
  }, [folderId]);

  const folderItems = useMemo(
    () => buildFolderListItems(driveIndex, folderId),
    [driveIndex, folderId]
  );

  const noFoldersState = useMemo(
    () => getNoFoldersPromptState(driveIndex, folderId),
    [driveIndex, folderId]
  );

  // Ensure selection never points at a deleted folder or vanished "Ungrouped" bucket
  const activeSelection = useMemo<FolderSelection>(() => {
    if (!selection) return null;
    if (selection.kind === "ungrouped") {
      return folderItems.some((item) => item.kind === "ungrouped") ? selection : null;
    }
    return folderItems.some((item) => item.kind === "folder" && item.folder.id === selection.folderId)
      ? selection
      : null;
  }, [folderItems, selection]);

  const selectedFolder = useMemo(() => {
    if (activeSelection?.kind !== "folder" || !driveIndex) return null;
    const f = driveIndex.folders?.[activeSelection.folderId];
    return f && !f.deletedAt ? f : null;
  }, [activeSelection, driveIndex]);

  const visibleGraphs = useMemo(
    () => getGraphsForSelection(driveIndex, folderId, activeSelection),
    [activeSelection, driveIndex, folderId]
  );

  const canCreateHere = canCreateGraphInSelection(activeSelection) && Boolean(selectedFolder);

  const selectionTitle =
    activeSelection?.kind === "ungrouped"
      ? "Ungrouped"
      : selectedFolder?.name ?? "";

  const handleOpenNew = () => {
    if (!selectedFolder) {
      setFolderActionError(null);
      setCreateFolderOpen(true);
      return;
    }
    if (!geminiApiKey) {
      openKeyModal();
      return;
    }
    setNewModalTarget({ id: selectedFolder.id, name: selectedFolder.name });
  };

  const handleOpenAttach = (entry: DriveIndexGraphEntry) => {
    if (!geminiApiKey) {
      openKeyModal();
      return;
    }
    setAttachTarget(entry);
  };

  const handleDeleteGraph = (entry: DriveIndexGraphEntry) => {
    setDeleteError(null);
    setDeleteTarget(entry);
  };

  const confirmDeleteGraph = async () => {
    if (!driveIndex || !deleteTarget || !folderId || !indexFileId) return;
    setDeleting(true);
    setDeleteError(null);
    try {
      await runWithDriveErrorHandling(async () => {
        const nextIndex = await deleteGraphAndChatsFromDrive({
          folderId,
          indexFileId,
          currentIndex: driveIndex,
          entry: deleteTarget,
        });
        updateLocalIndex(nextIndex);
      });
      setDeleteTarget(null);
    } catch (err) {
      setDeleteError(
        err instanceof Error
          ? err.message
          : "Could not delete this graph's saved chats right now. Please retry."
      );
    } finally {
      setDeleting(false);
    }
  };

  const handleCreateFolderSubmit = async (name: string) => {
    if (!driveIndex || !folderId || !indexFileId) return;
    setFolderActionBusy(true);
    setFolderActionError(null);
    try {
      await runWithDriveErrorHandling(async () => {
        const result = await createSubjectFolder({
          mainFolderId: folderId,
          indexFileId,
          currentIndex: driveIndex,
          name,
        });
        updateLocalIndex(result.index);
        setSelection({ kind: "folder", folderId: result.folder.id });
      });
      setCreateFolderOpen(false);
    } catch (err) {
      setFolderActionError(err instanceof Error ? err.message : "Could not create folder.");
    } finally {
      setFolderActionBusy(false);
    }
  };

  const handleRenameFolderSubmit = async (newName: string) => {
    if (!driveIndex || !folderId || !indexFileId || !renameFolderTarget) return;
    setFolderActionBusy(true);
    setFolderActionError(null);
    try {
      await runWithDriveErrorHandling(async () => {
        const result = await renameSubjectFolder({
          mainFolderId: folderId,
          indexFileId,
          currentIndex: driveIndex,
          folderId: renameFolderTarget.id,
          newName,
        });
        updateLocalIndex(result.index);
      });
      setRenameFolderTarget(null);
    } catch (err) {
      setFolderActionError(err instanceof Error ? err.message : "Could not rename folder.");
    } finally {
      setFolderActionBusy(false);
    }
  };

  const handleDeleteFolderConfirm = async () => {
    if (!driveIndex || !folderId || !indexFileId || !deleteFolderTarget) return;
    setFolderActionBusy(true);
    setFolderActionError(null);
    try {
      await runWithDriveErrorHandling(async () => {
        const result = await trashSubjectFolder({
          mainFolderId: folderId,
          indexFileId,
          currentIndex: driveIndex,
          folderId: deleteFolderTarget.id,
        });
        updateLocalIndex(result.index);
        if (selection?.kind === "folder" && selection.folderId === deleteFolderTarget.id) {
          setSelection(null);
        }
      });
      setDeleteFolderTarget(null);
    } catch (err) {
      setFolderActionError(err instanceof Error ? err.message : "Could not delete folder.");
    } finally {
      setFolderActionBusy(false);
    }
  };

  const handleMoveGraphSubmit = async (targetSubjectFolderId: string | null) => {
    if (!driveIndex || !folderId || !indexFileId || !moveGraphTarget) return;
    setFolderActionBusy(true);
    setFolderActionError(null);
    try {
      await runWithDriveErrorHandling(async () => {
        const result = await moveGraphToFolder({
          mainFolderId: folderId,
          indexFileId,
          currentIndex: driveIndex,
          graphId: moveGraphTarget.id,
          targetSubjectFolderId,
        });
        updateLocalIndex(result.index);
      });
      setMoveGraphTarget(null);
    } catch (err) {
      setFolderActionError(err instanceof Error ? err.message : "Could not move graph.");
    } finally {
      setFolderActionBusy(false);
    }
  };

  const deleteWarning =
    deleteFolderTarget && driveIndex
      ? getSubjectFolderDeleteWarning({
          currentIndex: driveIndex,
          folderId: deleteFolderTarget.id,
        })
      : null;

  const shouldRedirectToLanding =
    !hydrating && (authStatus === "signed_out" || (authStatus !== "expired" && !driveIndex));

  useEffect(() => {
    if (!shouldRedirectToLanding) return;
    saveReturnRoute("/dashboard");
    router.replace("/");
  }, [router, shouldRedirectToLanding]);

  if (hydrating || shouldRedirectToLanding) {
    return (
      <div
        className="font-sage flex h-screen w-screen flex-col items-center justify-center gap-3"
        style={{ background: SAGE_PALETTE.backdropGradient, color: SAGE_PALETTE.inkSoft }}
      >
        <Loader2 className="h-5 w-5 animate-spin" style={{ color: SAGE_PALETTE.ink }} />
        <span className="text-xs tracking-[0.06em] uppercase">
          {hydrating ? "Restoring session..." : "Redirecting..."}
        </span>
      </div>
    );
  }

  if (!driveIndex) {
    return (
      <div
        className="font-sage flex h-screen w-screen flex-col"
        style={{ background: SAGE_PALETTE.backdropGradient, color: SAGE_PALETTE.ink }}
      >
        <ReconnectDriveBanner theme="sage" />
        <div className="flex flex-1 flex-col items-center justify-center p-6 text-center">
          <h1 className="text-2xl font-semibold tracking-tight">Google Drive connection expired</h1>
          <p className="mt-2 max-w-sm text-sm" style={{ color: SAGE_PALETTE.inkSoft }}>
            Use Reconnect Drive above to restore access to your folder.
          </p>
        </div>
      </div>
    );
  }

  const selectionKey =
    activeSelection?.kind === "folder"
      ? `${folderId ?? "none"}::${activeSelection.folderId}`
      : activeSelection?.kind === "ungrouped"
        ? `${folderId ?? "none"}::__ungrouped__`
        : `${folderId ?? "none"}::__empty__`;

  return (
    <div
      className="font-sage flex h-screen w-screen flex-col overflow-hidden"
      style={{ background: SAGE_PALETTE.backdropGradient, color: SAGE_PALETTE.ink }}
    >
      {/* Minimal open top bar */}
      <header className="relative z-20 flex h-16 shrink-0 items-center justify-between gap-4 px-6 sm:px-10">
        <div className="flex items-center gap-5">
          <Link href="/" className="flex items-center gap-2.5">
            <span
              aria-hidden="true"
              className="inline-block h-2 w-2 rounded-full"
              style={{ backgroundColor: SAGE_PALETTE.ink }}
            />
            <span className="text-[14px] font-semibold tracking-[-0.015em]">Star Atlas</span>
          </Link>
        </div>

        <div className="relative flex items-center gap-2.5">
          <BracketButton href="/settings" variant="secondary" size="sm">
            <Settings className="h-3.5 w-3.5" />
            <span>Settings</span>
          </BracketButton>
        </div>
      </header>

      <ReconnectDriveBanner theme="sage" />

      {/* Split layout: Left half = rolling folder rectangles, Right half = graphs (stacked on phones) */}
      <main className="relative flex min-h-0 flex-1 flex-col overflow-y-auto md:flex-row md:overflow-hidden">
        {/* Left half: rolling folder rectangles */}
        <section
          aria-label="Subject folders"
          className="h-[260px] w-full shrink-0 border-b md:h-full md:w-1/2 md:border-r md:border-b-0"
          style={{ borderColor: SAGE_PALETTE.hairline }}
        >
          <FolderRoll
            items={folderItems}
            selection={activeSelection}
            onSelectFolder={(id) => setSelection({ kind: "folder", folderId: id })}
            onSelectUngrouped={() => setSelection({ kind: "ungrouped" })}
            onCreateFolder={() => {
              setFolderActionError(null);
              setCreateFolderOpen(true);
            }}
            onRenameFolder={(folder) => {
              setFolderActionError(null);
              setRenameFolderTarget(folder);
            }}
            onDeleteFolder={(folder) => {
              setFolderActionError(null);
              setDeleteFolderTarget(folder);
            }}
          />
        </section>

        {/* Right half: empty until a folder is selected, then smaller graph capsules + Deck/List at top right */}
        <section
          aria-label="Folder graphs"
          className="relative flex min-h-[420px] flex-1 flex-col md:h-full md:min-h-0 md:w-1/2 md:overflow-hidden"
        >
          {!activeSelection ? (
            noFoldersState.needsFolderFirst ? (
              <div className="flex flex-1 flex-col items-center justify-center gap-4 px-6 py-10 text-center">
                <span
                  className="flex h-12 w-12 items-center justify-center rounded-xl border border-white/80"
                  style={{ backgroundColor: SAGE_PALETTE.lime }}
                >
                  <FolderPlus className="h-5 w-5" style={{ color: SAGE_PALETTE.ink }} />
                </span>
                <div className="max-w-xs space-y-1.5">
                  <h1 className="text-xl font-semibold tracking-tight">Create a folder first</h1>
                  <p className="text-sm leading-relaxed" style={{ color: SAGE_PALETTE.inkSoft }}>
                    New graphs live inside subject folders. Create your first folder to start
                    building graphs.
                  </p>
                </div>
                <BracketButton
                  variant="primary"
                  size="sm"
                  onClick={() => {
                    setFolderActionError(null);
                    setCreateFolderOpen(true);
                  }}
                >
                  <FolderPlus className="h-4 w-4" />
                  Create folder
                </BracketButton>
              </div>
            ) : (
              <div
                className="flex flex-1 flex-col items-center justify-center gap-3 px-6 py-10 text-center"
                aria-label="No folder selected"
              >
                <span
                  className="flex h-12 w-12 items-center justify-center rounded-xl border border-white/80"
                  style={{ backgroundColor: "rgba(255,255,255,0.6)" }}
                >
                  <FolderOpen className="h-5 w-5 opacity-70" style={{ color: SAGE_PALETTE.ink }} />
                </span>
                <p className="text-sm font-medium" style={{ color: SAGE_PALETTE.inkSoft }}>
                  Select a folder to see its graphs
                </p>
              </div>
            )
          ) : (
            <>
              {/* Right half header with Deck/List at its top right */}
              <div
                className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b px-5 py-3.5 sm:px-7"
                style={{ borderColor: SAGE_PALETTE.hairline }}
              >
                <div className="min-w-0">
                  <h1 className="truncate text-lg font-semibold tracking-tight">
                    {selectionTitle}
                  </h1>
                  <p className="text-[11px] tabular-nums" style={{ color: SAGE_PALETTE.inkMuted }}>
                    {visibleGraphs.length} graph{visibleGraphs.length === 1 ? "" : "s"}
                    {activeSelection.kind === "ungrouped" ? " · Move into a folder anytime" : ""}
                  </p>
                </div>

                <div className="flex items-center gap-1.5" role="group" aria-label="View mode">
                  <BracketButton
                    variant={viewMode === "deck" ? "primary" : "ghost"}
                    size="sm"
                    onClick={() => setViewMode("deck")}
                  >
                    <Layers className="h-3.5 w-3.5" />
                    Deck
                  </BracketButton>
                  <BracketButton
                    variant={viewMode === "list" ? "primary" : "ghost"}
                    size="sm"
                    onClick={() => setViewMode("list")}
                  >
                    <List className="h-3.5 w-3.5" />
                    List
                  </BracketButton>
                </div>
              </div>

              {viewMode === "deck" ? (
                <div className="min-h-[360px] flex-1">
                  <DashboardDeck
                    key={selectionKey}
                    graphs={visibleGraphs}
                    compact
                    canCreateNew={canCreateHere}
                    keyboardScope="container"
                    onOpenGraph={(id) => router.push(`/atlas/${encodeURIComponent(id)}`)}
                    onAttachPdf={handleOpenAttach}
                    onMoveGraph={(entry) => {
                      setFolderActionError(null);
                      setMoveGraphTarget(entry);
                    }}
                    onDeleteGraph={(entry) => void handleDeleteGraph(entry)}
                    onCreateNew={handleOpenNew}
                  />
                </div>
              ) : (
                <div
                  data-scrollable="true"
                  className="flex-1 overflow-y-auto px-5 py-5 sm:px-7"
                >
                  <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                    {canCreateHere ? (
                      <BracketButton variant="primary" size="sm" onClick={handleOpenNew}>
                        <Plus className="h-3.5 w-3.5" />
                        New Graph
                      </BracketButton>
                    ) : (
                      <p className="text-xs" style={{ color: SAGE_PALETTE.inkMuted }}>
                        New graphs can only be created inside a subject folder.
                      </p>
                    )}
                  </div>

                  {visibleGraphs.length === 0 ? (
                    <div className="py-12 text-center">
                      <p className="text-sm" style={{ color: SAGE_PALETTE.inkSoft }}>
                        No graphs in this folder yet.
                      </p>
                      {canCreateHere && (
                        <div className="mt-4">
                          <BracketButton variant="primary" size="sm" onClick={handleOpenNew}>
                            <Plus className="h-4 w-4" />
                            Create a new graph
                          </BracketButton>
                        </div>
                      )}
                    </div>
                  ) : (
                    <div
                      className="divide-y border-t border-b"
                      style={{ borderColor: SAGE_PALETTE.hairline }}
                    >
                      {visibleGraphs.map((entry) => {
                        const pct =
                          entry.nodeCount > 0
                            ? Math.round((entry.understoodCount / entry.nodeCount) * 100)
                            : 0;
                        return (
                          <div
                            key={entry.id}
                            className="flex flex-wrap items-center justify-between gap-3 py-4"
                          >
                            <div className="min-w-0 flex-1 space-y-1.5">
                              <h2 className="truncate text-base font-semibold tracking-tight">
                                {entry.title}
                              </h2>
                              <div
                                className="flex items-center gap-2.5 text-xs tabular-nums"
                                style={{ color: SAGE_PALETTE.inkMuted }}
                              >
                                <span>{entry.nodeCount} concepts</span>
                                <span>·</span>
                                <span>{pct}% understood</span>
                              </div>
                              <div
                                className="h-1 w-40 max-w-full overflow-hidden rounded-full"
                                style={{ backgroundColor: "rgba(20, 24, 18, 0.08)" }}
                              >
                                <div
                                  className="h-full rounded-full"
                                  style={{ width: `${pct}%`, backgroundColor: SAGE_PALETTE.ink }}
                                />
                              </div>
                              {entry.sourcePdfs.length > 0 && (
                                <div className="flex flex-wrap gap-1.5 pt-1">
                                  {entry.sourcePdfs.map((pdf) => (
                                    <a
                                      key={pdf.sourceId}
                                      href={`https://drive.google.com/file/d/${encodeURIComponent(
                                        pdf.driveFileId
                                      )}/view`}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      className="inline-flex items-center gap-1 rounded-full border border-white/80 bg-white/55 px-2 py-0.5 text-[11px] hover:bg-[#D4F57A]/60"
                                      style={{ color: SAGE_PALETTE.inkSoft }}
                                    >
                                      <FileText className="h-3 w-3 shrink-0" />
                                      <span className="max-w-[130px] truncate">{pdf.fileName}</span>
                                      {pdf.pageRange && (
                                        <span className="tabular-nums opacity-70">
                                          p.{pdf.pageRange.startPage}–{pdf.pageRange.endPage}
                                        </span>
                                      )}
                                      <ExternalLink className="h-2.5 w-2.5 shrink-0 opacity-60" />
                                    </a>
                                  ))}
                                </div>
                              )}
                            </div>

                            <div className="flex flex-wrap items-center gap-2">
                              <BracketButton
                                href={`/atlas/${encodeURIComponent(entry.id)}`}
                                variant="primary"
                                size="sm"
                              >
                                Open
                                <ArrowRight className="h-3.5 w-3.5" />
                              </BracketButton>
                              <BracketButton
                                variant="secondary"
                                size="sm"
                                onClick={() => handleOpenAttach(entry)}
                              >
                                <Paperclip className="h-3.5 w-3.5" />
                                Attach PDF
                              </BracketButton>
                              <BracketButton
                                variant="ghost"
                                size="sm"
                                onClick={() => {
                                  setFolderActionError(null);
                                  setMoveGraphTarget(entry);
                                }}
                              >
                                <FolderInput className="h-3.5 w-3.5" />
                                Move
                              </BracketButton>
                              <button
                                type="button"
                                onClick={() => void handleDeleteGraph(entry)}
                                className="cursor-pointer rounded p-1.5 opacity-50 transition-opacity hover:opacity-100"
                                style={{ color: SAGE_PALETTE.ink }}
                                title="Delete graph"
                                aria-label={`Delete ${entry.title}`}
                              >
                                <Trash2 className="h-4 w-4" />
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
            </>
          )}
        </section>
      </main>

      {newModalTarget && (
        <PdfIngestModal
          mode="new"
          subjectFolderId={newModalTarget.id}
          subjectFolderName={newModalTarget.name}
          onClose={() => setNewModalTarget(null)}
          onSuccess={(graphId) => {
            setNewModalTarget(null);
            router.push(`/atlas/${encodeURIComponent(graphId)}`);
          }}
        />
      )}

      {attachTarget && (
        <PdfIngestModal
          mode="attach"
          targetEntry={attachTarget}
          onClose={() => setAttachTarget(null)}
          onSuccess={() => setAttachTarget(null)}
        />
      )}

      {deleteTarget && (
        <DeleteConfirmModal
          graphTitle={deleteTarget.title}
          deleting={deleting}
          error={deleteError}
          onCancel={() => {
            setDeleteError(null);
            setDeleteTarget(null);
          }}
          onConfirm={() => void confirmDeleteGraph()}
        />
      )}

      {createFolderOpen && (
        <FolderNameModal
          mode="create"
          busy={folderActionBusy}
          error={folderActionError}
          onCancel={() => {
            setFolderActionError(null);
            setCreateFolderOpen(false);
          }}
          onSubmit={(name) => void handleCreateFolderSubmit(name)}
        />
      )}

      {renameFolderTarget && (
        <FolderNameModal
          mode="rename"
          initialName={renameFolderTarget.name}
          busy={folderActionBusy}
          error={folderActionError}
          onCancel={() => {
            setFolderActionError(null);
            setRenameFolderTarget(null);
          }}
          onSubmit={(name) => void handleRenameFolderSubmit(name)}
        />
      )}

      {deleteWarning && deleteFolderTarget && (
        <DeleteFolderModal
          folderName={deleteWarning.folderName}
          warningMessage={deleteWarning.message}
          graphCount={deleteWarning.graphCount}
          busy={folderActionBusy}
          error={folderActionError}
          onCancel={() => {
            setFolderActionError(null);
            setDeleteFolderTarget(null);
          }}
          onConfirm={() => void handleDeleteFolderConfirm()}
        />
      )}

      {moveGraphTarget && (
        <MoveGraphModal
          graphTitle={moveGraphTarget.title}
          destinations={getMoveDestinations(driveIndex, moveGraphTarget)}
          busy={folderActionBusy}
          error={folderActionError}
          onCancel={() => {
            setFolderActionError(null);
            setMoveGraphTarget(null);
          }}
          onMove={(targetFolderId) => void handleMoveGraphSubmit(targetFolderId)}
        />
      )}

      <GeminiKeyModal theme="sage" />
    </div>
  );
}
