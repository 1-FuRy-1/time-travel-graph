"use client";

import Link from "next/link";
import {
  ArrowLeft,
  BookOpen,
  Cloud,
  CloudOff,
  KeyRound,
  List,
  Loader2,
  Map,
  RefreshCw,
  Search,
} from "lucide-react";
import { ATLAS_PALETTE } from "@/styles/atlas-tokens";

interface TopBarProps {
  docTitle: string;
  understoodCount: number;
  totalCount: number;
  backHref?: string;
  backLabel?: string;
  mode?: "demo" | "drive";
  syncStatus?: "idle" | "syncing" | "synced" | "error";
  isTokenExpired?: boolean;
  onReconnectDrive?: () => void;
  hasGeminiKey?: boolean;
  onOpenKeyModal?: () => void;
}

export function TopBar({
  docTitle,
  understoodCount,
  totalCount,
  backHref,
  backLabel = "Dashboard",
  mode = "demo",
  syncStatus = "idle",
  isTokenExpired = false,
  onReconnectDrive,
  hasGeminiKey = false,
  onOpenKeyModal,
}: TopBarProps) {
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
        {backHref && (
          <Link
            href={backHref}
            className="flex shrink-0 items-center gap-1 rounded border px-2 py-1 text-xs transition-colors hover:opacity-90"
            style={{
              backgroundColor: ATLAS_PALETTE.panelSurface,
              borderColor: ATLAS_PALETTE.panelBorder,
              color: ATLAS_PALETTE.text,
            }}
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">{backLabel}</span>
          </Link>
        )}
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
          title="Search concepts"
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
            title="List view"
          >
            <List className="h-3.5 w-3.5" />
            List
          </span>
        </div>

        {mode === "drive" && (
          isTokenExpired && onReconnectDrive ? (
            <button
              type="button"
              onClick={onReconnectDrive}
              className="flex items-center gap-1 rounded border px-2 py-1 font-medium"
              style={{
                backgroundColor: ATLAS_PALETTE.coralBg,
                borderColor: ATLAS_PALETTE.coralBorder,
                color: ATLAS_PALETTE.coral,
              }}
            >
              <RefreshCw className="h-3.5 w-3.5" />
              Reconnect
            </button>
          ) : (
            <span
              className="hidden items-center gap-1 rounded border px-2 py-1 lg:flex"
              style={{
                backgroundColor: ATLAS_PALETTE.panelSurface,
                borderColor: ATLAS_PALETTE.panelBorder,
                color: syncStatus === "error" ? ATLAS_PALETTE.coral : ATLAS_PALETTE.textMuted,
              }}
              title="Google Drive sync status"
            >
              {syncStatus === "syncing" ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : syncStatus === "error" ? (
                <CloudOff className="h-3.5 w-3.5" />
              ) : (
                <Cloud className="h-3.5 w-3.5" />
              )}
              {syncStatus === "syncing"
                ? "Syncing..."
                : syncStatus === "error"
                  ? "Sync issue"
                  : "Drive synced"}
            </span>
          )
        )}

        {mode === "demo" && (
          <span
            className="hidden items-center gap-1 rounded border px-2 py-1 lg:flex"
            style={{
              backgroundColor: ATLAS_PALETTE.panelSurface,
              borderColor: ATLAS_PALETTE.panelBorder,
              color: ATLAS_PALETTE.textMuted,
            }}
          >
            Demo mode
          </span>
        )}

        {mode === "drive" && onOpenKeyModal ? (
          <button
            type="button"
            onClick={onOpenKeyModal}
            className="flex items-center gap-1 rounded border px-2 py-1 transition-colors"
            style={{
              backgroundColor: hasGeminiKey ? ATLAS_PALETTE.goldBg : ATLAS_PALETTE.panelSurface,
              borderColor: hasGeminiKey ? ATLAS_PALETTE.goldBorder : ATLAS_PALETTE.panelBorder,
              color: hasGeminiKey ? ATLAS_PALETTE.gold : ATLAS_PALETTE.text,
            }}
            title={hasGeminiKey ? "Gemini key verified for this tab" : "Add your free Gemini API key"}
          >
            <KeyRound className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">{hasGeminiKey ? "Key Ready" : "Add Key"}</span>
          </button>
        ) : (
          <Link
            href="/"
            className="flex items-center gap-1 rounded border px-2 py-1 transition-colors"
            style={{
              backgroundColor: ATLAS_PALETTE.goldBg,
              borderColor: ATLAS_PALETTE.goldBorder,
              color: ATLAS_PALETTE.gold,
            }}
          >
            <KeyRound className="h-3.5 w-3.5" />
            Sign In
          </Link>
        )}
      </nav>
    </header>
  );
}
