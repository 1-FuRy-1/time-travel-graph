import { z } from "zod";
import { UPLOAD_LIMITS } from "@/config/limits";

// --- Core Schemas & Types ---

export const PageRangeSchema = z.object({
  startPage: z.number().int().min(1),
  endPage: z.number().int().min(1),
  totalDocumentPages: z.number().int().min(1).optional(),
});
export type PageRange = z.infer<typeof PageRangeSchema>;

export const DocumentChunkSchema = z.object({
  id: z.string(),
  docId: z.string().optional(),
  index: z.number().int().min(0),
  sectionTitle: z.string(),
  pageNumber: z.number().int().min(1).optional(),
  content: z.string(),
});
export type DocumentChunk = z.infer<typeof DocumentChunkSchema>;

export const ConceptNodeSchema = z.object({
  id: z.string(),
  label: z.string(),
  shortSummary: z.string(),
  difficulty: z.enum(["beginner", "intermediate", "advanced"]),
  origin: z.enum(["in_document", "external"]),
  wikiQuery: z.string().optional(),
  depth: z.number().int().min(0),
  sourceChunkIds: z.array(z.string()),
});
export type ConceptNode = z.infer<typeof ConceptNodeSchema>;

export const ConceptEdgeSchema = z.object({
  id: z.string(),
  source: z.string(),
  target: z.string(),
  weight: z.number().min(0).max(1),
  reason: z.string(),
});
export type ConceptEdge = z.infer<typeof ConceptEdgeSchema>;

export const ConceptGraphSchema = z.object({
  nodes: z.array(ConceptNodeSchema),
  edges: z.array(ConceptEdgeSchema),
});
export type ConceptGraph = z.infer<typeof ConceptGraphSchema>;

export const ExternalReferenceSchema = z.object({
  title: z.string(),
  url: z.string(),
  summary: z.string(),
  source: z.literal("wikipedia"),
});
export type ExternalReference = z.infer<typeof ExternalReferenceSchema>;

export const MissingPrereqFlagSchema = z.object({
  id: z.string(),
  label: z.string(),
  reason: z.string(),
});

export const ExplainResponseSchema = z.object({
  targetNodeId: z.string(),
  targetLabel: z.string(),
  origin: z.enum(["in_document", "external"]),
  explanation: z.string(),
  analogy: z.string(),
  knownPrereqsUsed: z.array(z.string()),
  missingPrereqsFlagged: z.array(MissingPrereqFlagSchema),
  sourceChunks: z.array(DocumentChunkSchema),
  externalReference: ExternalReferenceSchema.nullable().optional(),
  cached: z.boolean().optional(),
  provider: z.enum(["groq", "gemini"]).optional(),
  model: z.string().optional(),
  promptVersion: z.string().optional(),
  sourceTrimmed: z.boolean().optional(),
  savedAt: z.string().optional(),
});
export type ExplainResponse = z.infer<typeof ExplainResponseSchema>;

export const StoredDocumentSchema = z.object({
  id: z.string(),
  title: z.string(),
  contentHash: z.string(),
  pageRange: PageRangeSchema.optional(),
  isMerged: z.boolean().optional(),
  mergedFromDocIds: z.array(z.string()).optional(),
  createdAt: z.string(),
  chunks: z.array(DocumentChunkSchema),
  graph: ConceptGraphSchema,
  explanationCache: z.record(z.string(), ExplainResponseSchema),
});
export type StoredDocument = z.infer<typeof StoredDocumentSchema>;

// --- API Request / Response Schemas ---

export const IngestDocumentSchema = z.object({
  title: z.string().min(1).max(200),
  content: z.string().min(50),
  pageRange: PageRangeSchema.optional(),
  pages: z
    .array(
      z.object({
        pageNumber: z.number().int().min(1),
        text: z.string(),
      })
    )
    .optional(),
});
export type IngestDocumentInput = z.infer<typeof IngestDocumentSchema>;

export const OcrRequestSchema = z.object({
  pages: z
    .array(
      z.object({
        pageNumber: z.number().int().min(1),
        mimeType: z.enum(["image/jpeg", "image/webp", "image/png"]),
        imageBase64: z.string().min(100), // Raw base64 without data: prefix
      })
    )
    .min(1)
    .max(UPLOAD_LIMITS.MAX_OCR_BATCH_IMAGES),
});
export type OcrRequestInput = z.infer<typeof OcrRequestSchema>;

export const OcrPageResultSchema = z.object({
  pageNumber: z.number().int().min(1),
  text: z.string(),
  cached: z.boolean(),
});
export type OcrPageResult = z.infer<typeof OcrPageResultSchema>;

// --- LLM Output Schemas ---

export const RawLLMNodeSchema = ConceptNodeSchema.omit({ depth: true }).extend({
  origin: z.enum(["in_document", "external"]).default("in_document"),
  wikiQuery: z.string().optional(),
});

export const RawLLMGraphSchema = z.object({
  nodes: z.array(RawLLMNodeSchema),
  edges: z.array(ConceptEdgeSchema),
});
export type RawLLMGraph = z.infer<typeof RawLLMGraphSchema>;

export const MergePlanSchema = z.object({
  merges: z.array(
    z.object({
      keepNodeId: z.string(),
      dropNodeId: z.string(),
      reason: z.string(),
    })
  ),
  crossEdges: z.array(
    z.object({
      source: z.string(),
      target: z.string(),
      weight: z.number().min(0.1).max(1),
      reason: z.string(),
    })
  ),
});
export type MergePlan = z.infer<typeof MergePlanSchema>;
