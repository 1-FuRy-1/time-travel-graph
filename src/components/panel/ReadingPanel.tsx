"use client";

import { useMemo } from "react";
import { Check, Compass, FileText, KeyRound, Loader2, RefreshCw, Sparkles } from "lucide-react";
import { ConceptChat } from "@/components/panel/ConceptChat";
import { BracketButton } from "@/components/ui/BracketButton";
import { detectRejectedKeyFromText, type RejectedKeyProvider } from "@/lib/api-key-errors";
import { renderInlineMathToHtml, renderMathTextToHtml, sanitizeExplanationText } from "@/lib/math-render";
import { ATLAS_PALETTE } from "@/styles/atlas-tokens";
import type { ChatMessage } from "@/types/drive";
import type { ConceptNode, DocumentChunk, ExplainResponse } from "@/types/graph";

interface ReadingPanelProps {
  node: ConceptNode | null;
  explanation: ExplainResponse | null;
  explanationNotice?: string | null;
  explainSaveFailed?: boolean;
  explainSaving?: boolean;
  onRetryExplainSave?: () => void;
  chunksById: Map<string, DocumentChunk>;
  isUnderstood: boolean;
  onToggleUnderstood: (nodeId: string) => void;
  onSelectNode: (nodeId: string) => void;
  hasGeminiKey?: boolean;
  hasGroqKey?: boolean;
  explaining?: boolean;
  explainStatus?: string | null;
  explainError?: string | null;
  explainErrorProvider?: RejectedKeyProvider | null;
  onGenerateExplain?: () => void;
  onOpenKeyModal?: () => void;
  chatMessages?: ChatMessage[];
  chatPending?: boolean;
  chatError?: string | null;
  chatErrorProvider?: RejectedKeyProvider | null;
  chatSaveFailed?: boolean;
  chatSaving?: boolean;
  chatsCorrupt?: boolean;
  onSendChatMessage?: (conceptId: string, question: string) => Promise<boolean>;
  onRetryChatSave?: (conceptId: string) => void;
}

export function ReadingPanel({
  node,
  explanation,
  explanationNotice = null,
  explainSaveFailed = false,
  explainSaving = false,
  onRetryExplainSave,
  chunksById,
  isUnderstood,
  onToggleUnderstood,
  onSelectNode,
  hasGeminiKey = false,
  hasGroqKey = false,
  explaining = false,
  explainStatus = null,
  explainError = null,
  explainErrorProvider = null,
  onGenerateExplain,
  onOpenKeyModal,
  chatMessages = [],
  chatPending = false,
  chatError = null,
  chatErrorProvider = null,
  chatSaveFailed = false,
  chatSaving = false,
  chatsCorrupt = false,
  onSendChatMessage,
  onRetryChatSave,
}: ReadingPanelProps) {
  const explanationHtml = useMemo(
    () => (explanation ? renderMathTextToHtml(sanitizeExplanationText(explanation.explanation)) : ""),
    [explanation]
  );

  const analogyHtml = useMemo(
    () => (explanation ? renderMathTextToHtml(sanitizeExplanationText(explanation.analogy)) : ""),
    [explanation]
  );

  const summaryHtml = useMemo(
    () => (node ? renderMathTextToHtml(sanitizeExplanationText(node.shortSummary)) : ""),
    [node]
  );

  const canExplain = Boolean(hasGroqKey || hasGeminiKey);
  const isKeyError = Boolean(
    explainError && (explainErrorProvider || detectRejectedKeyFromText(explainError))
  );

  const sourceChunks = useMemo(() => {
    if (!node) return [];
    if (explanation?.sourceChunks?.length) return explanation.sourceChunks;
    return node.sourceChunkIds
      .map((cid) => chunksById.get(cid))
      .filter((c): c is DocumentChunk => Boolean(c));
  }, [node, explanation, chunksById]);

  if (!node) {
    return (
      <aside
        className="font-sage flex h-full min-h-0 w-full flex-col items-center justify-center border-t p-6 text-center md:border-t-0 md:border-l md:p-8"
        style={{
          backgroundColor: ATLAS_PALETTE.panelBg,
          color: ATLAS_PALETTE.textMuted,
          borderColor: ATLAS_PALETTE.panelBorder,
        }}
      >
        <Compass className="mb-3 h-7 w-7 opacity-55" />
        <p className="text-base font-medium" style={{ color: ATLAS_PALETTE.text }}>
          Select any concept star
        </p>
        <p className="mt-1 text-sm">
          Click a star to frame it and inspect its prerequisites, explanation, and source pages.
        </p>
      </aside>
    );
  }

  return (
    <aside
      className="font-sage flex h-full min-h-0 w-full flex-col border-t md:border-t-0 md:border-l"
      style={{
        backgroundColor: ATLAS_PALETTE.panelBg,
        color: ATLAS_PALETTE.text,
        borderColor: ATLAS_PALETTE.panelBorder,
      }}
    >
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4 md:px-6 md:py-6">
        <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
          <span
            className="rounded-full border px-2.5 py-0.5 font-medium"
            style={{
              backgroundColor: ATLAS_PALETTE.panelSurface,
              borderColor: ATLAS_PALETTE.panelBorder,
              color: ATLAS_PALETTE.textSoft,
            }}
          >
            {node.origin === "external" ? "External Foundation" : "In Document"}
          </span>
          <span
            className="rounded-full border px-2.5 py-0.5 font-medium capitalize"
            style={{
              backgroundColor: ATLAS_PALETTE.panelSurface,
              borderColor: ATLAS_PALETTE.panelBorder,
              color: ATLAS_PALETTE.textSoft,
            }}
          >
            {node.difficulty}
          </span>
          <span
            className="rounded-full border px-2.5 py-0.5 font-medium tabular-nums"
            style={{
              backgroundColor: ATLAS_PALETTE.panelSurface,
              borderColor: ATLAS_PALETTE.panelBorder,
              color: ATLAS_PALETTE.textMuted,
            }}
          >
            Depth {node.depth}
          </span>
        </div>

        <div className="mt-3 flex items-start justify-between gap-3">
          <h1
            className="text-2xl font-semibold leading-snug tracking-tight"
            style={{ color: ATLAS_PALETTE.text }}
            dangerouslySetInnerHTML={{
              __html: renderInlineMathToHtml(sanitizeExplanationText(node.label)),
            }}
          />
          {explanation && onGenerateExplain && (
            <BracketButton
              onClick={canExplain ? onGenerateExplain : onOpenKeyModal}
              disabled={explaining}
              variant="secondary"
              size="sm"
              title="Regenerate study explanation"
            >
              {explaining ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : (
                <RefreshCw className="h-3 w-3" />
              )}
              Regenerate
            </BracketButton>
          )}
        </div>

        {explanation && explanationNotice && !explaining && (
          <div
            className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-md border px-3 py-2 text-xs"
            style={{
              backgroundColor: ATLAS_PALETTE.panelSurface,
              borderColor: ATLAS_PALETTE.panelBorder,
              color: ATLAS_PALETTE.textMuted,
            }}
          >
            <span>{explanationNotice}</span>
            {onGenerateExplain && (
              <button
                type="button"
                onClick={canExplain ? onGenerateExplain : onOpenKeyModal}
                disabled={explaining}
                className="shrink-0 cursor-pointer font-semibold underline disabled:opacity-50"
                style={{ color: ATLAS_PALETTE.text }}
              >
                Regenerate
              </button>
            )}
          </div>
        )}

        {explainSaveFailed && (
          <div
            className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-md border px-3 py-2 text-xs"
            style={{
              backgroundColor: ATLAS_PALETTE.coralBg,
              borderColor: ATLAS_PALETTE.coralBorder,
              color: ATLAS_PALETTE.coralDark,
            }}
          >
            <span>
              {explanation
                ? "Could not save the new explanation to Google Drive. Your previous saved explanation is still kept."
                : "Generated explanation could not be saved to Google Drive yet."}
            </span>
            {onRetryExplainSave && (
              <button
                type="button"
                onClick={onRetryExplainSave}
                disabled={explainSaving}
                className="shrink-0 cursor-pointer font-semibold underline disabled:opacity-50"
              >
                {explainSaving ? "Saving..." : "Retry save"}
              </button>
            )}
          </div>
        )}

        {explanation && explaining && (
          <p
            className="mt-2 flex items-center gap-1.5 text-xs font-medium"
            style={{ color: ATLAS_PALETTE.limeText }}
          >
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
            {explainStatus || "Regenerating explanation..."}
          </p>
        )}

        {explanation && explainError && (
          <div
            className="mt-3 flex items-center justify-between gap-2 rounded-md border px-3 py-2 text-xs"
            style={{
              backgroundColor: ATLAS_PALETTE.coralBg,
              borderColor: ATLAS_PALETTE.coralBorder,
              color: ATLAS_PALETTE.coralDark,
            }}
          >
            <span>{explainError}</span>
            <div className="flex shrink-0 items-center gap-2">
              {isKeyError && onOpenKeyModal && (
                <button
                  type="button"
                  onClick={onOpenKeyModal}
                  className="cursor-pointer font-semibold underline"
                >
                  Update API keys
                </button>
              )}
              {onGenerateExplain && (
                <button
                  type="button"
                  onClick={onGenerateExplain}
                  className="cursor-pointer font-semibold underline"
                >
                  Retry
                </button>
              )}
            </div>
          </div>
        )}

        {explanation ? (
          <div className="mt-5 space-y-6 text-left">
            <section>
              <h2
                className="text-[11px] font-semibold tracking-wide"
                style={{ color: ATLAS_PALETTE.textMuted }}
              >
                Explanation
              </h2>
              <div
                className="mt-2 text-[14.5px] leading-relaxed"
                style={{ color: ATLAS_PALETTE.text }}
                dangerouslySetInnerHTML={{ __html: explanationHtml }}
              />
            </section>

            <section
              className="rounded-xl border p-4"
              style={{
                backgroundColor: ATLAS_PALETTE.panelSurface,
                borderColor: ATLAS_PALETTE.panelBorder,
              }}
            >
              <h2
                className="text-[11px] font-semibold tracking-wide"
                style={{ color: ATLAS_PALETTE.limeText }}
              >
                Key intuition
              </h2>
              <div
                className="mt-1.5 text-[14px] leading-relaxed"
                style={{ color: ATLAS_PALETTE.textSoft }}
                dangerouslySetInnerHTML={{ __html: analogyHtml }}
              />
            </section>

            {explanation.missingPrereqsFlagged.length > 0 && (
              <section>
                <h2
                  className="text-[11px] font-semibold tracking-wide"
                  style={{ color: ATLAS_PALETTE.coralDark }}
                >
                  Needed first
                </h2>
                <div className="mt-2 flex flex-col gap-2">
                  {explanation.missingPrereqsFlagged.map((prereq) => (
                    <button
                      key={prereq.id}
                      type="button"
                      onClick={() => onSelectNode(prereq.id)}
                      className="cursor-pointer rounded-lg border px-3 py-2 text-left transition-colors hover:brightness-[0.98]"
                      style={{
                        backgroundColor: ATLAS_PALETTE.coralBg,
                        borderColor: ATLAS_PALETTE.coralBorder,
                      }}
                    >
                      <div
                        className="text-sm font-semibold"
                        style={{ color: ATLAS_PALETTE.coralDark }}
                        dangerouslySetInnerHTML={{
                          __html: renderInlineMathToHtml(sanitizeExplanationText(prereq.label)),
                        }}
                      />
                      <div
                        className="mt-0.5 text-xs leading-relaxed"
                        style={{ color: ATLAS_PALETTE.textSoft }}
                        dangerouslySetInnerHTML={{
                          __html: renderInlineMathToHtml(sanitizeExplanationText(prereq.reason)),
                        }}
                      />
                    </button>
                  ))}
                </div>
              </section>
            )}

            {explanation.knownPrereqsUsed.length > 0 && (
              <section>
                <h2
                  className="text-[11px] font-semibold tracking-wide"
                  style={{ color: ATLAS_PALETTE.textMuted }}
                >
                  Building on what you know
                </h2>
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {explanation.knownPrereqsUsed.map((label) => (
                    <span
                      key={label}
                      className="rounded-full border px-2.5 py-0.5 text-xs font-medium"
                      style={{
                        backgroundColor: ATLAS_PALETTE.limeBg,
                        borderColor: ATLAS_PALETTE.limeBorder,
                        color: ATLAS_PALETTE.limeText,
                      }}
                      dangerouslySetInnerHTML={{
                        __html: renderInlineMathToHtml(sanitizeExplanationText(label)),
                      }}
                    />
                  ))}
                </div>
              </section>
            )}

            {!onSendChatMessage && (
              <p className="pt-1 text-[11px] leading-snug" style={{ color: ATLAS_PALETTE.textMuted }}>
                Generated by free AI models. It can be wrong; check it against your notes.
              </p>
            )}
          </div>
        ) : (
          <section className="mt-5 space-y-4">
            <div>
              <h2
                className="text-[11px] font-semibold tracking-wide"
                style={{ color: ATLAS_PALETTE.textMuted }}
              >
                Summary
              </h2>
              <div
                className="mt-2 text-[14.5px] leading-relaxed"
                style={{ color: ATLAS_PALETTE.textSoft }}
                dangerouslySetInnerHTML={{ __html: summaryHtml }}
              />
            </div>

            <div
              className="space-y-3 rounded-xl border p-4"
              style={{
                backgroundColor: ATLAS_PALETTE.panelSurface,
                borderColor: ATLAS_PALETTE.panelBorder,
              }}
            >
              <p className="text-xs leading-relaxed" style={{ color: ATLAS_PALETTE.textMuted }}>
                {canExplain
                  ? "Generate a study explanation grounded in your PDF notes and tailored to the prerequisites you already understand."
                  : "Add your free API keys to generate a PDF-grounded study explanation for this concept."}
              </p>

              {explainError && (
                <div className="space-y-2 text-xs" style={{ color: ATLAS_PALETTE.coralDark }}>
                  <p>{explainError}</p>
                  {isKeyError && onOpenKeyModal && (
                    <button
                      type="button"
                      onClick={onOpenKeyModal}
                      className="cursor-pointer font-semibold underline"
                    >
                      Update API keys
                    </button>
                  )}
                </div>
              )}

              <BracketButton
                onClick={!canExplain || isKeyError ? onOpenKeyModal : onGenerateExplain}
                disabled={explaining}
                variant="primary"
                className="w-full"
              >
                {explaining ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    {explainStatus || "Generating explanation..."}
                  </>
                ) : isKeyError ? (
                  <>
                    <KeyRound className="h-4 w-4" />
                    Update API keys
                  </>
                ) : explainError && canExplain ? (
                  <>
                    <RefreshCw className="h-4 w-4" />
                    Retry Explanation
                  </>
                ) : canExplain ? (
                  <>
                    <Sparkles className="h-4 w-4" />
                    Generate Study Explanation
                  </>
                ) : (
                  <>
                    <KeyRound className="h-4 w-4" />
                    Add API Keys to Explain
                  </>
                )}
              </BracketButton>
            </div>
          </section>
        )}

        {sourceChunks.length > 0 && (
          <section
            className="mt-6 border-t pt-4"
            style={{ borderColor: ATLAS_PALETTE.panelBorder }}
          >
            <h2
              className="flex items-center gap-1.5 text-[11px] font-semibold tracking-wide"
              style={{ color: ATLAS_PALETTE.textMuted }}
            >
              <FileText className="h-3.5 w-3.5" />
              Source pages
            </h2>
            <ul className="mt-2 space-y-2">
              {sourceChunks.map((chunk) => (
                <li
                  key={chunk.id}
                  className="rounded-lg border px-3 py-2 text-xs"
                  style={{
                    backgroundColor: ATLAS_PALETTE.panelSurface,
                    borderColor: ATLAS_PALETTE.panelBorder,
                  }}
                >
                  <div
                    className="flex items-center justify-between font-medium"
                    style={{ color: ATLAS_PALETTE.text }}
                  >
                    <span>{chunk.sectionTitle}</span>
                    {chunk.pageNumber !== undefined && (
                      <span className="tabular-nums" style={{ color: ATLAS_PALETTE.textMuted }}>
                        p. {chunk.pageNumber}
                      </span>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          </section>
        )}

        {explanation && onSendChatMessage && (
          <ConceptChat
            conceptId={node.id}
            conceptLabel={node.label}
            messages={chatMessages}
            pending={chatPending}
            error={chatError}
            errorProvider={chatErrorProvider}
            saveFailed={chatSaveFailed}
            saving={chatSaving}
            chatsCorrupt={chatsCorrupt}
            canChat={canExplain}
            onSendMessage={onSendChatMessage}
            onRetrySave={onRetryChatSave ?? (() => undefined)}
            onOpenKeyModal={onOpenKeyModal}
          />
        )}
      </div>

      <div
        className="shrink-0 border-t px-4 py-3 md:px-6 md:py-4"
        style={{
          backgroundColor: ATLAS_PALETTE.panelBgSolid,
          borderColor: ATLAS_PALETTE.panelBorder,
        }}
      >
        <BracketButton
          onClick={() => onToggleUnderstood(node.id)}
          variant={isUnderstood ? "primary" : "secondary"}
          className="w-full"
        >
          {isUnderstood && <Check className="h-4 w-4" />}
          {isUnderstood ? "Marked Understood" : "I understand"}
        </BracketButton>
        <p className="mt-1.5 text-[10.5px] leading-snug md:mt-2.5 md:text-[11px]" style={{ color: ATLAS_PALETTE.textMuted }}>
          Lime is understood. White is unknown. Coral is what you still need before the selected
          concept. Ring marks external concepts.
        </p>
      </div>
    </aside>
  );
}
