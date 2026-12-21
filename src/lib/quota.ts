import { storage } from "@/lib/storage";

const QUOTA_KEY = "quota";

interface QuotaRecord {
  date: string;
  extractCount: number;
  explainCount: number;
  ocrPageCount: number;
}

function getTodayUtc(): string {
  return new Date().toISOString().slice(0, 10);
}

function getDailyLimit(type: "extract" | "explain" | "ocr"): number {
  const raw =
    type === "extract"
      ? process.env.DAILY_EXTRACT_LIMIT
      : type === "explain"
        ? process.env.DAILY_EXPLAIN_LIMIT
        : process.env.DAILY_OCR_PAGE_LIMIT;

  const fallback = type === "extract" ? 50 : type === "explain" ? 200 : 100;
  const parsed = raw ? Number.parseInt(raw, 10) : fallback;
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export async function checkAndConsumeQuota(
  type: "extract" | "explain" | "ocr",
  count = 1
): Promise<{ allowed: boolean; remaining: number }> {
  const today = getTodayUtc();
  const limit = getDailyLimit(type);

  const fallback: QuotaRecord = {
    date: today,
    extractCount: 0,
    explainCount: 0,
    ocrPageCount: 0,
  };

  let record = await storage.readJson<QuotaRecord>(QUOTA_KEY, fallback);
  if (record.date !== today) {
    record = { ...fallback };
  }

  const currentCount =
    type === "extract"
      ? record.extractCount
      : type === "explain"
        ? record.explainCount
        : record.ocrPageCount;

  if (currentCount + count > limit) {
    return {
      allowed: false,
      remaining: Math.max(0, limit - currentCount),
    };
  }

  if (type === "extract") {
    record.extractCount += count;
  } else if (type === "explain") {
    record.explainCount += count;
  } else {
    record.ocrPageCount += count;
  }

  await storage.writeJson(QUOTA_KEY, record);

  const updatedCount = currentCount + count;
  return {
    allowed: true,
    remaining: Math.max(0, limit - updatedCount),
  };
}
