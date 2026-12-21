export const UPLOAD_LIMITS = {
  // Digital text slicing (BYOK-only limits, buffered below 50 max)
  BYOK_MAX_PAGES_PER_SLICE: 45,
  BYOK_MAX_CHARS_PER_SLICE: 140_000,  // ~35,000 tokens

  // Handwritten Vision-LLM OCR limits (buffered for serverless timeout safety)
  BYOK_MAX_OCR_PAGES_PER_SLICE: 25,
  MAX_OCR_BATCH_IMAGES: 2,            // Max 2 pages per POST /api/ocr call to prevent 504 timeouts
  MAX_OCR_IMAGE_KB: 600,              // Max single compressed page image (~1.2 MB per 2-page batch)
  OCR_AUTO_DETECT_MIN_CHARS: 250,     // Flag page for OCR if text < 250 chars AND image content exists

  // Transport & Merge limits
  MAX_REQUEST_BODY_MB: 3.5,           // Safe margin under Vercel Hobby 4.5 MB limit
  MAX_MERGE_DOCS: 16,                 // Covers large multi-chapter PDFs
  DRIVE_RESUMABLE_UPLOAD_THRESHOLD_BYTES: 5 * 1024 * 1024, // 5 MB

  // Lightweight per-minute anti-abuse burst limits (per IP + route bucket)
  RATE_LIMIT_PER_MIN_VERIFY_KEY: 15,
  RATE_LIMIT_PER_MIN_EXTRACT: 20,
  RATE_LIMIT_PER_MIN_MERGE: 20,
  RATE_LIMIT_PER_MIN_EXPLAIN: 60,
  RATE_LIMIT_PER_MIN_OCR: 40,
} as const;
