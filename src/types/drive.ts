import { z } from "zod";
import { UPLOAD_LIMITS } from "@/config/limits";
import {
  ConceptGraphSchema,
  DocumentChunkSchema,
  ExplainResponseSchema,
  MergePlanSchema,
  PageRangeSchema,
} from "@/types/graph";

// --- Drive Metadata & File Schemas ---

export const DRIVE_APP_ID_PROPERTY = "star-atlas";
export const DRIVE_FILE_SCOPE = "https://www.googleapis.com/auth/drive.file";
export const DRIVE_APPDATA_SCOPE = "https://www.googleapis.com/auth/drive.appdata";
export const DRIVE_SCOPE = `${DRIVE_FILE_SCOPE} ${DRIVE_APPDATA_SCOPE}`;
export const DRIVE_GEMINI_KEY_FILENAME = "gemini-key.json";
export const DRIVE_GROQ_KEY_FILENAME = "groq-key.json";

export const DriveGeminiKeyFileSchema = z.object({
  schemaVersion: z.literal(1),
  apiKey: z.string().min(1),
  updatedAt: z.string(),
});
export type DriveGeminiKeyFile = z.infer<typeof DriveGeminiKeyFileSchema>;

export const DriveGroqKeyFileSchema = z.object({
  schemaVersion: z.literal(1),
  apiKey: z.string().min(1),
  updatedAt: z.string(),
});
export type DriveGroqKeyFile = z.infer<typeof DriveGroqKeyFileSchema>;

export const DriveFileRoleSchema = z.enum([
  "index",
  "graph",
  "explanations",
  "progress",
  "chats",
  "subject-folder",
  "source-pdf",
]);
export type DriveFileRole = z.infer<typeof DriveFileRoleSchema>;

export const SourcePdfMetaSchema = z.object({
  sourceId: z.string().min(1),
  fileName: z.string().min(1),
  driveFileId: z.string().min(1),
  sizeBytes: z.number().int().min(0),
  pageRange: PageRangeSchema.optional(),
  addedAt: z.string(),
});
export type SourcePdfMeta = z.infer<typeof SourcePdfMetaSchema>;

export const DriveSubjectFolderSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1).max(120),
  createdAt: z.string(),
  updatedAt: z.string(),
  deletedAt: z.string().optional(),
});
export type DriveSubjectFolder = z.infer<typeof DriveSubjectFolderSchema>;

export const DriveIndexGraphEntrySchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1).max(200),
  graphFileId: z.string().min(1),
  explanationsFileId: z.string().min(1),
  progressFileId: z.string().min(1),
  chatsFileId: z.string().min(1).optional(),
  subjectFolderId: z.string().min(1).optional(),
  sourcePdfs: z.array(SourcePdfMetaSchema),
  nodeCount: z.number().int().min(0),
  understoodCount: z.number().int().min(0),
  updatedAt: z.string(),
  deletedAt: z.string().optional(),
});
export type DriveIndexGraphEntry = z.infer<typeof DriveIndexGraphEntrySchema>;

export const DriveIndexSchema = z.object({
  schemaVersion: z.literal(1),
  folderId: z.string().min(1),
  updatedAt: z.string(),
  graphs: z.record(z.string(), DriveIndexGraphEntrySchema),
  folders: z.record(z.string(), DriveSubjectFolderSchema).optional(),
});
export type DriveIndex = z.infer<typeof DriveIndexSchema>;

export const DriveGraphFileSchema = z.object({
  schemaVersion: z.literal(1),
  id: z.string().min(1),
  title: z.string().min(1).max(200),
  sourcePdfs: z.array(SourcePdfMetaSchema),
  chunks: z.array(DocumentChunkSchema),
  graph: ConceptGraphSchema,
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type DriveGraphFile = z.infer<typeof DriveGraphFileSchema>;

export const DriveExplanationsFileSchema = z.object({
  schemaVersion: z.literal(1),
  graphId: z.string().min(1),
  updatedAt: z.string(),
  entries: z.record(z.string(), ExplainResponseSchema),
});
export type DriveExplanationsFile = z.infer<typeof DriveExplanationsFileSchema>;

export const ConceptProgressEntrySchema = z.object({
  understood: z.boolean(),
  updatedAt: z.string(),
});
export type ConceptProgressEntry = z.infer<typeof ConceptProgressEntrySchema>;

export const DriveProgressFileSchema = z.object({
  schemaVersion: z.literal(1),
  graphId: z.string().min(1),
  updatedAt: z.string(),
  concepts: z.record(z.string(), ConceptProgressEntrySchema),
});
export type DriveProgressFile = z.infer<typeof DriveProgressFileSchema>;

export const ChatMessageSchema = z.object({
  id: z.string().min(1),
  role: z.enum(["user", "assistant"]),
  content: z.string(),
  createdAt: z.string(),
  provider: z.enum(["groq", "gemini"]).optional(),
  model: z.string().optional(),
  promptVersion: z.string().optional(),
  refused: z.boolean().optional(),
});
export type ChatMessage = z.infer<typeof ChatMessageSchema>;

export const DriveChatsFileSchema = z.object({
  schemaVersion: z.literal(1),
  graphId: z.string().min(1),
  updatedAt: z.string(),
  concepts: z.record(z.string(), z.array(ChatMessageSchema)),
});
export type DriveChatsFile = z.infer<typeof DriveChatsFileSchema>;

export type DriveErrorCode =
  | "SIGN_IN_CANCELLED"
  | "POPUP_BLOCKED"
  | "PERMISSION_DENIED"
  | "SCOPE_NOT_GRANTED"
  | "TOKEN_EXPIRED"
  | "FOLDER_NOT_FOUND"
  | "FOLDER_TRASHED"
  | "FILE_NOT_FOUND"
  | "STORAGE_QUOTA_EXCEEDED"
  | "CORRUPT_JSON"
  | "NETWORK_ERROR"
  | "UNKNOWN";

// --- Stateless Backend API Request / Response Schemas ---

export const VerifyKeyResponseSchema = z.object({
  valid: z.boolean(),
  error: z.string().optional(),
});
export type VerifyKeyResponse = z.infer<typeof VerifyKeyResponseSchema>;

export const ExtractPageSchema = z.object({
  pageNumber: z.number().int().min(1),
  text: z.string(),
});

export const ExtractRequestSchema = z
  .object({
    title: z.string().min(1).max(200),
    content: z.string().optional(),
    pages: z.array(ExtractPageSchema).optional(),
    pageRange: PageRangeSchema.optional(),
    sourceId: z.string().min(1).max(80).optional(),
  })
  .refine(
    (data) => {
      const pageText = data.pages?.map((p) => p.text).join("\n").trim() ?? "";
      const contentText = data.content?.trim() ?? "";
      return pageText.length >= 50 || contentText.length >= 50;
    },
    { message: "Provide either content or pages containing at least 50 characters of text." }
  );
export type ExtractRequest = z.infer<typeof ExtractRequestSchema>;

export const ExtractResponseSchema = z.object({
  graph: ConceptGraphSchema,
  chunks: z.array(DocumentChunkSchema),
  pageRange: PageRangeSchema.optional(),
  sourceId: z.string().optional(),
  cached: z.boolean(),
});
export type ExtractResponse = z.infer<typeof ExtractResponseSchema>;

export const MergeNodeInputSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  shortSummary: z.string(),
  difficulty: z.enum(["beginner", "intermediate", "advanced"]),
  origin: z.enum(["in_document", "external"]),
  wikiQuery: z.string().optional(),
  depth: z.number().int().min(0).optional(),
  sourceChunkIds: z.array(z.string()),
});

export const MergeEdgeInputSchema = z.object({
  id: z.string().min(1),
  source: z.string().min(1),
  target: z.string().min(1),
  weight: z.number().min(0).max(1),
  reason: z.string(),
});

export const MergeGraphInputSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1).max(200),
  sourceId: z.string().min(1).max(80).optional(),
  pageRange: PageRangeSchema.optional(),
  nodes: z.array(MergeNodeInputSchema),
  edges: z.array(MergeEdgeInputSchema),
});
export type MergeGraphInput = z.infer<typeof MergeGraphInputSchema>;

export const MergeRequestSchema = z.object({
  mode: z.enum(["attach", "combine"]),
  graphs: z.array(MergeGraphInputSchema).min(2).max(UPLOAD_LIMITS.MAX_MERGE_DOCS),
});
export type MergeRequest = z.infer<typeof MergeRequestSchema>;

export const MergeResponseSchema = z.object({
  plan: MergePlanSchema,
  mergedGraph: ConceptGraphSchema,
  nodeIdRedirects: z.record(z.string(), z.string()),
  cached: z.boolean(),
});
export type MergeResponse = z.infer<typeof MergeResponseSchema>;

export const TopologyNodeSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  shortSummary: z.string(),
  difficulty: z.enum(["beginner", "intermediate", "advanced"]),
  origin: z.enum(["in_document", "external"]),
  wikiQuery: z.string().optional(),
  depth: z.number().int().min(0).optional(),
  sourceChunkIds: z.array(z.string()),
});

export const TopologyEdgeSchema = z.object({
  id: z.string().optional(),
  source: z.string().min(1),
  target: z.string().min(1),
  weight: z.number().min(0).max(1).optional(),
  reason: z.string().optional(),
});

export const ExplainRequestSchema = z.object({
  targetNode: TopologyNodeSchema,
  topology: z.object({
    nodes: z.array(TopologyNodeSchema),
    edges: z.array(TopologyEdgeSchema),
  }),
  knownNodeIds: z.array(z.string()).default([]),
  sourceChunks: z.array(DocumentChunkSchema).default([]),
  bypassCache: z.boolean().optional(),
});
export type ExplainRequest = z.infer<typeof ExplainRequestSchema>;

export const ChatRequestMessageSchema = z.object({
  role: z.enum(["user", "assistant"]),
  content: z.string().min(1).max(6000),
});

export const ChatRequestSchema = z.object({
  targetNode: TopologyNodeSchema,
  topology: z.object({
    nodes: z.array(TopologyNodeSchema),
    edges: z.array(TopologyEdgeSchema),
  }),
  knownNodeIds: z.array(z.string()).default([]),
  sourceChunks: z.array(DocumentChunkSchema).default([]),
  recentMessages: z.array(ChatRequestMessageSchema).max(20).default([]),
  question: z.string().trim().min(1).max(2000),
});
export type ChatRequest = z.infer<typeof ChatRequestSchema>;

export const ChatResponseSchema = z.object({
  reply: z.string(),
  provider: z.enum(["groq", "gemini"]),
  model: z.string(),
  promptVersion: z.string(),
  refused: z.boolean(),
  sourceTrimmed: z.boolean().optional(),
});
export type ChatResponse = z.infer<typeof ChatResponseSchema>;
