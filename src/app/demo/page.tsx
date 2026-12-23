"use client";

import { Suspense, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import { AtlasViewer } from "@/components/atlas/AtlasViewer";
import sample11Data from "@/fixtures/sample-11.json";
import sample14Data from "@/fixtures/sample-14.json";
import sample38Data from "@/fixtures/sample-38.json";
import sample40Data from "@/fixtures/sample-40.json";
import sample300Data from "@/fixtures/sample-300.json";
import { ATLAS_PALETTE } from "@/styles/atlas-tokens";
import type { StoredDocument } from "@/types/graph";

const SAMPLE_11 = sample11Data as unknown as StoredDocument;
const SAMPLE_14 = sample14Data as unknown as StoredDocument;
const SAMPLE_38 = sample38Data as unknown as StoredDocument;
const SAMPLE_40 = sample40Data as unknown as StoredDocument;
const SAMPLE_300 = sample300Data as unknown as StoredDocument;

const INITIAL_UNDERSTOOD = [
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

function DemoInner() {
  const searchParams = useSearchParams();
  const sampleParam = searchParams.get("sample");

  const { doc, key } = useMemo(() => {
    if (sampleParam === "11") return { doc: SAMPLE_11, key: "11" };
    if (sampleParam === "14") return { doc: SAMPLE_14, key: "14" };
    if (sampleParam === "38") return { doc: SAMPLE_38, key: "38" };
    if (sampleParam === "300") return { doc: SAMPLE_300, key: "300" };
    return { doc: SAMPLE_40, key: "40" };
  }, [sampleParam]);

  const initialUnderstood = useMemo(() => {
    if (key === "300") {
      return SAMPLE_300.graph.nodes.filter((n) => n.depth <= 5).map((n) => n.id);
    }
    const valid = new Set(doc.graph.nodes.map((n) => n.id));
    return INITIAL_UNDERSTOOD.filter((id) => valid.has(id));
  }, [doc.graph.nodes, key]);

  const [understoodBySample, setUnderstoodBySample] = useState<Record<string, string[]>>({});
  const understoodIds = understoodBySample[key] ?? initialUnderstood;

  const handleToggleUnderstood = (nodeId: string) => {
    setUnderstoodBySample((prev) => {
      const current = prev[key] ?? initialUnderstood;
      const next = current.includes(nodeId)
        ? current.filter((id) => id !== nodeId)
        : [...current, nodeId];
      return { ...prev, [key]: next };
    });
  };

  return (
    <AtlasViewer
      key={key}
      doc={doc}
      understoodIds={understoodIds}
      onToggleUnderstood={handleToggleUnderstood}
      mode="demo"
      backHref="/"
      backLabel="Home"
    />
  );
}

export default function DemoPage() {
  return (
    <Suspense
      fallback={
        <div
          className="flex h-screen w-screen items-center justify-center"
          style={{ background: ATLAS_PALETTE.backdropGradient }}
        />
      }
    >
      <DemoInner />
    </Suspense>
  );
}
