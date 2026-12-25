import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import {
  collapseDoubleEscapedLatexCommands,
  formatMathFallbackPlainText,
  isLikelyMathInBackticks,
  normalizeLatexForKatex,
  renderInlineMathToHtml,
  renderMathTextToHtml,
  sanitizeExplanationText,
} from "../src/lib/math-render";
import {
  buildChatPrompt,
  buildExplanationPrompt,
  CHAT_PROMPT_VERSION,
  EXPLANATION_PROMPT_VERSION,
} from "../src/lib/prompts";
import type { ConceptNode } from "../src/types/graph";

function assertNoErrorMarkup(html: string, label: string) {
  assert.ok(!html.includes("katex-error"), `${label}: must never emit katex-error`);
  assert.ok(!/#cc0000/i.test(html), `${label}: must never emit red KaTeX error color`);
}

function visibleTextOfKatex(html: string): string {
  // Check the MathML/rendered text contains visible braces where expected
  return html.replace(/<[^>]+>/g, "");
}

function testDfaBackticksAndBareMath() {
  // 1. Backticked DFA math (renders KaTeX, NOT <code>, keeps visible braces)
  const backtickSample =
    "A DFA uses `\\Sigma = {0,1}`, start state `q_0`, accepting `q_2 \\in F`, and `\\delta(s_0,a)=s_1`.";
  const backtickHtml = renderMathTextToHtml(sanitizeExplanationText(backtickSample));
  assertNoErrorMarkup(backtickHtml, "DFA backticked math");
  assert.ok(!backtickHtml.includes("<code"), `DFA backticked math must not render as <code>: ${backtickHtml}`);
  assert.ok((backtickHtml.match(/class="katex"/g) ?? []).length === 4, `Expected 4 KaTeX spans, got: ${backtickHtml}`);
  assert.ok(
    visibleTextOfKatex(backtickHtml).includes("{0,1}"),
    `Set braces {0,1} must stay visible after rendering: ${visibleTextOfKatex(backtickHtml)}`
  );

  // 2. Bare LaTeX & standalone subscripts in plain prose (no $, no backticks)
  const bareSample =
    "A DFA has alphabet \\Sigma = {0,1}, start state q_0, accepting state q_2 \\in F, and transition \\delta(s_0,a)=s_1.";
  const bareHtml = renderMathTextToHtml(sanitizeExplanationText(bareSample));
  assertNoErrorMarkup(bareHtml, "DFA bare math");
  assert.ok((bareHtml.match(/class="katex"/g) ?? []).length === 4, `Expected 4 KaTeX spans for bare prose, got: ${bareHtml}`);
  assert.ok(
    visibleTextOfKatex(bareHtml).includes("{0,1}"),
    `Set braces {0,1} must stay visible for bare math: ${visibleTextOfKatex(bareHtml)}`
  );
  // Trailing sentence period must stay outside math
  assert.ok(bareHtml.endsWith(".</p>"), `Trailing period must stay outside KaTeX: ${bareHtml}`);
  // Prose words must stay untouched
  assert.ok(bareHtml.includes("A DFA has alphabet "));
  assert.ok(bareHtml.includes("start state "));
  assert.ok(bareHtml.includes("and transition "));

  // 3. Explicit delimiters: $...$, $$...$$, \(...\), \[...\]
  const delimSample =
    "Inline $x_1 + y_1$ and \\(\\Sigma = {0,1}\\) plus display:\n$$\\frac{a}{b}$$\nand\n\\[\\sum_{i=1}^{n} i^2\\]";
  const delimHtml = renderMathTextToHtml(sanitizeExplanationText(delimSample));
  assertNoErrorMarkup(delimHtml, "explicit delimiters");
  assert.ok((delimHtml.match(/class="katex-display"/g) ?? []).length === 2);
  assert.ok(visibleTextOfKatex(delimHtml).includes("{0,1}"));
}

function testUnfamiliarSymbolsAndSetBraces() {
  // Unfamiliar valid KaTeX commands (never hardcoded to DFA)
  const unfamiliar =
    "Consider `\\aleph_0 \\vdash \\mathcal{G}`, bare \\bigoplus_{k=1}^{m} V_k, and `\\mathfrak{m} \\subsetneq R`.";
  const unfamiliarHtml = renderMathTextToHtml(sanitizeExplanationText(unfamiliar));
  assertNoErrorMarkup(unfamiliarHtml, "unfamiliar valid KaTeX");
  assert.ok(!unfamiliarHtml.includes("<code"));
  assert.ok((unfamiliarHtml.match(/class="katex"/g) ?? []).length === 3);

  // Set braces normalization preserves grouping braces while escaping literal sets
  assert.equal(normalizeLatexForKatex("\\Sigma = {0,1}"), "\\Sigma = \\{0,1\\}");
  assert.equal(normalizeLatexForKatex("q \\in {q_0, q_1}"), "q \\in \\{q_0, q_1\\}");
  assert.equal(normalizeLatexForKatex("F = {q_2}"), "F = \\{q_2\\}");
  assert.equal(normalizeLatexForKatex("{0,1}"), "\\{0,1\\}");
  assert.equal(normalizeLatexForKatex("\\frac{a}{b}"), "\\frac{a}{b}");
  assert.equal(normalizeLatexForKatex("x_{ij}^{n+1}"), "x_{ij}^{n+1}");
  assert.equal(normalizeLatexForKatex("M > n \\cdot \\text{max_edge}"), "M > n \\cdot \\text{max\\_edge}");
  assert.equal(normalizeLatexForKatex("\\{already, escaped\\}"), "\\{already, escaped\\}");

  // Already-escaped set braces remain visible and valid
  const alreadyEscaped = renderInlineMathToHtml("$S = \\{0,1\\}$");
  assertNoErrorMarkup(alreadyEscaped, "already escaped braces");
  assert.ok(visibleTextOfKatex(alreadyEscaped).includes("{0,1}"));
}

function testUnrenderableFallbackAndMaxEdge() {
  // Earlier failing case: M > n \cdot \text{max_edge} (inside $, backticks, AND bare)
  for (const [label, input] of [
    ["dollar max_edge", "$M > n \\cdot \\text{max_edge}$"],
    ["backtick max_edge", "`M > n \\cdot \\text{max_edge}`"],
    ["bare max_edge", "Cost satisfies M > n \\cdot \\text{max_edge} always."],
  ] as const) {
    const html = renderMathTextToHtml(sanitizeExplanationText(input));
    assertNoErrorMarkup(html, label);
    assert.ok(html.includes('class="katex"'), `${label}: should render cleanly with KaTeX: ${html}`);
    assert.ok(!html.includes("<code"), `${label}: should not render as code`);
  }

  // Truly unknown command -> readable plain text, NEVER red error text
  const unknownCmd = "Test \\totallyunknownxyz{abc} and $M > \\anotherfakeop {0,1}$.";
  const unknownHtml = renderMathTextToHtml(sanitizeExplanationText(unknownCmd));
  assertNoErrorMarkup(unknownHtml, "unknown LaTeX command fallback");
  assert.ok(unknownHtml.includes("totallyunknownxyz"), "Unknown command text stays readable");
  assert.ok(unknownHtml.includes("{0,1}"), "Set braces stay visible in fallback text");

  // Broken syntax -> readable plain text, NEVER red error text
  const broken = "Broken formula $$\\frac{a}{$$ here.";
  const brokenHtml = renderMathTextToHtml(sanitizeExplanationText(broken));
  assertNoErrorMarkup(brokenHtml, "broken LaTeX fallback");
  assert.ok(brokenHtml.includes("frac") || brokenHtml.includes("a"));

  // Plain-text fallback unwraps \text{...} and keeps braces
  const plain = formatMathFallbackPlainText("M > n \\cdot \\text{max_edge} \\in {0,1}");
  assert.equal(plain, "M > n · max_edge ∈ {0,1}");
}

function testRealCodeStaysCode() {
  const codeSpans = [
    "const x = arr.map(n => n * 2);",
    "for (let i = 0; i < n; i++)",
    "if x > 0: return x",
    "def dfs(u, visited):",
    "dp[i] = dp[i-1] + 1",
    "max_edge",
    "source_id",
    "gemini_api_key",
    "console.log(q_0)",
    "print(x)",
    "/api/explain",
    "src/lib/math-render.ts",
    "C:\\Users\\ACER\\notes.pdf",
    '{"reply": "hello"}',
    "--port 3001",
    "\\n",
    "\\\\theta",
    "NODE_ENV=production",
    "DFA",
    "BFS",
  ];

  for (const snippet of codeSpans) {
    assert.equal(
      isLikelyMathInBackticks(snippet),
      false,
      `Real code/identifier must stay code, not math: ${snippet}`
    );
    const html = renderInlineMathToHtml(`\`${snippet}\``);
    assert.ok(html.includes("<code"), `Expected <code> tag for ${snippet}, got: ${html}`);
    assert.ok(!html.includes('class="katex"'), `Must not KaTeX-render code snippet ${snippet}: ${html}`);
  }

  // Fenced code block containing math-like syntax and pipes must stay untouched
  const fenced = [
    "```python",
    "def check(s):",
    "    # \\Sigma = {0,1}, $q_0$, | a | b |",
    "    return s in {'0', '1'}",
    "```",
  ].join("\n");
  const fencedHtml = renderMathTextToHtml(fenced);
  assert.ok(fencedHtml.startsWith("<pre "));
  assert.ok(fencedHtml.includes("<code>"));
  assert.ok(!fencedHtml.includes('class="katex"'));
  assert.ok(!fencedHtml.includes("<table"));
  assert.ok(fencedHtml.includes("\\Sigma = {0,1}"));

  // URLs, emails, and snake_case in plain prose must stay plain text
  const prose =
    "Visit https://example.com/a_1 or email user_1@example.edu and check max_edge or C:\\Users\\ACER\\doc.pdf.";
  const proseHtml = renderMathTextToHtml(prose);
  assert.ok(!proseHtml.includes('class="katex"'), `URLs/emails/paths/snake_case must not become KaTeX: ${proseHtml}`);
  assert.ok(proseHtml.includes("https://example.com/a_1"));
  assert.ok(proseHtml.includes("max_edge"));
}

function testMarkdownTables() {
  const tableMd = [
    "Transition table:",
    "",
    "| State | Input `0` | Input `1` | Note |",
    "| :--- | :---: | ---: | --- |",
    "| `q_0` | $q_1$ | \\delta(q_0,1)=q_0 | Set `{0,1}` |",
    "| q_1 | `q_2 \\in F` | $q_0$ | Norm \\|v\\| and `max_edge` |",
    "",
    "Done.",
  ].join("\n");

  const html = renderMathTextToHtml(sanitizeExplanationText(tableMd));
  assertNoErrorMarkup(html, "markdown table");
  assert.ok(html.includes("overflow-x-auto"), "Table wrapper must scroll sideways on phones");
  assert.ok(html.includes("<table"), "Must render HTML <table>");
  assert.ok(html.includes("<thead") && html.includes("<tbody"));
  assert.ok(html.includes("text-left") && html.includes("text-center") && html.includes("text-right"));
  assert.ok(html.includes('class="katex"'), "Math inside table cells must render with KaTeX");
  assert.ok(visibleTextOfKatex(html).includes("{0,1}"), "Set braces inside table cell must stay visible");
  assert.ok(html.includes("<code"), "Real code identifier max_edge inside table cell must stay <code>");
  assert.ok(!html.includes("| :--- |"), "Separator row must not render as raw pipes");
}

function testInlineTargetsAndPrompts() {
  // Concept names, Needed first cards, summaries (no <p> wrapper for inline)
  const labelHtml = renderInlineMathToHtml("DFA over `\\Sigma = {0,1}` with q_0");
  assertNoErrorMarkup(labelHtml, "concept name");
  assert.ok(!labelHtml.includes("<p"), "Inline helper must not wrap in <p>");
  assert.ok(!labelHtml.includes("<code"));
  assert.ok(visibleTextOfKatex(labelHtml).includes("{0,1}"));

  // Prompt versions bumped & forbid backticks for math
  assert.equal(EXPLANATION_PROMPT_VERSION, "explain-v5");
  assert.equal(CHAT_PROMPT_VERSION, "chat-v3");

  const dummyNode: ConceptNode = {
    id: "dfa",
    label: "DFA",
    shortSummary: "Finite automaton over \\Sigma = {0,1}.",
    difficulty: "beginner",
    origin: "in_document",
    depth: 0,
    sourceChunkIds: ["c1"],
  };
  const explainBuilt = buildExplanationPrompt({
    targetNode: dummyNode,
    knownNodes: [],
    missingNodes: [],
    sourceChunks: [],
  });
  assert.match(explainBuilt.systemPrompt, /NEVER wrap math in backticks/i);
  assert.match(explainBuilt.systemPrompt, /\$\.\.\.\$/);

  const chatBuilt = buildChatPrompt({
    targetNode: dummyNode,
    graphNodes: [dummyNode],
    knownNodes: [],
    missingNodes: [],
    sourceChunks: [],
    recentMessages: [],
    question: "Explain q_0",
  });
  assert.match(chatBuilt.systemPrompt, /NEVER wrap math in backticks/i);
  assert.match(chatBuilt.systemPrompt, /\$\.\.\.\$/);
}

async function testUiWiring() {
  const cwd = process.cwd();
  const reading = await fs.readFile(path.join(cwd, "src", "components", "panel", "ReadingPanel.tsx"), "utf8");
  assert.ok(reading.includes("renderInlineMathToHtml(sanitizeExplanationText(node.label))"));
  assert.ok(reading.includes("renderInlineMathToHtml(sanitizeExplanationText(prereq.label))"));
  assert.ok(reading.includes("renderInlineMathToHtml(sanitizeExplanationText(prereq.reason))"));
  assert.ok(reading.includes("renderInlineMathToHtml(sanitizeExplanationText(label))"));

  const chat = await fs.readFile(path.join(cwd, "src", "components", "panel", "ConceptChat.tsx"), "utf8");
  assert.ok(chat.includes("renderInlineMathToHtml(sanitizeExplanationText(conceptLabel))"));
  assert.ok(chat.includes("min-w-0 max-w-[92%]"));

  const listView = await fs.readFile(path.join(cwd, "src", "components", "atlas", "AtlasListView.tsx"), "utf8");
  assert.ok(listView.includes("renderInlineMathToHtml(sanitizeExplanationText(node.label))"));

  const staircase = await fs.readFile(path.join(cwd, "src", "components", "atlas", "StaircaseCanvas.tsx"), "utf8");
  assert.ok(staircase.includes("renderInlineMathToHtml(sanitizeExplanationText(node.label))"));

  const topBar = await fs.readFile(path.join(cwd, "src", "components", "panel", "TopBar.tsx"), "utf8");
  assert.ok(topBar.includes("renderInlineMathToHtml(sanitizeExplanationText(n.label))"));

  const css = await fs.readFile(path.join(cwd, "src", "app", "globals.css"), "utf8");
  assert.ok(css.includes("color: inherit;"), ".katex must inherit color for dark selected pills");
}

function testDoubleEscapedLatexAndBareEnvironments() {
  // 1. Direct command collapse preserving genuine row breaks
  assert.equal(collapseDoubleEscapedLatexCommands("\\\\infty"), "\\infty");
  assert.equal(collapseDoubleEscapedLatexCommands("\\\\sum_i m_i"), "\\sum_i m_i");
  assert.equal(collapseDoubleEscapedLatexCommands("11 \\\\ 15"), "11 \\\\ 15");
  assert.equal(collapseDoubleEscapedLatexCommands("2 \\\\ 3"), "2 \\\\ 3");
  assert.equal(collapseDoubleEscapedLatexCommands("11 \\\\\\infty"), "11 \\\\\\infty");
  assert.equal(
    collapseDoubleEscapedLatexCommands(
      "\\\\begin{bmatrix} \\\\infty & 20 & 30 & 10 & 11 \\\\ 15 & \\\\infty & 16 & 4 & 2 \\\\end{bmatrix}"
    ),
    "\\begin{bmatrix} \\infty & 20 & 30 & 10 & 11 \\\\ 15 & \\infty & 16 & 4 & 2 \\end{bmatrix}"
  );

  // 2. Inline double-escaped commands ($\\infty$, $\\sum_i m_i$) and bare prose
  const inftyHtml = renderMathTextToHtml(sanitizeExplanationText("Distance starts at $\\\\infty$ and total is $\\\\sum_i m_i$."));
  assertNoErrorMarkup(inftyHtml, "double-escaped inline math");
  assert.ok(inftyHtml.includes("katex"), "must render KaTeX for $\\\\infty$ and $\\\\sum_i m_i$");
  const inftyVisible = inftyHtml.replace(/<annotation[\s\S]*?<\/annotation>/g, "").replace(/<[^>]+>/g, "");
  assert.ok(inftyVisible.includes("∞"));
  assert.ok(inftyVisible.includes("∑"));
  assert.ok(!inftyVisible.includes("\\infty"));
  assert.ok(!inftyVisible.includes("\\sum"));
  assert.ok(inftyHtml.includes(">\\infty</annotation>"), "KaTeX annotation must receive single-escaped \\infty");
  assert.ok(inftyHtml.includes(">\\sum_i m_i</annotation>"), "KaTeX annotation must receive single-escaped \\sum_i m_i");
  assert.ok(!inftyHtml.includes("katex-display"), "inline math must stay inline");

  const bareInftyHtml = renderInlineMathToHtml("Unbounded value is \\\\infty and sum is \\\\sum_i m_i.");
  assertNoErrorMarkup(bareInftyHtml, "bare double-escaped commands");
  assert.ok(bareInftyHtml.includes("katex"));
  const bareInftyVisible = bareInftyHtml.replace(/<annotation[\s\S]*?<\/annotation>/g, "").replace(/<[^>]+>/g, "");
  assert.ok(bareInftyVisible.includes("∞"));
  assert.ok(!bareInftyVisible.includes("\\∞"));

  // 3. Double-escaped bare bmatrix environment renders as display KaTeX matrix
  const doubleMatrix =
    "Cost matrix:\n\n\\\\begin{bmatrix} \\\\infty & 20 & 30 & 10 & 11 \\\\ 15 & \\\\infty & 16 & 4 & 2 \\\\end{bmatrix}\n\nNext step.";
  const doubleMatrixHtml = renderMathTextToHtml(sanitizeExplanationText(doubleMatrix));
  assertNoErrorMarkup(doubleMatrixHtml, "double-escaped bare bmatrix");
  assert.ok(doubleMatrixHtml.includes("katex-display"), "bare matrix must render in display mode");
  assert.ok(doubleMatrixHtml.includes("mtable"), "KaTeX must render an actual matrix table");
  const doubleMatrixVisible = doubleMatrixHtml.replace(/<annotation[\s\S]*?<\/annotation>/g, "").replace(/<[^>]+>/g, "");
  assert.ok(doubleMatrixVisible.includes("∞"));
  assert.ok(!doubleMatrixVisible.includes("begin{bmatrix}"));
  assert.ok(!doubleMatrixVisible.includes("\\∞"));

  // 4. Bare single-escaped matrix & other environments, plus 11 \\\infty row break + command
  const singleMatrix =
    "\\begin{bmatrix} 1 & 2 \\\\ 3 & 4 \\end{bmatrix}";
  const singleMatrixHtml = renderMathTextToHtml(sanitizeExplanationText(singleMatrix));
  assertNoErrorMarkup(singleMatrixHtml, "bare single-escaped bmatrix");
  assert.ok(singleMatrixHtml.includes("katex-display") && singleMatrixHtml.includes("mtable"));

  const tightRowBreak =
    "\\begin{bmatrix} 10 & 11 \\\\\\infty & 16 \\end{bmatrix}";
  const tightRowHtml = renderMathTextToHtml(tightRowBreak);
  assertNoErrorMarkup(tightRowHtml, "11 \\\\\\infty row break inside bmatrix");
  assert.ok(tightRowHtml.includes("mtable"));
  assert.ok(visibleTextOfKatex(tightRowHtml).includes("∞"));

  const inlineMatrixHtml = renderInlineMathToHtml("Matrix: \\\\begin{bmatrix} \\\\infty & 1 \\\\ 2 & 3 \\\\end{bmatrix}");
  assertNoErrorMarkup(inlineMatrixHtml, "inline renderer bare matrix");
  assert.ok(inlineMatrixHtml.includes("katex-display") && inlineMatrixHtml.includes("mtable"));

  for (const envSample of [
    "\\begin{cases} 1 & x > 0 \\\\ 0 & x \\le 0 \\end{cases}",
    "\\\\begin{aligned} a &= b + c \\\\ d &= \\\\infty \\\\end{aligned}",
    "\\begin{pmatrix} 1 & 2 \\\\ 3 & 4 \\end{pmatrix}",
    "\\begin{align*} x &= 1 \\\\ y &= 2 \\end{align*}",
    "\\begin{array}{cc} a & b \\\\ c & d \\end{array}",
  ]) {
    const h = renderMathTextToHtml(envSample);
    assertNoErrorMarkup(h, `env ${envSample.slice(0, 20)}`);
    assert.ok(h.includes("katex-display"), `env must render display KaTeX: ${envSample.slice(0, 20)}`);
  }

  // 5. Real code spans, fenced code blocks, and Windows paths stay untouched
  const codeSample =
    "Escapes `\\\\theta` and `\\\\n` stay code, path C:\\Users\\ACER\\notes.pdf stays text.\n\n```latex\n\\begin{bmatrix} 1 & 2 \\\\ 3 & 4 \\end{bmatrix}\n```";
  const codeHtml = renderMathTextToHtml(sanitizeExplanationText(codeSample));
  assertNoErrorMarkup(codeHtml, "code stays code");
  assert.ok(codeHtml.includes(">\\\\theta</code>"));
  assert.ok(codeHtml.includes(">\\\\n</code>"));
  assert.ok(codeHtml.includes("C:\\Users\\ACER\\notes.pdf"));
  assert.ok(codeHtml.includes("<pre") && codeHtml.includes("\\begin{bmatrix} 1 &amp; 2 \\\\ 3 &amp; 4 \\end{bmatrix}"));

  // 6. Plain-text fallback never emits `\∞`
  assert.equal(formatMathFallbackPlainText("\\\\infty + \\\\sum_i"), "∞ + ∑_i");
  assert.ok(!formatMathFallbackPlainText("\\\\infty").includes("\\"));
}

async function testLandingSessionLoadingRemoved() {
  const cwd = process.cwd();
  const landing = await fs.readFile(path.join(cwd, "src", "app", "page.tsx"), "utf8");
  const dashboard = await fs.readFile(path.join(cwd, "src", "app", "dashboard", "page.tsx"), "utf8");
  const settings = await fs.readFile(path.join(cwd, "src", "app", "settings", "page.tsx"), "utf8");
  assert.ok(!landing.includes("Restoring session..."), "Landing page must not show 'Restoring session...'");
  assert.ok(dashboard.includes("Restoring session..."), "Dashboard must keep 'Restoring session...'");
  assert.ok(settings.includes("Restoring session..."), "Settings must keep 'Restoring session...'");
}

async function main() {
  testDfaBackticksAndBareMath();
  testUnfamiliarSymbolsAndSetBraces();
  testUnrenderableFallbackAndMaxEdge();
  testRealCodeStaysCode();
  testMarkdownTables();
  testInlineTargetsAndPrompts();
  testDoubleEscapedLatexAndBareEnvironments();
  await testLandingSessionLoadingRemoved();
  await testUiWiring();
  console.log("ALL MATH, BACKTICK, BARE LATEX, FALLBACK, TABLE & PROMPT TESTS PASSED");
}

void main();
