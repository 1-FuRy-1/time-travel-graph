"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  Folder,
  FolderPlus,
  Pencil,
  Trash2,
} from "lucide-react";
import {
  selectionMatchesKey,
  type FolderListItem,
  type FolderSelection,
} from "@/lib/folder-dashboard";
import {
  clampFrameDelta,
  CONVERGENCE_EPSILON,
  createWheelStepGate,
  dampValue,
  DEFAULT_MOTION_DAMP,
  isVisibleOpacity,
  prefersReducedMotion,
} from "@/lib/motion";
import { SAGE_PALETTE } from "@/styles/sage-tokens";
import type { DriveSubjectFolder } from "@/types/drive";

interface FolderRollProps {
  items: FolderListItem[];
  selection: FolderSelection;
  onSelectFolder: (folderId: string) => void;
  onSelectUngrouped: () => void;
  onCreateFolder: () => void;
  onRenameFolder: (folder: DriveSubjectFolder) => void;
  onDeleteFolder: (folder: DriveSubjectFolder) => void;
}

/**
 * Rolling list of white, lightly tinted rectangles (NOT capsules) for the left half of the dashboard.
 * Follows AGENTS.md motion rules: single rAF loop, frame-rate independent damping, clamped wake
 * delta, zero per-frame React state, single-gesture step gate, stops cleanly when settled,
 * whole-pixel sharp active card, keyboard scrolling (ArrowUp/ArrowDown/Enter/Space), reduced motion.
 */
export function FolderRoll({
  items,
  selection,
  onSelectFolder,
  onSelectUngrouped,
  onCreateFolder,
  onRenameFolder,
  onDeleteFolder,
}: FolderRollProps) {
  const totalItems = items.length;
  const [activeIndex, setActiveIndex] = useState(0);
  const [, setIsCompact] = useState(false);

  const rootRef = useRef<HTMLDivElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const activeIndexRef = useRef(0);
  const targetIndexRef = useRef(0);
  const currentProgressRef = useRef(0);
  const rafIdRef = useRef<number | null>(null);
  const lastWallTimeRef = useRef(0);
  const reducedMotionRef = useRef(false);
  const isCompactRef = useRef(false);

  const cardRefs = useRef<Array<HTMLDivElement | null>>([]);
  const touchStartYRef = useRef<number | null>(null);
  const wheelGateRef = useRef(
    createWheelStepGate({ minDelta: 14, cooldownMs: 360, quietResetMs: 140 })
  );

  // Clamp active index if folders are deleted
  useEffect(() => {
    const maxIdx = Math.max(0, totalItems - 1);
    if (activeIndexRef.current > maxIdx) {
      activeIndexRef.current = maxIdx;
      targetIndexRef.current = maxIdx;
      currentProgressRef.current = maxIdx;
      setActiveIndex(maxIdx);
    }
  }, [totalItems]);

  const applyTransforms = useCallback(
    (progress: number, isSettled: boolean) => {
      const stageEl = stageRef.current;
      const stageW = stageEl ? stageEl.clientWidth : 420;
      const stageH = stageEl ? stageEl.clientHeight : 420;
      const reduced = reducedMotionRef.current;
      const compact = isCompactRef.current;

      const cardW = compact
        ? Math.round(Math.min(stageW * 0.9, 390))
        : Math.round(Math.min(stageW * 0.92, 500));
      const cardH = compact ? 74 : 114;
      const baseLeft = Math.round((stageW - cardW) * 0.5);
      const baseTop = Math.round((stageH - cardH) * 0.5);
      const neighbourScale = compact ? 0.86 : 0.85;
      const minGap = compact ? 10 : 16;
      const slotOffsetY = Math.round(cardH * 0.5 + cardH * neighbourScale * 0.5 + minGap);
      const maxVisibleOffset = compact ? 1.45 : 2.35;

      for (let i = 0; i < totalItems; i++) {
        const el = cardRefs.current[i];
        if (!el) continue;

        const offset = i - progress;
        const absOffset = Math.abs(offset);
        const opacity = Math.max(
          0,
          absOffset <= 1
            ? 1 - absOffset * 0.24
            : absOffset <= 2
              ? 0.76 - (absOffset - 1) * 0.34
              : 0.42 - (absOffset - 2) * 1.1
        );
        const visible = absOffset <= maxVisibleOffset && isVisibleOpacity(opacity);

        if (!visible) {
          el.style.visibility = "hidden";
          el.style.pointerEvents = "none";
          el.style.opacity = "0";
          el.style.willChange = "auto";
          el.style.transform = "none";
          continue;
        }

        const isSettledFront = isSettled && absOffset < 0.0005;
        const scale = reduced
          ? absOffset < 0.35
            ? 1
            : neighbourScale
          : Math.max(
              neighbourScale * 0.92,
              1 - Math.min(absOffset, 1.8) * (1 - neighbourScale) * 0.65
            );
        const ty = offset * slotOffsetY;

        el.style.width = `${cardW}px`;
        el.style.height = `${cardH}px`;
        el.style.left = `${baseLeft}px`;
        el.style.top = `${baseTop}px`;
        el.style.visibility = "visible";
        el.style.pointerEvents = "auto";
        el.style.zIndex = String(100 - Math.round(absOffset * 20));

        if (isSettledFront) {
          el.style.willChange = "auto";
          el.style.transform = "none";
          el.style.opacity = "";
        } else if (isSettled) {
          el.style.willChange = "auto";
          el.style.transform = `translateY(${Math.round(ty)}px) scale(${scale.toFixed(4)})`;
          el.style.opacity = opacity.toFixed(3);
        } else {
          el.style.willChange = "transform, opacity";
          el.style.transform = `translate3d(0, ${ty.toFixed(2)}px, 0) scale(${scale.toFixed(4)})`;
          el.style.opacity = opacity.toFixed(3);
        }
      }
    },
    [totalItems]
  );

  const startLoop = useCallback(() => {
    if (rafIdRef.current !== null) return;
    lastWallTimeRef.current = 0;

    const tick = () => {
      const nowMs = performance.now();
      const elapsedMs = lastWallTimeRef.current > 0 ? nowMs - lastWallTimeRef.current : 16.67;
      lastWallTimeRef.current = nowMs;

      const delta = clampFrameDelta(elapsedMs);
      const target = targetIndexRef.current;

      if (reducedMotionRef.current) {
        currentProgressRef.current = target;
      } else {
        currentProgressRef.current = dampValue(
          currentProgressRef.current,
          target,
          DEFAULT_MOTION_DAMP,
          delta
        );
      }

      if (Math.abs(target - currentProgressRef.current) < CONVERGENCE_EPSILON) {
        currentProgressRef.current = target;
        applyTransforms(target, true);
        rafIdRef.current = null;
        return;
      }

      applyTransforms(currentProgressRef.current, false);
      rafIdRef.current = window.requestAnimationFrame(tick);
    };

    rafIdRef.current = window.requestAnimationFrame(tick);
  }, [applyTransforms]);

  const stepTo = useCallback(
    (nextIndex: number) => {
      const clamped = Math.max(0, Math.min(totalItems - 1, nextIndex));
      targetIndexRef.current = clamped;
      if (clamped !== activeIndexRef.current) {
        activeIndexRef.current = clamped;
        setActiveIndex(clamped);
      }
      startLoop();
    },
    [startLoop, totalItems]
  );

  useEffect(() => {
    const syncEnv = () => {
      isCompactRef.current = window.innerWidth < 768;
      setIsCompact(isCompactRef.current);
      applyTransforms(currentProgressRef.current, rafIdRef.current === null);
    };
    syncEnv();

    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    reducedMotionRef.current = prefersReducedMotion();
    const onMq = () => {
      reducedMotionRef.current = mq.matches;
      applyTransforms(currentProgressRef.current, rafIdRef.current === null);
    };
    mq.addEventListener("change", onMq);
    window.addEventListener("resize", syncEnv, { passive: true });

    const stageEl = stageRef.current;
    const ro =
      typeof ResizeObserver !== "undefined" && stageEl
        ? new ResizeObserver(() => {
            applyTransforms(currentProgressRef.current, rafIdRef.current === null);
          })
        : null;
    if (ro && stageEl) ro.observe(stageEl);

    return () => {
      ro?.disconnect();
      mq.removeEventListener("change", onMq);
      window.removeEventListener("resize", syncEnv);
      if (rafIdRef.current !== null) {
        window.cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = null;
      }
    };
  }, [applyTransforms]);

  useEffect(() => {
    applyTransforms(currentProgressRef.current, rafIdRef.current === null);
  }, [activeIndex, totalItems, applyTransforms]);

  const activateItem = useCallback(
    (item: FolderListItem, idx: number) => {
      stepTo(idx);
      if (item.kind === "folder") {
        onSelectFolder(item.folder.id);
      } else if (item.kind === "ungrouped") {
        onSelectUngrouped();
      } else {
        onCreateFolder();
      }
    },
    [onCreateFolder, onSelectFolder, onSelectUngrouped, stepTo]
  );

  const handleWheel = (e: React.WheelEvent) => {
    if (document.body.dataset.modalOpen === "true") return;
    if (totalItems <= 1) return;
    const step = wheelGateRef.current.consume(e.deltaY, performance.now());
    if (step !== 0) {
      stepTo(targetIndexRef.current + step);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (document.body.dataset.modalOpen === "true") return;
    const target = e.target as HTMLElement | null;
    if (target?.tagName === "INPUT" || target?.tagName === "TEXTAREA") return;

    if (e.key === "ArrowDown") {
      e.preventDefault();
      stepTo(targetIndexRef.current + 1);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      stepTo(targetIndexRef.current - 1);
    } else if (e.key === "Enter" || e.key === " ") {
      // Let inner Rename/Delete buttons handle their own activation
      if (target && target !== rootRef.current && target.closest("button[data-folder-action]")) {
        return;
      }
      const current = items[targetIndexRef.current];
      if (current) {
        e.preventDefault();
        activateItem(current, targetIndexRef.current);
      }
    }
  };

  const handleTouchStart = (e: React.TouchEvent) => {
    touchStartYRef.current = e.touches[0]?.clientY ?? null;
  };

  const handleTouchEnd = (e: React.TouchEvent) => {
    if (touchStartYRef.current === null) return;
    const dy = (e.changedTouches[0]?.clientY ?? touchStartYRef.current) - touchStartYRef.current;
    touchStartYRef.current = null;
    if (Math.abs(dy) > 28) {
      stepTo(targetIndexRef.current + (dy < 0 ? 1 : -1));
    }
  };

  return (
    <div
      ref={rootRef}
      tabIndex={0}
      role="listbox"
      aria-label="Folders"
      onWheel={handleWheel}
      onKeyDown={handleKeyDown}
      onTouchStart={handleTouchStart}
      onTouchEnd={handleTouchEnd}
      className="font-sage relative flex h-full w-full flex-col items-center justify-center overflow-hidden px-4 outline-none focus-visible:ring-1 focus-visible:ring-[#141812]/30 sm:px-6"
    >
      <div className="mb-1 flex w-[90%] max-w-[390px] items-center justify-between pt-2 md:w-[92%] md:max-w-[500px]">
        <span
          className="text-[11px] font-semibold tracking-[0.1em] uppercase md:text-[20px] md:tracking-[0.06em]"
          style={{ color: SAGE_PALETTE.inkMuted }}
        >
          Folders
        </span>
        {totalItems > 1 && (
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => stepTo(targetIndexRef.current - 1)}
              disabled={activeIndex <= 0}
              className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-md border border-white/80 bg-white/60 transition-colors hover:bg-[#D4F57A]/65 disabled:opacity-30"
              style={{ color: SAGE_PALETTE.ink }}
              aria-label="Previous folder"
            >
              <ArrowUp className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => stepTo(targetIndexRef.current + 1)}
              disabled={activeIndex >= totalItems - 1}
              className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-md border border-white/80 bg-white/60 transition-colors hover:bg-[#D4F57A]/65 disabled:opacity-30"
              style={{ color: SAGE_PALETTE.ink }}
              aria-label="Next folder"
            >
              <ArrowDown className="h-3.5 w-3.5" />
            </button>
          </div>
        )}
      </div>

      <div ref={stageRef} className="relative min-h-[190px] w-full flex-1 md:max-h-[600px]">
        {items.map((item, idx) => {
          const isSelected = selectionMatchesKey(selection, item.key);
          const isFocused = idx === activeIndex;
          const isCreate = item.kind === "create";
          const isUngrouped = item.kind === "ungrouped";

          // White, lightly tinted rectangles (explicitly NOT capsules)
          const bg = isCreate
            ? "linear-gradient(155deg, rgba(242,250,224,0.92) 0%, rgba(255,255,255,0.88) 100%)"
            : isSelected
              ? "linear-gradient(155deg, rgba(255,255,255,0.98) 0%, rgba(235,248,204,0.92) 100%)"
              : isUngrouped
                ? "linear-gradient(155deg, rgba(247,249,245,0.94) 0%, rgba(238,243,234,0.88) 100%)"
                : "linear-gradient(155deg, rgba(255,255,255,0.96) 0%, rgba(242,248,236,0.9) 100%)";

          return (
            <div
              key={item.key}
              ref={(el) => {
                cardRefs.current[idx] = el;
              }}
              role="option"
              aria-selected={isSelected}
              onClick={() => activateItem(item, idx)}
              className="absolute flex cursor-pointer items-center justify-between gap-3 rounded-xl border px-4 py-3 text-left transition-colors md:px-6 md:py-4"
              style={{
                background: bg,
                borderColor: isSelected
                  ? SAGE_PALETTE.ink
                  : isCreate
                    ? "rgba(155, 198, 70, 0.55)"
                    : "rgba(20, 24, 18, 0.14)",
                boxShadow: isFocused
                  ? "0 12px 26px -18px rgba(20,24,18,0.34), inset 0 1px 0 rgba(255,255,255,0.95)"
                  : "0 6px 14px -12px rgba(20,24,18,0.18), inset 0 1px 0 rgba(255,255,255,0.85)",
                color: SAGE_PALETTE.ink,
              }}
            >
              <div className="flex min-w-0 items-center gap-3 md:gap-4">
                <span
                  className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border md:h-11 md:w-11"
                  style={{
                    backgroundColor: isCreate
                      ? SAGE_PALETTE.lime
                      : isSelected
                        ? "rgba(212, 245, 122, 0.55)"
                        : "rgba(20, 24, 18, 0.04)",
                    borderColor: isCreate ? "rgba(20,24,18,0.12)" : "rgba(20,24,18,0.08)",
                    color: SAGE_PALETTE.ink,
                  }}
                >
                  {isCreate ? (
                    <FolderPlus className="h-4 w-4 md:h-5 md:w-5" />
                  ) : (
                    <Folder className="h-4 w-4 md:h-5 md:w-5" />
                  )}
                </span>
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="truncate text-sm font-semibold tracking-tight sm:text-[15px] md:text-[17px]">
                      {item.kind === "folder" ? item.folder.name : item.label}
                    </span>
                    {isSelected && (
                      <span
                        aria-hidden="true"
                        className="inline-block h-1.5 w-1.5 shrink-0 rounded-full"
                        style={{ backgroundColor: SAGE_PALETTE.ink }}
                      />
                    )}
                  </div>
                  <div
                    className="mt-0.5 text-[11px] tabular-nums md:text-[13px]"
                    style={{ color: SAGE_PALETTE.inkMuted }}
                  >
                    {item.kind === "create"
                      ? "Add a subject folder in Drive"
                      : item.kind === "ungrouped"
                        ? `${item.graphCount} graph${item.graphCount === 1 ? "" : "s"} · Main folder`
                        : `${item.graphCount} graph${item.graphCount === 1 ? "" : "s"}`}
                  </div>
                </div>
              </div>

              {item.kind === "folder" && (
                <div className="flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    data-folder-action="rename"
                    onClick={(e) => {
                      e.stopPropagation();
                      onRenameFolder(item.folder);
                    }}
                    className="cursor-pointer rounded-md p-1.5 opacity-55 transition-opacity hover:bg-black/5 hover:opacity-100"
                    style={{ color: SAGE_PALETTE.ink }}
                    title={`Rename ${item.folder.name}`}
                    aria-label={`Rename ${item.folder.name}`}
                  >
                    <Pencil className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    data-folder-action="delete"
                    onClick={(e) => {
                      e.stopPropagation();
                      onDeleteFolder(item.folder);
                    }}
                    className="cursor-pointer rounded-md p-1.5 opacity-55 transition-opacity hover:bg-black/5 hover:opacity-100"
                    style={{ color: SAGE_PALETTE.error }}
                    title={`Delete ${item.folder.name}`}
                    aria-label={`Delete ${item.folder.name}`}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
