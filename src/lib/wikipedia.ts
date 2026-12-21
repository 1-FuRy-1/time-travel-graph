import type { ExternalReference } from "@/types/graph";

interface WikipediaSummaryResponse {
  type?: string;
  title?: string;
  extract?: string;
  content_urls?: {
    desktop?: {
      page?: string;
    };
  };
}

export async function fetchWikipediaSummary(term: string): Promise<ExternalReference | null> {
  const normalized = term.trim().replace(/\s+/g, "_");
  if (!normalized) return null;

  const url = `https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(normalized)}`;

  try {
    const response = await fetch(url, {
      headers: {
        "User-Agent": "TimeTravelGraph/1.0 (https://github.com/student-project/time-travel-graph)",
      },
      signal: AbortSignal.timeout(2000),
    });

    if (response.status !== 200) {
      return null;
    }

    const data = (await response.json()) as WikipediaSummaryResponse;
    if (data.type === "disambiguation" || !data.title || !data.extract) {
      return null;
    }

    return {
      title: data.title,
      url: data.content_urls?.desktop?.page || "",
      summary: data.extract,
      source: "wikipedia",
    };
  } catch {
    return null;
  }
}
