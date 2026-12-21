import { GoogleGenAI } from "@google/genai";
import { z } from "zod";
import {
  MergePlanSchema,
  MissingPrereqFlagSchema,
  RawLLMGraphSchema,
  type ConceptNode,
  type DocumentChunk,
  type ExternalReference,
  type MergePlan,
  type RawLLMGraph,
  type StoredDocument,
} from "@/types/graph";

const MODEL_NAME = "gemini-2.5-flash";

function getClient(userApiKey?: string): GoogleGenAI {
  const apiKey = userApiKey?.trim() || process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    throw new Error("Missing Gemini API key. Set GEMINI_API_KEY or pass x-user-api-key.");
  }
  return new GoogleGenAI({ apiKey });
}

function stripMarkdownFences(rawText: string): string {
  const trimmed = rawText.trim();
  const fenceMatch = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return fenceMatch ? fenceMatch[1].trim() : trimmed;
}

export function safeParseLLMJson<T>(rawText: string, schema: z.ZodSchema<T>): T {
  const cleaned = stripMarkdownFences(rawText);
  let parsed: unknown;

  try {
    parsed = JSON.parse(cleaned);
  } catch (error) {
    if (error instanceof SyntaxError) {
      // Escape lone backslashes not followed by valid JSON escape characters (e.g. LaTeX \frac, \sigma)
      const sanitized = cleaned.replace(/\\(?!["\\/bfnrtu])/g, "\\\\");
      parsed = JSON.parse(sanitized);
    } else {
      throw error;
    }
  }

  return schema.parse(parsed);
}

const OcrTranscriptionSchema = z.object({
  pages: z.array(
    z.object({
      pageNumber: z.number().int().min(1),
      text: z.string(),
    })
  ),
});

export async function transcribeHandwrittenPages(
  pages: { pageNumber: number; mimeType: string; imageBase64: string }[],
  apiKey?: string
): Promise<{ pageNumber: number; text: string }[]> {
  const ai = getClient(apiKey);

  const pageOrder = pages.map((p) => p.pageNumber).join(", ");
  const prompt = [
    "Transcribe each handwritten or scanned page image into clean Markdown.",
    "Convert mathematical formulas to LaTeX using $...$ for inline math and $$...$$ for block math (double-escape backslashes inside JSON strings, e.g. \\\\frac{a}{b}).",
    "Summarize hand-drawn diagrams clearly as [Diagram: ...].",
    `Return ONLY strict JSON matching { "pages": [{ "pageNumber": number, "text": string }] } for pages in this exact order: ${pageOrder}.`,
  ].join(" ");

  const contents = [
    { text: prompt },
    ...pages.map((p) => ({
      inlineData: {
        mimeType: p.mimeType,
        data: p.imageBase64,
      },
    })),
  ];

  const response = await ai.models.generateContent({
    model: MODEL_NAME,
    contents,
    config: {
      responseMimeType: "application/json",
    },
  });

  const text = response.text ?? "";
  const result = safeParseLLMJson(text, OcrTranscriptionSchema);
  return result.pages;
}

export async function extractConceptGraph(
  chunks: DocumentChunk[],
  apiKey?: string
): Promise<RawLLMGraph> {
  const ai = getClient(apiKey);

  const formattedChunks = chunks
    .map(
      (c) =>
        `[${c.id}] (Section: ${c.sectionTitle}${c.pageNumber ? `, Page: ${c.pageNumber}` : ""})\n${c.content}`
    )
    .join("\n\n---\n\n");

  const prompt = [
    "Analyze the following document chunks and extract a prerequisite concept graph.",
    "Extract 8 to 18 key concepts as nodes and directed prerequisite edges (source -> target means 'source' is needed before understanding 'target').",
    "If a concept relies on an important foundational term NOT defined in the text, create a root node with origin: 'external', set wikiQuery to its full unambiguous Wikipedia article title (e.g. 'Pushdown automaton' instead of 'PDA'), link it as a prerequisite, and attach the sourceChunkIds where it is mentioned.",
    "For concepts defined in the text, set origin: 'in_document'.",
    "Edge weights must be numbers between 0 and 1 indicating prerequisite strength.",
    "Return ONLY strict JSON matching:",
    '{ "nodes": [{ "id": string, "label": string, "shortSummary": string, "difficulty": "beginner"|"intermediate"|"advanced", "origin": "in_document"|"external", "wikiQuery"?: string, "sourceChunkIds": string[] }], "edges": [{ "id": string, "source": string, "target": string, "weight": number, "reason": string }] }',
    "",
    "DOCUMENT CHUNKS:",
    formattedChunks,
  ].join("\n");

  const response = await ai.models.generateContent({
    model: MODEL_NAME,
    contents: prompt,
    config: {
      responseMimeType: "application/json",
    },
  });

  const text = response.text ?? "";
  return safeParseLLMJson(text, RawLLMGraphSchema);
}

export async function generateMergePlan(
  docs: StoredDocument[],
  apiKey?: string
): Promise<MergePlan> {
  const ai = getClient(apiKey);

  const summary = docs.map((doc) => ({
    docId: doc.id,
    title: doc.title,
    pageRange: doc.pageRange,
    nodes: doc.graph.nodes.map((node) => ({
      id: `${doc.id}__${node.id}`,
      label: node.label,
      origin: node.origin,
      shortSummary: node.shortSummary,
    })),
  }));

  const prompt = [
    "You are merging concept graphs extracted from multiple sequential slices of a larger document.",
    "Identify duplicate concepts referring to the exact same idea across different slices (return them in `merges`, keeping the best canonical node ID as `keepNodeId` and removing `dropNodeId`).",
    "Also identify important prerequisite relationships across slices (return them in `crossEdges` with `source`, `target`, `weight` in [0.1, 1], and `reason`).",
    "Use ONLY the exact prefixed node IDs provided below.",
    "Return ONLY compact MergePlan JSON matching:",
    '{ "merges": [{ "keepNodeId": string, "dropNodeId": string, "reason": string }], "crossEdges": [{ "source": string, "target": string, "weight": number, "reason": string }] }',
    "",
    "SLICE NODE SUMMARIES:",
    JSON.stringify(summary, null, 2),
  ].join("\n");

  const response = await ai.models.generateContent({
    model: MODEL_NAME,
    contents: prompt,
    config: {
      responseMimeType: "application/json",
    },
  });

  const text = response.text ?? "";
  return safeParseLLMJson(text, MergePlanSchema);
}

const LLMExplanationSchema = z.object({
  explanation: z.string(),
  analogy: z.string(),
  knownPrereqsUsed: z.array(z.string()),
  missingPrereqsFlagged: z.array(MissingPrereqFlagSchema),
});

export type LLMExplanationOutput = z.infer<typeof LLMExplanationSchema>;

export async function generateConstrainedExplanation(params: {
  targetNode: ConceptNode;
  knownNodes: ConceptNode[];
  missingNodes: ConceptNode[];
  sourceChunks: DocumentChunk[];
  externalReference?: ExternalReference | null;
  apiKey?: string;
}): Promise<LLMExplanationOutput> {
  const { targetNode, knownNodes, missingNodes, sourceChunks, externalReference, apiKey } = params;
  const ai = getClient(apiKey);

  const knownList = knownNodes.map((n) => `- ${n.id}: ${n.label} (${n.shortSummary})`).join("\n");
  const missingList = missingNodes.map((n) => `- ${n.id}: ${n.label} (${n.shortSummary})`).join("\n");
  const chunkList = sourceChunks.map((c) => `[${c.id}] ${c.content}`).join("\n\n");

  const externalContext =
    targetNode.origin === "external" && externalReference
      ? `\nWIKIPEDIA REFERENCE (${externalReference.title}):\n${externalReference.summary}\n`
      : "";

  const prompt = [
    `Explain the concept "${targetNode.label}" clearly to a student.`,
    "STRICT CONSTRAINTS:",
    "1. Build your explanation using ONLY concepts from KNOWN PREREQUISITES and everyday analogies.",
    "2. NEVER assume the student knows any concept listed in MISSING PREREQUISITES. If a missing prerequisite would normally be needed, gently flag it in `missingPrereqsFlagged` with its `id`, `label`, and a short `reason`.",
    targetNode.origin === "external"
      ? "3. This is an external prerequisite concept not fully defined in the document. Ground your explanation using the Wikipedia reference below and the document chunks where it is mentioned."
      : "3. Ground your explanation in the provided source document chunks.",
    "4. Return ONLY strict JSON matching:",
    '{ "explanation": string, "analogy": string, "knownPrereqsUsed": string[], "missingPrereqsFlagged": [{ "id": string, "label": string, "reason": string }] }',
    "",
    `TARGET CONCEPT: ${targetNode.label} (${targetNode.shortSummary})`,
    "",
    `KNOWN PREREQUISITES:\n${knownList || "(None)"}`,
    "",
    `MISSING PREREQUISITES:\n${missingList || "(None)"}`,
    externalContext,
    `SOURCE CHUNKS:\n${chunkList || "(None)"}`,
  ].join("\n");

  const response = await ai.models.generateContent({
    model: MODEL_NAME,
    contents: prompt,
    config: {
      responseMimeType: "application/json",
    },
  });

  const text = response.text ?? "";
  return safeParseLLMJson(text, LLMExplanationSchema);
}
