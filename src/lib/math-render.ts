import katex from "katex";

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function formatInlineText(raw: string): string {
  return escapeHtml(raw).replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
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

/**
 * Safely renders prose containing `$$...$$` display math, `$...$` inline math,
 * and `**bold**` markers into sanitized HTML strings suitable for KaTeX styling.
 */
export function renderMathTextToHtml(input: string): string {
  if (!input) return "";

  const parts: string[] = [];
  const blockRegex = /\$\$([\s\S]+?)\$\$/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = blockRegex.exec(input)) !== null) {
    if (match.index > lastIndex) {
      parts.push(renderInlineSegments(input.slice(lastIndex, match.index)));
    }
    parts.push(`<div class="my-3 overflow-x-auto">${renderLatex(match[1], true)}</div>`);
    lastIndex = blockRegex.lastIndex;
  }

  if (lastIndex < input.length) {
    parts.push(renderInlineSegments(input.slice(lastIndex)));
  }

  return parts.join("");
}

function renderInlineSegments(segment: string): string {
  const out: string[] = [];
  const inlineRegex = /\$([^$\n]+?)\$/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = inlineRegex.exec(segment)) !== null) {
    if (match.index > lastIndex) {
      const text = segment.slice(lastIndex, match.index);
      out.push(formatInlineText(text).replace(/\n/g, "<br />"));
    }
    out.push(renderLatex(match[1], false));
    lastIndex = inlineRegex.lastIndex;
  }

  if (lastIndex < segment.length) {
    out.push(formatInlineText(segment.slice(lastIndex)).replace(/\n/g, "<br />"));
  }

  return out.join("");
}
