"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  ArrowLeft,
  BookOpen,
  CloudOff,
  KeyRound,
  Layers,
  List,
  RefreshCw,
  Search,
  X,
} from "lucide-react";
import { BracketButton } from "@/components/ui/BracketButton";
import { ATLAS_PALETTE } from "@/styles/atlas-tokens";
import type { ConceptNode } from "@/types/graph";

interface TopBarProps {
  docTitle: string;
  understoodCount: number;
  totalCount: number;
  nodes?: ConceptNode[];
  viewMode?: "staircase" | "list";
  onChangeViewMode?: (mode: "staircase" | "list") => void;
  onSelectSearchResult?: (nodeId: string) => void;
  backHref?: string;
  backLabel?: string;
  mode?: "demo" | "drive";
  syncStatus?: "idle" | "syncing" | "synced" | "error";
  isTokenExpired?: boolean;
  onReconnectDrive?: () => void;
}

export function TopBar({
  docTitle,
  understoodCount,
  totalCount,
  nodes = [],
  viewMode = "staircase",
  onChangeViewMode,
  onSelectSearchResult,
  backHref,
  backLabel = "Dashboard",
  mode = "demo",
  syncStatus = "idle",
  isTokenExpired = false,
  onReconnectDrive,
}: TopBarProps) {
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState("");
  const inputRef = useRef<HTMLInputElement | null>(null);
  const searchWrapRef = useRef<HTMLDivElement | null>(null);

  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    const sorted = nodes.slice().sort((a, b) => a.depth - b.depth || a.label.localeCompare(b.label));
    if (!q) return sorted.slice(0, 12);
    return sorted
      .filter(
        (n) =>
          n.label.toLowerCase().includes(q) ||
          n.shortSummary.toLowerCase().includes(q) ||
          `level ${n.depth}`.includes(q)
      )
      .slice(0, 16);
  }, [nodes, query]);

  useEffect(() => {
    if (searchOpen) {
      window.setTimeout(() => inputRef.current?.focus(), 0);
    }
  }, [searchOpen]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "/" && !searchOpen) {
        const tag = (e.target as HTMLElement | null)?.tagName;
        if (tag === "INPUT" || tag === "TEXTAREA") return;
        e.preventDefault();
        setSearchOpen(true);
      } else if (e.key === "Escape" && searchOpen) {
        setSearchOpen(false);
      }
    };
    const onClickOut = (e: MouseEvent) => {
      if (searchWrapRef.current && !searchWrapRef.current.contains(e.target as Node)) {
        setSearchOpen(false);
      }
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("mousedown", onClickOut);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("mousedown", onClickOut);
    };
  }, [searchOpen]);

  return (
    <header
      className="font-sage relative z-30 flex h-13 shrink-0 items-center justify-between gap-4 border-b px-4 text-sm sm:px-5"
      style={{
        backgroundColor: ATLAS_PALETTE.topBarBg,
        borderColor: ATLAS_PALETTE.topBarBorder,
        color: ATLAS_PALETTE.text,
      }}
    >
      <div className="flex min-w-0 items-center gap-3">
        {backHref && (
          <BracketButton href={backHref} variant="ghost" size="sm">
            <ArrowLeft className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">{backLabel}</span>
          </BracketButton>
        )}

        <div className="flex items-center gap-2 whitespace-nowrap">
          <span
            className="inline-block h-2 w-2 rounded-full"
            style={{ backgroundColor: ATLAS_PALETTE.text }}
          />
          <span className="font-semibold tracking-tight" style={{ color: ATLAS_PALETTE.text }}>
            Star Atlas
          </span>
        </div>

        <span
          className="whitespace-nowrap rounded-full border px-2.5 py-0.5 text-[11px] font-medium tabular-nums"
          style={{
            backgroundColor: ATLAS_PALETTE.limeBg,
            borderColor: ATLAS_PALETTE.limeBorder,
            color: ATLAS_PALETTE.limeText,
          }}
        >
          {understoodCount} / {totalCount} understood
        </span>

        <div
          className="hidden min-w-0 items-center gap-1.5 text-xs lg:flex"
          style={{ color: ATLAS_PALETTE.textMuted }}
        >
          <BookOpen className="h-3.5 w-3.5 shrink-0" />
          <span className="truncate">{docTitle}</span>
        </div>
      </div>

      <nav className="flex shrink-0 items-center gap-2 text-xs" aria-label="Atlas controls">
        {/* Search popover */}
        {nodes.length > 0 && onSelectSearchResult && (
          <div ref={searchWrapRef} className="relative">
            <BracketButton
              onClick={() => setSearchOpen((o) => !o)}
              variant="secondary"
              size="sm"
              title="Search concepts (press /)"
            >
              <Search className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Search</span>
            </BracketButton>

            {searchOpen && (
              <div
                className="absolute top-full right-0 z-50 mt-2 w-72 overflow-hidden rounded-xl border shadow-xl sm:w-80"
                style={{
                  backgroundColor: "#f7faf4",
                  borderColor: "rgba(20, 24, 18, 0.16)",
                }}
              >
                <div
                  className="flex items-center gap-2 border-b px-3 py-2"
                  style={{ borderColor: "rgba(20, 24, 18, 0.12)" }}
                >
                  <Search className="h-3.5 w-3.5 text-[#616c5b]" />
                  <input
                    ref={inputRef}
                    type="text"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="Find a concept..."
                    className="w-full bg-transparent text-xs text-[#141812] outline-none placeholder:text-[#616c5b]/70"
                  />
                  {query && (
                    <button
                      type="button"
                      onClick={() => setQuery("")}
                      className="cursor-pointer text-[#616c5b] hover:text-[#141812]"
                      aria-label="Clear search"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>

                <ul className="max-h-72 overflow-y-auto p-1.5">
                  {matches.length === 0 ? (
                    <li className="px-3 py-4 text-center text-xs text-[#616c5b]">
                      No concepts match &ldquo;{query}&rdquo;.
                    </li>
                  ) : (
                    matches.map((n) => (
                      <li key={n.id}>
                        <button
                          type="button"
                          onClick={() => {
                            onSelectSearchResult(n.id);
                            setSearchOpen(false);
                            setQuery("");
                          }}
                          className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-xs transition-colors hover:bg-[#d4f57a]/55"
                        >
                          <span className="truncate font-medium text-[#141812]">{n.label}</span>
                          <span className="shrink-0 text-[10px] tabular-nums text-[#616c5b]">
                            L{n.depth}
                          </span>
                        </button>
                      </li>
                    ))
                  )}
                </ul>
              </div>
            )}
          </div>
        )}

        {/* Real Staircase / List toggle */}
        {onChangeViewMode && (
          <div className="flex items-center gap-1" role="group" aria-label="View mode">
            <BracketButton
              onClick={() => onChangeViewMode("staircase")}
              variant={viewMode === "staircase" ? "primary" : "ghost"}
              size="sm"
            >
              <Layers className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Staircase</span>
            </BracketButton>
            <BracketButton
              onClick={() => onChangeViewMode("list")}
              variant={viewMode === "list" ? "primary" : "ghost"}
              size="sm"
            >
              <List className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">List</span>
            </BracketButton>
          </div>
        )}

        {mode === "drive" && isTokenExpired && onReconnectDrive ? (
          <BracketButton onClick={onReconnectDrive} variant="secondary" size="sm">
            <RefreshCw className="h-3.5 w-3.5" />
            Reconnect
          </BracketButton>
        ) : mode === "drive" && syncStatus === "error" ? (
          <span
            className="flex items-center gap-1.5 px-2 py-1 text-[11px] font-medium"
            style={{ color: ATLAS_PALETTE.coralDark }}
            title="Could not save latest changes to Google Drive"
          >
            <CloudOff className="h-3.5 w-3.5" />
            Save failed
          </span>
        ) : null}

        {mode === "demo" ? (
          <BracketButton href="/" variant="primary" size="sm">
            <KeyRound className="h-3.5 w-3.5" />
            Sign in
          </BracketButton>
        ) : (
          <Link href="/" className="sr-only">
            Sign in
          </Link>
        )}
      </nav>
    </header>
  );
}
