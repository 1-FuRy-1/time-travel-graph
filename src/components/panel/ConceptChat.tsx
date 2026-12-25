"use client";

import { useMemo, useState } from "react";
import { AlertTriangle, KeyRound, Loader2, MessageSquare, RefreshCw, Send } from "lucide-react";
import { BracketButton } from "@/components/ui/BracketButton";
import { detectRejectedKeyFromText, type RejectedKeyProvider } from "@/lib/api-key-errors";
import { renderInlineMathToHtml, renderMathTextToHtml, sanitizeExplanationText } from "@/lib/math-render";
import { ATLAS_PALETTE } from "@/styles/atlas-tokens";
import type { ChatMessage } from "@/types/drive";

interface ConceptChatProps {
  conceptId: string;
  conceptLabel: string;
  messages: ChatMessage[];
  pending: boolean;
  error: string | null;
  errorProvider?: RejectedKeyProvider | null;
  saveFailed: boolean;
  saving: boolean;
  chatsCorrupt: boolean;
  canChat: boolean;
  onSendMessage: (conceptId: string, question: string) => Promise<boolean>;
  onRetrySave: (conceptId: string) => void;
  onOpenKeyModal?: () => void;
}

export function ConceptChat({
  conceptId,
  conceptLabel,
  messages,
  pending,
  error,
  errorProvider = null,
  saveFailed,
  saving,
  chatsCorrupt,
  canChat,
  onSendMessage,
  onRetrySave,
  onOpenKeyModal,
}: ConceptChatProps) {
  // Keep unsent drafts scoped per concept so switching stars mid-typing never mixes drafts
  const [draftsByConcept, setDraftsByConcept] = useState<Record<string, string>>({});
  const [lastAttemptByConcept, setLastAttemptByConcept] = useState<Record<string, string>>({});

  const draft = draftsByConcept[conceptId] ?? "";
  const lastAttempt = lastAttemptByConcept[conceptId] ?? "";

  const isKeyError = Boolean(error && (errorProvider || detectRejectedKeyFromText(error)));

  const conceptLabelHtml = useMemo(
    () => renderInlineMathToHtml(sanitizeExplanationText(conceptLabel)),
    [conceptLabel]
  );

  const renderedReplies = useMemo(() => {
    const out: Record<string, string> = {};
    for (const msg of messages) {
      if (msg.role === "assistant") {
        out[msg.id] = renderMathTextToHtml(sanitizeExplanationText(msg.content));
      }
    }
    return out;
  }, [messages]);

  const setDraft = (val: string) => {
    setDraftsByConcept((prev) => ({ ...prev, [conceptId]: val }));
  };

  const submitQuestion = async (rawQuestion: string) => {
    const trimmed = rawQuestion.trim();
    if (!trimmed || pending) return;
    if (!canChat) {
      onOpenKeyModal?.();
      return;
    }

    const originConceptId = conceptId;
    setLastAttemptByConcept((prev) => ({ ...prev, [originConceptId]: trimmed }));
    setDraftsByConcept((prev) => ({ ...prev, [originConceptId]: "" }));

    const ok = await onSendMessage(originConceptId, trimmed);
    if (!ok) {
      // Restore question into this concept's draft only if user hasn't typed something new
      setDraftsByConcept((prev) =>
        (prev[originConceptId] ?? "").trim() ? prev : { ...prev, [originConceptId]: trimmed }
      );
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void submitQuestion(draft);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      void submitQuestion(draft);
    }
  };

  return (
    <section
      className="mt-6 border-t pt-5"
      style={{ borderColor: ATLAS_PALETTE.panelBorder }}
      aria-label={`Study chat for ${conceptLabel}`}
    >
      <div className="flex items-center justify-between gap-2">
        <h2
          className="flex items-center gap-1.5 text-[11px] font-semibold tracking-wide"
          style={{ color: ATLAS_PALETTE.textMuted }}
        >
          <MessageSquare className="h-3.5 w-3.5 shrink-0" />
          <span>
            Study chat · <span dangerouslySetInnerHTML={{ __html: conceptLabelHtml }} />
          </span>
        </h2>
        {saving && (
          <span
            className="inline-flex items-center gap-1 text-[11px]"
            style={{ color: ATLAS_PALETTE.textMuted }}
          >
            <Loader2 className="h-3 w-3 animate-spin" />
            Saving...
          </span>
        )}
      </div>

      {chatsCorrupt && (
        <div
          className="mt-2.5 flex items-start gap-2 rounded-lg border px-3 py-2 text-xs leading-relaxed"
          style={{
            backgroundColor: ATLAS_PALETTE.coralBg,
            borderColor: ATLAS_PALETTE.coralBorder,
            color: ATLAS_PALETTE.coralDark,
          }}
        >
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>
            The existing chat file in Google Drive could not be read cleanly, so Star Atlas will not
            overwrite it. New messages stay on screen for this session.
          </span>
        </div>
      )}

      {messages.length > 0 ? (
        <div className="mt-3 space-y-3">
          {messages.map((msg) =>
            msg.role === "user" ? (
              <div key={msg.id} className="flex justify-end">
                <div
                  className="max-w-[85%] rounded-xl border px-3.5 py-2 text-[13.5px] leading-relaxed whitespace-pre-wrap"
                  style={{
                    backgroundColor: ATLAS_PALETTE.limeBg,
                    borderColor: ATLAS_PALETTE.limeBorder,
                    color: ATLAS_PALETTE.text,
                  }}
                >
                  {msg.content}
                </div>
              </div>
            ) : (
              <div key={msg.id} className="flex justify-start">
                <div
                  className="min-w-0 max-w-[92%] rounded-xl border px-3.5 py-2.5 text-[13.5px] leading-relaxed [&_p:first-child]:mt-0 [&_p:last-child]:mb-0"
                  style={{
                    backgroundColor: ATLAS_PALETTE.panelSurface,
                    borderColor: ATLAS_PALETTE.panelBorder,
                    color: ATLAS_PALETTE.text,
                  }}
                  dangerouslySetInnerHTML={{ __html: renderedReplies[msg.id] ?? "" }}
                />
              </div>
            )
          )}
        </div>
      ) : (
        <p className="mt-2 text-xs leading-relaxed" style={{ color: ATLAS_PALETTE.textMuted }}>
          Ask a doubt about <span dangerouslySetInnerHTML={{ __html: conceptLabelHtml }} /> or any
          other concept in this graph.
        </p>
      )}

      {pending && (
        <p
          className="mt-3 flex items-center gap-1.5 text-xs font-medium"
          style={{ color: ATLAS_PALETTE.limeText }}
        >
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
          Thinking...
        </p>
      )}

      {saveFailed && (
        <div
          className="mt-3 flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs"
          style={{
            backgroundColor: ATLAS_PALETTE.coralBg,
            borderColor: ATLAS_PALETTE.coralBorder,
            color: ATLAS_PALETTE.coralDark,
          }}
        >
          <span>
            Message kept on screen, but saving to Google Drive failed. Earlier chat history was not
            erased.
          </span>
          {!chatsCorrupt && (
            <button
              type="button"
              onClick={() => onRetrySave(conceptId)}
              disabled={saving}
              className="shrink-0 cursor-pointer font-semibold underline disabled:opacity-50"
            >
              Retry save
            </button>
          )}
        </div>
      )}

      {error && (
        <div
          className="mt-3 flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs"
          style={{
            backgroundColor: ATLAS_PALETTE.coralBg,
            borderColor: ATLAS_PALETTE.coralBorder,
            color: ATLAS_PALETTE.coralDark,
          }}
        >
          <span>{error}</span>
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
            {lastAttempt && !isKeyError && (
              <button
                type="button"
                onClick={() => void submitQuestion(lastAttempt)}
                disabled={pending}
                className="inline-flex cursor-pointer items-center gap-1 font-semibold underline disabled:opacity-50"
              >
                <RefreshCw className="h-3 w-3" />
                Retry
              </button>
            )}
          </div>
        </div>
      )}

      <form onSubmit={handleSubmit} className="mt-3 space-y-2">
        <div className="flex items-end gap-2">
          <textarea
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={handleKeyDown}
            rows={2}
            maxLength={2000}
            disabled={pending || !canChat}
            placeholder={
              canChat
                ? "Ask a follow-up or doubt about this graph..."
                : "Add your API keys to start chatting."
            }
            aria-label="Ask a study question"
            className="flex-1 resize-none rounded-lg border px-3 py-2 text-sm outline-none focus:border-[#141812] disabled:opacity-60"
            style={{
              backgroundColor: ATLAS_PALETTE.panelSurface,
              borderColor: ATLAS_PALETTE.panelBorder,
              color: ATLAS_PALETTE.text,
            }}
          />
          {canChat ? (
            <BracketButton
              type="submit"
              variant="primary"
              size="sm"
              disabled={pending || !draft.trim()}
              aria-label="Send message"
            >
              {pending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
              Send
            </BracketButton>
          ) : (
            <BracketButton
              type="button"
              variant="primary"
              size="sm"
              onClick={onOpenKeyModal}
            >
              <KeyRound className="h-3.5 w-3.5" />
              Add Keys
            </BracketButton>
          )}
        </div>
      </form>

      <p className="mt-3 text-[11px] leading-snug" style={{ color: ATLAS_PALETTE.textMuted }}>
        Generated by free AI models. It can be wrong; check it against your notes.
      </p>
    </section>
  );
}
