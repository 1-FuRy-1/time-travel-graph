"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowRight,
  ChevronDown,
  ExternalLink,
  FileText,
  FolderOpen,
  KeyRound,
  Layers,
  List,
  Loader2,
  LogOut,
  Paperclip,
  Plus,
  RefreshCw,
  Trash2,
  User,
} from "lucide-react";
import { DashboardDeck } from "@/components/dashboard/DashboardDeck";
import { DeleteConfirmModal, PdfIngestModal } from "@/components/dashboard/DashboardModals";
import {
  FolderOptionsModal,
  GeminiKeyModal,
  ReconnectDriveBanner,
} from "@/components/drive/DriveGate";
import { BracketButton } from "@/components/ui/BracketButton";
import { saveReturnRoute } from "@/lib/drive/auth";
import { useDrive } from "@/lib/drive/context";
import { SAGE_PALETTE } from "@/styles/sage-tokens";
import type { DriveIndexGraphEntry } from "@/types/drive";

export default function DashboardPage() {
  const router = useRouter();
  const {
    authStatus,
    hydrating,
    folderName,
    driveIndex,
    geminiApiKey,
    hasSavedGeminiKey,
    savedKeyBusy,
    removeSavedGeminiKey,
    syncStatus,
    refreshIndex,
    saveIndexUpdate,
    signOut,
    openKeyModal,
    busy,
    folderBusy,
  } = useDrive();

  const [viewMode, setViewMode] = useState<"deck" | "list">("deck");
  const [newModalOpen, setNewModalOpen] = useState(false);
  const [folderOptionsOpen, setFolderOptionsOpen] = useState(false);
  const [accountMenuOpen, setAccountMenuOpen] = useState(false);
  const [attachTarget, setAttachTarget] = useState<DriveIndexGraphEntry | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<DriveIndexGraphEntry | null>(null);
  const [deleting, setDeleting] = useState(false);

  const graphs = useMemo(() => {
    if (!driveIndex) return [];
    return Object.values(driveIndex.graphs)
      .filter((g) => !g.deletedAt)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }, [driveIndex]);

  const handleOpenNew = () => {
    if (!geminiApiKey) {
      openKeyModal();
      return;
    }
    setNewModalOpen(true);
  };

  const handleOpenAttach = (entry: DriveIndexGraphEntry) => {
    if (!geminiApiKey) {
      openKeyModal();
      return;
    }
    setAttachTarget(entry);
  };

  const handleDeleteGraph = (entry: DriveIndexGraphEntry) => {
    setDeleteTarget(entry);
  };

  const confirmDeleteGraph = async () => {
    if (!driveIndex || !deleteTarget) return;
    setDeleting(true);
    try {
      const now = new Date().toISOString();
      await saveIndexUpdate({
        ...driveIndex,
        updatedAt: now,
        graphs: {
          ...driveIndex.graphs,
          [deleteTarget.id]: {
            ...deleteTarget,
            updatedAt: now,
            deletedAt: now,
          },
        },
      });
      setDeleteTarget(null);
    } finally {
      setDeleting(false);
    }
  };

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

          <div className="hidden items-center gap-1 sm:flex" role="group" aria-label="View mode">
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

        <div className="relative flex items-center gap-2.5">
          <BracketButton
            variant={geminiApiKey ? "secondary" : "primary"}
            size="sm"
            onClick={openKeyModal}
          >
            <KeyRound className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">
              {geminiApiKey ? "Key Ready" : "Add Gemini Key"}
            </span>
          </BracketButton>

          <BracketButton
            variant="secondary"
            size="sm"
            onClick={() => setAccountMenuOpen((o) => !o)}
          >
            <User className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Account</span>
            <ChevronDown className="h-3 w-3 opacity-70" />
          </BracketButton>

          {accountMenuOpen && (
            <>
              <div
                className="fixed inset-0 z-30"
                onClick={() => setAccountMenuOpen(false)}
                aria-hidden="true"
              />
              <div
                className="absolute top-full right-0 z-40 mt-2 w-56 rounded-xl border p-1.5 text-xs shadow-xl"
                style={{
                  background: "rgba(252, 254, 250, 0.96)",
                  borderColor: SAGE_PALETTE.hairline,
                  color: SAGE_PALETTE.ink,
                }}
              >
                <button
                  type="button"
                  onClick={() => {
                    setAccountMenuOpen(false);
                    setFolderOptionsOpen(true);
                  }}
                  disabled={folderBusy !== null}
                  className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left transition-colors hover:bg-[#D4F57A]/40 disabled:opacity-50"
                >
                  {folderBusy !== null ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <FolderOpen className="h-3.5 w-3.5" style={{ color: SAGE_PALETTE.inkMuted }} />
                  )}
                  <span className="truncate">{folderName || "Star Atlas"}</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setAccountMenuOpen(false);
                    void refreshIndex();
                  }}
                  disabled={busy || syncStatus === "syncing"}
                  className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left transition-colors hover:bg-[#D4F57A]/40 disabled:opacity-50"
                >
                  <RefreshCw
                    className={`h-3.5 w-3.5 ${syncStatus === "syncing" ? "animate-spin" : ""}`}
                    style={{ color: SAGE_PALETTE.inkMuted }}
                  />
                  <span>Refresh</span>
                </button>

                {hasSavedGeminiKey && (
                  <button
                    type="button"
                    onClick={() => {
                      setAccountMenuOpen(false);
                      void removeSavedGeminiKey();
                    }}
                    disabled={savedKeyBusy}
                    className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left transition-colors hover:bg-[#D4F57A]/40 disabled:opacity-50"
                    style={{ color: SAGE_PALETTE.error }}
                  >
                    {savedKeyBusy ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <KeyRound className="h-3.5 w-3.5" />
                    )}
                    <span>Remove saved key</span>
                  </button>
                )}

                <div
                  className="my-1 h-px"
                  style={{ backgroundColor: SAGE_PALETTE.hairline }}
                />

                <button
                  type="button"
                  onClick={() => {
                    setAccountMenuOpen(false);
                    signOut();
                    router.push("/");
                  }}
                  className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left transition-colors hover:bg-[#D4F57A]/40"
                  style={{ color: SAGE_PALETTE.inkSoft }}
                >
                  <LogOut className="h-3.5 w-3.5" />
                  <span>Sign out</span>
                </button>
              </div>
            </>
          )}
        </div>
      </header>

      <ReconnectDriveBanner theme="sage" />

      <main className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
        {viewMode === "deck" ? (
          <>
            <div className="pointer-events-none relative z-10 px-6 pt-2 text-center sm:px-10">
              <h1
                className="text-2xl font-semibold tracking-[-0.025em] sm:text-3xl"
                style={{ color: SAGE_PALETTE.ink }}
              >
                Your graphs
              </h1>
            </div>
            <div className="min-h-0 flex-1">
              <DashboardDeck
                graphs={graphs}
                onOpenGraph={(id) => router.push(`/atlas/${encodeURIComponent(id)}`)}
                onAttachPdf={handleOpenAttach}
                onDeleteGraph={(entry) => void handleDeleteGraph(entry)}
                onCreateNew={handleOpenNew}
              />
            </div>
          </>
        ) : (
          <div
            data-scrollable="true"
            className="mx-auto h-full w-full max-w-4xl overflow-y-auto px-6 py-8 sm:px-10"
          >
            <div className="mb-8 flex flex-wrap items-center justify-between gap-4">
              <h1 className="text-3xl font-semibold tracking-tight">Your graphs</h1>
              <BracketButton variant="primary" size="sm" onClick={handleOpenNew}>
                <Plus className="h-3.5 w-3.5" />
                New Graph
              </BracketButton>
            </div>

            {graphs.length === 0 ? (
              <div className="py-16 text-center">
                <p className="text-sm" style={{ color: SAGE_PALETTE.inkSoft }}>
                  No graphs yet.
                </p>
                <div className="mt-5">
                  <BracketButton variant="primary" onClick={handleOpenNew}>
                    <Plus className="h-4 w-4" />
                    Create a new graph
                  </BracketButton>
                </div>
              </div>
            ) : (
              <div
                className="divide-y border-t border-b"
                style={{ borderColor: SAGE_PALETTE.hairline }}
              >
                {graphs.map((entry) => {
                  const pct =
                    entry.nodeCount > 0
                      ? Math.round((entry.understoodCount / entry.nodeCount) * 100)
                      : 0;
                  return (
                    <div
                      key={entry.id}
                      className="flex flex-wrap items-center justify-between gap-4 py-5"
                    >
                      <div className="min-w-0 flex-1 space-y-1.5">
                        <h2 className="truncate text-lg font-semibold tracking-tight">
                          {entry.title}
                        </h2>
                        <div
                          className="flex items-center gap-3 text-xs tabular-nums"
                          style={{ color: SAGE_PALETTE.inkMuted }}
                        >
                          <span>{entry.nodeCount} concepts</span>
                          <span>·</span>
                          <span>{pct}% understood</span>
                        </div>
                        <div
                          className="h-1 w-48 max-w-full overflow-hidden rounded-full"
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
                                <span className="max-w-[140px] truncate">{pdf.fileName}</span>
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

                      <div className="flex items-center gap-2.5">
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
                        <button
                          type="button"
                          onClick={() => void handleDeleteGraph(entry)}
                          className="rounded p-2 opacity-50 transition-opacity hover:opacity-100"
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
      </main>

      {newModalOpen && (
        <PdfIngestModal
          mode="new"
          onClose={() => setNewModalOpen(false)}
          onSuccess={(graphId) => {
            setNewModalOpen(false);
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
          onCancel={() => setDeleteTarget(null)}
          onConfirm={() => void confirmDeleteGraph()}
        />
      )}

      <FolderOptionsModal
        open={folderOptionsOpen}
        onClose={() => setFolderOptionsOpen(false)}
        theme="sage"
      />

      <GeminiKeyModal theme="sage" />
    </div>
  );
}
