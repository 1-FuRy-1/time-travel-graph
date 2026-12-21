"use client";

import { BookOpen, KeyRound, List, Map, Search, Smartphone } from "lucide-react";
import { ATLAS_PALETTE } from "@/styles/atlas-tokens";

interface TopBarProps {
  docTitle: string;
  understoodCount: number;
  totalCount: number;
}

export function TopBar({ docTitle, understoodCount, totalCount }: TopBarProps) {
  return (
    <header
      className="font-atlas-sans flex h-12 shrink-0 items-center justify-between gap-4 border-b px-4 text-sm"
      style={{
        backgroundColor: ATLAS_PALETTE.topBarBg,
        borderColor: ATLAS_PALETTE.topBarBorder,
        color: ATLAS_PALETTE.text,
      }}
    >
      <div className="flex min-w-0 items-center gap-3">
        <span className="font-atlas-serif whitespace-nowrap font-semibold tracking-tight text-[#E8ECF5]">
          Star Atlas
        </span>
        <span
          className="whitespace-nowrap rounded border px-2 py-0.5 text-xs font-medium tabular-nums"
          style={{
            backgroundColor: ATLAS_PALETTE.goldBg,
            borderColor: ATLAS_PALETTE.goldBorder,
            color: ATLAS_PALETTE.gold,
          }}
        >
          {understoodCount} of {totalCount} understood
        </span>
        <div
          className="hidden min-w-0 items-center gap-1.5 rounded border px-2.5 py-1 text-xs md:flex"
          style={{
            backgroundColor: ATLAS_PALETTE.panelSurface,
            borderColor: ATLAS_PALETTE.panelBorder,
            color: ATLAS_PALETTE.textMuted,
          }}
          title="Document Switcher (wired in Step 3)"
        >
          <BookOpen className="h-3.5 w-3.5 shrink-0" />
          <span className="truncate">{docTitle}</span>
        </div>
      </div>

      <nav className="flex shrink-0 items-center gap-1.5 text-xs" aria-label="Atlas controls">
        <button
          type="button"
          className="hidden items-center gap-1 rounded border px-2 py-1 opacity-70 sm:flex"
          style={{
            backgroundColor: ATLAS_PALETTE.panelSurface,
            borderColor: ATLAS_PALETTE.panelBorder,
            color: ATLAS_PALETTE.text,
          }}
          disabled
          title="Search concepts (Step 3)"
        >
          <Search className="h-3.5 w-3.5" />
          Search
        </button>
        <div
          className="hidden overflow-hidden rounded border sm:flex"
          style={{ borderColor: ATLAS_PALETTE.panelBorder }}
        >
          <span
            className="flex items-center gap-1 px-2 py-1 font-medium"
            style={{
              backgroundColor: ATLAS_PALETTE.panelSurface,
              color: ATLAS_PALETTE.text,
            }}
          >
            <Map className="h-3.5 w-3.5" />
            Tower
          </span>
          <span
            className="flex items-center gap-1 px-2 py-1 opacity-55"
            style={{ color: ATLAS_PALETTE.textMuted }}
            title="List view (Step 4)"
          >
            <List className="h-3.5 w-3.5" />
            List
          </span>
        </div>
        <button
          type="button"
          className="hidden items-center gap-1 rounded border px-2 py-1 opacity-70 lg:flex"
          style={{
            backgroundColor: ATLAS_PALETTE.panelSurface,
            borderColor: ATLAS_PALETTE.panelBorder,
            color: ATLAS_PALETTE.text,
          }}
          disabled
          title="Send to phone QR sync (Step 4)"
        >
          <Smartphone className="h-3.5 w-3.5" />
          Send to phone
        </button>
        <button
          type="button"
          className="flex items-center gap-1 rounded border px-2 py-1 opacity-70"
          style={{
            backgroundColor: ATLAS_PALETTE.panelSurface,
            borderColor: ATLAS_PALETTE.panelBorder,
            color: ATLAS_PALETTE.text,
          }}
          disabled
          title="Bring your own API key (Step 3)"
        >
          <KeyRound className="h-3.5 w-3.5" />
          BYOK
        </button>
      </nav>
    </header>
  );
}
