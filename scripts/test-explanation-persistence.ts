import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { mergeExplanationsFiles } from "../src/lib/drive-merge";
import {
  buildExplanationCacheKey,
  findSavedExplanationForNode,
  getExplanationOutdatedNotice,
} from "../src/lib/explanation-lookup";
import type { DriveExplanationsFile } from "../src/types/drive";
import type { ConceptGraph, ExplainResponse } from "../src/types/graph";

const GRAPH: ConceptGraph = {
  nodes: [
    {
      id: "sets",
      label: "Sets",
      shortSummary: "Unordered collections.",
      difficulty: "beginner",
      origin: "in_document",
      depth: 0,
      sourceChunkIds: ["c0"],
    },
    {
      id: "dfa",
      label: "Deterministic Finite Automaton (DFA)",
      shortSummary: "Finite state machine.",
      difficulty: "intermediate",
      origin: "in_document",
      depth: 1,
      sourceChunkIds: ["c1"],
    },
    {
      id: "dfa-min",
      label: "DFA Minimization",
      shortSummary: "Reduces DFA states.",
      difficulty: "advanced",
      origin: "in_document",
      depth: 2,
      sourceChunkIds: ["c2"],
    },
  ],
  edges: [
    { id: "e1", source: "sets", target: "dfa", weight: 1, reason: "Alphabet is a set" },
    { id: "e2", source: "dfa", target: "dfa-min", weight: 1, reason: "Minimizes a DFA" },
  ],
};

function makeExplain(overrides: Partial<ExplainResponse> = {}): ExplainResponse {
  return {
    targetNodeId: "dfa",
    targetLabel: "Deterministic Finite Automaton (DFA)",
    origin: "in_document",
    explanation: "Default explanation.",
    analogy: "Simple analogy.",
    knownPrereqsUsed: [],
    missingPrereqsFlagged: [],
    sourceChunks: [],
    provider: "groq",
    model: "openai/gpt-oss-120b",
    promptVersion: "explain-v5",
    ...overrides,
  };
}

function testPromptVersionAndPrereqChangesStillShow() {
  // 1. Saved under explain-v3 with exact current prerequisites -> STILL SHOWS with older-prompt note
  const oldPromptKey = buildExplanationCacheKey("dfa", [], ["sets"]);
  const resOldPrompt = findSavedExplanationForNode({
    explanationCache: {
      [oldPromptKey]: makeExplain({
        explanation: "Old v3 DFA explanation",
        promptVersion: "explain-v3",
      }),
    },
    graph: GRAPH,
    selectedNodeId: "dfa",
    understoodSet: new Set(),
    currentPromptVersion: "explain-v5",
  });
  assert.ok(resOldPrompt, "Older prompt explanation must never disappear");
  assert.equal(resOldPrompt.explanation.explanation, "Old v3 DFA explanation");
  assert.equal(resOldPrompt.isOutdatedPrompt, true);
  assert.equal(resOldPrompt.isDifferentPrereqs, false);
  assert.match(resOldPrompt.notice ?? "", /older prompt/i);

  // 2. User marks prerequisite `sets` as understood -> STILL SHOWS with different-prerequisites note
  const resDiffPrereq = findSavedExplanationForNode({
    explanationCache: {
      [oldPromptKey]: makeExplain({
        explanation: "Saved when sets was missing",
        promptVersion: "explain-v5",
      }),
    },
    graph: GRAPH,
    selectedNodeId: "dfa",
    understoodSet: new Set(["sets"]),
    currentPromptVersion: "explain-v5",
  });
  assert.ok(resDiffPrereq, "Different prerequisite explanation must never disappear");
  assert.equal(resDiffPrereq.explanation.explanation, "Saved when sets was missing");
  assert.equal(resDiffPrereq.isOutdatedPrompt, false);
  assert.equal(resDiffPrereq.isDifferentPrereqs, true);
  assert.match(resDiffPrereq.notice ?? "", /different prerequisites/i);

  // 3. Both older prompt AND different prerequisites -> combined note
  const resBoth = findSavedExplanationForNode({
    explanationCache: {
      [oldPromptKey]: makeExplain({
        explanation: "Saved v3 with missing sets",
        promptVersion: "explain-v3",
      }),
    },
    graph: GRAPH,
    selectedNodeId: "dfa",
    understoodSet: new Set(["sets"]),
    currentPromptVersion: "explain-v5",
  });
  assert.ok(resBoth);
  assert.equal(resBoth.isOutdatedPrompt, true);
  assert.equal(resBoth.isDifferentPrereqs, true);
  assert.match(resBoth.notice ?? "", /older prompt and different prerequisites/i);

  // 4. Current prompt AND exact prereqs -> no notice
  const currentKey = buildExplanationCacheKey("dfa", ["sets"], []);
  const resCurrent = findSavedExplanationForNode({
    explanationCache: {
      [currentKey]: makeExplain({ explanation: "Fresh v5", promptVersion: "explain-v5" }),
    },
    graph: GRAPH,
    selectedNodeId: "dfa",
    understoodSet: new Set(["sets"]),
    currentPromptVersion: "explain-v5",
  });
  assert.ok(resCurrent);
  assert.equal(resCurrent.notice, null);

  // 5. Does NOT confuse `dfa` with `dfa-min`
  const resNoLeak = findSavedExplanationForNode({
    explanationCache: {
      [buildExplanationCacheKey("dfa-min", ["dfa", "sets"], [])]: makeExplain({
        targetNodeId: "dfa-min",
        targetLabel: "DFA Minimization",
        explanation: "Minimization explanation",
      }),
    },
    graph: GRAPH,
    selectedNodeId: "dfa",
    understoodSet: new Set(),
    currentPromptVersion: "explain-v5",
  });
  assert.equal(resNoLeak, null);

  // 6. Picks latest by `savedAt` even when an older entry matches exact key
  const resLatest = findSavedExplanationForNode({
    explanationCache: {
      [currentKey]: makeExplain({
        explanation: "Older saved entry",
        promptVersion: "explain-v5",
        savedAt: "2026-12-25T01:00:00.000Z",
      }),
      [oldPromptKey]: makeExplain({
        explanation: "Newer saved entry",
        promptVersion: "explain-v5",
        savedAt: "2026-12-25T05:00:00.000Z",
      }),
    },
    graph: GRAPH,
    selectedNodeId: "dfa",
    understoodSet: new Set(["sets"]),
    currentPromptVersion: "explain-v5",
  });
  assert.ok(resLatest);
  assert.equal(resLatest.explanation.explanation, "Newer saved entry");

  assert.equal(getExplanationOutdatedNotice({ isOutdatedPrompt: false, isDifferentPrereqs: false }), null);
}

function testMergeRespectsSavedAt() {
  const key = buildExplanationCacheKey("dfa", [], ["sets"]);
  const remote: DriveExplanationsFile = {
    schemaVersion: 1,
    graphId: "g1",
    updatedAt: "2026-12-25T05:00:00.000Z",
    entries: {
      [key]: makeExplain({ explanation: "Newer remote", savedAt: "2026-12-25T05:00:00.000Z" }),
    },
  };
  const staleLocal: DriveExplanationsFile = {
    schemaVersion: 1,
    graphId: "g1",
    updatedAt: "2026-12-25T02:00:00.000Z",
    entries: {
      [key]: makeExplain({ explanation: "Older local", savedAt: "2026-12-25T02:00:00.000Z" }),
    },
  };
  const merged = mergeExplanationsFiles(remote, staleLocal);
  assert.equal(merged.entries[key].explanation, "Newer remote");

  const newerLocal: DriveExplanationsFile = {
    schemaVersion: 1,
    graphId: "g1",
    updatedAt: "2026-12-25T06:00:00.000Z",
    entries: {
      [key]: makeExplain({ explanation: "Newest local", savedAt: "2026-12-25T06:00:00.000Z" }),
    },
  };
  const merged2 = mergeExplanationsFiles(remote, newerLocal);
  assert.equal(merged2.entries[key].explanation, "Newest local");
}

async function testSaveBeforeReplaceAndRetrySaveWiring() {
  const cwd = process.cwd();
  const atlasPageSrc = await fs.readFile(path.join(cwd, "src", "app", "atlas", "[id]", "page.tsx"), "utf8");
  // Must NOT call setExplanationsFile(nextExplanations) before saveExplanationsMerged completes
  const fnStart = atlasPageSrc.indexOf("const handleRequestExplain");
  const fnBody = atlasPageSrc.slice(fnStart, atlasPageSrc.indexOf("const nextMonotonicIso"));
  const saveCallIdx = fnBody.indexOf("saveExplanationsMerged(");
  const setStateAfterSaveIdx = fnBody.indexOf("setExplanationsFile(merged)");
  assert.ok(saveCallIdx !== -1 && setStateAfterSaveIdx > saveCallIdx);
  assert.ok(!fnBody.slice(0, saveCallIdx).includes("setExplanationsFile("), "Must replace saved explanation ONLY after Drive save succeeds");
  assert.ok(atlasPageSrc.includes("handleRetryExplainSave"), "Must expose Retry save handler");
  assert.ok(atlasPageSrc.includes("savedAt: now"), "Must stamp savedAt on saved explanations");

  const viewerSrc = await fs.readFile(path.join(cwd, "src", "components", "atlas", "AtlasViewer.tsx"), "utf8");
  assert.ok(viewerSrc.includes("findSavedExplanationForNode"));
  assert.ok(viewerSrc.includes("explanationNotice={resolvedExplanation?.notice ?? null}"));
  assert.ok(viewerSrc.includes("explainSaveFailed"));
  assert.ok(viewerSrc.includes("onRetryExplainSave"));

  const readingSrc = await fs.readFile(path.join(cwd, "src", "components", "panel", "ReadingPanel.tsx"), "utf8");
  assert.ok(readingSrc.includes("explanationNotice"));
  assert.ok(readingSrc.includes("Retry save"));
  assert.ok(readingSrc.includes("{explanation && onSendChatMessage &&"), "Chat must render whenever a saved explanation is shown");
}

async function main() {
  testPromptVersionAndPrereqChangesStillShow();
  testMergeRespectsSavedAt();
  await testSaveBeforeReplaceAndRetrySaveWiring();
  console.log("ALL EXPLANATION PERSISTENCE, OUTDATED NOTICE & RETRY-SAVE TESTS PASSED");
}

void main();
