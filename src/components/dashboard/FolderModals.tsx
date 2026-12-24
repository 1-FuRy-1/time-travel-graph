"use client";

import { useState } from "react";
import { AlertTriangle, FolderInput, FolderPlus, Loader2, Pencil, X } from "lucide-react";
import { BracketButton } from "@/components/ui/BracketButton";
import { ModalPortal } from "@/components/ui/ModalPortal";
import type { MoveDestinationOption } from "@/lib/folder-dashboard";
import { SAGE_PALETTE } from "@/styles/sage-tokens";

interface FolderNameModalProps {
  mode: "create" | "rename";
  initialName?: string;
  busy?: boolean;
  error?: string | null;
  onCancel: () => void;
  onSubmit: (name: string) => void;
}

export function FolderNameModal({
  mode,
  initialName = "",
  busy = false,
  error = null,
  onCancel,
  onSubmit,
}: FolderNameModalProps) {
  const [name, setName] = useState(initialName);
  const [localError, setLocalError] = useState<string | null>(null);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) {
      setLocalError("Enter a folder name.");
      return;
    }
    if (trimmed.length > 120) {
      setLocalError("Folder name must be 120 characters or fewer.");
      return;
    }
    setLocalError(null);
    onSubmit(trimmed);
  };

  return (
    <ModalPortal onClose={onCancel} preventClose={busy} scrimColor="rgba(20, 24, 18, 0.48)">
      <div
        className="font-sage relative w-full max-w-sm rounded-2xl border p-7 shadow-2xl"
        style={{
          backgroundColor: "#F6FAF3",
          borderColor: SAGE_PALETTE.hairlineStrong,
          color: SAGE_PALETTE.ink,
        }}
      >
        <button
          type="button"
          onClick={onCancel}
          disabled={busy}
          className="absolute top-5 right-5 rounded p-1 opacity-60 hover:opacity-100 disabled:opacity-30"
          style={{ color: SAGE_PALETTE.ink }}
          aria-label="Close modal"
        >
          <X className="h-4 w-4" />
        </button>

        <div className="mb-4 flex items-center gap-2.5">
          {mode === "create" ? (
            <FolderPlus className="h-5 w-5" style={{ color: SAGE_PALETTE.ink }} />
          ) : (
            <Pencil className="h-5 w-5" style={{ color: SAGE_PALETTE.ink }} />
          )}
          <h2 className="text-xl font-semibold tracking-tight">
            {mode === "create" ? "Create folder" : "Rename folder"}
          </h2>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label
              htmlFor="subject-folder-name"
              className="mb-1 block text-[11px] font-medium tracking-[0.06em] uppercase"
              style={{ color: SAGE_PALETTE.inkMuted }}
            >
              Folder name
            </label>
            <input
              id="subject-folder-name"
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              disabled={busy}
              maxLength={120}
              autoFocus
              placeholder="e.g., Algorithms"
              className="w-full border-b bg-transparent py-2 text-sm outline-none focus:border-[#141812]"
              style={{
                borderColor: SAGE_PALETTE.hairlineStrong,
                color: SAGE_PALETTE.ink,
              }}
            />
          </div>

          {(localError || error) && (
            <p className="text-xs leading-relaxed" style={{ color: SAGE_PALETTE.error }}>
              {localError || error}
            </p>
          )}

          <div className="flex items-center justify-end gap-3 pt-1">
            <BracketButton variant="ghost" onClick={onCancel} disabled={busy}>
              Cancel
            </BracketButton>
            <BracketButton type="submit" variant="primary" disabled={busy || !name.trim()}>
              {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              {mode === "create" ? "Create folder" : "Save name"}
            </BracketButton>
          </div>
        </form>
      </div>
    </ModalPortal>
  );
}

interface DeleteFolderModalProps {
  folderName: string;
  warningMessage: string;
  graphCount: number;
  busy?: boolean;
  error?: string | null;
  onCancel: () => void;
  onConfirm: () => void;
}

export function DeleteFolderModal({
  folderName,
  warningMessage,
  graphCount,
  busy = false,
  error = null,
  onCancel,
  onConfirm,
}: DeleteFolderModalProps) {
  return (
    <ModalPortal onClose={onCancel} preventClose={busy} scrimColor="rgba(20, 24, 18, 0.48)">
      <div
        className="font-sage relative w-full max-w-sm rounded-2xl border p-7 shadow-2xl"
        style={{
          backgroundColor: "#F6FAF3",
          borderColor: SAGE_PALETTE.hairlineStrong,
          color: SAGE_PALETTE.ink,
        }}
      >
        <button
          type="button"
          onClick={onCancel}
          disabled={busy}
          className="absolute top-5 right-5 rounded p-1 opacity-60 hover:opacity-100 disabled:opacity-30"
          style={{ color: SAGE_PALETTE.ink }}
          aria-label="Close modal"
        >
          <X className="h-4 w-4" />
        </button>

        <div className="mb-3 flex items-center gap-2.5">
          <AlertTriangle className="h-5 w-5 shrink-0" style={{ color: SAGE_PALETTE.error }} />
          <h2 className="text-xl font-semibold tracking-tight">Delete folder?</h2>
        </div>

        <p className="text-sm leading-relaxed" style={{ color: SAGE_PALETTE.inkSoft }}>
          {warningMessage}
        </p>

        {graphCount > 0 && (
          <p className="mt-2 text-xs leading-relaxed" style={{ color: SAGE_PALETTE.inkMuted }}>
            Any PDF shared with a graph outside &ldquo;{folderName}&rdquo; is moved to that
            graph&apos;s folder first so it is not lost. You can restore this folder from Google
            Drive trash later.
          </p>
        )}

        {error && (
          <p className="mt-3 text-xs leading-relaxed" style={{ color: SAGE_PALETTE.error }}>
            {error}
          </p>
        )}

        <div className="mt-6 flex items-center justify-end gap-3">
          <BracketButton variant="ghost" onClick={onCancel} disabled={busy}>
            Cancel
          </BracketButton>
          <button
            type="button"
            onClick={onConfirm}
            disabled={busy}
            className="font-sage inline-flex cursor-pointer items-center gap-2 rounded border px-4 py-2 text-xs font-semibold transition-opacity hover:opacity-90 disabled:opacity-50"
            style={{
              backgroundColor: SAGE_PALETTE.error,
              borderColor: SAGE_PALETTE.error,
              color: "#FFFFFF",
            }}
          >
            {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            Move to trash
          </button>
        </div>
      </div>
    </ModalPortal>
  );
}

interface MoveGraphModalProps {
  graphTitle: string;
  destinations: MoveDestinationOption[];
  busy?: boolean;
  error?: string | null;
  onCancel: () => void;
  onMove: (targetFolderId: string | null) => void;
}

export function MoveGraphModal({
  graphTitle,
  destinations,
  busy = false,
  error = null,
  onCancel,
  onMove,
}: MoveGraphModalProps) {
  const [selectedId, setSelectedId] = useState<string | null>(
    destinations[0]?.id ?? null
  );

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (destinations.length === 0) return;
    onMove(selectedId);
  };

  return (
    <ModalPortal onClose={onCancel} preventClose={busy} scrimColor="rgba(20, 24, 18, 0.48)">
      <div
        className="font-sage relative w-full max-w-sm rounded-2xl border p-7 shadow-2xl"
        style={{
          backgroundColor: "#F6FAF3",
          borderColor: SAGE_PALETTE.hairlineStrong,
          color: SAGE_PALETTE.ink,
        }}
      >
        <button
          type="button"
          onClick={onCancel}
          disabled={busy}
          className="absolute top-5 right-5 rounded p-1 opacity-60 hover:opacity-100 disabled:opacity-30"
          style={{ color: SAGE_PALETTE.ink }}
          aria-label="Close modal"
        >
          <X className="h-4 w-4" />
        </button>

        <div className="mb-3 flex items-center gap-2.5">
          <FolderInput className="h-5 w-5" style={{ color: SAGE_PALETTE.ink }} />
          <h2 className="text-xl font-semibold tracking-tight">Move graph</h2>
        </div>

        <p className="text-xs leading-relaxed" style={{ color: SAGE_PALETTE.inkSoft }}>
          Move <strong style={{ color: SAGE_PALETTE.ink }}>&ldquo;{graphTitle}&rdquo;</strong>{" "}
          along with its PDFs, progress, and chats.
        </p>

        {destinations.length === 0 ? (
          <div className="mt-4 space-y-4">
            <p className="text-xs leading-relaxed" style={{ color: SAGE_PALETTE.inkMuted }}>
              Create another folder first before moving this graph.
            </p>
            <div className="flex justify-end">
              <BracketButton variant="secondary" onClick={onCancel}>
                Close
              </BracketButton>
            </div>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="mt-4 space-y-4">
            <div className="space-y-2">
              {destinations.map((dest) => {
                const valueKey = dest.id ?? "__main__";
                const checked = selectedId === dest.id;
                return (
                  <label
                    key={valueKey}
                    className="flex cursor-pointer items-center gap-2.5 rounded-lg border px-3 py-2 text-sm transition-colors"
                    style={{
                      backgroundColor: checked ? "rgba(212, 245, 122, 0.35)" : "rgba(255,255,255,0.65)",
                      borderColor: checked ? SAGE_PALETTE.ink : "rgba(20, 24, 18, 0.14)",
                      color: SAGE_PALETTE.ink,
                    }}
                  >
                    <input
                      type="radio"
                      name="move-destination"
                      checked={checked}
                      disabled={busy}
                      onChange={() => setSelectedId(dest.id)}
                      className="accent-[#141812]"
                    />
                    <span className="truncate font-medium">{dest.label}</span>
                  </label>
                );
              })}
            </div>

            {error && (
              <p className="text-xs leading-relaxed" style={{ color: SAGE_PALETTE.error }}>
                {error}
              </p>
            )}

            <div className="flex items-center justify-end gap-3 pt-1">
              <BracketButton variant="ghost" onClick={onCancel} disabled={busy}>
                Cancel
              </BracketButton>
              <BracketButton type="submit" variant="primary" disabled={busy}>
                {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                Move
              </BracketButton>
            </div>
          </form>
        )}
      </div>
    </ModalPortal>
  );
}
