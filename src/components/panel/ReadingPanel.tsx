"use client";

import { useMemo } from "react";
import Link from "next/link";
import { Check, Compass, FileText, KeyRound, Loader2, RefreshCw, Sparkles } from "lucide-react";
import { renderMathTextToHtml, sanitizeExplanationText } from "@/lib/math-render";
import { ATLAS_PALETTE } from "@/styles/atlas-tokens";
import type { ConceptNode, DocumentChunk, ExplainResponse } from "@/types/graph";

interface ReadingPanelProps {
  node: ConceptNode | null;
  explanation: ExplainResponse | null;
  chunksById: Map<string, DocumentChunk>;
  isUnderstood: boolean;
  onToggleUnderstood: (nodeId: string) => void;
  onSelectNode: (nodeId: string) => void;
  mode?: "demo" | "drive";
  hasGeminiKey?: boolean;
  explaining?: boolean;
  explainStatus?: string | null;
  explainError?: string | null;
  onGenerateExplain?: () => void;
  onOpenKeyModal?: () => void;
}

export function ReadingPanel({
  node,
  explanation,
  chunksById,
  isUnderstood,
  onToggleUnderstood,
  onSelectNode,
  mode = "demo",
  hasGeminiKey = false,
  explaining = false,
  explainStatus = null,
  explainError = null,
  onGenerateExplain,
  onOpenKeyModal,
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
        className="flex h-full w-full flex-col items-center justify-center border-l p-8 text-center"
        style={{
          backgroundColor: ATLAS_PALETTE.panelBg,
          color: ATLAS_PALETTE.textMuted,
          borderColor: ATLAS_PALETTE.panelBorder,
        }}
      >
        <Compass className="mb-3 h-7 w-7 opacity-60" />
        <p className="font-atlas-serif text-base" style={{ color: ATLAS_PALETTE.text }}>
          Select any gem in the tower
        </p>
        <p className="font-atlas-sans mt-1 text-sm">
          Click a concept to inspect its prerequisite path, explanation, and source pages.
        </p>
      </aside>
    );
  }

  return (
    <aside
      className="flex h-full w-full flex-col border-l"
      style={{
        backgroundColor: ATLAS_PALETTE.panelBg,
        color: ATLAS_PALETTE.text,
        borderColor: ATLAS_PALETTE.panelBorder,
      }}
    >
      <div className="flex-1 overflow-y-auto px-6 py-6">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span
            className="font-atlas-sans rounded border px-2 py-0.5 font-medium"
            style={{
              backgroundColor: ATLAS_PALETTE.panelSurface,
              borderColor: ATLAS_PALETTE.panelBorder,
              color: ATLAS_PALETTE.textMuted,
            }}
          >
            {node.origin === "external" ? "External Foundation" : "In Document"}
          </span>
          <span
            className="font-atlas-sans rounded border px-2 py-0.5 font-medium capitalize"
            style={{
              backgroundColor: ATLAS_PALETTE.panelSurface,
              borderColor: ATLAS_PALETTE.panelBorder,
              color: ATLAS_PALETTE.textMuted,
            }}
          >
            {node.difficulty}
          </span>
          <span
            className="font-atlas-sans rounded border px-2 py-0.5 font-medium"
            style={{
              backgroundColor: ATLAS_PALETTE.panelSurface,
              borderColor: ATLAS_PALETTE.panelBorder,
              color: ATLAS_PALETTE.textMuted,
            }}
          >
            Level {node.depth}
          </span>
        </div>

        <div className="mt-3 flex items-start justify-between gap-3">
          <h1
            className="font-atlas-serif text-2xl font-semibold leading-snug"
            style={{ color: ATLAS_PALETTE.text }}
          >
            {node.label}
          </h1>
          {mode === "drive" && explanation && onGenerateExplain && (
            <button
              type="button"
              onClick={hasGeminiKey ? onGenerateExplain : onOpenKeyModal}
              disabled={explaining}
              className="font-atlas-sans mt-1 inline-flex shrink-0 items-center gap-1 rounded border px-2.5 py-1 text-xs font-medium transition-colors disabled:opacity-60"
              style={{
                backgroundColor: ATLAS_PALETTE.panelSurface,
                borderColor: ATLAS_PALETTE.panelBorder,
                color: ATLAS_PALETTE.textMuted,
              }}
              title="Regenerate study explanation"
            >
              {explaining ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : (
                <RefreshCw className="h-3 w-3" />
              )}
              Regenerate
            </button>
          )}
        </div>

        {explanation && explaining && (
          <p
            className="font-atlas-sans mt-2 flex items-center gap-1.5 text-xs"
            style={{ color: ATLAS_PALETTE.gold }}
          >
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
            {explainStatus || "Regenerating explanation..."}
          </p>
        )}

        {explanation && explainError && (
          <div
            className="font-atlas-sans mt-3 flex items-center justify-between gap-2 rounded border px-3 py-2 text-xs"
            style={{
              backgroundColor: ATLAS_PALETTE.coralBg,
              borderColor: ATLAS_PALETTE.coralBorder,
              color: ATLAS_PALETTE.coral,
            }}
          >
            <span>{explainError}</span>
            {onGenerateExplain && (
              <button
                type="button"
                onClick={onGenerateExplain}
                className="shrink-0 underline font-semibold"
              >
                Retry
              </button>
            )}
          </div>
        )}

        {explanation ? (
          <div className="mt-5 space-y-6 text-left">
            <section>
              <h2
                className="font-atlas-sans text-xs font-bold uppercase tracking-wider"
                style={{ color: ATLAS_PALETTE.textMuted }}
              >
                Explanation
              </h2>
              <div
                className="font-atlas-serif mt-2 text-[15px] leading-relaxed"
                style={{ color: ATLAS_PALETTE.text }}
                dangerouslySetInnerHTML={{ __html: explanationHtml }}
              />
            </section>

            <section
              className="rounded-md border p-4"
              style={{
                backgroundColor: ATLAS_PALETTE.panelSurface,
                borderColor: ATLAS_PALETTE.panelBorder,
              }}
            >
              <h2
                className="font-atlas-sans text-xs font-bold uppercase tracking-wider"
                style={{ color: ATLAS_PALETTE.gold }}
              >
                Mental Model
              </h2>
              <div
                className="font-atlas-serif mt-1.5 text-[14.5px] leading-relaxed"
                style={{ color: ATLAS_PALETTE.text }}
                dangerouslySetInnerHTML={{ __html: analogyHtml }}
              />
            </section>

            {explanation.missingPrereqsFlagged.length > 0 && (
              <section>
                <h2
                  className="font-atlas-sans text-xs font-bold uppercase tracking-wider"
                  style={{ color: ATLAS_PALETTE.coral }}
                >
                  Needed first
                </h2>
                <div className="mt-2 flex flex-col gap-2">
                  {explanation.missingPrereqsFlagged.map((prereq) => (
                    <button
                      key={prereq.id}
                      type="button"
                      onClick={() => onSelectNode(prereq.id)}
                      className="rounded border px-3 py-2 text-left transition-colors"
                      style={{
                        backgroundColor: ATLAS_PALETTE.coralBg,
                        borderColor: ATLAS_PALETTE.coralBorder,
                      }}
                    >
                      <div
                        className="font-atlas-serif text-sm font-semibold"
                        style={{ color: ATLAS_PALETTE.coral }}
                      >
                        {prereq.label}
                      </div>
                      <div
                        className="font-atlas-sans mt-0.5 text-xs"
                        style={{ color: ATLAS_PALETTE.text }}
                      >
                        {prereq.reason}
                      </div>
                    </button>
                  ))}
                </div>
              </section>
            )}

            {explanation.knownPrereqsUsed.length > 0 && (
              <section>
                <h2
                  className="font-atlas-sans text-xs font-bold uppercase tracking-wider"
                  style={{ color: ATLAS_PALETTE.textMuted }}
                >
                  Building on what you know
                </h2>
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {explanation.knownPrereqsUsed.map((label) => (
                    <span
                      key={label}
                      className="font-atlas-sans rounded border px-2 py-0.5 text-xs font-medium"
                      style={{
                        backgroundColor: ATLAS_PALETTE.goldBg,
                        borderColor: ATLAS_PALETTE.goldBorder,
                        color: ATLAS_PALETTE.gold,
                      }}
                    >
                      {label}
                    </span>
                  ))}
                </div>
              </section>
            )}
          </div>
        ) : (
          <section className="mt-5 space-y-4">
            <div>
              <h2
                className="font-atlas-sans text-xs font-bold uppercase tracking-wider"
                style={{ color: ATLAS_PALETTE.textMuted }}
              >
                Summary
              </h2>
              <div
                className="font-atlas-serif mt-2 text-[15px] leading-relaxed"
                style={{ color: ATLAS_PALETTE.text }}
                dangerouslySetInnerHTML={{ __html: summaryHtml }}
              />
            </div>

            {mode === "drive" ? (
              <div
                className="font-atlas-sans space-y-3 rounded-md border p-4"
                style={{
                  backgroundColor: ATLAS_PALETTE.panelSurface,
                  borderColor: ATLAS_PALETTE.panelBorder,
                }}
              >
                <p className="text-xs leading-relaxed" style={{ color: ATLAS_PALETTE.textMuted }}>
                  {hasGeminiKey
                    ? "Generate a beginner-friendly study guide grounded in your PDF notes, tailored to the prerequisites you already understand."
                    : "Add your free Gemini API key to generate a PDF-grounded study explanation for this concept."}
                </p>

                {explainError && (
                  <p className="text-xs" style={{ color: ATLAS_PALETTE.coral }}>
                    {explainError}
                  </p>
                )}

                <button
                  type="button"
                  onClick={hasGeminiKey ? onGenerateExplain : onOpenKeyModal}
                  disabled={explaining}
                  className="inline-flex w-full items-center justify-center gap-2 rounded-md border px-4 py-2.5 text-sm font-semibold transition-colors disabled:opacity-60"
                  style={{
                    backgroundColor: ATLAS_PALETTE.goldBg,
                    borderColor: ATLAS_PALETTE.gold,
                    color: ATLAS_PALETTE.gold,
                  }}
                >
                  {explaining ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" />
                      {explainStatus || "Generating explanation..."}
                    </>
                  ) : explainError && hasGeminiKey ? (
                    <>
                      <RefreshCw className="h-4 w-4" />
                      Retry Explanation
                    </>
                  ) : hasGeminiKey ? (
                    <>
                      <Sparkles className="h-4 w-4" />
                      Generate Study Explanation
                    </>
                  ) : (
                    <>
                      <KeyRound className="h-4 w-4" />
                      Add Gemini Key to Explain
                    </>
                  )}
                </button>
              </div>
            ) : (
              <div
                className="font-atlas-sans flex items-center justify-between gap-3 rounded-md border px-3.5 py-3 text-xs"
                style={{
                  backgroundColor: ATLAS_PALETTE.panelSurface,
                  borderColor: ATLAS_PALETTE.panelBorder,
                  color: ATLAS_PALETTE.textMuted,
                }}
              >
                <span>
                  Demo preview node — sign in with Google and add your free Gemini key for live
                  PDF-grounded explanations.
                </span>
                <Link
                  href="/"
                  className="shrink-0 rounded border px-2.5 py-1 font-semibold"
                  style={{
                    backgroundColor: ATLAS_PALETTE.goldBg,
                    borderColor: ATLAS_PALETTE.goldBorder,
                    color: ATLAS_PALETTE.gold,
                  }}
                >
                  Sign In
                </Link>
              </div>
            )}
          </section>
        )}

        {sourceChunks.length > 0 && (
          <section
            className="mt-6 border-t pt-4"
            style={{ borderColor: ATLAS_PALETTE.panelBorder }}
          >
            <h2
              className="font-atlas-sans flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider"
              style={{ color: ATLAS_PALETTE.textMuted }}
            >
              <FileText className="h-3.5 w-3.5" />
              Source pages
            </h2>
            <ul className="mt-2 space-y-2">
              {sourceChunks.map((chunk) => (
                <li
                  key={chunk.id}
                  className="rounded border px-3 py-2 text-xs"
                  style={{
                    backgroundColor: ATLAS_PALETTE.panelSurface,
                    borderColor: ATLAS_PALETTE.panelBorder,
                  }}
                >
                  <div
                    className="font-atlas-sans flex items-center justify-between font-semibold"
                    style={{ color: ATLAS_PALETTE.text }}
                  >
                    <span>{chunk.sectionTitle}</span>
                    {chunk.pageNumber !== undefined && (
                      <span style={{ color: ATLAS_PALETTE.textMuted }}>
                        p. {chunk.pageNumber}
                      </span>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>

      <div
        className="shrink-0 border-t px-6 py-4"
        style={{
          backgroundColor: ATLAS_PALETTE.panelBg,
          borderColor: ATLAS_PALETTE.panelBorder,
        }}
      >
        <button
          type="button"
          onClick={() => onToggleUnderstood(node.id)}
          className="font-atlas-sans flex w-full items-center justify-center gap-2 rounded-md border px-4 py-2.5 text-sm font-semibold transition-colors"
          style={
            isUnderstood
              ? {
                  backgroundColor: ATLAS_PALETTE.gold,
                  borderColor: ATLAS_PALETTE.gold,
                  color: "#070B16",
                }
              : {
                  backgroundColor: ATLAS_PALETTE.panelSurface,
                  borderColor: ATLAS_PALETTE.gold,
                  color: ATLAS_PALETTE.gold,
                }
          }
        >
          {isUnderstood && <Check className="h-4 w-4" />}
          {isUnderstood ? "Marked Understood" : "I understand"}
        </button>
      </div>
    </aside>
  );
}
