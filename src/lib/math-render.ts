import katex from "katex";

const LATEX_ENV_NAMES =
  "bmatrix|pmatrix|vmatrix|Bmatrix|Vmatrix|matrix|smallmatrix|aligned|align\\*?|cases|array|gather|gathered|split";

const BARE_LATEX_ENV_SOURCE = `\\\\{1,2}begin\\{(?<env>${LATEX_ENV_NAMES})\\}[\\s\\S]*?\\\\{1,2}end\\{\\k<env>\\}`;

/**
 * Collapses double-escaped LaTeX commands (`\\infty` -> `\infty`, `\\begin` -> `\begin`,
 * `\\sum_i` -> `\sum_i`) while preserving genuine LaTeX row breaks (`11 \\ 15`, `2 \\ 3`,
 * and `11 \\\infty` -> row break `\\` + `\infty`).
 */
export function collapseDoubleEscapedLatexCommands(rawExpr: string): string {
  let out = "";
  let i = 0;

  while (i < rawExpr.length) {
    if (rawExpr[i] !== "\\") {
      out += rawExpr[i];
      i += 1;
      continue;
    }

    let j = i;
    while (j < rawExpr.length && rawExpr[j] === "\\") j += 1;
    const count = j - i;
    const followedByCommand = /^[A-Za-z]{2,}/.test(rawExpr.slice(j));

    if (followedByCommand) {
      if (count === 2) {
        // Double-escaped command: `\\infty` -> `\infty`, `\\begin` -> `\begin`
        out += "\\";
        i = j;
        continue;
      }
      if (count === 3) {
        // Genuine row break `\\` followed directly by a command `\infty`: keep `\\\infty`
        out += "\\\\\\";
        i = j;
        continue;
      }
      if (count === 4) {
        // Double-escaped row break + double-escaped command -> `\\` + `\cmd`
        out += "\\\\\\";
        i = j;
        continue;
      }
    }

    out += rawExpr.slice(i, j);
    i = j;
  }

  return out;
}

/**
 * Removes stray LLM backslash artifacts in plain prose (`\'` -> `'`, trailing `\` at line ends
 * or solo `\` on blank lines) while leaving fenced code blocks, inline code spans, bare LaTeX
 * environments, and all math delimiters (`$$...$$`, `\[...\]`, `$...$`, `\(...\)`) untouched so
 * real LaTeX (`\Theta`, `\frac`, `\\` in matrices) is preserved intact.
 */
function stripStrayProseBackslashes(input: string): string {
  const safe = input.replaceAll("\0", "");
  const stashed: string[] = [];
  const stash = (raw: string): string => {
    const id = stashed.length;
    stashed.push(raw);
    return `\0S${id}\0`;
  };

  // Single left-to-right pass so code blocks and inline code win over math delimiters and bare envs.
  const protectRe = new RegExp(
    `\`\`\`[\\s\\S]*?\`\`\`|\`[^\`\\n]+\`|\\$\\$[\\s\\S]+?\\$\\$|\\\\\\[[\\s\\S]+?\\\\\\]|\\$[^$\\n]+?\\$|\\\\\\([^\\n]+?\\\\\\)|${BARE_LATEX_ENV_SOURCE}`,
    "g"
  );
  const protectedText = safe.replace(protectRe, stash);

  const cleaned = protectedText
    .replace(/\\'/g, "'")
    .replace(/(^|[^\\])\\[ \t]*(?=\r?\n|$)/gm, "$1");

  return cleaned.replace(/\0S(\d+)\0/g, (_m, idxStr: string) => stashed[Number(idxStr)] ?? "");
}

/**
 * Defensively strips leaked internal node/chunk IDs (e.g. `(src_27e398b0_graph_theory)`,
 * `` `src_...` ``, or bare `src_27e398b0_foo_bar`) and stray prose backslashes (`\'`, trailing
 * `\` line-end breaks) from explanation prose while preserving normal spacing, punctuation,
 * code spans, tables, and math expressions.
 */
export function sanitizeExplanationText(input: string): string {
  if (!input) return "";
  return stripStrayProseBackslashes(input)
    .replace(/\s*\((?:src|ext|node)_[a-zA-Z0-9_-]+\)/gi, "")
    .replace(/`(?:src|ext|node)_[a-zA-Z0-9_-]+`/gi, "")
    .replace(/\b(?:src|ext|node)_[a-f0-9]{4,}[_-][a-zA-Z0-9_-]+\b/gi, "")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/[ \t]+([.,;:!?])/g, "$1")
    .trim();
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

// --- General LaTeX normalization & plain-text fallback ---

const TEXT_LIKE_COMMANDS = new Set([
  "text",
  "textrm",
  "textsf",
  "texttt",
  "textbf",
  "textit",
  "textup",
  "textsc",
  "textnormal",
  "mbox",
  "operatorname",
]);

const GROUPING_COMMANDS_1ARG = new Set([
  ...TEXT_LIKE_COMMANDS,
  "begin",
  "end",
  "sqrt",
  "hat",
  "widehat",
  "bar",
  "overline",
  "underline",
  "tilde",
  "widetilde",
  "vec",
  "dot",
  "ddot",
  "dddot",
  "check",
  "breve",
  "acute",
  "grave",
  "mathring",
  "mathcal",
  "mathbb",
  "mathbf",
  "mathit",
  "mathrm",
  "mathsf",
  "mathtt",
  "mathfrak",
  "mathscr",
  "boldsymbol",
  "bm",
  "overbrace",
  "underbrace",
  "overrightarrow",
  "overleftarrow",
  "overleftrightarrow",
  "underrightarrow",
  "underleftarrow",
  "boxed",
  "cancel",
  "bcancel",
  "xcancel",
  "pmod",
  "bmod",
  "pod",
  "operatorname",
  "phantom",
  "hphantom",
  "vphantom",
  "smash",
  "not",
  "left",
  "right",
  "big",
  "Big",
  "bigg",
  "Bigg",
  "bigl",
  "bigr",
  "Bigl",
  "Bigr",
]);

const GROUPING_COMMANDS_2ARG = new Set([
  "frac",
  "dfrac",
  "tfrac",
  "cfrac",
  "binom",
  "dbinom",
  "tbinom",
  "overset",
  "underset",
  "stackrel",
  "textcolor",
  "color",
  "colorbox",
  "fcolorbox",
  "xrightarrow",
  "xleftarrow",
]);

const GROUPING_COMMANDS_ALL = new Set([...GROUPING_COMMANDS_1ARG, ...GROUPING_COMMANDS_2ARG]);

// Relation/binary commands that commonly precede a literal set `{...}` rather than an argument
const RELATION_OR_BINARY_PREFIX_COMMANDS = new Set([
  "in",
  "notin",
  "ni",
  "subset",
  "subseteq",
  "subsetneq",
  "supset",
  "supseteq",
  "supsetneq",
  "cup",
  "cap",
  "setminus",
  "times",
  "oplus",
  "otimes",
  "to",
  "rightarrow",
  "leftarrow",
  "leftrightarrow",
  "Rightarrow",
  "Leftarrow",
  "Leftrightarrow",
  "mapsto",
  "longmapsto",
  "implies",
  "iff",
  "equiv",
  "neq",
  "ne",
  "approx",
  "sim",
  "simeq",
  "cong",
  "le",
  "leq",
  "ge",
  "geq",
  "lt",
  "gt",
  "cdot",
  "mid",
  "parallel",
  "perp",
  "colon",
  "models",
  "vdash",
  "forall",
  "exists",
  "land",
  "lor",
  "and",
]);

function findMatchingBrace(input: string, openIndex: number): number {
  let depth = 0;
  for (let i = openIndex; i < input.length; i++) {
    const ch = input[i];
    if (ch === "\\") {
      i += 1;
      continue;
    }
    if (ch === "{") depth += 1;
    else if (ch === "}") {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function escapeTextCommandBody(body: string): string {
  // Escape unescaped LaTeX special chars inside \text{...}, \operatorname{...}, etc.
  // so identifiers like \text{max_edge} render cleanly instead of throwing KaTeX errors.
  let out = "";
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (ch === "\\" && i + 1 < body.length) {
      out += ch + body[i + 1];
      i += 1;
      continue;
    }
    if (ch === "_" || ch === "%" || ch === "#" || ch === "&") {
      out += "\\" + ch;
    } else {
      out += ch;
    }
  }
  return out;
}

function getPreviousCommand(input: string, pos: number): { cmd: string; hadSpace: boolean } | null {
  let j = pos - 1;
  let hadSpace = false;
  while (j >= 0 && (input[j] === " " || input[j] === "\t")) {
    hadSpace = true;
    j -= 1;
  }
  if (j < 0) return null;

  // Check optional [...] bracket right before { (e.g. \sqrt[3]{x})
  if (input[j] === "]") {
    let b = j;
    let depth = 0;
    while (b >= 0) {
      if (input[b] === "]") depth += 1;
      else if (input[b] === "[") {
        depth -= 1;
        if (depth === 0) {
          j = b - 1;
          while (j >= 0 && (input[j] === " " || input[j] === "\t")) j -= 1;
          break;
        }
      }
      b -= 1;
    }
  }

  let end = j + 1;
  while (j >= 0 && /[A-Za-z]/.test(input[j])) j -= 1;
  if (j >= 0 && input[j] === "\\" && end > j + 1) {
    return { cmd: input.slice(j + 1, end), hadSpace };
  }
  return null;
}

function getPreviousNonSpaceChar(input: string, pos: number): string {
  for (let j = pos - 1; j >= 0; j--) {
    if (input[j] !== " " && input[j] !== "\t") return input[j];
  }
  return "";
}

/**
 * Prepares a LaTeX math expression for KaTeX:
 * 1. Collapses double-escaped LaTeX commands (`\\infty` -> `\infty`, `\\begin` -> `\begin`)
 *    while preserving genuine row breaks (`11 \\ 15`, `11 \\\infty`).
 * 2. Escapes unescaped `_`, `%`, `#`, `&` inside `\text{...}`-family commands (fixes `\text{max_edge}`).
 * 3. Turns bare set braces like `{0,1}` or `{q_0, q_1}` into visible `\{...\}` while preserving
 *    true LaTeX grouping braces (`\frac{a}{b}`, `x_{ij}`, `2^{n+1}`, `\text{...}`, etc.).
 */
export function normalizeLatexForKatex(rawExpr: string): string {
  const input = collapseDoubleEscapedLatexCommands(rawExpr.trim());
  const braceStack: Array<"group" | "set"> = [];
  // Track the most recent command that expects a second `{...}` argument (e.g. \frac{a}{b})
  let pendingSecondArgDepth = -1;
  let out = "";

  for (let i = 0; i < input.length; i++) {
    const ch = input[i];

    // Preserve escaped sequences like \{, \}, \\, \_ and handle text-family commands
    if (ch === "\\" && i + 1 < input.length) {
      if (/[A-Za-z]/.test(input[i + 1])) {
        let j = i + 1;
        while (j < input.length && /[A-Za-z]/.test(input[j])) j += 1;
        const cmd = input.slice(i + 1, j);

        if (TEXT_LIKE_COMMANDS.has(cmd)) {
          let wsEnd = j;
          while (wsEnd < input.length && (input[wsEnd] === " " || input[wsEnd] === "\t")) wsEnd += 1;
          if (wsEnd < input.length && input[wsEnd] === "{") {
            const closeIdx = findMatchingBrace(input, wsEnd);
            if (closeIdx !== -1) {
              const inner = input.slice(wsEnd + 1, closeIdx);
              out += `\\${cmd}{${escapeTextCommandBody(inner)}}`;
              i = closeIdx;
              continue;
            }
          }
        }

        out += input.slice(i, j);
        i = j - 1;
        continue;
      }

      // Non-alpha escape such as \{, \}, \_, \\, \|
      out += ch + input[i + 1];
      i += 1;
      continue;
    }

    if (ch === "{") {
      const prevChar = getPreviousNonSpaceChar(input, i);
      const prevCmd = getPreviousCommand(input, i);
      const closeIdx = findMatchingBrace(input, i);
      const innerPreview = closeIdx !== -1 ? input.slice(i + 1, closeIdx) : "";
      const hasSetInnerCue =
        innerPreview.includes(",") ||
        /\\mid\b|\\dots\b|\\ldots\b|\\cdots\b|\\vdots\b/.test(innerPreview);

      let isGrouping = false;
      if (prevChar === "_" || prevChar === "^") {
        isGrouping = true;
      } else if (/\\begin\{array\}(?:\[[^\]]*\])?[ \t]*$/.test(out)) {
        // Column specification braces in `\begin{array}{cc}` or `\begin{array}[t]{|c|c|}`
        isGrouping = true;
      } else if (pendingSecondArgDepth === braceStack.length && prevChar === "}") {
        isGrouping = true;
        pendingSecondArgDepth = -1;
      } else if (prevCmd) {
        if (GROUPING_COMMANDS_ALL.has(prevCmd.cmd)) {
          isGrouping = true;
          if (GROUPING_COMMANDS_2ARG.has(prevCmd.cmd)) {
            pendingSecondArgDepth = braceStack.length;
          }
        } else if (RELATION_OR_BINARY_PREFIX_COMMANDS.has(prevCmd.cmd)) {
          isGrouping = false;
        } else if (!prevCmd.hadSpace && !hasSetInnerCue) {
          // Unknown/unfamiliar LaTeX command directly touching `{arg}` -> treat as grouping
          isGrouping = true;
        }
      } else if (prevChar === "" || /[=<>+\-*/(,;:|&]/.test(prevChar)) {
        isGrouping = false;
      } else if (hasSetInnerCue) {
        isGrouping = false;
      }

      if (isGrouping) {
        braceStack.push("group");
        out += "{";
      } else {
        // Also handle nested bare `{` immediately closed by `}` as a visible set
        braceStack.push("set");
        out += "\\{";
      }
      continue;
    }

    if (ch === "}") {
      const kind = braceStack.pop();
      if (kind === "set") {
        out += "\\}";
      } else {
        out += "}";
      }
      continue;
    }

    out += ch;
  }

  return out;
}

const FALLBACK_SYMBOL_MAP: Record<string, string> = {
  cdot: "·",
  times: "×",
  div: "÷",
  pm: "±",
  mp: "∓",
  in: "∈",
  notin: "∉",
  ni: "∋",
  subset: "⊂",
  subseteq: "⊆",
  supset: "⊃",
  supseteq: "⊇",
  cup: "∪",
  cap: "∩",
  setminus: "∖",
  emptyset: "∅",
  varnothing: "∅",
  le: "≤",
  leq: "≤",
  ge: "≥",
  geq: "≥",
  ne: "≠",
  neq: "≠",
  approx: "≈",
  equiv: "≡",
  sim: "∼",
  to: "→",
  rightarrow: "→",
  leftarrow: "←",
  leftrightarrow: "↔",
  Rightarrow: "⇒",
  Leftarrow: "⇐",
  Leftrightarrow: "⇔",
  mapsto: "↦",
  forall: "∀",
  exists: "∃",
  neg: "¬",
  land: "∧",
  lor: "∨",
  infty: "∞",
  sum: "∑",
  prod: "∏",
  int: "∫",
  mid: "|",
  dots: "…",
  ldots: "…",
  cdots: "⋯",
  Sigma: "Σ",
  Delta: "Δ",
  Theta: "Θ",
  Omega: "Ω",
  Lambda: "Λ",
  Gamma: "Γ",
  Pi: "Π",
  Phi: "Φ",
  Psi: "Ψ",
  sigma: "σ",
  delta: "δ",
  theta: "θ",
  omega: "ω",
  lambda: "λ",
  gamma: "γ",
  alpha: "α",
  beta: "β",
  epsilon: "ε",
  varepsilon: "ε",
  mu: "μ",
  nu: "ν",
  pi: "π",
  phi: "φ",
  psi: "ψ",
  rho: "ρ",
  tau: "τ",
};

/**
 * Converts unrenderable LaTeX into clean, readable plain text so the UI never displays
 * KaTeX's red error markup. Preserves set braces `{0,1}` and unwraps `\text{...}` cleanly.
 */
export function formatMathFallbackPlainText(rawExpr: string): string {
  let s = collapseDoubleEscapedLatexCommands(rawExpr.trim());
  s = s.replace(/\\(?:text|textrm|textsf|texttt|textbf|textit|textup|operatorname|mathrm|mathbf|mathit|mathsf|mathtt|mathcal|mathbb|mathfrak)\{([^{}]*)\}/g, "$1");
  s = s.replace(/\\\{/g, "{").replace(/\\\}/g, "}");
  s = s.replace(/\\([A-Za-z]+)/g, (match, cmd: string) => FALLBACK_SYMBOL_MAP[cmd] ?? match);
  s = s.replace(/\\_/g, "_").replace(/\\%/g, "%").replace(/\\#/g, "#").replace(/\\&/g, "&");
  s = s.replace(/[ \t]{2,}/g, " ").trim();
  return s;
}

function renderLatex(expr: string, displayMode: boolean): string {
  const trimmed = expr.trim();
  if (!trimmed) return "";

  const normalized = normalizeLatexForKatex(trimmed);
  try {
    const html = katex.renderToString(normalized, {
      displayMode,
      throwOnError: true,
      strict: "ignore",
    });
    if (html.includes("katex-error")) {
      return `<span class="font-normal">${escapeHtml(formatMathFallbackPlainText(trimmed))}</span>`;
    }
    return html;
  } catch {
    const plain = escapeHtml(formatMathFallbackPlainText(trimmed));
    return displayMode
      ? `<span class="block font-normal">${plain}</span>`
      : `<span class="font-normal">${plain}</span>`;
  }
}

// --- General backtick math vs real code/pseudocode classifier ---

const CODE_KEYWORDS_RE =
  /(?:^|[^A-Za-z0-9_\\])(?:const|let|var|function|return|if|else|elif|while|for|foreach|switch|case|break|continue|class|struct|def|import|export|from|try|catch|finally|throw|async|await|new|typeof|void|null|undefined|true|false|print|println|printf|console|range|len|push|pop|append|SELECT|FROM|WHERE|INSERT|UPDATE|DELETE|procedure|algorithm|begin|end|then|do|repeat|until)(?=$|[^A-Za-z0-9_])/i;

const FILE_EXT_RE = /\.(?:ts|tsx|js|jsx|mjs|cjs|py|java|cpp|c|h|cs|go|rs|rb|php|json|pdf|md|txt|css|html|yml|yaml|toml|sql|sh|ps1|bat|env|log)\b/i;

function isRealCodeOrIdentifier(content: string): boolean {
  const s = content.trim();
  if (!s) return true;

  // Escape sequences (\n, \t, \r) or double-escaped JSON examples (\\theta)
  if (/^\\[ntr0bfv'"\\]$/.test(s) || /^\\\\/.test(s)) return true;

  // Quotes, comments, semicolons, strong code operators
  if (/["'`]/.test(s)) return true;
  if (/\/\/|\/\*|\*\/|===|!==|=>|&&|\|\||\+\+|--|\+=|-=|\*=|\/=|;|::|\?\?|\?\./.test(s)) return true;

  // Windows path (e.g. C:\Users\ACER\file.ts) or URL or CLI flag or HTML tag
  if (/^[A-Za-z]:\\/.test(s)) return true;
  if (/^https?:\/\//i.test(s)) return true;
  if (/^--?[A-Za-z]/.test(s) && !/^-\d/.test(s) && !/^-[A-Za-z]$/.test(s)) return true;
  if (/^<\/?[A-Za-z][^>]*>$/.test(s)) return true;

  // Unix/relative file path or API route (no LaTeX backslash command)
  const hasLatexCmd = /\\[A-Za-z]{2,}/.test(s);
  if (!hasLatexCmd) {
    if (/^(?:\.\.?\/|\/)[A-Za-z0-9._/-]+/.test(s)) return true;
    if (FILE_EXT_RE.test(s)) return true;
    // Member/method dot call like console.log(x) or obj.prop (digits like 0.5 stay allowed!)
    if (/[A-Za-z_][A-Za-z0-9_]*\.[A-Za-z_]/.test(s)) return true;
    // Array indexing like dp[i] or arr[i-1] without LaTeX commands
    if (/[A-Za-z_][A-Za-z0-9_]*\[[^\]]+\]/.test(s)) return true;
    // Colon assignment / Python block / JSON-like key: value
    if (/:\s*$/.test(s)) return true;
    // Environment / config assignments like NODE_ENV=production or PORT=3001
    if (/^[A-Z][A-Z0-9_]{2,}=/.test(s)) return true;
    // Code/pseudocode control keywords
    if (CODE_KEYWORDS_RE.test(s)) return true;
    // Multi-word snake_case identifier (e.g. max_edge, source_id, foo_bar) without math operators
    if (/\b[A-Za-z]{2,}_[A-Za-z0-9_]{2,}\b/.test(s)) return true;
    // Two or more lowercase English words with no math punctuation
    if (/\b[a-z]{2,}\s+[a-z]{2,}\b/.test(s) && !/[=<>^_{}]/.test(s)) return true;
  }

  return false;
}

const MATH_SUBSCRIPT_RE = /(?:^|[^A-Za-z0-9_])[A-Za-z](?:_[0-9]+|_[A-Za-z](?![A-Za-z0-9_])|_\{[^{}]+\})(?![A-Za-z0-9_])/;
const MATH_SUPERSCRIPT_RE = /[A-Za-z0-9)\]}]\^(?:[0-9A-Za-z*+\-']+|\{[^{}]+\})/;
const SET_BRACES_RE = /\{\s*[^{}":;\n]+\s*\}/;
const MATH_COMMAND_RE = /\\[A-Za-z]{2,}/;
const SHORT_ALGEBRA_RE =
  /^[A-Za-z0-9()[\]{}.,+\-*/^_=<>!| \t]+$/;

export function isLikelyMathInBackticks(raw: string): boolean {
  const s = raw.trim();
  if (!s) return false;
  if (isRealCodeOrIdentifier(s)) return false;

  // Strong signal 1: any LaTeX command (general — covers unfamiliar symbols too)
  if (MATH_COMMAND_RE.test(s)) {
    // Guard against backslash Windows-like paths such as \Users\ACER\doc
    if (/\\[A-Za-z0-9_.-]+\\[A-Za-z0-9_.-]+/.test(s)) return false;
    return true;
  }

  // Strong signal 2: short-base math subscript (q_0, s_1, x_i, a_{ij})
  if (MATH_SUBSCRIPT_RE.test(s)) return true;

  // Strong signal 3: math superscript (n^2, 2^n, x^{k+1}, q^*)
  if (MATH_SUPERSCRIPT_RE.test(s)) return true;

  // Strong signal 4: set literal ({0,1}, {a, b}, {q_0, q_1}) with no quotes/colons
  if (SET_BRACES_RE.test(s) && !/["']/.test(s)) return true;

  // Strong signal 5: pure short algebraic/comparison formula with math operator (e.g. f(n) = n + 1, M > n, O(n log n))
  if (
    /[=<>]/.test(s) &&
    SHORT_ALGEBRA_RE.test(s) &&
    !/\b[a-zA-Z]{4,}\b/.test(s) &&
    /[A-Za-z0-9]\s*[=<>]\s*[A-Za-z0-9({]/.test(s)
  ) {
    return true;
  }

  return false;
}

// --- Bare LaTeX command & short-base subscript extraction in plain prose ---

function isWordChar(ch: string): boolean {
  return /[A-Za-z0-9_]/.test(ch);
}

function isShortMathAtom(token: string): boolean {
  if (!token) return false;
  // Numbers
  if (/^\d+(?:\.\d+)?$/.test(token)) return true;
  // Single-letter variable (M, n, F, a, q, s, x)
  if (/^[A-Za-z]$/.test(token)) return true;
  // Short-base math subscript/superscript (q_0, s_1, x_i, x^2, q^*, s_1^2)
  if (/^[A-Za-z](?:_[0-9A-Za-z]|\^[0-9A-Za-z*+\-'])+$/.test(token)) return true;
  return false;
}

function balanceTrailingDelimiters(raw: string): { expr: string; leadTrim: string; trailTrim: string } {
  let start = 0;
  let end = raw.length;

  // Trim outer trailing prose punctuation (e.g. `.`, `,`, `;`, `:`, `!`, `?`)
  while (end > start && /[.,;:!?]/.test(raw[end - 1])) {
    end -= 1;
  }

  // Trim whitespace around
  while (start < end && (raw[start] === " " || raw[start] === "\t")) start += 1;
  while (end > start && (raw[end - 1] === " " || raw[end - 1] === "\t")) end -= 1;

  // Trim unmatched outer `)` or `(`
  const slice = () => raw.slice(start, end);
  while (end > start && raw[end - 1] === ")") {
    const s = slice();
    let depth = 0;
    for (const c of s) {
      if (c === "(") depth += 1;
      else if (c === ")") depth -= 1;
    }
    if (depth < 0) end -= 1;
    else break;
  }
  while (start < end && raw[start] === "(") {
    const s = slice();
    let depth = 0;
    for (const c of s) {
      if (c === "(") depth += 1;
      else if (c === ")") depth -= 1;
    }
    if (depth > 0) start += 1;
    else break;
  }

  // Trim trailing punctuation again in case unbalanced paren exposed one
  while (end > start && /[.,;:!?]/.test(raw[end - 1])) {
    end -= 1;
  }
  while (end > start && (raw[end - 1] === " " || raw[end - 1] === "\t")) end -= 1;

  return {
    expr: raw.slice(start, end),
    leadTrim: raw.slice(0, start),
    trailTrim: raw.slice(end),
  };
}

function consumeBalancedGroup(input: string, pos: number, openCh: string, closeCh: string): number {
  let depth = 0;
  for (let i = pos; i < input.length; i++) {
    const ch = input[i];
    if (ch === "\\") {
      i += 1;
      continue;
    }
    if (ch === openCh) depth += 1;
    else if (ch === closeCh) {
      depth -= 1;
      if (depth === 0) return i + 1;
    }
  }
  return -1;
}

/**
 * Finds bare math expressions inside a plain-prose segment (NO `$`, NO `\(...\)`, NO backticks)
 * containing any LaTeX command (`\Sigma = {0,1}`, `q_2 \in F`, `\delta(s_0,a)=s_1`,
 * `M > n \cdot \text{max_edge}`, or unfamiliar `\aleph_0 \vdash \mathcal{G}`) or standalone
 * short-base math subscripts (`q_0`, `s_1`). Leaves ordinary prose, URLs, emails, Windows paths,
 * and snake_case identifiers untouched.
 */
function tokenizeBareMath(prose: string, stash: (html: string) => string): string {
  let out = "";
  let i = 0;

  while (i < prose.length) {
    // 1. Skip placeholder sentinels already stashed (`\0T0\0`)
    if (prose[i] === "\0") {
      const endSentinel = prose.indexOf("\0", i + 1);
      if (endSentinel !== -1) {
        out += prose.slice(i, endSentinel + 1);
        i = endSentinel + 1;
        continue;
      }
    }

    // 2. Skip URLs, Windows drive/UNC paths, and email addresses so paths/domains never trigger bare-math detection
    if (prose[i] === "h" && /^https?:\/\/\S+/i.test(prose.slice(i))) {
      const m = prose.slice(i).match(/^https?:\/\/\S+/i)!;
      out += m[0];
      i += m[0].length;
      continue;
    }
    if (/[A-Za-z]/.test(prose[i]) && prose[i + 1] === ":" && prose[i + 2] === "\\") {
      const winMatch = prose.slice(i).match(/^[A-Za-z]:\\[^\s`"'()<>]*[^\s`"'()<>.,;:!?]/);
      if (winMatch) {
        out += winMatch[0];
        i += winMatch[0].length;
        continue;
      }
    }
    if (prose[i] === "\\" && prose[i + 1] === "\\" && /^\\\\[A-Za-z0-9_.-]+\\[A-Za-z0-9_.-]+/.test(prose.slice(i))) {
      const uncMatch = prose.slice(i).match(/^\\\\[^\s`"'()<>]*[^\s`"'()<>.,;:!?]/);
      if (uncMatch) {
        out += uncMatch[0];
        i += uncMatch[0].length;
        continue;
      }
    }
    if (isWordChar(prose[i]) && (i === 0 || !isWordChar(prose[i - 1]))) {
      const emailMatch = prose.slice(i).match(/^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/);
      if (emailMatch) {
        out += emailMatch[0];
        i += emailMatch[0].length;
        continue;
      }
    }

    // 3. Bare LaTeX command (`\cmd` or double-escaped `\\cmd`)
    const isDoubleEscapedCmd =
      prose[i] === "\\" &&
      prose[i + 1] === "\\" &&
      (i === 0 || prose[i - 1] !== "\\") &&
      /[A-Za-z]{2}/.test(prose.slice(i + 2, i + 4)) &&
      !/^\\\\[A-Za-z0-9_.-]+\\[A-Za-z0-9_.-]+/.test(prose.slice(i));
    const isSingleEscapedCmd =
      prose[i] === "\\" &&
      i + 1 < prose.length &&
      /[A-Za-z]{2}/.test(prose.slice(i + 1, i + 3));

    if (isDoubleEscapedCmd || isSingleEscapedCmd) {
      // Skip Windows drive paths like C:\Users\ACER\...
      const isWinPath =
        (i >= 2 && /[A-Za-z]:/.test(prose.slice(i - 2, i))) ||
        (!isDoubleEscapedCmd && /^\\[A-Za-z0-9_.-]+\\[A-Za-z0-9_.-]+/.test(prose.slice(i)));
      if (isWinPath) {
        out += prose[i];
        i += 1;
        continue;
      }

      // Expand left over immediately attached math prefix (`M > n \cdot`, `q_2 \in`)
      let start = i;
      let cursor = out.length;
      while (cursor > 0) {
        let ws = cursor;
        while (ws > 0 && (out[ws - 1] === " " || out[ws - 1] === "\t")) ws -= 1;
        if (ws === 0) break;

        const prevCh = out[ws - 1];
        if (/[=<>+\-*/^_,]/.test(prevCh)) {
          // Only attach `,` when directly inside an expression like `x, y \in S`
          if (prevCh === "," && ws === cursor) {
            cursor = ws - 1;
            continue;
          }
          if (prevCh === ",") break;
          cursor = ws - 1;
          continue;
        }
        if (prevCh === ")" || prevCh === "}") {
          const openCh = prevCh === ")" ? "(" : "{";
          let depth = 0;
          let b = ws - 1;
          while (b >= 0) {
            if (out[b] === prevCh) depth += 1;
            else if (out[b] === openCh) {
              depth -= 1;
              if (depth === 0) break;
            }
            b -= 1;
          }
          if (b >= 0) {
            // Check only math-like contents
            cursor = b;
            continue;
          }
          break;
        }

        // Read preceding word/atom token
        let wStart = ws;
        while (wStart > 0 && /[A-Za-z0-9_^']/.test(out[wStart - 1])) wStart -= 1;
        if (wStart < ws) {
          const atom = out.slice(wStart, ws);
          if (isShortMathAtom(atom)) {
            // Stop if this atom is stuck inside a sentinel `\0T0\0`
            if (wStart > 0 && out[wStart - 1] === "\0") break;
            cursor = wStart;
            continue;
          }
        }
        break;
      }

      // Do not consume standalone trailing math atoms that belong to prose unless an operator links them
      let prefix = out.slice(cursor);
      // Trim any leading operators/whitespace if nothing precedes them in prefix
      const trimmedPrefixLead = prefix.match(/^[ \t]+/);
      if (trimmedPrefixLead) {
        cursor += trimmedPrefixLead[0].length;
        prefix = out.slice(cursor);
      }
      // Guard: if prefix only had whitespace, leave `out` intact
      if (prefix.length > 0 && !/[\0]/.test(prefix)) {
        out = out.slice(0, cursor);
      } else {
        prefix = "";
      }

      // Expand right from `i` over LaTeX commands, balanced groups, operators, and short math atoms
      let end = i;
      while (end < prose.length) {
        const ch = prose[end];
        if (ch === "\0") break;

        if (ch === " " || ch === "\t") {
          // Look ahead after space: keep consuming ONLY if next token continues the math expression
          let la = end;
          while (la < prose.length && (prose[la] === " " || prose[la] === "\t")) la += 1;
          if (la >= prose.length) break;
          const nextCh = prose[la];
          if (nextCh === "\\" && /[A-Za-z]{2}/.test(prose.slice(la + 1, la + 3))) {
            end = la;
            continue;
          }
          if (/[=<>+\-*/^_({[]/.test(nextCh)) {
            end = la;
            continue;
          }
          // Single-letter/number/subscript atom right after an operator, comma, or command
          const prevNonWs = prose.slice(start, end).trimEnd().slice(-1);
          const prevWasMathLink =
            /[=<>+\-*/^_({,}]/.test(prevNonWs) ||
            /\\[A-Za-z]{2,}$/.test(prose.slice(start, end).trimEnd());
          if (prevWasMathLink) {
            const atomMatch = prose.slice(la).match(/^(?:[A-Za-z](?:_[0-9A-Za-z]|\^[0-9A-Za-z*+\-']+)*|\d+(?:\.\d+)?)(?=$|[^A-Za-z0-9_])/);
            if (atomMatch) {
              end = la + atomMatch[0].length;
              continue;
            }
          }
          break;
        }

        if (ch === "\\") {
          // Handle double-escaped commands (`\\infty`) and row-break + command (`\\\infty`)
          let bsEnd = end;
          while (bsEnd < prose.length && prose[bsEnd] === "\\") bsEnd += 1;
          const bsCount = bsEnd - end;
          if (bsEnd < prose.length && /[A-Za-z]+/.test(prose[bsEnd])) {
            let j = bsEnd;
            while (j < prose.length && /[A-Za-z]/.test(prose[j])) j += 1;
            end = j;
            continue;
          }
          if (bsCount === 1 && bsEnd < prose.length && /[{}|_\\,;:! ]/.test(prose[bsEnd])) {
            end += 2;
            continue;
          }
          break;
        }

        if (ch === "{") {
          const closeEnd = consumeBalancedGroup(prose, end, "{", "}");
          if (closeEnd !== -1) {
            end = closeEnd;
            continue;
          }
          break;
        }

        if (ch === "(") {
          const closeEnd = consumeBalancedGroup(prose, end, "(", ")");
          if (closeEnd !== -1) {
            end = closeEnd;
            continue;
          }
          break;
        }

        if (ch === "[") {
          const closeEnd = consumeBalancedGroup(prose, end, "[", "]");
          if (closeEnd !== -1) {
            end = closeEnd;
            continue;
          }
          break;
        }

        if (/[=<>+\-*/^_,'|]/.test(ch)) {
          // Stop before a sentence comma followed by space + English word
          if (ch === ",") {
            const afterComma = prose.slice(end + 1);
            if (/^[ \t]+[A-Za-z]{2,}/.test(afterComma)) break;
            if (/^[ \t]*$/.test(afterComma)) break;
          }
          end += 1;
          continue;
        }

        if (/[A-Za-z0-9]/.test(ch)) {
          let wEnd = end;
          while (wEnd < prose.length && /[A-Za-z0-9]/.test(prose[wEnd])) wEnd += 1;
          const word = prose.slice(end, wEnd);
          const nextCh = prose[wEnd] ?? "";
          if (isShortMathAtom(word) || nextCh === "_" || nextCh === "^" || nextCh === "(") {
            end = wEnd;
            continue;
          }
          break;
        }

        break;
      }

      const rawCombined = prefix + prose.slice(start, end);
      const { expr, leadTrim, trailTrim } = balanceTrailingDelimiters(rawCombined);
      if (expr && /\\[A-Za-z]{2,}/.test(expr)) {
        out += leadTrim + stash(renderLatex(expr, false)) + trailTrim;
        i = end;
        continue;
      }

      // Restore if trimming left no valid command
      out += prefix + prose[i];
      i += 1;
      continue;
    }

    // 4. Standalone short-base math subscript in prose (e.g. `q_0`, `s_1`, `a_{ij}`)
    if (
      /[A-Za-z]/.test(prose[i]) &&
      (i === 0 || !isWordChar(prose[i - 1])) &&
      prose[i + 1] === "_"
    ) {
      const subMatch = prose
        .slice(i)
        .match(/^[A-Za-z](?:_[0-9]+|_[A-Za-z](?![A-Za-z0-9_])|_\{[^{}]+\})(?:\^(?:[0-9A-Za-z*+\-']+|\{[^{}]+\}))?(?![A-Za-z0-9_])/);
      if (subMatch) {
        const afterSub = prose.slice(i + subMatch[0].length);
        // If immediately followed by a bare LaTeX command (e.g. `q_2 \in F`), let step 3 merge them
        if (/^[ \t]*\\[A-Za-z]{2,}/.test(afterSub)) {
          out += subMatch[0];
          i += subMatch[0].length;
          continue;
        }
        out += stash(renderLatex(subMatch[0], false));
        i += subMatch[0].length;
        continue;
      }
    }

    out += prose[i];
    i += 1;
  }

  return out;
}

function renderInlineWithMath(segment: string): string {
  // Strip NUL bytes so user text can never collide with internal placeholder sentinels.
  const safe = segment.replaceAll("\0", "");
  const tokens: string[] = [];
  const stash = (html: string): string => {
    const id = tokens.length;
    tokens.push(html);
    return `\0T${id}\0`;
  };

  // Pass 1: Extract explicit delimiters, bare/double-escaped LaTeX environments, and backtick spans left-to-right.
  // - Explicit math (`$...$`, `\(...\)`, inline `\[...\]`) always renders with KaTeX.
  // - Bare `\begin{env}...\end{env}` and `\\begin{env}...\end{env}` render as display KaTeX blocks.
  // - Backtick spans render with KaTeX when they look like math (`\Sigma = {0,1}`, `q_0`,
  //   `q_2 \in F`, `\delta(s_0,a)=s_1`), and stay `<code>` for real code/pseudocode/identifiers.
  const inlineExplicitRe = new RegExp(
    `\`([^\`\\n]+)\`|\\$([^$\\n]+?)\\$|\\\\\\(([^\\n]+?)\\\\\\)|\\\\\\[([^\\n]+?)\\\\\\]|(?<envBlock>${BARE_LATEX_ENV_SOURCE})`,
    "g"
  );
  const explicitTokenized = safe.replace(
    inlineExplicitRe,
    (
      _m,
      code: string | undefined,
      dollarExpr: string | undefined,
      parenExpr: string | undefined,
      bracketExpr: string | undefined,
      ...rest: unknown[]
    ) => {
      if (code !== undefined) {
        if (isLikelyMathInBackticks(code)) {
          return stash(renderLatex(code, false));
        }
        return stash(
          `<code class="rounded bg-black/[0.06] px-1 py-0.5 font-mono text-[0.9em] text-current">${escapeHtml(code)}</code>`
        );
      }
      const groups = rest[rest.length - 1] as { envBlock?: string } | undefined;
      if (groups && typeof groups === "object" && groups.envBlock) {
        return stash(renderLatex(groups.envBlock, true));
      }
      const expr = dollarExpr ?? parenExpr ?? bracketExpr ?? "";
      return stash(renderLatex(expr, false));
    }
  );

  // Pass 2: Detect bare LaTeX commands & standalone short-base math subscripts in plain prose.
  const withBareMath = tokenizeBareMath(explicitTokenized, stash);

  // Pass 3: Bold/italic formatting after all math & code are safely stashed.
  const formatted = escapeHtml(withBareMath)
    .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
    .replace(/(^|[^*])\*([^*\n]+)\*/g, "$1<em>$2</em>");

  return formatted.replace(/\0T(\d+)\0/g, (_m, idxStr: string) => tokens[Number(idxStr)] ?? "");
}

// --- Markdown table parsing (GFM, safe with `|` inside math & code, horizontal scroll) ---

function splitTableRow(rawLine: string): string[] {
  const line = rawLine.trim();
  const cells: string[] = [];
  let current = "";
  let inBacktick = false;
  let inDollar = false;
  let inParenMath = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];

    // Escaped pipe `\|`: keep verbatim inside math (LaTeX norm), unescape to `|` outside math
    if (ch === "\\" && line[i + 1] === "|") {
      current += inDollar || inParenMath ? "\\|" : "|";
      i += 1;
      continue;
    }

    if (ch === "\\" && line[i + 1] === "(" && !inBacktick && !inDollar) {
      inParenMath = true;
      current += "\\(";
      i += 1;
      continue;
    }
    if (ch === "\\" && line[i + 1] === ")" && inParenMath) {
      inParenMath = false;
      current += "\\)";
      i += 1;
      continue;
    }
    if (ch === "`" && !inDollar && !inParenMath) {
      inBacktick = !inBacktick;
      current += ch;
      continue;
    }
    if (ch === "$" && !inBacktick && !inParenMath) {
      inDollar = !inDollar;
      current += ch;
      continue;
    }

    if (ch === "|" && !inBacktick && !inDollar && !inParenMath) {
      cells.push(current.trim());
      current = "";
      continue;
    }

    current += ch;
  }
  cells.push(current.trim());

  // Strip optional single outer leading/trailing empty cells produced by outer `|`
  if (line.startsWith("|") && cells.length > 0 && cells[0] === "") {
    cells.shift();
  }
  if (line.endsWith("|") && !line.endsWith("\\|") && cells.length > 0 && cells[cells.length - 1] === "") {
    cells.pop();
  }

  return cells;
}

function parseTableSeparator(line: string): Array<"left" | "center" | "right"> | null {
  if (!line.includes("|")) return null;
  const cells = splitTableRow(line);
  if (cells.length === 0) return null;
  const alignments: Array<"left" | "center" | "right"> = [];

  for (const cell of cells) {
    if (!/^:?-{1,}:?$/.test(cell)) return null;
    if (cell.startsWith(":") && cell.endsWith(":")) alignments.push("center");
    else if (cell.endsWith(":")) alignments.push("right");
    else alignments.push("left");
  }
  return alignments;
}

function renderMarkdownTable(
  headerCells: string[],
  alignments: Array<"left" | "center" | "right">,
  bodyRows: string[][]
): string {
  const alignClass = (idx: number) => {
    const a = alignments[idx] ?? "left";
    if (a === "center") return "text-center";
    if (a === "right") return "text-right";
    return "text-left";
  };

  const thead = headerCells
    .map(
      (cell, idx) =>
        `<th class="border-b border-[#141812]/15 px-3 py-2 font-semibold whitespace-nowrap ${alignClass(idx)}">${renderInlineWithMath(cell)}</th>`
    )
    .join("");

  const tbody = bodyRows
    .map((row) => {
      const tds = headerCells
        .map(
          (_h, idx) =>
            `<td class="border-b border-[#141812]/10 px-3 py-2 align-top ${alignClass(idx)}">${renderInlineWithMath(row[idx] ?? "")}</td>`
        )
        .join("");
      return `<tr class="last:[&>td]:border-b-0">${tds}</tr>`;
    })
    .join("");

  return `<div class="my-3 w-full max-w-full overflow-x-auto rounded-lg border border-[#141812]/15 bg-white/60"><table class="min-w-full border-collapse text-[0.92em]"><thead class="bg-[#EDF3E8]"><tr>${thead}</tr></thead><tbody>${tbody}</tbody></table></div>`;
}

function renderProseBlock(block: string): string {
  const lines = block.split(/\r?\n/);
  const html: string[] = [];
  let inUl = false;
  let inOl = false;

  const closeLists = () => {
    if (inUl) {
      html.push("</ul>");
      inUl = false;
    }
    if (inOl) {
      html.push("</ol>");
      inOl = false;
    }
  };

  let paragraphLines: string[] = [];
  const flushParagraph = () => {
    if (paragraphLines.length === 0) return;
    html.push(`<p class="my-2">${paragraphLines.map(renderInlineWithMath).join("<br />")}</p>`);
    paragraphLines = [];
  };

  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i];
    const line = rawLine.trim();

    if (!line) {
      flushParagraph();
      closeLists();
      continue;
    }

    // GFM Markdown table detection
    if (line.includes("|") && i + 1 < lines.length) {
      const alignments = parseTableSeparator(lines[i + 1]);
      if (alignments) {
        const headerCells = splitTableRow(rawLine);
        if (headerCells.length === alignments.length && headerCells.length >= 2) {
          flushParagraph();
          closeLists();
          const bodyRows: string[][] = [];
          let r = i + 2;
          while (r < lines.length) {
            const rowTrimmed = lines[r].trim();
            if (!rowTrimmed || !rowTrimmed.includes("|")) break;
            bodyRows.push(splitTableRow(lines[r]));
            r += 1;
          }
          html.push(renderMarkdownTable(headerCells, alignments, bodyRows));
          i = r - 1;
          continue;
        }
      }
    }

    const headingMatch = line.match(/^(#{1,4})\s+(.+)$/);
    if (headingMatch) {
      flushParagraph();
      closeLists();
      const level = headingMatch[1].length;
      const cls =
        level <= 2
          ? "font-atlas-sans mt-4 mb-1.5 text-sm font-bold tracking-wide text-[#E8C574]"
          : "font-atlas-sans mt-4 mb-1.5 text-xs font-bold uppercase tracking-wider text-[#E8C574]";
      html.push(`<h3 class="${cls}">${renderInlineWithMath(headingMatch[2])}</h3>`);
      continue;
    }

    const bulletMatch = line.match(/^[-*•]\s+(.+)$/);
    if (bulletMatch) {
      flushParagraph();
      if (inOl) {
        html.push("</ol>");
        inOl = false;
      }
      if (!inUl) {
        html.push('<ul class="my-2 list-disc space-y-1 pl-5">');
        inUl = true;
      }
      html.push(`<li>${renderInlineWithMath(bulletMatch[1])}</li>`);
      continue;
    }

    const orderedMatch = line.match(/^\d+\.\s+(.+)$/);
    if (orderedMatch) {
      flushParagraph();
      if (inUl) {
        html.push("</ul>");
        inUl = false;
      }
      if (!inOl) {
        html.push('<ol class="my-2 list-decimal space-y-1 pl-5">');
        inOl = true;
      }
      html.push(`<li>${renderInlineWithMath(orderedMatch[1])}</li>`);
      continue;
    }

    if (inUl || inOl) {
      closeLists();
    }
    paragraphLines.push(rawLine);
  }

  flushParagraph();
  closeLists();

  return html.join("");
}

/**
 * Safely renders inline Markdown (`$...$`, `\(...\)`, inline `\[...\]`, backticked math,
 * bare LaTeX commands, `**bold**`, `*italic*`, and real inline code) without block `<p>`
 * wrappers, suitable for compact UI elements such as concept names, prerequisite cards,
 * search results, and star labels.
 */
export function renderInlineMathToHtml(input: string): string {
  if (!input) return "";
  return renderInlineWithMath(input);
}

/**
 * Safely renders Markdown prose containing fenced code blocks, inline code,
 * display math (`$$...$$` and `\[...\]`), inline math (`$...$`, `\(...\)`, backticked math,
 * and bare LaTeX commands), horizontally scrollable Markdown tables, headings, bullet/numbered
 * lists, `**bold**`, and `*italic*` into sanitized HTML.
 */
export function renderMathTextToHtml(input: string): string {
  if (!input) return "";

  const parts: string[] = [];
  // Single left-to-right pass so fenced code blocks, inline code spans, and inline math
  // are never split or interpreted as display environments.
  const blockRegex = new RegExp(
    `\`\`\`(?:[^\\n\`]*)\\r?\\n([\\s\\S]*?)\`\`\`|\`\`\`([\\s\\S]*?)\`\`\`|\`[^\`\\n]+\`|\\$\\$([\\s\\S]+?)\\$\\$|\\\\\\[([\\s\\S]+?)\\\\\\]|\\$[^$\\n]+?\\$|\\\\\\([^\\n]+?\\\\\\)|(?<envBlock>${BARE_LATEX_ENV_SOURCE})`,
    "g"
  );
  let proseStart = 0;
  let match: RegExpExecArray | null;

  while ((match = blockRegex.exec(input)) !== null) {
    const fencedWithNewline = match[1];
    const fencedInline = match[2];
    const dollarBlock = match[3];
    const bracketBlock = match[4];
    const envBlock = match.groups?.envBlock;

    // Leave inline code and inline math inside the current prose buffer for renderInlineWithMath.
    if (
      fencedWithNewline === undefined &&
      fencedInline === undefined &&
      dollarBlock === undefined &&
      bracketBlock === undefined &&
      envBlock === undefined
    ) {
      continue;
    }

    if (match.index > proseStart) {
      parts.push(renderProseBlock(input.slice(proseStart, match.index)));
    }

    if (fencedWithNewline !== undefined || fencedInline !== undefined) {
      const code = fencedWithNewline ?? fencedInline ?? "";
      parts.push(
        `<pre class="my-2 overflow-x-auto rounded-lg bg-black/5 px-3 py-2 font-mono text-[0.88em]"><code>${escapeHtml(code)}</code></pre>`
      );
    } else {
      const expr = dollarBlock ?? bracketBlock ?? envBlock ?? "";
      parts.push(`<div class="my-3 overflow-x-auto">${renderLatex(expr, true)}</div>`);
    }

    proseStart = blockRegex.lastIndex;
  }

  if (proseStart < input.length) {
    parts.push(renderProseBlock(input.slice(proseStart)));
  }

  return parts.join("");
}
