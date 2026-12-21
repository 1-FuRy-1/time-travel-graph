export const UPLOAD_LIMITS = {
  // Digital text slicing (buffered below 15 / 50 max)
  FREE_MAX_PAGES_PER_SLICE: 13,
  FREE_MAX_CHARS_PER_SLICE: 42_000,   // ~10,500 tokens
  BYOK_MAX_PAGES_PER_SLICE: 45,
  BYOK_MAX_CHARS_PER_SLICE: 140_000,  // ~35,000 tokens

  // Handwritten Vision-LLM OCR limits (buffered for serverless timeout safety)
  FREE_MAX_OCR_PAGES_PER_SLICE: 8,
  BYOK_MAX_OCR_PAGES_PER_SLICE: 25,
  MAX_OCR_BATCH_IMAGES: 2,            // Max 2 pages per POST /api/ocr call to prevent 504 timeouts
  MAX_OCR_IMAGE_KB: 600,              // Max single compressed page image (~1.2 MB per 2-page batch)

  // Transport & Merge limits
  MAX_REQUEST_BODY_MB: 3.5,           // Safe margin under Vercel Hobby 4.5 MB limit
  MAX_MERGE_DOCS: 16,                 // Covers 200+ page PDFs at 13 pages/slice (16 x 13 = 208 pp)
} as const;
