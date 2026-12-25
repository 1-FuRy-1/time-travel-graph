import { getAncestorIds } from "@/lib/graph";
import type { ConceptGraph, ExplainResponse } from "@/types/graph";

export interface ResolvedSavedExplanation {
  cacheKey: string;
  explanation: ExplainResponse;
  isOutdatedPrompt: boolean;
  isDifferentPrereqs: boolean;
  notice: string | null;
}

export function buildExplanationCacheKey(
  nodeId: string,
  relevantKnownIds: string[],
  missingIds: string[]
): string {
  const known = [...relevantKnownIds].sort().join(",");
  const missing = [...missingIds].sort().join(",");
  return `${nodeId}::k:${known}::m:${missing}`;
}

export function buildLegacyExplanationCacheKey(
  nodeId: string,
  relevantKnownIds: string[]
): string {
  const known = [...relevantKnownIds].sort().join(",");
  return `${nodeId}::${known}`;
}

function parseSavedAtMs(value: string | undefined): number {
  if (!value) return Number.NaN;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : Number.NaN;
}

export function getExplanationOutdatedNotice(params: {
  isOutdatedPrompt: boolean;
  isDifferentPrereqs: boolean;
}): string | null {
  const { isOutdatedPrompt, isDifferentPrereqs } = params;
  if (isOutdatedPrompt && isDifferentPrereqs) {
    return "Saved with an older prompt and different prerequisites. Regenerate to update.";
  }
  if (isOutdatedPrompt) {
    return "Saved with an older prompt. Regenerate to update.";
  }
  if (isDifferentPrereqs) {
    return "Saved with different prerequisites. Regenerate to update.";
  }
  return null;
}

/**
 * Always finds the latest saved explanation for `selectedNodeId`, even when it was generated
 * under an older prompt version or different known/missing prerequisites, so saved explanations
 * (and their concept chats) never disappear after reload, prompt updates, or progress toggles.
 */
export function findSavedExplanationForNode(params: {
  explanationCache: Record<string, ExplainResponse>;
  graph: ConceptGraph;
  selectedNodeId: string | null;
  understoodSet: Set<string>;
  currentPromptVersion: string;
}): ResolvedSavedExplanation | null {
  const { explanationCache, graph, selectedNodeId, understoodSet, currentPromptVersion } = params;
  if (!selectedNodeId) return null;

  const ancestorIds = getAncestorIds(graph, selectedNodeId);
  const relevantKnownIds = ancestorIds.filter((aid) => understoodSet.has(aid)).sort();
  const missingIds = ancestorIds.filter((aid) => !understoodSet.has(aid)).sort();
  const exactKey = buildExplanationCacheKey(selectedNodeId, relevantKnownIds, missingIds);
  const legacyKey = buildLegacyExplanationCacheKey(selectedNodeId, relevantKnownIds);
  const nodeKeyPrefix = `${selectedNodeId}::`;

  interface Candidate {
    cacheKey: string;
    explanation: ExplainResponse;
    order: number;
    savedAtMs: number;
    matchesExactKey: boolean;
    matchesLegacyKey: boolean;
    matchesCurrentPrompt: boolean;
  }

  const candidates: Candidate[] = [];
  const entries = Object.entries(explanationCache);

  for (let i = 0; i < entries.length; i++) {
    const [key, explanation] = entries[i];
    if (!explanation) continue;
    const belongsToNode =
      key === exactKey ||
      key === legacyKey ||
      key.startsWith(nodeKeyPrefix) ||
      explanation.targetNodeId === selectedNodeId;
    if (!belongsToNode) continue;

    candidates.push({
      cacheKey: key,
      explanation,
      order: i,
      savedAtMs: parseSavedAtMs(explanation.savedAt),
      matchesExactKey: key === exactKey,
      matchesLegacyKey: key === legacyKey,
      matchesCurrentPrompt: explanation.promptVersion === currentPromptVersion,
    });
  }

  if (candidates.length === 0) return null;

  candidates.sort((a, b) => {
    const aHasTs = Number.isFinite(a.savedAtMs);
    const bHasTs = Number.isFinite(b.savedAtMs);

    // 1. Always prefer the most recently saved entry when timestamps exist
    if (aHasTs && bHasTs && a.savedAtMs !== b.savedAtMs) {
      return b.savedAtMs - a.savedAtMs;
    }
    if (aHasTs !== bHasTs) {
      return aHasTs ? -1 : 1;
    }

    // 2. For legacy entries lacking `savedAt`: prefer exact prereq key, then current prompt,
    //    then legacy matching-known key, then most recently appended key.
    if (a.matchesExactKey !== b.matchesExactKey) {
      return a.matchesExactKey ? -1 : 1;
    }
    if (a.matchesCurrentPrompt !== b.matchesCurrentPrompt) {
      return a.matchesCurrentPrompt ? -1 : 1;
    }
    if (a.matchesLegacyKey !== b.matchesLegacyKey) {
      return a.matchesLegacyKey ? -1 : 1;
    }
    return b.order - a.order;
  });

  const best = candidates[0];
  const isOutdatedPrompt = best.explanation.promptVersion !== currentPromptVersion;
  const isDifferentPrereqs = !best.matchesExactKey;

  return {
    cacheKey: best.cacheKey,
    explanation: best.explanation,
    isOutdatedPrompt,
    isDifferentPrereqs,
    notice: getExplanationOutdatedNotice({ isOutdatedPrompt, isDifferentPrereqs }),
  };
}
