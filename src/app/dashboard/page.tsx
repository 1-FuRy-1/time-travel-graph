"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  Cloud,
  ExternalLink,
  FileText,
  FolderOpen,
  KeyRound,
  Loader2,
  LogOut,
  Paperclip,
  Plus,
  RefreshCw,
  Trash2,
} from "lucide-react";
import { PdfIngestModal } from "@/components/dashboard/DashboardModals";
import {
  FolderOptionsModal,
  GeminiKeyModal,
  ReconnectDriveBanner,
} from "@/components/drive/DriveGate";
import { saveReturnRoute } from "@/lib/drive/auth";
import { useDrive } from "@/lib/drive/context";
import { ATLAS_PALETTE } from "@/styles/atlas-tokens";
import type { DriveIndexGraphEntry } from "@/types/drive";

export default function DashboardPage() {
  const router = useRouter();
  const {
    authStatus,
    hydrating,
    folderName,
    driveIndex,
    geminiApiKey,
    syncStatus,
    refreshIndex,
    saveIndexUpdate,
    signOut,
    openKeyModal,
    busy,
    folderBusy,
  } = useDrive();

  const [newModalOpen, setNewModalOpen] = useState(false);
  const [folderOptionsOpen, setFolderOptionsOpen] = useState(false);
  const [attachTarget, setAttachTarget] = useState<DriveIndexGraphEntry | null>(null);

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

  const handleDeleteGraph = async (entry: DriveIndexGraphEntry) => {
    if (!driveIndex) return;
    const ok = window.confirm(`Remove "${entry.title}" from your Star Atlas dashboard?`);
    if (!ok) return;

    const now = new Date().toISOString();
    await saveIndexUpdate({
      ...driveIndex,
      updatedAt: now,
      graphs: {
        ...driveIndex.graphs,
        [entry.id]: {
          ...entry,
          updatedAt: now,
          deletedAt: now,
        },
      },
    });
  };

  if (hydrating) {
    return (
      <div
        className="font-atlas-sans flex h-screen w-screen flex-col items-center justify-center gap-3"
        style={{ backgroundColor: ATLAS_PALETTE.background, color: ATLAS_PALETTE.textMuted }}
      >
        <Loader2 className="h-6 w-6 animate-spin" style={{ color: ATLAS_PALETTE.gold }} />
        <span className="text-sm">Restoring your Google Drive session...</span>
      </div>
    );
  }

  if (authStatus === "signed_out" || !driveIndex) {
    return (
      <div
        className="flex h-screen w-screen flex-col items-center justify-center p-6 text-center"
        style={{ backgroundColor: ATLAS_PALETTE.background, color: ATLAS_PALETTE.text }}
      >
        <h1 className="font-atlas-serif text-2xl font-semibold">Sign in to view your Dashboard</h1>
        <p className="font-atlas-sans mt-2 max-w-sm text-sm" style={{ color: ATLAS_PALETTE.textMuted }}>
          Sign in with Google to load your Drive folder and saved knowledge graphs.
        </p>
        <div className="mt-5 flex items-center gap-3">
          <Link
            href="/"
            onClick={() => saveReturnRoute("/dashboard")}
            className="font-atlas-sans rounded-md border px-4 py-2 text-sm font-semibold"
            style={{
              backgroundColor: ATLAS_PALETTE.gold,
              borderColor: ATLAS_PALETTE.gold,
              color: "#070B16",
            }}
          >
            Go to Sign In
          </Link>
          <Link
            href="/demo"
            className="font-atlas-sans rounded-md border px-4 py-2 text-sm font-medium"
            style={{
              backgroundColor: ATLAS_PALETTE.panelSurface,
              borderColor: ATLAS_PALETTE.panelBorder,
              color: ATLAS_PALETTE.text,
            }}
          >
            Try Demo
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div
      className="flex h-screen w-screen flex-col overflow-hidden"
      style={{ backgroundColor: ATLAS_PALETTE.background, color: ATLAS_PALETTE.text }}
    >
      <header
        className="font-atlas-sans flex h-14 shrink-0 items-center justify-between gap-4 border-b px-6"
        style={{
          backgroundColor: ATLAS_PALETTE.topBarBg,
          borderColor: ATLAS_PALETTE.topBarBorder,
        }}
      >
        <div className="flex items-center gap-3">
          <span className="font-atlas-serif text-lg font-semibold">Star Atlas</span>
          <span
            className="hidden items-center gap-1 rounded border px-2 py-0.5 text-xs sm:inline-flex"
            style={{
              backgroundColor: ATLAS_PALETTE.panelSurface,
              borderColor: ATLAS_PALETTE.panelBorder,
              color: ATLAS_PALETTE.textMuted,
            }}
          >
            <Cloud className="h-3.5 w-3.5" />
            {syncStatus === "syncing" ? "Syncing..." : "Drive Connected"}
          </span>
        </div>

        <div className="flex items-center gap-2 text-xs">
          <button
            type="button"
            onClick={() => setFolderOptionsOpen(true)}
            disabled={folderBusy !== null}
            className="hidden items-center gap-1.5 rounded border px-2.5 py-1.5 font-medium disabled:opacity-50 md:inline-flex"
            style={{
              backgroundColor: ATLAS_PALETTE.panelSurface,
              borderColor: ATLAS_PALETTE.panelBorder,
              color: ATLAS_PALETTE.textMuted,
            }}
            title="Switch or create a Google Drive folder"
          >
            {folderBusy !== null ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <FolderOpen className="h-3.5 w-3.5" />
            )}
            <span>Folder: {folderName || "Star Atlas"}</span>
          </button>

          <button
            type="button"
            onClick={openKeyModal}
            className="inline-flex items-center gap-1.5 rounded border px-2.5 py-1.5 font-medium"
            style={{
              backgroundColor: geminiApiKey ? ATLAS_PALETTE.goldBg : ATLAS_PALETTE.panelSurface,
              borderColor: geminiApiKey ? ATLAS_PALETTE.goldBorder : ATLAS_PALETTE.coralBorder,
              color: geminiApiKey ? ATLAS_PALETTE.gold : ATLAS_PALETTE.coral,
            }}
          >
            <KeyRound className="h-3.5 w-3.5" />
            {geminiApiKey ? "Gemini Key Ready" : "Add Gemini Key"}
          </button>

          <button
            type="button"
            onClick={() => void refreshIndex()}
            disabled={busy || syncStatus === "syncing"}
            className="inline-flex items-center gap-1.5 rounded border px-2.5 py-1.5 disabled:opacity-50"
            style={{
              backgroundColor: ATLAS_PALETTE.panelSurface,
              borderColor: ATLAS_PALETTE.panelBorder,
              color: ATLAS_PALETTE.text,
            }}
            title="Refresh from Google Drive"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${syncStatus === "syncing" ? "animate-spin" : ""}`} />
          </button>

          <button
            type="button"
            onClick={() => {
              signOut();
              router.push("/");
            }}
            className="inline-flex items-center gap-1.5 rounded border px-2.5 py-1.5"
            style={{
              backgroundColor: ATLAS_PALETTE.panelSurface,
              borderColor: ATLAS_PALETTE.panelBorder,
              color: ATLAS_PALETTE.textMuted,
            }}
          >
            <LogOut className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Sign out</span>
          </button>
        </div>
      </header>

      <ReconnectDriveBanner />

      <main className="mx-auto w-full max-w-5xl flex-1 overflow-y-auto px-6 py-8">
        <div className="mb-6 flex flex-wrap items-center justify-between gap-4">
          <div>
            <h1 className="font-atlas-serif text-2xl font-semibold">Your Knowledge Graphs</h1>
            <p className="font-atlas-sans mt-1 text-sm" style={{ color: ATLAS_PALETTE.textMuted }}>
              Loaded from <code>index.json</code> in your Google Drive. Full graphs load only when
              opened.
            </p>
          </div>
          <button
            type="button"
            onClick={handleOpenNew}
            className="font-atlas-sans inline-flex items-center gap-2 rounded-md border px-4 py-2 text-sm font-semibold"
            style={{
              backgroundColor: ATLAS_PALETTE.gold,
              borderColor: ATLAS_PALETTE.gold,
              color: "#070B16",
            }}
          >
            <Plus className="h-4 w-4" />
            New Graph
          </button>
        </div>

        {graphs.length === 0 ? (
          <div
            className="font-atlas-sans flex flex-col items-center justify-center rounded-xl border border-dashed px-6 py-16 text-center"
            style={{
              backgroundColor: ATLAS_PALETTE.panelBg,
              borderColor: ATLAS_PALETTE.panelBorder,
            }}
          >
            <FileText className="mb-3 h-8 w-8 opacity-60" style={{ color: ATLAS_PALETTE.gold }} />
            <h2 className="font-atlas-serif text-lg font-semibold">No graphs yet</h2>
            <p className="mt-1 max-w-sm text-sm" style={{ color: ATLAS_PALETTE.textMuted }}>
              Upload a digital PDF or handwritten notes to build your first 3D prerequisite tower.
            </p>
            <button
              type="button"
              onClick={handleOpenNew}
              className="mt-5 inline-flex items-center gap-2 rounded-md border px-4 py-2 text-sm font-semibold"
              style={{
                backgroundColor: ATLAS_PALETTE.goldBg,
                borderColor: ATLAS_PALETTE.gold,
                color: ATLAS_PALETTE.gold,
              }}
            >
              <Plus className="h-4 w-4" />
              New Graph
            </button>
          </div>
        ) : (
          <div className="grid gap-4 sm:grid-cols-2">
            {graphs.map((entry) => {
              const pct =
                entry.nodeCount > 0
                  ? Math.round((entry.understoodCount / entry.nodeCount) * 100)
                  : 0;
              return (
                <article
                  key={entry.id}
                  className="font-atlas-sans flex flex-col justify-between gap-4 rounded-xl border p-5"
                  style={{
                    backgroundColor: ATLAS_PALETTE.panelBg,
                    borderColor: ATLAS_PALETTE.panelBorder,
                  }}
                >
                  <div className="space-y-3">
                    <div className="flex items-start justify-between gap-2">
                      <h2 className="font-atlas-serif text-lg font-semibold leading-snug">
                        {entry.title}
                      </h2>
                      <button
                        type="button"
                        onClick={() => void handleDeleteGraph(entry)}
                        className="rounded p-1 opacity-55 hover:opacity-100"
                        style={{ color: ATLAS_PALETTE.textMuted }}
                        title="Remove from dashboard"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 text-xs" style={{ color: ATLAS_PALETTE.textMuted }}>
                      <span className="tabular-nums">{entry.nodeCount} concepts</span>
                      <span>·</span>
                      <span className="tabular-nums" style={{ color: ATLAS_PALETTE.gold }}>
                        {entry.understoodCount} understood ({pct}%)
                      </span>
                      <span>·</span>
                      <span>Updated {new Date(entry.updatedAt).toLocaleDateString()}</span>
                    </div>

                    <div
                      className="h-1.5 w-full overflow-hidden rounded-full"
                      style={{ backgroundColor: ATLAS_PALETTE.panelSurface }}
                    >
                      <div
                        className="h-full transition-all"
                        style={{ width: `${pct}%`, backgroundColor: ATLAS_PALETTE.gold }}
                      />
                    </div>

                    {entry.sourcePdfs.length > 0 && (
                      <div className="flex flex-wrap gap-1.5">
                        {entry.sourcePdfs.map((pdf) => (
                          <span
                            key={pdf.sourceId}
                            className="inline-flex items-center gap-1 rounded border px-2 py-0.5 text-[11px]"
                            style={{
                              backgroundColor: ATLAS_PALETTE.panelSurface,
                              borderColor: ATLAS_PALETTE.panelBorder,
                              color: ATLAS_PALETTE.textMuted,
                            }}
                          >
                            <FileText className="h-3 w-3 shrink-0" />
                            <span className="max-w-[160px] truncate">{pdf.fileName}</span>
                            {pdf.pageRange && (
                              <span>
                                p.{pdf.pageRange.startPage}–{pdf.pageRange.endPage}
                              </span>
                            )}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>

                  <div className="flex items-center gap-2 pt-1">
                    <Link
                      href={`/atlas/${encodeURIComponent(entry.id)}`}
                      className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-md border px-3 py-2 text-xs font-semibold"
                      style={{
                        backgroundColor: ATLAS_PALETTE.gold,
                        borderColor: ATLAS_PALETTE.gold,
                        color: "#070B16",
                      }}
                    >
                      <ExternalLink className="h-3.5 w-3.5" />
                      Open Atlas
                    </Link>
                    <button
                      type="button"
                      onClick={() => handleOpenAttach(entry)}
                      className="inline-flex items-center gap-1.5 rounded-md border px-3 py-2 text-xs font-medium"
                      style={{
                        backgroundColor: ATLAS_PALETTE.panelSurface,
                        borderColor: ATLAS_PALETTE.panelBorder,
                        color: ATLAS_PALETTE.text,
                      }}
                    >
                      <Paperclip className="h-3.5 w-3.5" />
                      Attach PDF
                    </button>
                  </div>
                </article>
              );
            })}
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

      <FolderOptionsModal
        open={folderOptionsOpen}
        onClose={() => setFolderOptionsOpen(false)}
      />

      <GeminiKeyModal />
    </div>
  );
}
