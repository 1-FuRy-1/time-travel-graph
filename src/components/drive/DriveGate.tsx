"use client";

import { useEffect, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Eye,
  EyeOff,
  FolderPlus,
  FolderSearch,
  KeyRound,
  Loader2,
  RefreshCw,
  X,
} from "lucide-react";
import { BracketButton } from "@/components/ui/BracketButton";
import { ModalPortal } from "@/components/ui/ModalPortal";
import { useDrive } from "@/lib/drive/context";
import { ATLAS_PALETTE } from "@/styles/atlas-tokens";
import { SAGE_PALETTE } from "@/styles/sage-tokens";

export function ReconnectDriveBanner({ theme = "dark" }: { theme?: "dark" | "sage" } = {}) {
  const { authStatus, driveError, reconnectDrive, busy, recoverCorruptIndex, pickFolderAndInit, createFolderAndInit, clearError } = useDrive();
  const isSage = theme === "sage";

  const bannerStyle = isSage
    ? {
        backgroundColor: "rgba(255, 245, 242, 0.9)",
        borderColor: "rgba(181, 69, 52, 0.25)",
        color: SAGE_PALETTE.ink,
      }
    : {
        backgroundColor: "#261816",
        borderColor: ATLAS_PALETTE.coralBorder,
        color: ATLAS_PALETTE.text,
      };
  const accentColor = isSage ? SAGE_PALETTE.error : ATLAS_PALETTE.coral;

  if (authStatus === "expired") {
    return (
      <div
        className={`${isSage ? "font-sage" : "font-atlas-sans"} flex flex-wrap items-center justify-between gap-3 border-b px-4 py-2.5 text-xs`}
        style={bannerStyle}
      >
        <div className="flex items-center gap-2">
          <AlertTriangle className="h-4 w-4 shrink-0" style={{ color: accentColor }} />
          <span>
            Google Drive session expired. Your in-memory work is safe — reconnect to resume saving.
          </span>
        </div>
        <button
          type="button"
          onClick={() => void reconnectDrive()}
          disabled={busy}
          className="inline-flex items-center gap-1.5 rounded border px-3 py-1 font-semibold transition-colors disabled:opacity-60"
          style={{
            backgroundColor: isSage ? SAGE_PALETTE.errorSoft : ATLAS_PALETTE.coralBg,
            borderColor: accentColor,
            color: accentColor,
          }}
        >
          {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
          Reconnect Drive
        </button>
      </div>
    );
  }

  if (!driveError) return null;

  const isFolderIssue =
    driveError.code === "FOLDER_NOT_FOUND" || driveError.code === "FOLDER_TRASHED";
  const isCorrupt = driveError.code === "CORRUPT_JSON";

  return (
    <div
      className={`${isSage ? "font-sage" : "font-atlas-sans"} flex flex-wrap items-center justify-between gap-3 border-b px-4 py-2.5 text-xs`}
      style={bannerStyle}
    >
      <div className="flex items-center gap-2">
        <AlertTriangle className="h-4 w-4 shrink-0" style={{ color: accentColor }} />
        <span>{driveError.message}</span>
      </div>
      <div className="flex items-center gap-2">
        {isFolderIssue && (
          <>
            <button
              type="button"
              onClick={() => void pickFolderAndInit()}
              disabled={busy}
              className="rounded border px-2.5 py-1 font-medium"
              style={
                isSage
                  ? {
                      backgroundColor: "rgba(255,255,255,0.7)",
                      borderColor: SAGE_PALETTE.hairlineStrong,
                      color: SAGE_PALETTE.ink,
                    }
                  : {
                      backgroundColor: ATLAS_PALETTE.panelSurface,
                      borderColor: ATLAS_PALETTE.panelBorder,
                      color: ATLAS_PALETTE.text,
                    }
              }
            >
              Pick folder
            </button>
            <button
              type="button"
              onClick={() => void createFolderAndInit()}
              disabled={busy}
              className="rounded border px-2.5 py-1 font-medium"
              style={
                isSage
                  ? {
                      backgroundColor: SAGE_PALETTE.lime,
                      borderColor: SAGE_PALETTE.ink,
                      color: SAGE_PALETTE.ink,
                    }
                  : {
                      backgroundColor: ATLAS_PALETTE.goldBg,
                      borderColor: ATLAS_PALETTE.goldBorder,
                      color: ATLAS_PALETTE.gold,
                    }
              }
            >
              New Star Atlas folder
            </button>
          </>
        )}
        {isCorrupt && (
          <button
            type="button"
            onClick={() => void recoverCorruptIndex()}
            disabled={busy}
            className="rounded border px-2.5 py-1 font-medium"
            style={
              isSage
                ? {
                    backgroundColor: SAGE_PALETTE.lime,
                    borderColor: SAGE_PALETTE.ink,
                    color: SAGE_PALETTE.ink,
                  }
                : {
                    backgroundColor: ATLAS_PALETTE.goldBg,
                    borderColor: ATLAS_PALETTE.goldBorder,
                    color: ATLAS_PALETTE.gold,
                  }
            }
          >
            Rebuild index.json
          </button>
        )}
        <button
          type="button"
          onClick={clearError}
          className="rounded p-1 opacity-70 hover:opacity-100"
          aria-label="Dismiss error"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>
  );
}

export function MissingGoogleEnvNotice({ missingVars }: { missingVars: string[] }) {
  return (
    <div
      className="font-atlas-sans rounded-md border p-4 text-left text-xs leading-relaxed"
      style={{
        backgroundColor: ATLAS_PALETTE.panelSurface,
        borderColor: ATLAS_PALETTE.coralBorder,
        color: ATLAS_PALETTE.text,
      }}
    >
      <div className="flex items-center gap-2 font-semibold" style={{ color: ATLAS_PALETTE.coral }}>
        <AlertTriangle className="h-4 w-4 shrink-0" />
        Google Drive configuration missing in .env.local
      </div>
      <p className="mt-1.5" style={{ color: ATLAS_PALETTE.textMuted }}>
        Add the following environment variables to enable Google Sign-In and Drive Picker. You can
        still click <strong style={{ color: ATLAS_PALETTE.text }}>Try Demo</strong> below with zero
        setup.
      </p>
      <ul className="mt-2 list-disc space-y-0.5 pl-5 font-mono text-[11px]" style={{ color: ATLAS_PALETTE.gold }}>
        {missingVars.map((v) => (
          <li key={v}>{v}</li>
        ))}
      </ul>
    </div>
  );
}

interface FolderSetupCardProps {
  onComplete?: () => void;
}

export function FolderSetupCard({ onComplete }: FolderSetupCardProps) {
  const { createFolderAndInit, pickFolderAndInit, folderBusy, envConfig, driveError } = useDrive();
  const [newFolderName, setNewFolderName] = useState("Star Atlas");
  const isFolderWorking = folderBusy !== null;

  const handleCreate = async () => {
    await createFolderAndInit(newFolderName);
    onComplete?.();
  };

  const handlePick = async () => {
    await pickFolderAndInit();
    onComplete?.();
  };

  return (
    <div className="space-y-4">
      <div>
        <div
          className="font-atlas-sans inline-flex items-center gap-1.5 rounded border px-2 py-0.5 text-[11px] font-medium"
          style={{
            backgroundColor: ATLAS_PALETTE.goldBg,
            borderColor: ATLAS_PALETTE.goldBorder,
            color: ATLAS_PALETTE.gold,
          }}
        >
          Step 2 of 3
        </div>
        <h2
          className="font-atlas-serif mt-2 text-xl font-semibold"
          style={{ color: ATLAS_PALETTE.text }}
        >
          Connect your Google Drive folder
        </h2>
        <p className="font-atlas-sans mt-1 text-sm" style={{ color: ATLAS_PALETTE.textMuted }}>
          Star Atlas saves your PDFs, graphs, explanations, and progress in the folder you choose
          using the <code>drive.file</code> scope.
        </p>
      </div>

      {driveError && (
        <div
          className="font-atlas-sans rounded border px-3 py-2 text-xs"
          style={{
            backgroundColor: ATLAS_PALETTE.coralBg,
            borderColor: ATLAS_PALETTE.coralBorder,
            color: ATLAS_PALETTE.coral,
          }}
        >
          {driveError.message}
        </div>
      )}

      {!envConfig.configured && (
        <MissingGoogleEnvNotice missingVars={envConfig.missingVars} />
      )}

      <div className="font-atlas-sans space-y-1.5">
        <label
          htmlFor="onboarding-folder-name"
          className="block text-xs font-medium"
          style={{ color: ATLAS_PALETTE.textMuted }}
        >
          New folder name (if creating)
        </label>
        <input
          id="onboarding-folder-name"
          type="text"
          value={newFolderName}
          onChange={(e) => setNewFolderName(e.target.value)}
          disabled={isFolderWorking}
          placeholder="Star Atlas"
          className="w-full rounded-md border px-3 py-2 text-sm outline-none"
          style={{
            backgroundColor: ATLAS_PALETTE.background,
            borderColor: ATLAS_PALETTE.panelBorder,
            color: ATLAS_PALETTE.text,
          }}
        />
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <button
          type="button"
          onClick={() => void handleCreate()}
          disabled={isFolderWorking || !newFolderName.trim()}
          className="font-atlas-sans flex flex-col items-start gap-2 rounded-lg border p-4 text-left transition-colors disabled:opacity-60"
          style={{
            backgroundColor: ATLAS_PALETTE.goldBg,
            borderColor: ATLAS_PALETTE.gold,
            color: ATLAS_PALETTE.text,
          }}
        >
          <div className="flex w-full items-center justify-between">
            <FolderPlus className="h-5 w-5" style={{ color: ATLAS_PALETTE.gold }} />
            {folderBusy === "create" && (
              <Loader2 className="h-4 w-4 animate-spin" style={{ color: ATLAS_PALETTE.gold }} />
            )}
          </div>
          <div className="text-sm font-semibold">Create Folder</div>
          <div className="text-xs" style={{ color: ATLAS_PALETTE.textMuted }}>
            Reuses an existing folder named &ldquo;{newFolderName.trim() || "Star Atlas"}&rdquo; if
            found, or creates one.
          </div>
        </button>

        <button
          type="button"
          onClick={() => void handlePick()}
          disabled={isFolderWorking || !envConfig.pickerApiKey || !envConfig.appId}
          className="font-atlas-sans flex flex-col items-start gap-2 rounded-lg border p-4 text-left transition-colors disabled:opacity-50"
          style={{
            backgroundColor: ATLAS_PALETTE.panelSurface,
            borderColor: ATLAS_PALETTE.panelBorder,
            color: ATLAS_PALETTE.text,
          }}
        >
          <div className="flex w-full items-center justify-between">
            <FolderSearch className="h-5 w-5" style={{ color: ATLAS_PALETTE.textMuted }} />
            {folderBusy === "pick" && (
              <Loader2 className="h-4 w-4 animate-spin" style={{ color: ATLAS_PALETTE.text }} />
            )}
          </div>
          <div className="text-sm font-semibold">Pick Existing Folder</div>
          <div className="text-xs" style={{ color: ATLAS_PALETTE.textMuted }}>
            Choose a folder you already keep notes in via Google Picker.
          </div>
        </button>
      </div>
    </div>
  );
}

interface FolderOptionsModalProps {
  open: boolean;
  onClose: () => void;
  theme?: "dark" | "sage";
}

export function FolderOptionsModal({ open, onClose, theme = "dark" }: FolderOptionsModalProps) {
  const {
    folderName,
    folderBusy,
    envConfig,
    pickFolderAndInit,
    createNewFolderAndSwitch,
  } = useDrive();
  const [newName, setNewName] = useState("Star Atlas");
  const [error, setError] = useState<string | null>(null);

  if (!open) return null;

  const isWorking = folderBusy !== null;
  const isSage = theme === "sage";

  const handlePickExisting = async () => {
    setError(null);
    await pickFolderAndInit();
    onClose();
  };

  const handleCreateFresh = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newName.trim();
    if (!trimmed) {
      setError("Enter a folder name.");
      return;
    }
    setError(null);
    try {
      await createNewFolderAndSwitch(trimmed);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create folder.");
    }
  };

  return (
    <ModalPortal
      onClose={onClose}
      preventClose={isWorking}
      scrimColor={isSage ? "rgba(20, 24, 18, 0.48)" : "rgba(0, 0, 0, 0.78)"}
    >
      <div
        className={`relative w-full max-w-md rounded-2xl border p-7 shadow-2xl ${isSage ? "font-sage" : ""}`}
        style={
          isSage
            ? {
                backgroundColor: "#F6FAF3",
                borderColor: SAGE_PALETTE.hairlineStrong,
                color: SAGE_PALETTE.ink,
              }
            : {
                backgroundColor: ATLAS_PALETTE.panelBg,
                borderColor: ATLAS_PALETTE.panelBorder,
                color: ATLAS_PALETTE.text,
              }
        }
      >
        <button
          type="button"
          onClick={onClose}
          disabled={isWorking}
          className="absolute top-5 right-5 rounded p-1 opacity-60 hover:opacity-100 disabled:opacity-30"
          style={{ color: isSage ? SAGE_PALETTE.ink : ATLAS_PALETTE.textMuted }}
          aria-label="Close modal"
        >
          <X className="h-4 w-4" />
        </button>

        <h2 className={`${isSage ? "font-sage tracking-tight" : "font-atlas-serif"} text-xl font-semibold`}>
          Google Drive Folder
        </h2>
        <p className="mt-1 text-xs" style={{ color: isSage ? SAGE_PALETTE.inkMuted : ATLAS_PALETTE.textMuted }}>
          Active folder:{" "}
          <strong style={{ color: isSage ? SAGE_PALETTE.ink : ATLAS_PALETTE.gold }}>
            {folderName || "Star Atlas"}
          </strong>
        </p>

        <div className="mt-6 space-y-5 text-sm">
          {isSage ? (
            <BracketButton
              variant="secondary"
              onClick={() => void handlePickExisting()}
              disabled={isWorking || !envConfig.pickerApiKey || !envConfig.appId}
              className="w-full"
            >
              {folderBusy === "pick" ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <FolderSearch className="h-4 w-4" />
              )}
              Pick Existing Folder
            </BracketButton>
          ) : (
            <button
              type="button"
              onClick={() => void handlePickExisting()}
              disabled={isWorking || !envConfig.pickerApiKey || !envConfig.appId}
              className="flex w-full items-center justify-between rounded-lg border px-4 py-3 text-left transition-colors disabled:opacity-50"
              style={{
                backgroundColor: ATLAS_PALETTE.panelSurface,
                borderColor: ATLAS_PALETTE.panelBorder,
                color: ATLAS_PALETTE.text,
              }}
            >
              <span className="flex items-center gap-2.5">
                <FolderSearch className="h-4 w-4" style={{ color: ATLAS_PALETTE.gold }} />
                <span className="font-semibold">Pick Existing Folder</span>
              </span>
              {folderBusy === "pick" && <Loader2 className="h-4 w-4 animate-spin" />}
            </button>
          )}

          <form
            onSubmit={(e) => void handleCreateFresh(e)}
            className="space-y-3 border-t pt-5"
            style={{ borderColor: isSage ? SAGE_PALETTE.hairline : ATLAS_PALETTE.panelBorder }}
          >
            <label
              htmlFor="new-drive-folder-name"
              className="block text-[11px] font-medium tracking-[0.06em] uppercase"
              style={{ color: isSage ? SAGE_PALETTE.inkMuted : ATLAS_PALETTE.textMuted }}
            >
              Create a new folder and switch to it
            </label>
            <input
              id="new-drive-folder-name"
              type="text"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              disabled={isWorking}
              placeholder="Star Atlas"
              className={
                isSage
                  ? "w-full border-b bg-transparent py-2 text-sm outline-none focus:border-[#141812]"
                  : "w-full rounded-md border px-3 py-2 text-xs outline-none"
              }
              style={
                isSage
                  ? { borderColor: SAGE_PALETTE.hairlineStrong, color: SAGE_PALETTE.ink }
                  : {
                      backgroundColor: ATLAS_PALETTE.background,
                      borderColor: ATLAS_PALETTE.panelBorder,
                      color: ATLAS_PALETTE.text,
                    }
              }
            />
            {isSage ? (
              <BracketButton
                type="submit"
                variant="primary"
                disabled={isWorking || !newName.trim()}
                className="w-full"
              >
                {folderBusy === "create" ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <FolderPlus className="h-3.5 w-3.5" />
                )}
                Create New Folder
              </BracketButton>
            ) : (
              <button
                type="submit"
                disabled={isWorking || !newName.trim()}
                className="flex w-full items-center justify-center gap-2 rounded-md border px-3 py-2 text-xs font-semibold disabled:opacity-50"
                style={{
                  backgroundColor: ATLAS_PALETTE.goldBg,
                  borderColor: ATLAS_PALETTE.gold,
                  color: ATLAS_PALETTE.gold,
                }}
              >
                {folderBusy === "create" ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <FolderPlus className="h-3.5 w-3.5" />
                )}
                Create New Folder
              </button>
            )}
          </form>

          {error && (
            <p className="text-xs" style={{ color: isSage ? SAGE_PALETTE.error : ATLAS_PALETTE.coral }}>
              {error}
            </p>
          )}
        </div>
      </div>
    </ModalPortal>
  );
}

interface GeminiKeySetupCardProps {
  allowReadOnlySkip: boolean;
  stepBadgeLabel?: string;
  onVerified?: () => void;
  onSkipReadOnly?: () => void;
}

export function GeminiKeySetupCard({
  allowReadOnlySkip,
  stepBadgeLabel = "Step 3 of 3",
  onVerified,
  onSkipReadOnly,
}: GeminiKeySetupCardProps) {
  const {
    verifyAndSaveGeminiKey,
    retrySavedGeminiKey,
    enableReadOnlyBrowse,
    savedKeyMessage,
    savedKeyRetryable,
    savedKeyBusy,
  } = useDrive();
  const [inputKey, setInputKey] = useState("");
  const [rememberKey, setRememberKey] = useState(false);
  const [showKey, setShowKey] = useState(false);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [errorRetryable, setErrorRetryable] = useState(false);

  const runVerify = async () => {
    setChecking(true);
    setError(null);
    setErrorRetryable(false);
    const result = await verifyAndSaveGeminiKey(inputKey, { remember: rememberKey });
    setChecking(false);
    if (!result.valid) {
      setError(result.error || "Could not verify Gemini API key.");
      setErrorRetryable(Boolean(result.retryable));
      return;
    }
    setInputKey("");
    setRememberKey(false);
    if (!result.rememberError) {
      onVerified?.();
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    await runVerify();
  };

  return (
    <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
      <div>
        <div
          className="font-atlas-sans inline-flex items-center gap-1.5 rounded border px-2 py-0.5 text-[11px] font-medium"
          style={{
            backgroundColor: ATLAS_PALETTE.goldBg,
            borderColor: ATLAS_PALETTE.goldBorder,
            color: ATLAS_PALETTE.gold,
          }}
        >
          {stepBadgeLabel}
        </div>
        <h2
          className="font-atlas-serif mt-2 text-xl font-semibold"
          style={{ color: ATLAS_PALETTE.text }}
        >
          Add your free Gemini API key
        </h2>
        <p className="font-atlas-sans mt-1 text-sm" style={{ color: ATLAS_PALETTE.textMuted }}>
          One free key powers handwritten OCR, concept extraction, merging, and tailored
          explanations. Held in memory only unless you choose to remember it in your Google account.
        </p>
      </div>

      {savedKeyMessage && (
        <div
          className="font-atlas-sans space-y-1.5 rounded border px-3 py-2 text-xs"
          style={{
            backgroundColor: ATLAS_PALETTE.coralBg,
            borderColor: ATLAS_PALETTE.coralBorder,
            color: ATLAS_PALETTE.coral,
          }}
        >
          <p>{savedKeyMessage}</p>
          {savedKeyRetryable && (
            <button
              type="button"
              onClick={() => void retrySavedGeminiKey()}
              disabled={savedKeyBusy}
              className="inline-flex items-center gap-1.5 font-medium underline disabled:opacity-55"
              style={{ color: ATLAS_PALETTE.text }}
            >
              {savedKeyBusy ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : (
                <RefreshCw className="h-3 w-3" />
              )}
              Retry saved key
            </button>
          )}
        </div>
      )}

      <ol
        className="font-atlas-sans space-y-1.5 rounded-md border p-3.5 text-xs leading-relaxed"
        style={{
          backgroundColor: ATLAS_PALETTE.panelSurface,
          borderColor: ATLAS_PALETTE.panelBorder,
          color: ATLAS_PALETTE.text,
        }}
      >
        <li>
          1. Open{" "}
          <a
            href="https://aistudio.google.com/apikey"
            target="_blank"
            rel="noopener noreferrer"
            className="underline"
            style={{ color: ATLAS_PALETTE.gold }}
          >
            aistudio.google.com/apikey
          </a>
        </li>
        <li>2. Click &ldquo;Create API Key&rdquo; (free tier, no credit card needed).</li>
        <li>3. Paste it below — never stored in browser storage or logged by our server.</li>
      </ol>

      <div className="space-y-2">
        <label
          htmlFor="gemini-api-key-input"
          className="font-atlas-sans block text-xs font-medium"
          style={{ color: ATLAS_PALETTE.textMuted }}
        >
          Gemini API Key
        </label>
        <div className="relative">
          <KeyRound
            className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2"
            style={{ color: ATLAS_PALETTE.textMuted }}
          />
          <input
            id="gemini-api-key-input"
            type={showKey ? "text" : "password"}
            value={inputKey}
            onChange={(e) => setInputKey(e.target.value)}
            placeholder="AIza..."
            autoComplete="off"
            spellCheck={false}
            required
            className="font-atlas-sans w-full rounded-md border py-2.5 pr-10 pl-9 text-sm outline-none focus:ring-1"
            style={{
              backgroundColor: ATLAS_PALETTE.background,
              borderColor: error ? ATLAS_PALETTE.coral : ATLAS_PALETTE.panelBorder,
              color: ATLAS_PALETTE.text,
            }}
          />
          <button
            type="button"
            onClick={() => setShowKey((s) => !s)}
            className="absolute top-1/2 right-2.5 -translate-y-1/2 p-1 opacity-75 hover:opacity-100"
            style={{ color: ATLAS_PALETTE.textMuted }}
            aria-label={showKey ? "Hide API key" : "Show API key"}
          >
            {showKey ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
          </button>
        </div>

        <p className="font-atlas-sans text-xs leading-relaxed" style={{ color: ATLAS_PALETTE.textMuted }}>
          Your PDFs and progress are saved in your Google Drive. To avoid repeat processing, our
          server also keeps text and explanations generated from your PDFs, including any names or
          emails printed in them, and reuses them only for identical content. PDF content is sent
          to Google&apos;s Gemini using your key. On Gemini&apos;s free tier, Google may use it to
          improve its products, and human reviewers may read it.
        </p>

        <label
          htmlFor="card-remember-key"
          className="font-atlas-sans flex cursor-pointer items-center gap-2 text-xs"
          style={{ color: ATLAS_PALETTE.textMuted }}
        >
          <input
            id="card-remember-key"
            type="checkbox"
            checked={rememberKey}
            onChange={(e) => setRememberKey(e.target.checked)}
            disabled={checking}
            className="h-3.5 w-3.5"
          />
          <span>Remember my key</span>
          <span className="opacity-70">(saved privately to your Google Drive app data)</span>
        </label>

        {error && (
          <div className="font-atlas-sans space-y-1.5 text-xs" style={{ color: ATLAS_PALETTE.coral }}>
            <p>{error}</p>
            {errorRetryable && (
              <button
                type="button"
                onClick={() => void runVerify()}
                disabled={checking || !inputKey.trim()}
                className="inline-flex items-center gap-1.5 font-medium underline disabled:opacity-55"
                style={{ color: ATLAS_PALETTE.text }}
              >
                {checking ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : (
                  <RefreshCw className="h-3 w-3" />
                )}
                Retry
              </button>
            )}
          </div>
        )}
      </div>

      <button
        type="submit"
        disabled={checking || !inputKey.trim()}
        className="font-atlas-sans flex w-full items-center justify-center gap-2 rounded-md border px-4 py-2.5 text-sm font-semibold transition-colors disabled:opacity-55"
        style={{
          backgroundColor: ATLAS_PALETTE.gold,
          borderColor: ATLAS_PALETTE.gold,
          color: "#070B16",
        }}
      >
        {checking ? (
          <>
            <Loader2 className="h-4 w-4 animate-spin" />
            Verifying key...
          </>
        ) : (
          <>
            <CheckCircle2 className="h-4 w-4" />
            Verify &amp; Continue
          </>
        )}
      </button>

      {allowReadOnlySkip && (
        <div className="text-center">
          <button
            type="button"
            onClick={() => {
              enableReadOnlyBrowse();
              onSkipReadOnly?.();
            }}
            className="font-atlas-sans text-xs underline opacity-80 hover:opacity-100"
            style={{ color: ATLAS_PALETTE.textMuted }}
          >
            Browse saved graphs (read-only)
          </button>
        </div>
      )}
    </form>
  );
}

export function GeminiKeyModal({ theme = "dark" }: { theme?: "dark" | "sage" } = {}) {
  const {
    isKeyModalOpen,
    closeKeyModal,
    geminiApiKey,
    savedKeyMessage,
    savedKeyRetryable,
    savedKeyBusy,
    retrySavedGeminiKey,
    clearGeminiKey,
    verifyAndSaveGeminiKey,
  } = useDrive();
  const [inputKey, setInputKey] = useState("");
  const [rememberKey, setRememberKey] = useState(false);
  const [showKey, setShowKey] = useState(false);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [errorRetryable, setErrorRetryable] = useState(false);

  useEffect(() => {
    if (!isKeyModalOpen) {
      setInputKey("");
      setRememberKey(false);
      setShowKey(false);
      setError(null);
      setErrorRetryable(false);
    }
  }, [isKeyModalOpen]);

  if (!isKeyModalOpen) return null;

  const isSage = theme === "sage";

  if (isSage) {
    const runSageVerify = async () => {
      setChecking(true);
      setError(null);
      setErrorRetryable(false);
      const result = await verifyAndSaveGeminiKey(inputKey, { remember: rememberKey });
      setChecking(false);
      if (!result.valid) {
        setError(result.error || "Could not verify Gemini API key.");
        setErrorRetryable(Boolean(result.retryable));
        return;
      }
      setInputKey("");
      setRememberKey(false);
      if (!result.rememberError) {
        closeKeyModal();
      }
    };

    const handleSageSubmit = async (e: React.FormEvent) => {
      e.preventDefault();
      await runSageVerify();
    };

    return (
      <ModalPortal onClose={closeKeyModal} preventClose={checking} scrimColor="rgba(20, 24, 18, 0.48)">
        <div
          className="font-sage relative w-full max-w-md rounded-2xl border p-7 shadow-2xl"
          style={{
            backgroundColor: "#F6FAF3",
            borderColor: SAGE_PALETTE.hairlineStrong,
            color: SAGE_PALETTE.ink,
          }}
        >
          <button
            type="button"
            onClick={closeKeyModal}
            className="absolute top-5 right-5 rounded p-1 opacity-60 hover:opacity-100"
            style={{ color: SAGE_PALETTE.ink }}
            aria-label="Close modal"
          >
            <X className="h-4 w-4" />
          </button>

          <form onSubmit={(e) => void handleSageSubmit(e)} className="space-y-5">
            <div className="space-y-1.5">
              <h2 className="text-xl font-semibold tracking-tight">Gemini API Key</h2>
              <p className="text-xs leading-relaxed" style={{ color: SAGE_PALETTE.inkSoft }}>
                One free key from{" "}
                <a
                  href="https://aistudio.google.com/apikey"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="underline underline-offset-4"
                  style={{ color: SAGE_PALETTE.ink }}
                >
                  aistudio.google.com/apikey
                </a>{" "}
                powers OCR, graphs, and explanations. Held in memory only unless you choose to
                remember it in your Google account.
              </p>
            </div>

            {savedKeyMessage && (
              <div
                className="space-y-1.5 border-l-2 pl-3 text-xs leading-relaxed"
                style={{ borderColor: SAGE_PALETTE.error, color: SAGE_PALETTE.error }}
              >
                <p>{savedKeyMessage}</p>
                {savedKeyRetryable && (
                  <button
                    type="button"
                    onClick={() => void retrySavedGeminiKey()}
                    disabled={savedKeyBusy}
                    className="inline-flex items-center gap-1.5 font-medium underline underline-offset-4 disabled:opacity-55"
                    style={{ color: SAGE_PALETTE.ink }}
                  >
                    {savedKeyBusy ? (
                      <Loader2 className="h-3 w-3 animate-spin" />
                    ) : (
                      <RefreshCw className="h-3 w-3" />
                    )}
                    Retry saved key
                  </button>
                )}
              </div>
            )}

            <div className="relative flex items-center">
              <input
                type={showKey ? "text" : "password"}
                value={inputKey}
                onChange={(e) => setInputKey(e.target.value)}
                placeholder="AIza..."
                autoComplete="off"
                spellCheck={false}
                required
                className="w-full border-b bg-transparent py-2.5 pr-9 text-sm outline-none focus:border-[#141812]"
                style={{
                  borderColor: error ? SAGE_PALETTE.error : SAGE_PALETTE.hairlineStrong,
                  color: SAGE_PALETTE.ink,
                }}
              />
              <button
                type="button"
                onClick={() => setShowKey((s) => !s)}
                className="absolute right-1 p-1 opacity-60 hover:opacity-100"
                style={{ color: SAGE_PALETTE.ink }}
                aria-label={showKey ? "Hide API key" : "Show API key"}
              >
                {showKey ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>

            <p className="text-[11.5px] leading-relaxed" style={{ color: SAGE_PALETTE.inkMuted }}>
              Your PDFs and progress are saved in your Google Drive. To avoid repeat processing, our
              server also keeps text and explanations generated from your PDFs, including any names
              or emails printed in them, and reuses them only for identical content. PDF content is
              sent to Google&apos;s Gemini using your key. On Gemini&apos;s free tier, Google may
              use it to improve its products, and human reviewers may read it.
            </p>

            <label
              htmlFor="modal-remember-key"
              className="flex cursor-pointer items-center gap-2 text-xs"
              style={{ color: SAGE_PALETTE.inkSoft }}
            >
              <input
                id="modal-remember-key"
                type="checkbox"
                checked={rememberKey}
                onChange={(e) => setRememberKey(e.target.checked)}
                disabled={checking}
                className="h-3.5 w-3.5 accent-[#141812]"
              />
              <span>Remember my key</span>
              <span className="opacity-70">(Google Drive app data)</span>
            </label>

            {error && (
              <div className="space-y-1.5 text-xs" style={{ color: SAGE_PALETTE.error }}>
                <p>{error}</p>
                {errorRetryable && (
                  <button
                    type="button"
                    onClick={() => void runSageVerify()}
                    disabled={checking || !inputKey.trim()}
                    className="inline-flex items-center gap-1.5 font-medium underline underline-offset-4 disabled:opacity-55"
                    style={{ color: SAGE_PALETTE.ink }}
                  >
                    {checking ? (
                      <Loader2 className="h-3 w-3 animate-spin" />
                    ) : (
                      <RefreshCw className="h-3 w-3" />
                    )}
                    Retry
                  </button>
                )}
              </div>
            )}

            <BracketButton type="submit" variant="primary" disabled={checking || !inputKey.trim()} className="w-full">
              {checking ? <Loader2 className="h-4 w-4 animate-spin" /> : <CheckCircle2 className="h-4 w-4" />}
              {checking ? "Verifying..." : "Verify & Save"}
            </BracketButton>
          </form>

          {geminiApiKey && (
            <div
              className="mt-5 flex items-center justify-between border-t pt-3 text-xs"
              style={{ borderColor: SAGE_PALETTE.hairline }}
            >
              <span style={{ color: SAGE_PALETTE.inkMuted }}>Verified key active in memory.</span>
              <button
                type="button"
                onClick={() => {
                  clearGeminiKey();
                  closeKeyModal();
                }}
                className="underline"
                style={{ color: SAGE_PALETTE.error }}
              >
                Clear key
              </button>
            </div>
          )}
        </div>
      </ModalPortal>
    );
  }

  return (
    <ModalPortal onClose={closeKeyModal} scrimColor="rgba(0, 0, 0, 0.78)">
      <div
        className="relative w-full max-w-md rounded-lg border p-6 shadow-2xl"
        style={{
          backgroundColor: ATLAS_PALETTE.panelBg,
          borderColor: ATLAS_PALETTE.panelBorder,
        }}
      >
        <button
          type="button"
          onClick={closeKeyModal}
          className="absolute top-4 right-4 rounded p-1 opacity-70 hover:opacity-100"
          style={{ color: ATLAS_PALETTE.textMuted }}
          aria-label="Close modal"
        >
          <X className="h-4 w-4" />
        </button>

        <GeminiKeySetupCard
          allowReadOnlySkip={false}
          stepBadgeLabel={geminiApiKey ? "Key Active" : "Gemini Key Required"}
          onVerified={closeKeyModal}
        />

        {geminiApiKey && (
          <div
            className="font-atlas-sans mt-4 flex items-center justify-between border-t pt-3 text-xs"
            style={{ borderColor: ATLAS_PALETTE.panelBorder }}
          >
            <span style={{ color: ATLAS_PALETTE.textMuted }}>
              A verified key is active in memory.
            </span>
            <button
              type="button"
              onClick={() => {
                clearGeminiKey();
                closeKeyModal();
              }}
              className="underline"
              style={{ color: ATLAS_PALETTE.coral }}
            >
              Clear key
            </button>
          </div>
        )}
      </div>
    </ModalPortal>
  );
}
