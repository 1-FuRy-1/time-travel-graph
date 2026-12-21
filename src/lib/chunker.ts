import type { DocumentChunk } from "@/types/graph";

interface Section {
  sectionTitle: string;
  body: string;
}

function splitIntoSections(text: string, defaultTitle: string): Section[] {
  const lines = text.split(/\r?\n/);
  const sections: Section[] = [];
  let currentTitle = defaultTitle;
  let currentLines: string[] = [];

  for (const line of lines) {
    const headingMatch = line.match(/^#{1,3}\s+(.+)$/);
    if (headingMatch) {
      const body = currentLines.join("\n").trim();
      if (body.length > 0) {
        sections.push({ sectionTitle: currentTitle, body });
      }
      currentTitle = headingMatch[1].trim();
      currentLines = [];
    } else {
      currentLines.push(line);
    }
  }

  const remainingBody = currentLines.join("\n").trim();
  if (remainingBody.length > 0) {
    sections.push({ sectionTitle: currentTitle, body: remainingBody });
  }

  return sections;
}

function splitOversizedBody(body: string, maxChunkChars: number): string[] {
  if (body.length <= maxChunkChars) {
    return [body];
  }

  const paragraphs = body.split(/\n\n+/);
  const parts: string[] = [];
  let buffer = "";

  for (const paragraph of paragraphs) {
    const trimmed = paragraph.trim();
    if (!trimmed) continue;

    if (!buffer) {
      buffer = trimmed;
    } else if (buffer.length + 2 + trimmed.length <= maxChunkChars) {
      buffer += `\n\n${trimmed}`;
    } else {
      parts.push(buffer);
      buffer = trimmed;
    }
  }

  if (buffer) {
    parts.push(buffer);
  }

  return parts;
}

export function chunkDocument(
  rawText: string,
  maxChunkChars = 1500,
  startPage?: number
): DocumentChunk[] {
  const defaultTitle = startPage !== undefined ? `Page ${startPage}` : "Introduction";
  const sections = splitIntoSections(rawText, defaultTitle);
  const chunks: DocumentChunk[] = [];
  let index = 0;

  for (const section of sections) {
    const parts = splitOversizedBody(section.body, maxChunkChars);
    for (const part of parts) {
      const chunk: DocumentChunk = {
        id: `chunk-${index}`,
        index,
        sectionTitle: section.sectionTitle,
        content: part,
      };
      if (startPage !== undefined) {
        chunk.pageNumber = startPage;
      }
      chunks.push(chunk);
      index++;
    }
  }

  return chunks;
}

export function chunkPages(
  pages: { pageNumber: number; text: string }[],
  maxChunkChars = 1500
): DocumentChunk[] {
  const chunks: DocumentChunk[] = [];
  let index = 0;

  for (const page of pages) {
    const defaultTitle = `Page ${page.pageNumber}`;
    const sections = splitIntoSections(page.text, defaultTitle);

    for (const section of sections) {
      const parts = splitOversizedBody(section.body, maxChunkChars);
      for (const part of parts) {
        chunks.push({
          id: `chunk-${index}`,
          index,
          sectionTitle: section.sectionTitle,
          pageNumber: page.pageNumber,
          content: part,
        });
        index++;
      }
    }
  }

  return chunks;
}
