"use client";

import { useState } from "react";
import { AtlasViewer } from "@/components/atlas/AtlasViewer";
import sample40Data from "@/fixtures/sample-40.json";
import type { StoredDocument } from "@/types/graph";

const SAMPLE_DOC = sample40Data as unknown as StoredDocument;

const INITIAL_UNDERSTOOD_IDS = [
  "dot-product",
  "matrix-multiplication",
  "probability-distribution",
  "vector-space",
  "softmax",
  "linear-projection",
  "cosine-similarity",
  "subword-tokenization",
  "byte-pair-encoding",
  "token-embeddings",
];

export default function DemoPage() {
  const [understoodIds, setUnderstoodIds] = useState<string[]>(INITIAL_UNDERSTOOD_IDS);

  const handleToggleUnderstood = (nodeId: string) => {
    setUnderstoodIds((prev) =>
      prev.includes(nodeId) ? prev.filter((id) => id !== nodeId) : [...prev, nodeId]
    );
  };

  return (
    <AtlasViewer
      doc={SAMPLE_DOC}
      understoodIds={understoodIds}
      onToggleUnderstood={handleToggleUnderstood}
      mode="demo"
      backHref="/"
      backLabel="Home"
    />
  );
}
