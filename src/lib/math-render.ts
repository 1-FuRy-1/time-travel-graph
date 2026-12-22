import katex from "katex";

/**
 * Defensively strips leaked internal node/chunk IDs (e.g. `(src_27e398b0_graph_theory)`,
 * `` `src_...` ``, or bare `src_27e398b0_foo_bar`) from explanation prose while preserving
 * normal spacing, punctuation, and math expressions.
 */
export function sanitizeExplanationText(input: string): string {
  if (!input) return "";
  return input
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

function renderLatex(expr: string, displayMode: boolean): string {
  try {
    return katex.renderToString(expr.trim(), {
      displayMode,
      throwOnError: false,
      strict: "ignore",
    });
  } catch {
    return escapeHtml(expr);
  }
}

function formatInlineMarkdown(raw: string): string {
  const escaped = escapeHtml(raw);
  return escaped
    .replace(
      /`([^`\n]+)`/g,
      '<code class="rounded bg-white/10 px-1 py-0.5 font-mono text-[0.9em]">$1</code>'
    )
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/(^|[^*])\*([^*\n]+)\*/g, "$1<em>$2</em>");
}

function renderInlineWithMath(segment: string): string {
  const out: string[] = [];
  const inlineRegex = /\$([^$\n]+?)\$/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = inlineRegex.exec(segment)) !== null) {
    if (match.index > lastIndex) {
      out.push(formatInlineMarkdown(segment.slice(lastIndex, match.index)));
    }
    out.push(renderLatex(match[1], false));
    lastIndex = inlineRegex.lastIndex;
  }

  if (lastIndex < segment.length) {
    out.push(formatInlineMarkdown(segment.slice(lastIndex)));
  }

  return out.join("");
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

  for (const rawLine of lines) {
    const line = rawLine.trim();

    if (!line) {
      flushParagraph();
      closeLists();
      continue;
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
 * Safely renders Markdown prose containing `$$...$$` display math, `$...$` inline math,
 * headings, bullet/numbered lists, `**bold**`, `*italic*`, and inline code into sanitized HTML.
 */
export function renderMathTextToHtml(input: string): string {
  if (!input) return "";

  const parts: string[] = [];
  const blockRegex = /\$\$([\s\S]+?)\$\$/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = blockRegex.exec(input)) !== null) {
    if (match.index > lastIndex) {
      parts.push(renderProseBlock(input.slice(lastIndex, match.index)));
    }
    parts.push(`<div class="my-3 overflow-x-auto">${renderLatex(match[1], true)}</div>`);
    lastIndex = blockRegex.lastIndex;
  }

  if (lastIndex < input.length) {
    parts.push(renderProseBlock(input.slice(lastIndex)));
  }

  return parts.join("");
}
