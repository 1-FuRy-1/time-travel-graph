export const UPLOAD_LIMITS = {
  // Digital text slicing (per single API request, safe under serverless timeout)
  BYOK_MAX_PAGES_PER_SLICE: 45,
  BYOK_MAX_CHARS_PER_SLICE: 140_000,  // ~35,000 tokens

  // Recommended auto-chunk size (strictly disjoint chunks, processed sequentially)
  AUTO_CHUNK_MAX_PAGES: 13,
  AUTO_CHUNK_MAX_CHARS: 42_000,       // ~10,500 tokens per /api/extract chunk
  MAX_TOTAL_PAGES_PER_RUN: 200,       // Up to 200 pages (including 100% scanned OCR) in one run

  // Scanned Vision-LLM OCR limits (buffered for serverless timeout safety)
  BYOK_MAX_OCR_PAGES_PER_SLICE: 200,
  MAX_OCR_BATCH_IMAGES: 2,            // Max 2 pages per POST /api/ocr call to prevent 504 timeouts
  MAX_OCR_IMAGE_KB: 600,              // Max single compressed page image (~1.2 MB per 2-page batch)
  OCR_AUTO_DETECT_MIN_CHARS: 80,      // Only flag image pages with < 80 chars OR < 12 words
  OCR_AUTO_DETECT_MIN_WORDS: 12,

  // Transport & Merge limits
  MAX_REQUEST_BODY_MB: 3.5,           // Safe margin under Vercel Hobby 4.5 MB limit
  MAX_MERGE_DOCS: 32,                 // Covers large 200-page PDFs (even with char-based splits); UI wave-merges in batches <= 16
  DRIVE_RESUMABLE_UPLOAD_THRESHOLD_BYTES: 5 * 1024 * 1024, // 5 MB

  // Lightweight per-minute anti-abuse burst limits (per IP + route bucket)
  RATE_LIMIT_PER_MIN_VERIFY_KEY: 15,
  RATE_LIMIT_PER_MIN_EXTRACT: 20,
  RATE_LIMIT_PER_MIN_MERGE: 20,
  RATE_LIMIT_PER_MIN_EXPLAIN: 60,
  RATE_LIMIT_PER_MIN_OCR: 40,
} as const;
