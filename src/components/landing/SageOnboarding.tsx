"use client";

import { useState } from "react";
import { CheckCircle2, Eye, EyeOff, FolderPlus, FolderSearch, Loader2, RefreshCw } from "lucide-react";
import { HowToGetKeysToggle } from "@/components/drive/HowToGetKeysToggle";
import { BracketButton } from "@/components/ui/BracketButton";
import { useDrive } from "@/lib/drive/context";
import { SAGE_PALETTE } from "@/styles/sage-tokens";

export function SageFolderStep() {
  const { createFolderAndInit, pickFolderAndInit, folderBusy, envConfig, driveError } = useDrive();
  const [newFolderName, setNewFolderName] = useState("Star Atlas");
  const isWorking = folderBusy !== null;

  return (
    <div className="font-sage max-w-md space-y-6">
      <div className="space-y-2">
        <p className="text-[11px] font-semibold tracking-[0.14em] uppercase" style={{ color: SAGE_PALETTE.inkMuted }}>
          DRIVE FOLDER
        </p>
        <h2 className="text-3xl font-semibold tracking-tight sm:text-4xl" style={{ color: SAGE_PALETTE.ink }}>
          Choose where your notes live.
        </h2>
        <p className="text-sm leading-relaxed" style={{ color: SAGE_PALETTE.inkSoft }}>
          Your PDFs, graphs, explanations, and progress are saved in this folder in your Google
          Drive (<code>drive.file</code> scope).
        </p>
      </div>

      {driveError && (
        <p className="border-l-2 pl-3 text-xs" style={{ borderColor: SAGE_PALETTE.error, color: SAGE_PALETTE.error }}>
          {driveError.message}
        </p>
      )}

      <div className="space-y-2">
        <label
          htmlFor="sage-folder-name"
          className="block text-[11px] font-medium tracking-[0.06em] uppercase"
          style={{ color: SAGE_PALETTE.inkMuted }}
        >
          Folder name (if creating new)
        </label>
        <input
          id="sage-folder-name"
          type="text"
          value={newFolderName}
          onChange={(e) => setNewFolderName(e.target.value)}
          disabled={isWorking}
          placeholder="Star Atlas"
          className="w-full border-b bg-transparent py-2 text-sm outline-none transition-colors focus:border-[#141812]"
          style={{
            borderColor: SAGE_PALETTE.hairlineStrong,
            color: SAGE_PALETTE.ink,
          }}
        />
      </div>

      <div className="flex flex-wrap items-center gap-4 pt-1">
        <BracketButton
          variant="primary"
          onClick={() => void createFolderAndInit(newFolderName)}
          disabled={isWorking || !newFolderName.trim()}
        >
          {folderBusy === "create" ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <FolderPlus className="h-3.5 w-3.5" />
          )}
          Create Folder
        </BracketButton>

        <BracketButton
          variant="secondary"
          onClick={() => void pickFolderAndInit()}
          disabled={isWorking || !envConfig.pickerApiKey || !envConfig.appId}
        >
          {folderBusy === "pick" ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <FolderSearch className="h-3.5 w-3.5" />
          )}
          Pick Existing
        </BracketButton>
      </div>
    </div>
  );
}

interface SageGeminiKeyStepProps {
  allowReadOnlySkip: boolean;
  onVerified: () => void;
  onSkipReadOnly: () => void;
}

export function SageGeminiKeyStep({
  allowReadOnlySkip,
  onVerified,
  onSkipReadOnly,
}: SageGeminiKeyStepProps) {
  const {
    geminiApiKey,
    groqApiKey,
    verifyAndSaveGeminiKey,
    verifyAndSaveGroqKey,
    retrySavedGeminiKey,
    retrySavedGroqKey,
    enableReadOnlyBrowse,
    savedKeyMessage,
    savedKeyRetryable,
    savedKeyBusy,
    savedGroqKeyMessage,
    savedGroqKeyRetryable,
    savedGroqKeyBusy,
  } = useDrive();

  const [geminiInput, setGeminiInput] = useState("");
  const [groqInput, setGroqInput] = useState("");
  const [replaceGemini, setReplaceGemini] = useState(false);
  const [replaceGroq, setReplaceGroq] = useState(false);
  const [rememberKeys, setRememberKeys] = useState(false);
  const [showGemini, setShowGemini] = useState(false);
  const [showGroq, setShowGroq] = useState(false);
  const [checking, setChecking] = useState(false);
  const [geminiError, setGeminiError] = useState<string | null>(null);
  const [geminiRetryable, setGeminiRetryable] = useState(false);
  const [groqError, setGroqError] = useState<string | null>(null);
  const [groqRetryable, setGroqRetryable] = useState(false);

  const needsGeminiInput = !geminiApiKey || replaceGemini;
  const needsGroqInput = !groqApiKey || replaceGroq;

  const onlyMissingGroq = Boolean(geminiApiKey && !groqApiKey);
  const canSubmit =
    !checking &&
    (!needsGeminiInput || geminiInput.trim().length > 0) &&
    (!needsGroqInput || groqInput.trim().length > 0) &&
    (needsGeminiInput || needsGroqInput);

  const runVerify = async () => {
    setChecking(true);
    setGeminiError(null);
    setGeminiRetryable(false);
    setGroqError(null);
    setGroqRetryable(false);

    let geminiOk = Boolean(geminiApiKey) && !replaceGemini;
    let groqOk = Boolean(groqApiKey) && !replaceGroq;
    let hadRememberError = false;

    if (needsGeminiInput) {
      const gRes = await verifyAndSaveGeminiKey(geminiInput, {
        remember: rememberKeys,
        keepModalOpen: true,
      });
      if (gRes.valid) {
        geminiOk = true;
        setGeminiInput("");
        setReplaceGemini(false);
        if (gRes.rememberError) hadRememberError = true;
      } else {
        setGeminiError(gRes.error || "Could not verify Gemini API key.");
        setGeminiRetryable(Boolean(gRes.retryable));
      }
    }

    if (needsGroqInput) {
      const qRes = await verifyAndSaveGroqKey(groqInput, {
        remember: rememberKeys,
        keepModalOpen: true,
      });
      if (qRes.valid) {
        groqOk = true;
        setGroqInput("");
        setReplaceGroq(false);
        if (qRes.rememberError) hadRememberError = true;
      } else {
        setGroqError(qRes.error || "Could not verify Groq API key.");
        setGroqRetryable(Boolean(qRes.retryable));
      }
    }

    setChecking(false);

    if (geminiOk && groqOk && !hadRememberError) {
      setRememberKeys(false);
      onVerified();
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    await runVerify();
  };

  return (
    <form onSubmit={(e) => void handleSubmit(e)} className="font-sage max-w-md space-y-6">
      <div className="space-y-2">
        <p className="text-[11px] font-semibold tracking-[0.14em] uppercase" style={{ color: SAGE_PALETTE.inkMuted }}>
          {allowReadOnlySkip ? "WELCOME BACK / KEYS" : "API KEYS"}
        </p>
        <h2 className="text-3xl font-semibold tracking-tight sm:text-4xl" style={{ color: SAGE_PALETTE.ink }}>
          {onlyMissingGroq ? "Add your free Groq key." : "Add your free API keys."}
        </h2>
        <p className="text-sm leading-relaxed" style={{ color: SAGE_PALETTE.inkSoft }}>
          {onlyMissingGroq
            ? "Your Gemini key is already active. Add a free Groq key to finish setup — both are held in memory unless you choose to remember them in your Google Drive app data."
            : "Both free keys are required for processing, explanations, and chat. Held in memory only unless you choose to remember them in your Google Drive app data."}
        </p>
      </div>

      <HowToGetKeysToggle theme="sage" />

      {/* Gemini Key */}
      <div className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <label
            htmlFor="sage-gemini-key-input"
            className="text-xs font-semibold"
            style={{ color: SAGE_PALETTE.ink }}
          >
            Gemini API Key
          </label>
          {geminiApiKey && !replaceGemini && (
            <button
              type="button"
              onClick={() => setReplaceGemini(true)}
              className="text-xs underline underline-offset-4"
              style={{ color: SAGE_PALETTE.inkMuted }}
            >
              Replace
            </button>
          )}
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

        {needsGeminiInput ? (
          <div className="relative flex items-center">
            <input
              id="sage-gemini-key-input"
              type={showGemini ? "text" : "password"}
              value={geminiInput}
              onChange={(e) => setGeminiInput(e.target.value)}
              placeholder="AIza..."
              autoComplete="off"
              spellCheck={false}
              required
              className="w-full border-b bg-transparent py-2.5 pr-9 text-sm outline-none transition-colors focus:border-[#141812]"
              style={{
                borderColor: geminiError ? SAGE_PALETTE.error : SAGE_PALETTE.hairlineStrong,
                color: SAGE_PALETTE.ink,
              }}
            />
            <button
              type="button"
              onClick={() => setShowGemini((s) => !s)}
              className="absolute right-1 p-1 opacity-60 hover:opacity-100"
              style={{ color: SAGE_PALETTE.ink }}
              aria-label={showGemini ? "Hide Gemini API key" : "Show Gemini API key"}
            >
              {showGemini ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
            </button>
          </div>
        ) : (
          <p
            className="flex items-center gap-2 rounded-lg border px-3 py-2 text-xs font-medium"
            style={{
              backgroundColor: "rgba(212, 245, 122, 0.25)",
              borderColor: SAGE_PALETTE.hairline,
              color: SAGE_PALETTE.ink,
            }}
          >
            <CheckCircle2 className="h-3.5 w-3.5" />
            Gemini key active
          </p>
        )}

        {geminiError && (
          <div className="space-y-1.5 text-xs" style={{ color: SAGE_PALETTE.error }}>
            <p>{geminiError}</p>
            {geminiRetryable && (
              <button
                type="button"
                onClick={() => void runVerify()}
                disabled={checking || !geminiInput.trim()}
                className="inline-flex items-center gap-1.5 font-medium underline underline-offset-4 disabled:opacity-55"
                style={{ color: SAGE_PALETTE.ink }}
              >
                {checking ? <Loader2 className="h-3 w-3 animate-spin" /> : <RefreshCw className="h-3 w-3" />}
                Retry
              </button>
            )}
          </div>
        )}
      </div>

      {/* Groq Key */}
      <div className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <label
            htmlFor="sage-groq-key-input"
            className="text-xs font-semibold"
            style={{ color: SAGE_PALETTE.ink }}
          >
            Groq API Key
          </label>
          {groqApiKey && !replaceGroq && (
            <button
              type="button"
              onClick={() => setReplaceGroq(true)}
              className="text-xs underline underline-offset-4"
              style={{ color: SAGE_PALETTE.inkMuted }}
            >
              Replace
            </button>
          )}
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

        {needsGroqInput ? (
          <div className="relative flex items-center">
            <input
              id="sage-groq-key-input"
              type={showGroq ? "text" : "password"}
              value={groqInput}
              onChange={(e) => setGroqInput(e.target.value)}
              placeholder="gsk_..."
              autoComplete="off"
              spellCheck={false}
              required
              className="w-full border-b bg-transparent py-2.5 pr-9 text-sm outline-none transition-colors focus:border-[#141812]"
              style={{
                borderColor: groqError ? SAGE_PALETTE.error : SAGE_PALETTE.hairlineStrong,
                color: SAGE_PALETTE.ink,
              }}
            />
            <button
              type="button"
              onClick={() => setShowGroq((s) => !s)}
              className="absolute right-1 p-1 opacity-60 hover:opacity-100"
              style={{ color: SAGE_PALETTE.ink }}
              aria-label={showGroq ? "Hide Groq API key" : "Show Groq API key"}
            >
              {showGroq ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
            </button>
          </div>
        ) : (
          <p
            className="flex items-center gap-2 rounded-lg border px-3 py-2 text-xs font-medium"
            style={{
              backgroundColor: "rgba(212, 245, 122, 0.25)",
              borderColor: SAGE_PALETTE.hairline,
              color: SAGE_PALETTE.ink,
            }}
          >
            <CheckCircle2 className="h-3.5 w-3.5" />
            Groq key active
          </p>
        )}

        {groqError && (
          <div className="space-y-1.5 text-xs" style={{ color: SAGE_PALETTE.error }}>
            <p>{groqError}</p>
            {groqRetryable && (
              <button
                type="button"
                onClick={() => void runVerify()}
                disabled={checking || !groqInput.trim()}
                className="inline-flex items-center gap-1.5 font-medium underline underline-offset-4 disabled:opacity-55"
                style={{ color: SAGE_PALETTE.ink }}
              >
                {checking ? <Loader2 className="h-3 w-3 animate-spin" /> : <RefreshCw className="h-3 w-3" />}
                Retry
              </button>
            )}
          </div>
        )}
      </div>

      <label
        htmlFor="sage-remember-keys"
        className="flex cursor-pointer items-center gap-2 text-xs"
        style={{ color: SAGE_PALETTE.inkSoft }}
      >
        <input
          id="sage-remember-keys"
          type="checkbox"
          checked={rememberKeys}
          onChange={(e) => setRememberKeys(e.target.checked)}
          disabled={checking}
          className="h-3.5 w-3.5 accent-[#141812]"
        />
        <span>Remember my keys</span>
        <span className="opacity-70">(saved privately to your Google Drive app data)</span>
      </label>

      <div className="flex flex-wrap items-center gap-4 pt-1">
        <BracketButton type="submit" variant="primary" disabled={!canSubmit}>
          {checking ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <CheckCircle2 className="h-3.5 w-3.5" />
          )}
          {checking ? "Verifying..." : "Verify & Continue"}
        </BracketButton>

        {allowReadOnlySkip && (
          <BracketButton
            variant="ghost"
            onClick={() => {
              enableReadOnlyBrowse();
              onSkipReadOnly();
            }}
          >
            Browse saved graphs
          </BracketButton>
        )}
      </div>
    </form>
  );
}
