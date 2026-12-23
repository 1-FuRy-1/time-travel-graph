"use client";

import { useState } from "react";
import { CheckCircle2, Eye, EyeOff, FolderPlus, FolderSearch, Loader2 } from "lucide-react";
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
          Graphs, explanations, progress, and PDFs stay strictly inside this folder in your own
          Google Drive (<code>drive.file</code> scope only).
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
  const { verifyAndSaveGeminiKey, enableReadOnlyBrowse } = useDrive();
  const [inputKey, setInputKey] = useState("");
  const [showKey, setShowKey] = useState(false);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setChecking(true);
    setError(null);
    const result = await verifyAndSaveGeminiKey(inputKey);
    setChecking(false);
    if (!result.valid) {
      setError(result.error || "Could not verify Gemini API key.");
      return;
    }
    setInputKey("");
    onVerified();
  };

  return (
    <form onSubmit={(e) => void handleSubmit(e)} className="font-sage max-w-md space-y-6">
      <div className="space-y-2">
        <p className="text-[11px] font-semibold tracking-[0.14em] uppercase" style={{ color: SAGE_PALETTE.inkMuted }}>
          {allowReadOnlySkip ? "WELCOME BACK / KEY" : "GEMINI KEY"}
        </p>
        <h2 className="text-3xl font-semibold tracking-tight sm:text-4xl" style={{ color: SAGE_PALETTE.ink }}>
          Add your free Gemini key.
        </h2>
        <p className="text-sm leading-relaxed" style={{ color: SAGE_PALETTE.inkSoft }}>
          Powers handwritten OCR, graph extraction, and tailored study explanations. Held only in
          this browser tab&apos;s session memory.
        </p>
      </div>

      <ol className="space-y-1.5 text-xs leading-relaxed" style={{ color: SAGE_PALETTE.inkSoft }}>
        <li>
          1. Open{" "}
          <a
            href="https://aistudio.google.com/apikey"
            target="_blank"
            rel="noopener noreferrer"
            className="underline underline-offset-4"
            style={{ color: SAGE_PALETTE.ink }}
          >
            aistudio.google.com/apikey
          </a>
        </li>
        <li>2. Click &ldquo;Create API Key&rdquo; (free, no card required).</li>
        <li>3. Paste below — never saved to Drive or server logs.</li>
      </ol>

      <div className="space-y-1.5">
        <div className="relative flex items-center">
          <input
            id="sage-gemini-key-input"
            type={showKey ? "text" : "password"}
            value={inputKey}
            onChange={(e) => setInputKey(e.target.value)}
            placeholder="AIza..."
            autoComplete="off"
            spellCheck={false}
            required
            className="w-full border-b bg-transparent py-2.5 pr-9 text-sm outline-none transition-colors focus:border-[#141812]"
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
        {error && (
          <p className="text-xs" style={{ color: SAGE_PALETTE.error }}>
            {error}
          </p>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-4 pt-1">
        <BracketButton
          type="submit"
          variant="primary"
          disabled={checking || !inputKey.trim()}
        >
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
