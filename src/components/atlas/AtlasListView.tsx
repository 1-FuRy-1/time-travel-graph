"use client";

import { useMemo } from "react";
import { Check, Circle } from "lucide-react";
import { renderInlineMathToHtml, sanitizeExplanationText } from "@/lib/math-render";
import type { ConceptNode } from "@/types/graph";

interface AtlasListViewProps {
  nodes: ConceptNode[];
  understoodSet: Set<string>;
  selectedNodeId: string | null;
  missingNodeIds: Set<string>;
  onSelectNode: (nodeId: string) => void;
  onToggleUnderstood: (nodeId: string) => void;
}

/**
 * Clean grouped-by-depth list view companion to the 3D Star Atlas staircase.
 */
export function AtlasListView({
  nodes,
  understoodSet,
  selectedNodeId,
  missingNodeIds,
  onSelectNode,
  onToggleUnderstood,
}: AtlasListViewProps) {
  const groups = useMemo(() => {
    const map = new Map<number, ConceptNode[]>();
    for (const node of nodes) {
      const list = map.get(node.depth) ?? [];
      list.push(node);
      map.set(node.depth, list);
    }
    return Array.from(map.entries())
      .sort((a, b) => a[0] - b[0])
      .map(([depth, list]) => ({
        depth,
        nodes: list.sort((a, b) => a.label.localeCompare(b.label)),
      }));
  }, [nodes]);

  return (
    <div
      className="font-sage h-full w-full overflow-y-auto px-6 py-6"
      style={{
        background:
          "radial-gradient(circle at 10% 85%, #dcf58a 0, transparent 50%), #eef2ec",
        color: "#141812",
      }}
    >
      <div className="mx-auto max-w-2xl space-y-6">
        {groups.map((group) => (
          <section key={group.depth} className="space-y-2">
            <h2 className="text-[11px] font-semibold tracking-wider text-[#616c5b] uppercase">
              Level {group.depth} · {group.nodes.length}{" "}
              {group.nodes.length === 1 ? "concept" : "concepts"}
            </h2>
            <div className="grid gap-2 sm:grid-cols-2">
              {group.nodes.map((node) => {
                const isSel = node.id === selectedNodeId;
                const isKnown = understoodSet.has(node.id);
                const isMiss = missingNodeIds.has(node.id);

                return (
                  <div
                    key={node.id}
                    className="flex items-center justify-between gap-2 rounded-xl border px-3 py-2.5 transition-colors"
                    style={{
                      backgroundColor: isSel ? "#141812" : "rgba(255,255,255,0.82)",
                      color: isSel ? "#ffffff" : "#141812",
                      borderColor: isSel
                        ? "#141812"
                        : isMiss
                          ? "rgba(228,96,78,0.55)"
                          : "rgba(20,24,18,0.12)",
                    }}
                  >
                    <button
                      type="button"
                      onClick={() => onSelectNode(node.id)}
                      className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 text-left"
                    >
                      <span
                        className="inline-block h-2.5 w-2.5 shrink-0 rounded-full border"
                        style={{
                          backgroundColor: isKnown
                            ? "#cdf25f"
                            : isMiss
                              ? "#f07866"
                              : "#f2f6ee",
                          borderColor: isSel
                            ? "rgba(255,255,255,0.45)"
                            : "rgba(20,24,18,0.35)",
                        }}
                      />
                      <span
                        className="truncate text-sm font-medium"
                        dangerouslySetInnerHTML={{
                          __html: renderInlineMathToHtml(sanitizeExplanationText(node.label)),
                        }}
                      />
                      {node.origin === "external" && (
                        <span
                          className="shrink-0 rounded border px-1.5 py-0.5 text-[10px] font-medium"
                          style={{
                            borderColor: isSel ? "rgba(255,255,255,0.3)" : "rgba(20,24,18,0.18)",
                            color: isSel ? "rgba(255,255,255,0.82)" : "#616c5b",
                          }}
                        >
                          ext
                        </span>
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() => onToggleUnderstood(node.id)}
                      className="flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-md border transition-colors"
                      style={{
                        backgroundColor: isKnown
                          ? "#d4f57a"
                          : isSel
                            ? "rgba(255,255,255,0.1)"
                            : "rgba(230,235,226,0.7)",
                        borderColor: isSel ? "rgba(255,255,255,0.22)" : "rgba(20,24,18,0.14)",
                        color: isKnown ? "#141812" : isSel ? "#ffffff" : "#616c5b",
                      }}
                      title={isKnown ? "Mark as unknown" : "Mark understood"}
                      aria-label={isKnown ? `Mark ${node.label} as unknown` : `Mark ${node.label} understood`}
                    >
                      {isKnown ? <Check className="h-3.5 w-3.5" /> : <Circle className="h-3 w-3" />}
                    </button>
                  </div>
                );
              })}
            </div>
          </section>
        ))}
      </div>
    </div>
  );
}
