"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowLeft,
  FolderPlus,
  FolderSearch,
  KeyRound,
  Loader2,
  LogOut,
  RefreshCw,
  Trash2,
} from "lucide-react";
import { GeminiKeyModal, ReconnectDriveBanner } from "@/components/drive/DriveGate";
import { BracketButton } from "@/components/ui/BracketButton";
import { saveReturnRoute } from "@/lib/drive/auth";
import { useDrive } from "@/lib/drive/context";
import { SAGE_PALETTE } from "@/styles/sage-tokens";

export default function SettingsPage() {
  const router = useRouter();
  const {
    authStatus,
    hydrating,
    envConfig,
    accountEmail,
    folderId,
    folderName,
    folderBusy,
    busy,
    syncStatus,
    geminiApiKey,
    groqApiKey,
    hasSavedGeminiKey,
    hasSavedGroqKey,
    savedKeyMessage,
    savedKeyRetryable,
    savedKeyBusy,
    savedGroqKeyMessage,
    savedGroqKeyRetryable,
    savedGroqKeyBusy,
    pickFolderAndInit,
    createNewFolderAndSwitch,
    refreshIndex,
    openKeyModal,
    clearGeminiKey,
    clearGroqKey,
    retrySavedGeminiKey,
    retrySavedGroqKey,
    removeSavedGeminiKey,
    removeSavedGroqKey,
    signOut,
  } = useDrive();

  const [newFolderName, setNewFolderName] = useState("Star Atlas");
  const [folderStatus, setFolderStatus] = useState<string | null>(null);
  const [folderError, setFolderError] = useState<string | null>(null);
  const [keyActionNotice, setKeyActionNotice] = useState<string | null>(null);
  const [keyActionError, setKeyActionError] = useState<string | null>(null);

  const shouldRedirectToLanding = !hydrating && authStatus === "signed_out";

  useEffect(() => {
    if (!shouldRedirectToLanding) return;
    saveReturnRoute("/settings");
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

  const isFolderWorking = folderBusy !== null;
  const isExpired = authStatus === "expired";

  const handlePickExisting = async () => {
    setFolderError(null);
    setFolderStatus(null);
    await pickFolderAndInit();
  };

  const handleCreateFolder = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newFolderName.trim();
    if (!trimmed) {
      setFolderError("Enter a folder name.");
      return;
    }
    setFolderError(null);
    setFolderStatus(null);
    try {
      await createNewFolderAndSwitch(trimmed);
      setFolderStatus(`Switched to new folder "${trimmed}".`);
    } catch (err) {
      setFolderError(err instanceof Error ? err.message : "Could not create folder.");
    }
  };

  const handleRefresh = async () => {
    setFolderError(null);
    setFolderStatus(null);
    try {
      await refreshIndex();
      setFolderStatus("Folder index refreshed from Google Drive.");
    } catch {
      // DriveProvider surfaces the error in ReconnectDriveBanner
    }
  };

  const handleRemoveSavedKey = async () => {
    setKeyActionNotice(null);
    setKeyActionError(null);
    const res = await removeSavedGeminiKey();
    if (res.ok) {
      setKeyActionNotice("Saved Gemini key removed from Google Drive app data and cleared from memory.");
    } else {
      setKeyActionError(res.error || "Could not remove saved Gemini key.");
    }
  };

  const handleRemoveSavedGroqKey = async () => {
    setKeyActionNotice(null);
    setKeyActionError(null);
    const res = await removeSavedGroqKey();
    if (res.ok) {
      setKeyActionNotice("Saved Groq key removed from Google Drive app data and cleared from memory.");
    } else {
      setKeyActionError(res.error || "Could not remove saved Groq key.");
    }
  };

  return (
    <div
      className="font-sage min-h-screen w-full"
      style={{ background: SAGE_PALETTE.backdropGradient, color: SAGE_PALETTE.ink }}
    >
      <header
        className="flex items-center justify-between border-b px-6 py-5 sm:px-10"
        style={{ borderColor: SAGE_PALETTE.hairline }}
      >
        <Link href="/dashboard" className="flex items-center gap-2.5">
          <span
            aria-hidden="true"
            className="inline-block h-2 w-2 rounded-full"
            style={{ backgroundColor: SAGE_PALETTE.ink }}
          />
          <span className="text-[14px] font-semibold tracking-[-0.015em]">Star Atlas</span>
        </Link>

        <BracketButton href="/dashboard" variant="secondary" size="sm">
          <ArrowLeft className="h-3.5 w-3.5" />
          Back to Dashboard
        </BracketButton>
      </header>

      <ReconnectDriveBanner theme="sage" />

      <main className="mx-auto max-w-2xl px-6 py-10 sm:px-10 sm:py-14">
        <div className="space-y-2 border-b pb-6" style={{ borderColor: SAGE_PALETTE.hairline }}>
          <p
            className="text-[11px] font-semibold tracking-[0.12em] uppercase"
            style={{ color: SAGE_PALETTE.inkMuted }}
          >
            Settings
          </p>
          <h1 className="text-3xl font-semibold tracking-[-0.03em]">Account &amp; Workspace</h1>
        </div>

        <div className="mt-8 space-y-8">
          {/* Account */}
          <section
            className="space-y-4 rounded-2xl border p-6"
            style={{
              backgroundColor: "rgba(255, 255, 255, 0.55)",
              borderColor: SAGE_PALETTE.hairlineStrong,
            }}
          >
            <div className="space-y-1">
              <h2 className="text-lg font-semibold tracking-tight">Account</h2>
              <p className="text-sm" style={{ color: SAGE_PALETTE.inkSoft }}>
                {accountEmail ? (
                  <>
                    Signed in as{" "}
                    <strong className="font-medium" style={{ color: SAGE_PALETTE.ink }}>
                      {accountEmail}
                    </strong>
                  </>
                ) : isExpired ? (
                  "Session expired. Reconnect Drive above to continue."
                ) : (
                  "Signed in with Google (email address unavailable)."
                )}
              </p>
            </div>

            <div>
              <BracketButton
                variant="secondary"
                size="sm"
                onClick={() => {
                  signOut();
                  router.push("/");
                }}
              >
                <LogOut className="h-3.5 w-3.5" />
                Sign out
              </BracketButton>
            </div>
          </section>

          {/* Drive Folder */}
          <section
            className="space-y-5 rounded-2xl border p-6"
            style={{
              backgroundColor: "rgba(255, 255, 255, 0.55)",
              borderColor: SAGE_PALETTE.hairlineStrong,
            }}
          >
            <div className="space-y-1">
              <h2 className="text-lg font-semibold tracking-tight">Google Drive Folder</h2>
              <p className="text-sm" style={{ color: SAGE_PALETTE.inkSoft }}>
                Active folder:{" "}
                <strong className="font-medium" style={{ color: SAGE_PALETTE.ink }}>
                  {folderId ? folderName || "Star Atlas" : "None selected"}
                </strong>
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <BracketButton
                variant="secondary"
                size="sm"
                onClick={() => void handlePickExisting()}
                disabled={isFolderWorking || isExpired || !envConfig.pickerApiKey || !envConfig.appId}
              >
                {folderBusy === "pick" ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <FolderSearch className="h-3.5 w-3.5" />
                )}
                Pick Existing Folder
              </BracketButton>

              <BracketButton
                variant="secondary"
                size="sm"
                onClick={() => void handleRefresh()}
                disabled={!folderId || busy || syncStatus === "syncing" || isExpired}
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${syncStatus === "syncing" ? "animate-spin" : ""}`}
                />
                Refresh
              </BracketButton>
            </div>

            <form
              onSubmit={(e) => void handleCreateFolder(e)}
              className="space-y-3 border-t pt-4"
              style={{ borderColor: SAGE_PALETTE.hairline }}
            >
              <label
                htmlFor="settings-new-folder-name"
                className="block text-[11px] font-medium tracking-[0.06em] uppercase"
                style={{ color: SAGE_PALETTE.inkMuted }}
              >
                Create a new folder and switch to it
              </label>
              <div className="flex flex-wrap items-center gap-3">
                <input
                  id="settings-new-folder-name"
                  type="text"
                  value={newFolderName}
                  onChange={(e) => setNewFolderName(e.target.value)}
                  disabled={isFolderWorking || isExpired}
                  placeholder="Star Atlas"
                  className="min-w-[200px] flex-1 border-b bg-transparent py-2 text-sm outline-none focus:border-[#141812]"
                  style={{ borderColor: SAGE_PALETTE.hairlineStrong, color: SAGE_PALETTE.ink }}
                />
                <BracketButton
                  type="submit"
                  variant="primary"
                  size="sm"
                  disabled={isFolderWorking || isExpired || !newFolderName.trim()}
                >
                  {folderBusy === "create" ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <FolderPlus className="h-3.5 w-3.5" />
                  )}
                  Create New Folder
                </BracketButton>
              </div>
            </form>

            {folderStatus && (
              <p className="text-xs" style={{ color: SAGE_PALETTE.inkSoft }}>
                {folderStatus}
              </p>
            )}
            {folderError && (
              <p className="text-xs" style={{ color: SAGE_PALETTE.error }}>
                {folderError}
              </p>
            )}
          </section>

          {/* API Keys */}
          <section
            className="space-y-5 rounded-2xl border p-6"
            style={{
              backgroundColor: "rgba(255, 255, 255, 0.55)",
              borderColor: SAGE_PALETTE.hairlineStrong,
            }}
          >
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="space-y-1">
                <h2 className="text-lg font-semibold tracking-tight">API Keys</h2>
                <p className="text-xs" style={{ color: SAGE_PALETTE.inkMuted }}>
                  Manage your Gemini and Groq keys separately. Saved keys live in your Google Drive app data.
                </p>
              </div>
              <BracketButton
                variant={geminiApiKey && groqApiKey ? "secondary" : "primary"}
                size="sm"
                onClick={() => {
                  setKeyActionNotice(null);
                  setKeyActionError(null);
                  openKeyModal();
                }}
              >
                <KeyRound className="h-3.5 w-3.5" />
                {geminiApiKey && groqApiKey ? "Manage Keys" : "Add Missing Key"}
              </BracketButton>
            </div>

            {/* Gemini */}
            <div
              className="space-y-3 border-t pt-4"
              style={{ borderColor: SAGE_PALETTE.hairline }}
            >
              <div className="space-y-0.5">
                <h3 className="text-sm font-semibold">Gemini API Key</h3>
                <p className="text-xs" style={{ color: SAGE_PALETTE.inkSoft }}>
                  {geminiApiKey ? (
                    <>
                      <strong className="font-medium" style={{ color: SAGE_PALETTE.ink }}>
                        Active in memory
                      </strong>{" "}
                      — {hasSavedGeminiKey ? "saved in Google Drive app data." : "session only."}
                    </>
                  ) : hasSavedGeminiKey ? (
                    "Saved in Google Drive app data, not currently active in memory."
                  ) : (
                    "No Gemini key active."
                  )}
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

              <div className="flex flex-wrap items-center gap-3">
                {geminiApiKey && (
                  <BracketButton
                    variant="ghost"
                    size="sm"
                    onClick={() => {
                      clearGeminiKey();
                      setKeyActionError(null);
                      setKeyActionNotice("Gemini key cleared from memory for this session.");
                    }}
                  >
                    Clear from memory
                  </BracketButton>
                )}

                {hasSavedGeminiKey && (
                  <BracketButton
                    variant="secondary"
                    size="sm"
                    onClick={() => void handleRemoveSavedKey()}
                    disabled={savedKeyBusy || isExpired}
                  >
                    {savedKeyBusy ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Trash2 className="h-3.5 w-3.5" />
                    )}
                    Remove saved Gemini key
                  </BracketButton>
                )}
              </div>
            </div>

            {/* Groq */}
            <div
              className="space-y-3 border-t pt-4"
              style={{ borderColor: SAGE_PALETTE.hairline }}
            >
              <div className="space-y-0.5">
                <h3 className="text-sm font-semibold">Groq API Key</h3>
                <p className="text-xs" style={{ color: SAGE_PALETTE.inkSoft }}>
                  {groqApiKey ? (
                    <>
                      <strong className="font-medium" style={{ color: SAGE_PALETTE.ink }}>
                        Active in memory
                      </strong>{" "}
                      — {hasSavedGroqKey ? "saved in Google Drive app data." : "session only."}
                    </>
                  ) : hasSavedGroqKey ? (
                    "Saved in Google Drive app data, not currently active in memory."
                  ) : (
                    "No Groq key active."
                  )}
                </p>
              </div>

              {savedGroqKeyMessage && (
                <div
                  className="space-y-1.5 border-l-2 pl-3 text-xs leading-relaxed"
                  style={{ borderColor: SAGE_PALETTE.error, color: SAGE_PALETTE.error }}
                >
                  <p>{savedGroqKeyMessage}</p>
                  {savedGroqKeyRetryable && (
                    <button
                      type="button"
                      onClick={() => void retrySavedGroqKey()}
                      disabled={savedGroqKeyBusy}
                      className="inline-flex items-center gap-1.5 font-medium underline underline-offset-4 disabled:opacity-55"
                      style={{ color: SAGE_PALETTE.ink }}
                    >
                      {savedGroqKeyBusy ? (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      ) : (
                        <RefreshCw className="h-3 w-3" />
                      )}
                      Retry saved key
                    </button>
                  )}
                </div>
              )}

              <div className="flex flex-wrap items-center gap-3">
                {groqApiKey && (
                  <BracketButton
                    variant="ghost"
                    size="sm"
                    onClick={() => {
                      clearGroqKey();
                      setKeyActionError(null);
                      setKeyActionNotice("Groq key cleared from memory for this session.");
                    }}
                  >
                    Clear from memory
                  </BracketButton>
                )}

                {hasSavedGroqKey && (
                  <BracketButton
                    variant="secondary"
                    size="sm"
                    onClick={() => void handleRemoveSavedGroqKey()}
                    disabled={savedGroqKeyBusy || isExpired}
                  >
                    {savedGroqKeyBusy ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Trash2 className="h-3.5 w-3.5" />
                    )}
                    Remove saved Groq key
                  </BracketButton>
                )}
              </div>
            </div>

            {keyActionNotice && (
              <p className="text-xs" style={{ color: SAGE_PALETTE.inkSoft }}>
                {keyActionNotice}
              </p>
            )}
            {keyActionError && (
              <p className="text-xs" style={{ color: SAGE_PALETTE.error }}>
                {keyActionError}
              </p>
            )}
          </section>

          {/* Terms */}
          <div className="flex items-center justify-between border-t pt-6 text-xs" style={{ borderColor: SAGE_PALETTE.hairline }}>
            <Link
              href="/terms"
              className="font-medium underline underline-offset-4"
              style={{ color: SAGE_PALETTE.ink }}
            >
              Terms &amp; Privacy
            </Link>
            <Link
              href="/dashboard"
              className="underline-offset-4 hover:underline"
              style={{ color: SAGE_PALETTE.inkMuted }}
            >
              Back to Dashboard
            </Link>
          </div>
        </div>
      </main>

      <GeminiKeyModal theme="sage" />
    </div>
  );
}
