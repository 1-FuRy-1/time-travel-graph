"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

interface ModalPortalProps {
  children: ReactNode;
  onClose?: () => void;
  preventClose?: boolean;
  scrimColor?: string;
}

const FOCUSABLE_SELECTOR = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  '[tabindex]:not([tabindex="-1"])',
].join(",");

// Stack tracks nested/stacked modals (e.g. API Keys modal opened on top of Upload modal)
// so Escape and Tab focus-trapping apply strictly to the topmost open dialog.
const modalStack: symbol[] = [];

/**
 * Renders a modal directly into `document.body` above all stacking contexts (`z-[9999]`),
 * blocks background clicks/scroll/swipes/arrow keys, traps Tab focus inside, closes on Escape
 * (unless `preventClose` is true), and restores focus to the trigger element on close.
 */
export function ModalPortal({
  children,
  onClose,
  preventClose = false,
  scrimColor = "rgba(20, 24, 18, 0.48)",
}: ModalPortalProps) {
  const [mounted, setMounted] = useState(false);
  const modalIdRef = useRef<symbol | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);
  const preventCloseRef = useRef(preventClose);

  if (modalIdRef.current === null) {
    modalIdRef.current = Symbol("modal");
  }

  onCloseRef.current = onClose;
  preventCloseRef.current = preventClose;

  useEffect(() => {
    setMounted(true);
    previousFocusRef.current = document.activeElement as HTMLElement | null;

    const myId = modalIdRef.current!;
    modalStack.push(myId);
    document.body.dataset.modalOpen = "true";
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    return () => {
      const idx = modalStack.lastIndexOf(myId);
      if (idx !== -1) modalStack.splice(idx, 1);
      if (modalStack.length === 0) {
        delete document.body.dataset.modalOpen;
        document.body.style.overflow = prevOverflow;
      }
      // Return focus to the element that opened the modal
      const opener = previousFocusRef.current;
      if (opener && typeof opener.focus === "function" && opener.isConnected) {
        window.requestAnimationFrame(() => opener.focus());
      }
    };
  }, []);

  useEffect(() => {
    if (!mounted) return;
    const container = dialogRef.current;
    if (!container) return;

    // Move initial focus inside dialog
    const focusables = Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR));
    if (focusables.length > 0) {
      focusables[0].focus();
    } else {
      container.focus();
    }

    const isTopModal = () => modalStack[modalStack.length - 1] === modalIdRef.current;

    const onKeyDown = (e: KeyboardEvent) => {
      if (!isTopModal()) return;
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        if (!preventCloseRef.current) {
          onCloseRef.current?.();
        }
        return;
      }

      if (
        e.key === "ArrowUp" ||
        e.key === "ArrowDown" ||
        e.key === "ArrowLeft" ||
        e.key === "ArrowRight"
      ) {
        const active = document.activeElement as HTMLElement | null;
        const insideEditable = active?.tagName === "INPUT" || active?.tagName === "TEXTAREA";
        if (!insideEditable) {
          e.preventDefault();
          e.stopPropagation();
        }
        return;
      }

      if (e.key === "Tab") {
        const list = Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
          (el) => el.offsetParent !== null
        );
        if (list.length === 0) {
          e.preventDefault();
          return;
        }
        const first = list[0];
        const last = list[list.length - 1];
        const active = document.activeElement as HTMLElement | null;

        if (e.shiftKey) {
          if (!active || active === first || !container.contains(active)) {
            e.preventDefault();
            last.focus();
          }
        } else {
          if (!active || active === last || !container.contains(active)) {
            e.preventDefault();
            first.focus();
          }
        }
      }
    };

    const blockOutsideWheel = (e: WheelEvent) => {
      if (!isTopModal()) return;
      if (!container.contains(e.target as Node)) {
        e.preventDefault();
      }
      e.stopPropagation();
    };

    const blockOutsideTouchMove = (e: TouchEvent) => {
      if (!isTopModal()) return;
      if (!container.contains(e.target as Node)) {
        e.preventDefault();
      }
      e.stopPropagation();
    };

    // Capture phase ensures background deck/window listeners never receive events while open
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("wheel", blockOutsideWheel, { capture: true, passive: false });
    window.addEventListener("touchmove", blockOutsideTouchMove, { capture: true, passive: false });

    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("wheel", blockOutsideWheel, { capture: true });
      window.removeEventListener("touchmove", blockOutsideTouchMove, { capture: true });
    };
  }, [mounted]);

  if (!mounted) return null;

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      className="fixed inset-0 z-[9999] flex items-center justify-center p-4"
      style={{ backgroundColor: scrimColor }}
      onClick={(e) => {
        if (e.target === e.currentTarget && !preventCloseRef.current) {
          onCloseRef.current?.();
        }
      }}
      onTouchStart={(e) => e.stopPropagation()}
      onTouchEnd={(e) => e.stopPropagation()}
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        className="flex w-full justify-center outline-none"
        onClick={(e) => e.stopPropagation()}
      >
        {children}
      </div>
    </div>,
    document.body
  );
}
