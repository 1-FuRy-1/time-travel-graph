"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowRight,
  ArrowUp,
  ExternalLink,
  FileText,
  FolderInput,
  Paperclip,
  Plus,
  Trash2,
} from "lucide-react";
import { BracketButton } from "@/components/ui/BracketButton";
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
import type { DriveIndexGraphEntry } from "@/types/drive";

interface DashboardDeckProps {
  graphs: DriveIndexGraphEntry[];
  onOpenGraph: (graphId: string) => void;
  onAttachPdf: (entry: DriveIndexGraphEntry) => void;
  onMoveGraph?: (entry: DriveIndexGraphEntry) => void;
  onDeleteGraph: (entry: DriveIndexGraphEntry) => void;
  onCreateNew: () => void;
  /** Smaller capsule sizing for the split folder dashboard's right half. */
  compact?: boolean;
  /** Hide the "Create a new graph" capsule inside "Ungrouped". */
  canCreateNew?: boolean;
  /** Scope wheel/arrow events to this container when rendered beside FolderRoll. */
  keyboardScope?: "window" | "container";
}

/**
 * Vertical-roll rounded glass capsule dashboard deck.
 * - Previous graph: smaller capsule above center
 * - Active graph: large rounded glass capsule in center
 * - Next graph (or "Create a new graph"): smaller capsule below center
 * Follows AGENTS.md motion rules: single rAF loop, frame-rate independent damping,
 * clamped wake delta, zero per-frame React state, single-gesture step gate,
 * stops cleanly once settled, skips hidden cards, respects reduced motion.
 */
export function DashboardDeck({
  graphs,
  onOpenGraph,
  onAttachPdf,
  onMoveGraph,
  onDeleteGraph,
  onCreateNew,
  compact = false,
  canCreateNew = true,
  keyboardScope = "window",
}: DashboardDeckProps) {
  // Last capsule is "Create a new graph" only when creation is allowed (subject folders)
  const totalCards = canCreateNew ? graphs.length + 1 : graphs.length;

  const [activeIndex, setActiveIndex] = useState(0);
  const [isCompactViewport, setIsCompactViewport] = useState(false);

  const rootRef = useRef<HTMLDivElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const stageSizeRef = useRef({ width: compact ? 480 : 680, height: compact ? 500 : 640 });
  const activeIndexRef = useRef(0);
  const targetIndexRef = useRef(0);
  const currentProgressRef = useRef(0);
  const rafIdRef = useRef<number | null>(null);
  const lastWallTimeRef = useRef(0);
  const reducedMotionRef = useRef(false);
  const isCompactRef = useRef(compact);

  const cardRefs = useRef<Array<HTMLDivElement | null>>([]);
  const detailRefs = useRef<Array<HTMLDivElement | null>>([]);
  const previewRefs = useRef<Array<HTMLDivElement | null>>([]);
  const counterRef = useRef<HTMLSpanElement | null>(null);
  const touchStartYRef = useRef<number | null>(null);
  const touchStartXRef = useRef<number | null>(null);
  const wheelGateRef = useRef(
    createWheelStepGate({ minDelta: 16, cooldownMs: 420, quietResetMs: 160 })
  );

  // Clamp index if a graph is removed
  useEffect(() => {
    const maxIdx = Math.max(0, totalCards - 1);
    if (activeIndexRef.current > maxIdx) {
      activeIndexRef.current = maxIdx;
      targetIndexRef.current = maxIdx;
      currentProgressRef.current = maxIdx;
      setActiveIndex(maxIdx);
    }
  }, [totalCards]);

  const applyCardTransforms = useCallback(
    (progress: number, isSettled: boolean) => {
      const reduced = reducedMotionRef.current;
      const compact = isCompactRef.current;

      const stageEl = stageRef.current;
      const stageW = stageEl ? stageEl.clientWidth : stageSizeRef.current.width;
      const stageH = stageEl ? stageEl.clientHeight : stageSizeRef.current.height;
      stageSizeRef.current = { width: stageW, height: stageH };

      // Lay every card out at the FULL final front-card size (whole pixels, never scaled up!)
      const cardW = Math.round(Math.min(stageW * (compact ? 0.92 : 0.94), compact ? 460 : 620));
      const cardH = compact ? 212 : 272;
      const baseLeft = Math.round((stageW - cardW) * 0.5);
      const baseTop = Math.round((stageH - cardH) * 0.5);

      // Neighbours scale DOWN from the final card size and sit strictly outside the front card bounds
      // so nothing ever overlaps or bleeds through behind Open / Attach PDF / the title.
      const baseNeighbourScale = compact ? 0.5 : 0.56;
      const tightScale = stageH < (compact ? 500 : 630)
        ? Math.max(0.42, (stageH - cardH - 44) / (2 * cardH))
        : baseNeighbourScale;
      const neighbourScale = Math.min(baseNeighbourScale, tightScale);
      const minGap = compact ? 14 : 20;
      const slotOffsetY = Math.round(cardH * 0.5 + cardH * neighbourScale * 0.5 + minGap);

      if (counterRef.current) {
        const displayIdx = Math.min(totalCards, Math.max(1, Math.round(progress) + 1));
        counterRef.current.textContent = `${String(displayIdx).padStart(2, "0")} / ${String(
          totalCards
        ).padStart(2, "0")}`;
      }

      for (let i = 0; i < totalCards; i++) {
        const el = cardRefs.current[i];
        if (!el) continue;

        const offset = i - progress; // -1 = above, 0 = center, +1 = below
        const absOffset = Math.abs(offset);

        const opacity = Math.max(
          0,
          absOffset <= 1 ? 1 - absOffset * 0.22 : 0.78 - (absOffset - 1) * 2.2
        );
        const visible = absOffset <= 1.38 && isVisibleOpacity(opacity);

        if (!visible) {
          el.style.visibility = "hidden";
          el.style.pointerEvents = "none";
          el.style.opacity = "0";
          el.style.willChange = "auto";
          el.style.transform = "none";
          continue;
        }

        const isCenter = absOffset < 0.36;
        const isSettledFront = isSettled && absOffset < 0.0005;

        const scale = reduced
          ? isCenter
            ? 1
            : neighbourScale
          : Math.max(neighbourScale * 0.92, 1 - absOffset * (1 - neighbourScale));
        const ty = Math.sign(offset) * Math.min(absOffset, 1.35) * slotOffsetY;

        el.style.width = `${cardW}px`;
        el.style.height = `${cardH}px`;
        el.style.left = `${baseLeft}px`;
        el.style.top = `${baseTop}px`;
        el.style.visibility = "visible";
        el.style.pointerEvents = "auto";
        el.style.zIndex = String(100 - Math.round(absOffset * 20));

        if (isSettledFront) {
          // Settled front card: scale 1, whole-pixel left/top, zero 3D transform, zero will-change, full opacity
          el.style.willChange = "auto";
          el.style.transform = "none";
          el.style.opacity = "";
        } else if (isSettled) {
          // Settled neighbours: whole-pixel 2D offset only, no permanent 3D/will-change layer
          el.style.willChange = "auto";
          el.style.transform = `translateY(${Math.round(ty)}px) scale(${scale.toFixed(4)})`;
          el.style.opacity = opacity.toFixed(3);
        } else {
          // Actively rolling: temporary GPU layer relative to final full card size
          el.style.willChange = "transform, opacity";
          el.style.transform = `translate3d(0, ${ty.toFixed(2)}px, 0) scale(${scale.toFixed(4)})`;
          el.style.opacity = opacity.toFixed(3);
        }

        // Cross-fade full details (center) vs compact preview label (top/bottom) from same progress
        const detailEl = detailRefs.current[i];
        const previewEl = previewRefs.current[i];

        if (isSettledFront) {
          if (detailEl) {
            detailEl.style.opacity = "";
            detailEl.style.visibility = "visible";
            detailEl.style.pointerEvents = "auto";
          }
          if (previewEl) {
            previewEl.style.opacity = "0";
            previewEl.style.visibility = "hidden";
            previewEl.style.pointerEvents = "none";
          }
        } else if (isSettled) {
          if (detailEl) {
            detailEl.style.opacity = "0";
            detailEl.style.visibility = "hidden";
            detailEl.style.pointerEvents = "none";
          }
          if (previewEl) {
            previewEl.style.opacity = "";
            previewEl.style.visibility = "visible";
            previewEl.style.pointerEvents = "auto";
          }
        } else {
          const detailOpacity = Math.max(0, Math.min(1, 1 - absOffset * 2.15));
          const previewOpacity = Math.max(0, Math.min(1, (absOffset - 0.18) * 2.0));
          if (detailEl) {
            detailEl.style.visibility = detailOpacity > 0.01 ? "visible" : "hidden";
            detailEl.style.opacity = detailOpacity.toFixed(3);
            detailEl.style.pointerEvents = isCenter ? "auto" : "none";
          }
          if (previewEl) {
            previewEl.style.visibility = previewOpacity > 0.01 ? "visible" : "hidden";
            previewEl.style.opacity = previewOpacity.toFixed(3);
            previewEl.style.pointerEvents = isCenter ? "none" : "auto";
          }
        }
      }
    },
    [totalCards]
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
        applyCardTransforms(target, true);
        rafIdRef.current = null;
        return; // Stop cleanly once settled (0% GPU idle, crisp native raster)
      }

      applyCardTransforms(currentProgressRef.current, false);
      rafIdRef.current = window.requestAnimationFrame(tick);
    };

    rafIdRef.current = window.requestAnimationFrame(tick);
  }, [applyCardTransforms]);

  const stepTo = useCallback(
    (nextIndex: number) => {
      const clamped = Math.max(0, Math.min(totalCards - 1, nextIndex));
      targetIndexRef.current = clamped;
      if (clamped !== activeIndexRef.current) {
        activeIndexRef.current = clamped;
        setActiveIndex(clamped);
      }
      startLoop();
    },
    [startLoop, totalCards]
  );

  useEffect(() => {
    const syncEnv = () => {
      const mobile = window.innerWidth < 768;
      isCompactRef.current = compact || mobile;
      setIsCompactViewport(mobile);
      applyCardTransforms(currentProgressRef.current, rafIdRef.current === null);
    };
    syncEnv();

    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    reducedMotionRef.current = prefersReducedMotion();
    const onMq = () => {
      reducedMotionRef.current = mq.matches;
      applyCardTransforms(currentProgressRef.current, rafIdRef.current === null);
    };
    mq.addEventListener("change", onMq);
    window.addEventListener("resize", syncEnv, { passive: true });

    const stageEl = stageRef.current;
    const ro =
      typeof ResizeObserver !== "undefined" && stageEl
        ? new ResizeObserver(() => {
            applyCardTransforms(currentProgressRef.current, rafIdRef.current === null);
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
  }, [applyCardTransforms]);

  useEffect(() => {
    applyCardTransforms(currentProgressRef.current, rafIdRef.current === null);
  }, [activeIndex, totalCards, applyCardTransforms]);

  useEffect(() => {
    if (keyboardScope !== "window") return;
    const wheelGate = wheelGateRef.current;

    const onWheel = (e: WheelEvent) => {
      if (document.body.dataset.modalOpen === "true") return;
      const target = e.target as HTMLElement | null;
      if (target?.closest('[role="dialog"]') || target?.closest('[data-scrollable="true"]')) {
        return;
      }
      if (totalCards <= 1) return;

      const step = wheelGate.consume(e.deltaY, performance.now());
      if (step !== 0) {
        stepTo(targetIndexRef.current + step);
      }
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (document.body.dataset.modalOpen === "true") return;
      const target = e.target as HTMLElement | null;
      if (
        target?.tagName === "INPUT" ||
        target?.tagName === "TEXTAREA" ||
        target?.closest('[role="dialog"]')
      ) {
        return;
      }
      if (e.key === "ArrowDown" || e.key === "ArrowRight") {
        e.preventDefault();
        stepTo(targetIndexRef.current + 1);
      } else if (e.key === "ArrowUp" || e.key === "ArrowLeft") {
        e.preventDefault();
        stepTo(targetIndexRef.current - 1);
      }
    };

    window.addEventListener("wheel", onWheel, { passive: true });
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("wheel", onWheel);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [keyboardScope, stepTo, totalCards]);

  const handleContainerWheel = (e: React.WheelEvent) => {
    if (keyboardScope !== "container") return;
    if (document.body.dataset.modalOpen === "true") return;
    if (totalCards <= 1) return;
    const step = wheelGateRef.current.consume(e.deltaY, performance.now());
    if (step !== 0) {
      stepTo(targetIndexRef.current + step);
    }
  };

  const handleContainerKeyDown = (e: React.KeyboardEvent) => {
    if (keyboardScope !== "container") return;
    if (document.body.dataset.modalOpen === "true") return;
    const target = e.target as HTMLElement | null;
    if (target?.tagName === "INPUT" || target?.tagName === "TEXTAREA") return;
    if (e.key === "ArrowDown" || e.key === "ArrowRight") {
      e.preventDefault();
      stepTo(targetIndexRef.current + 1);
    } else if (e.key === "ArrowUp" || e.key === "ArrowLeft") {
      e.preventDefault();
      stepTo(targetIndexRef.current - 1);
    }
  };

  const handleTouchStart = (e: React.TouchEvent) => {
    if (document.body.dataset.modalOpen === "true") return;
    touchStartYRef.current = e.touches[0]?.clientY ?? null;
    touchStartXRef.current = e.touches[0]?.clientX ?? null;
  };

  const handleTouchEnd = (e: React.TouchEvent) => {
    if (document.body.dataset.modalOpen === "true") return;
    if (touchStartYRef.current === null || touchStartXRef.current === null) return;
    const dy = (e.changedTouches[0]?.clientY ?? touchStartYRef.current) - touchStartYRef.current;
    const dx = (e.changedTouches[0]?.clientX ?? touchStartXRef.current) - touchStartXRef.current;
    touchStartYRef.current = null;
    touchStartXRef.current = null;
    const dominant = Math.abs(dy) >= Math.abs(dx) ? dy : dx;
    if (Math.abs(dominant) > 38) {
      stepTo(targetIndexRef.current + (dominant < 0 ? 1 : -1));
    }
  };

  const isSmallCard = compact || isCompactViewport;

  return (
    <div
      ref={rootRef}
      tabIndex={keyboardScope === "container" ? 0 : undefined}
      onWheel={handleContainerWheel}
      onKeyDown={handleContainerKeyDown}
      className="font-sage relative flex h-full w-full items-center justify-center overflow-hidden px-3 outline-none focus-visible:ring-1 focus-visible:ring-[#141812]/30 sm:px-6"
      onTouchStart={handleTouchStart}
      onTouchEnd={handleTouchEnd}
    >
      {/* Soft luminous lime/sage shapes behind the glass stack so glass material reads clearly (zero live blur) */}
      <div aria-hidden="true" className="pointer-events-none absolute inset-0 overflow-hidden">
        <div
          className="absolute top-[16%] left-[22%] h-64 w-64 rounded-full sm:h-80 sm:w-80"
          style={{
            background:
              "radial-gradient(circle, rgba(212,245,122,0.78) 0%, rgba(212,245,122,0.28) 46%, rgba(212,245,122,0) 74%)",
          }}
        />
        <div
          className="absolute right-[18%] bottom-[12%] h-72 w-72 rounded-full sm:h-96 sm:w-96"
          style={{
            background:
              "radial-gradient(circle, rgba(182,226,104,0.68) 0%, rgba(212,245,122,0.22) 50%, rgba(212,245,122,0) 76%)",
          }}
        />
        <div
          className="absolute top-1/2 left-1/2 h-[340px] w-[580px] -translate-x-1/2 -translate-y-1/2 -rotate-12 rounded-full"
          style={{
            background:
              "linear-gradient(90deg, rgba(212,245,122,0.34) 0%, rgba(255,255,255,0.45) 50%, rgba(164,210,122,0.28) 100%)",
          }}
        />
      </div>

      {/* Vertical roll capsule stack — renders active card & immediate neighbours (±1) */}
      <div ref={stageRef} className="relative h-full max-h-[680px] w-full max-w-[680px]">
        {Array.from({ length: totalCards }).map((_, idx) => {
          if (Math.abs(idx - activeIndex) > 1) return null;

          const isCreateCard = canCreateNew && idx === graphs.length;
          const entry = !isCreateCard ? graphs[idx] : null;
          const pct =
            entry && entry.nodeCount > 0
              ? Math.round((entry.understoodCount / entry.nodeCount) * 100)
              : 0;

          return (
            <div
              key={entry ? entry.id : "__create-new__"}
              ref={(el) => {
                cardRefs.current[idx] = el;
              }}
              className="absolute"
              style={{
                width: compact ? "min(92%, 460px)" : "min(94vw, 620px)",
                height: compact ? "212px" : isSmallCard ? "264px" : "272px",
              }}
            >
              {/* Glass capsule shell (matches reference rounded pill + bright double rim + diagonal sheen) */}
              <div
                className={`relative h-full w-full overflow-hidden ${compact ? "rounded-[74px] sm:rounded-[92px]" : "rounded-[88px] sm:rounded-[116px]"}`}
                style={{
                  background: isCreateCard
                    ? "linear-gradient(155deg, rgba(232,248,184,0.62) 0%, rgba(255,255,255,0.46) 52%, rgba(212,245,122,0.34) 100%)"
                    : "linear-gradient(155deg, rgba(255,255,255,0.58) 0%, rgba(242,248,238,0.42) 55%, rgba(220,238,194,0.32) 100%)",
                  border: "1.5px solid rgba(255,255,255,0.88)",
                  boxShadow:
                    "0 0 0 1px rgba(20,24,18,0.14), inset 0 1.5px 2px rgba(255,255,255,0.95), inset 0 -2px 6px rgba(20,24,18,0.06), inset 0 0 28px rgba(255,255,255,0.38), 0 26px 52px -26px rgba(20,24,18,0.26)",
                }}
              >
                {/* Soft diagonal top-half glass reflection band (zero live blur) */}
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-0"
                  style={{
                    background:
                      "linear-gradient(170deg, rgba(255,255,255,0.58) 0%, rgba(255,255,255,0.16) 44%, rgba(255,255,255,0) 44.6%)",
                  }}
                />

                {/* Subtle bright rim glints echoing the reference capsule */}
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute top-[18%] left-[12%] h-1.5 w-1.5 rounded-full bg-white/95"
                  style={{ boxShadow: "0 0 8px 2px rgba(255,255,255,0.9)" }}
                />
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute right-[12%] bottom-[18%] h-1 w-1 rounded-full bg-white/90"
                  style={{ boxShadow: "0 0 6px 2px rgba(255,255,255,0.85)" }}
                />

                {/* Compact preview overlay shown when capsule sits above/below center */}
                <div
                  ref={(el) => {
                    previewRefs.current[idx] = el;
                  }}
                  onClick={() => stepTo(idx)}
                  role="button"
                  tabIndex={idx === activeIndex ? -1 : 0}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      stepTo(idx);
                    }
                  }}
                  className="absolute inset-0 flex cursor-pointer items-center justify-center px-12 text-center"
                  style={{ opacity: idx === activeIndex ? 0 : 1 }}
                >
                  {isCreateCard ? (
                    <div className="flex items-center gap-3">
                      <span
                        className="flex h-10 w-10 items-center justify-center rounded-full"
                        style={{ backgroundColor: SAGE_PALETTE.lime }}
                      >
                        <Plus className="h-5 w-5" style={{ color: SAGE_PALETTE.ink }} />
                      </span>
                      <span className="text-xl font-semibold tracking-tight" style={{ color: SAGE_PALETTE.ink }}>
                        Create a new graph
                      </span>
                    </div>
                  ) : (
                    entry && (
                      <div className="flex flex-col items-center gap-1">
                        <span
                          className="line-clamp-1 text-2xl font-semibold tracking-tight"
                          style={{ color: SAGE_PALETTE.ink }}
                        >
                          {entry.title}
                        </span>
                        <span
                          className="text-sm font-medium tabular-nums"
                          style={{ color: SAGE_PALETTE.inkSoft }}
                        >
                          {entry.nodeCount} concepts · {pct}% understood
                        </span>
                      </div>
                    )
                  )}
                </div>

                {/* Full active card content (cross-fades cleanly in the center slot) */}
                <div
                  ref={(el) => {
                    detailRefs.current[idx] = el;
                  }}
                  className={`relative flex h-full w-full flex-col justify-between ${compact ? "px-8 py-5 sm:px-11 sm:py-5" : "px-10 py-6 sm:px-14 sm:py-7"}`}
                  style={{
                    opacity: idx === activeIndex ? undefined : 0,
                    visibility: idx === activeIndex ? "visible" : "hidden",
                  }}
                >
                  {isCreateCard ? (
                    <div className={`flex h-full flex-col items-center justify-center text-center ${compact ? "gap-3" : "gap-5"}`}>
                      <span
                        className={`flex items-center justify-center rounded-full border border-white/80 ${compact ? "h-9 w-9" : "h-12 w-12"}`}
                        style={{ backgroundColor: SAGE_PALETTE.lime }}
                      >
                        <Plus className={compact ? "h-4 w-4" : "h-6 w-6"} style={{ color: SAGE_PALETTE.ink }} />
                      </span>
                      <div className="space-y-1">
                        <h2
                          className={`font-semibold tracking-[-0.02em] ${compact ? "text-xl" : "text-2xl sm:text-3xl"}`}
                          style={{ color: SAGE_PALETTE.ink }}
                        >
                          Create a new graph
                        </h2>
                        <p className={compact ? "text-xs" : "text-xs sm:text-sm"} style={{ color: SAGE_PALETTE.inkSoft }}>
                          Upload a PDF or scanned notes to build a prerequisite map.
                        </p>
                      </div>
                      <BracketButton variant="primary" size={compact ? "sm" : "md"} onClick={onCreateNew}>
                        <Plus className="h-4 w-4" />
                        Create a new graph
                      </BracketButton>
                    </div>
                  ) : (
                    entry && (
                      <>
                        {/* Top row: title + delete */}
                        <div className="flex items-start justify-between gap-3">
                          <div className="min-w-0">
                            <h2
                              className={`truncate font-semibold tracking-[-0.025em] ${compact ? "text-xl sm:text-[22px]" : "text-2xl sm:text-[28px]"}`}
                              style={{ color: SAGE_PALETTE.ink }}
                            >
                              {entry.title}
                            </h2>
                            <div
                              className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-xs font-medium tabular-nums"
                              style={{ color: SAGE_PALETTE.inkSoft }}
                            >
                              <span>{entry.nodeCount} concepts</span>
                              <span aria-hidden="true">·</span>
                              <span>
                                {entry.understoodCount} / {entry.nodeCount} understood ({pct}%)
                              </span>
                            </div>
                          </div>

                          <button
                            type="button"
                            onClick={() => onDeleteGraph(entry)}
                            className="shrink-0 rounded-full p-2 opacity-50 transition-opacity hover:opacity-100"
                            style={{ color: SAGE_PALETTE.ink }}
                            title="Delete graph"
                            aria-label={`Delete ${entry.title}`}
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
                        </div>

                        {/* Middle: thin progress bar + source PDFs with pages & Drive link */}
                        <div className="space-y-3">
                          <div
                            className="h-1.5 w-full overflow-hidden rounded-full"
                            style={{ backgroundColor: "rgba(20, 24, 18, 0.1)" }}
                          >
                            <div
                              className="h-full rounded-full transition-all duration-300"
                              style={{ width: `${pct}%`, backgroundColor: SAGE_PALETTE.ink }}
                            />
                          </div>

                          {entry.sourcePdfs.length > 0 && (
                            <div className="flex max-h-[62px] flex-wrap items-center gap-1.5 overflow-y-auto pr-1">
                              {entry.sourcePdfs.map((pdf) => (
                                <a
                                  key={pdf.sourceId}
                                  href={`https://drive.google.com/file/d/${encodeURIComponent(
                                    pdf.driveFileId
                                  )}/view`}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="inline-flex items-center gap-1.5 rounded-full border border-white/80 bg-white/55 px-2.5 py-1 text-[11px] font-medium transition-colors hover:bg-[#D4F57A]/70"
                                  style={{ color: SAGE_PALETTE.ink }}
                                  title={`Open ${pdf.fileName} in Google Drive`}
                                >
                                  <FileText className="h-3 w-3 shrink-0 opacity-70" />
                                  <span className="max-w-[140px] truncate">{pdf.fileName}</span>
                                  {pdf.pageRange && (
                                    <span className="tabular-nums opacity-65">
                                      p.{pdf.pageRange.startPage}–{pdf.pageRange.endPage}
                                    </span>
                                  )}
                                  <ExternalLink className="h-2.5 w-2.5 shrink-0 opacity-60" />
                                </a>
                              ))}
                            </div>
                          )}
                        </div>

                        {/* Bottom actions */}
                        <div className="flex flex-wrap items-center gap-2">
                          <BracketButton
                            variant="primary"
                            size="sm"
                            onClick={() => onOpenGraph(entry.id)}
                          >
                            Open
                            <ArrowRight className="h-3.5 w-3.5" />
                          </BracketButton>
                          <BracketButton
                            variant="secondary"
                            size="sm"
                            onClick={() => onAttachPdf(entry)}
                          >
                            <Paperclip className="h-3.5 w-3.5" />
                            Attach PDF
                          </BracketButton>
                          {onMoveGraph && (
                            <BracketButton
                              variant="ghost"
                              size="sm"
                              onClick={() => onMoveGraph(entry)}
                            >
                              <FolderInput className="h-3.5 w-3.5" />
                              Move
                            </BracketButton>
                          )}
                        </div>
                      </>
                    )
                  )}
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {/* Minimal vertical roll controls along right edge */}
      {totalCards > 1 && (
        <div className="absolute right-5 top-1/2 hidden -translate-y-1/2 flex-col items-center gap-2.5 md:flex">
          <button
            type="button"
            onClick={() => stepTo(targetIndexRef.current - 1)}
            disabled={activeIndex <= 0}
            className="flex h-8 w-8 items-center justify-center rounded-full border border-white/80 bg-white/45 transition-colors hover:bg-[#D4F57A]/75 disabled:opacity-30"
            style={{ color: SAGE_PALETTE.ink }}
            aria-label="Previous graph"
          >
            <ArrowUp className="h-3.5 w-3.5" />
          </button>
          <span
            ref={counterRef}
            className="text-[11px] font-medium tabular-nums"
            style={{ color: SAGE_PALETTE.inkMuted }}
          >
            01 / {String(totalCards).padStart(2, "0")}
          </span>
          <button
            type="button"
            onClick={() => stepTo(targetIndexRef.current + 1)}
            disabled={activeIndex >= totalCards - 1}
            className="flex h-8 w-8 items-center justify-center rounded-full border border-white/80 bg-white/45 transition-colors hover:bg-[#D4F57A]/75 disabled:opacity-30"
            style={{ color: SAGE_PALETTE.ink }}
            aria-label="Next graph"
          >
            <ArrowDown className="h-3.5 w-3.5" />
          </button>
        </div>
      )}
    </div>
  );
}
