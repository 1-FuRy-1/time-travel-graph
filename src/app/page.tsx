"use client";

import dynamic from "next/dynamic";
import Lenis from "lenis";
import { useEffect, useRef } from "react";
import { useRouter } from "next/navigation";
import { ArrowRight, Loader2 } from "lucide-react";
import {
  SageFolderStep,
  SageGeminiKeyStep,
} from "@/components/landing/SageOnboarding";
import { BracketButton } from "@/components/ui/BracketButton";
import {
  dampToLenisLerp,
  parseDampSpeed,
  prefersReducedMotion,
} from "@/lib/motion";
import { consumeReturnRoute } from "@/lib/drive/auth";
import { useDrive } from "@/lib/drive/context";
import { SAGE_PALETTE } from "@/styles/sage-tokens";

const NoteRibbonScene = dynamic(
  () => import("@/components/landing/NoteRibbonScene").then((m) => m.NoteRibbonScene),
  { ssr: false }
);

const TICK_COUNT = 13;

export default function LandingPage() {
  const router = useRouter();
  const {
    envConfig,
    authStatus,
    setupStep,
    hydrating,
    isFirstTimeUser,
    driveError,
    signIn,
  } = useDrive();

  // Zero React setState during scroll!
  // Single unified loop: Lenis (autoRaf: false) is stepped directly inside R3F's useFrame via `stepScrollRef`.
  // Supports ?damp=4, ?damp=7 (default), and ?damp=10 to tune scroll smoothness by feel.
  const scrollProgressRef = useRef(0);
  const maxScrollRef = useRef(1);
  const wakeCanvasRef = useRef<(() => void) | null>(null);
  const stepScrollRef = useRef<((nowMs: number) => boolean) | null>(null);
  const onProgressFrameRef = useRef<((p: number) => void) | null>(null);

  const heroRef = useRef<HTMLElement | null>(null);
  const closingRef = useRef<HTMLElement | null>(null);
  const tickRefs = useRef<Array<HTMLSpanElement | null>>([]);

  useEffect(() => {
    if (!hydrating && setupStep === "ready") {
      router.replace(consumeReturnRoute() ?? "/dashboard");
    }
  }, [hydrating, router, setupStep]);

  useEffect(() => {
    const applyProgressToDom = (p: number) => {
      const pct = p * 100;

      // Hero & closing text move from the EXACT same progress `p` as the 3D ribbon
      const heroOpacity = Math.max(0, 1 - pct / 45);
      if (heroRef.current) {
        heroRef.current.style.opacity = String(heroOpacity);
        heroRef.current.style.pointerEvents = heroOpacity > 0.2 ? "auto" : "none";
        heroRef.current.style.transform = `translate3d(0, ${(-pct * 0.65).toFixed(2)}px, 0)`;
      }

      const closingOpacity = Math.max(0, (pct - 62) / 30);
      if (closingRef.current) {
        closingRef.current.style.opacity = String(closingOpacity);
        closingRef.current.style.pointerEvents = closingOpacity > 0.25 ? "auto" : "none";
        closingRef.current.style.transform = `translate3d(0, ${((1 - Math.min(1, closingOpacity)) * 22).toFixed(2)}px, 0)`;
      }

      for (let idx = 0; idx < TICK_COUNT; idx++) {
        const tick = tickRefs.current[idx];
        if (!tick) continue;
        const tickPos = (idx / (TICK_COUNT - 1)) * 100;
        const active = Math.abs(pct - tickPos) < 10;
        tick.style.width = active ? "22px" : idx % 4 === 0 ? "12px" : "6px";
        tick.style.backgroundColor = active ? SAGE_PALETTE.ink : SAGE_PALETTE.inkFaint;
      }
    };

    onProgressFrameRef.current = applyProgressToDom;

    const inOnboardingNow = setupStep === "folder" || setupStep === "api_key";
    if (hydrating || inOnboardingNow) {
      stepScrollRef.current = null;
      return;
    }

    // Parse ?damp=4 | 7 | 10 (default 7) via shared motion helpers
    const dampSpeed = parseDampSpeed(new URLSearchParams(window.location.search).get("damp"));
    const lenisLerp = dampToLenisLerp(dampSpeed);
    const prefersReduced = prefersReducedMotion();

    let lenis: Lenis | null = null;
    if (!prefersReduced) {
      lenis = new Lenis({
        autoRaf: false,
        lerp: lenisLerp,
        smoothWheel: true,
        syncTouch: true,
        syncTouchLerp: lenisLerp,
      });

      lenis.on("scroll", () => {
        scrollProgressRef.current = Math.min(1, Math.max(0, lenis!.progress));
        wakeCanvasRef.current?.();
      });

      // Stepped exclusively from R3F's useFrame (ONE unified animation loop, zero double-damping)
      stepScrollRef.current = (nowMs: number) => {
        if (!lenis) return false;
        lenis.raf(nowMs);
        scrollProgressRef.current = Math.min(1, Math.max(0, lenis.progress));
        return (
          Math.abs(lenis.velocity) > 0.002 ||
          Math.abs(lenis.targetScroll - lenis.animatedScroll) > 0.05
        );
      };
    } else {
      stepScrollRef.current = null;
    }

    const updateFromNativeScroll = () => {
      if (lenis) {
        wakeCanvasRef.current?.();
        return;
      }
      scrollProgressRef.current = Math.min(
        1,
        Math.max(0, window.scrollY / maxScrollRef.current)
      );
      wakeCanvasRef.current?.();
    };

    const wakeForInput = () => {
      wakeCanvasRef.current?.();
    };

    const measureMaxScroll = () => {
      maxScrollRef.current = Math.max(
        1,
        document.documentElement.scrollHeight - window.innerHeight
      );
      if (lenis) {
        lenis.resize();
        scrollProgressRef.current = Math.min(1, Math.max(0, lenis.progress));
      } else {
        scrollProgressRef.current = Math.min(
          1,
          Math.max(0, window.scrollY / maxScrollRef.current)
        );
      }
      applyProgressToDom(scrollProgressRef.current);
      wakeCanvasRef.current?.();
    };

    measureMaxScroll();
    window.addEventListener("scroll", updateFromNativeScroll, { passive: true });
    window.addEventListener("wheel", wakeForInput, { passive: true });
    window.addEventListener("touchmove", wakeForInput, { passive: true });
    window.addEventListener("keydown", wakeForInput, { passive: true });
    window.addEventListener("resize", measureMaxScroll, { passive: true });
    return () => {
      onProgressFrameRef.current = null;
      stepScrollRef.current = null;
      window.removeEventListener("scroll", updateFromNativeScroll);
      window.removeEventListener("wheel", wakeForInput);
      window.removeEventListener("touchmove", wakeForInput);
      window.removeEventListener("keydown", wakeForInput);
      window.removeEventListener("resize", measureMaxScroll);
      lenis?.destroy();
    };
  }, [hydrating, setupStep]);

  if (hydrating) {
    return (
      <div
        className="font-sage flex min-h-screen w-full items-center justify-center gap-3"
        style={{ background: SAGE_PALETTE.backdropGradient, color: SAGE_PALETTE.inkSoft }}
      >
        <Loader2 className="h-4 w-4 animate-spin" style={{ color: SAGE_PALETTE.ink }} />
        <span className="text-xs tracking-[0.06em] uppercase">Restoring session...</span>
      </div>
    );
  }

  const isSigningIn = authStatus === "signing_in";
  const inOnboarding = setupStep === "folder" || setupStep === "api_key";

  if (inOnboarding) {
    return (
      <div
        className="font-sage relative flex min-h-screen w-full flex-col justify-between overflow-hidden px-6 py-7 sm:px-12"
        style={{ background: SAGE_PALETTE.backdropGradient, color: SAGE_PALETTE.ink }}
      >
        <header className="relative z-10 flex items-center justify-between">
          <span className="text-sm font-semibold tracking-[-0.01em]">Star Atlas</span>
          <div className="flex items-center gap-4 text-[11px] tracking-[0.1em] uppercase" style={{ color: SAGE_PALETTE.inkMuted }}>
            <span>Sign-In</span>
            <span style={{ color: setupStep === "folder" ? SAGE_PALETTE.ink : SAGE_PALETTE.inkMuted, fontWeight: setupStep === "folder" ? 700 : 400 }}>
              Folder
            </span>
            <span style={{ color: setupStep === "api_key" ? SAGE_PALETTE.ink : SAGE_PALETTE.inkMuted, fontWeight: setupStep === "api_key" ? 700 : 400 }}>
              Key
            </span>
          </div>
        </header>

        <main className="relative z-10 my-auto max-w-2xl py-16">
          {setupStep === "folder" ? (
            <SageFolderStep />
          ) : (
            <SageGeminiKeyStep
              allowReadOnlySkip={!isFirstTimeUser}
              onVerified={() => router.push(consumeReturnRoute() ?? "/dashboard")}
              onSkipReadOnly={() => router.push(consumeReturnRoute() ?? "/dashboard")}
            />
          )}
        </main>

        <div aria-hidden="true" className="h-4" />
      </div>
    );
  }

  return (
    <div
      className="font-sage relative w-full"
      style={{ background: SAGE_PALETTE.backdropGradient, color: SAGE_PALETTE.ink }}
    >
      {/* Fixed 3D atmospheric canvas filling the viewport behind scroll runway */}
      <div className="fixed inset-0 z-0 overflow-hidden" style={{ background: SAGE_PALETTE.backdropGradient }}>
        <NoteRibbonScene
          scrollProgressRef={scrollProgressRef}
          wakeFnRef={wakeCanvasRef}
          stepScrollRef={stepScrollRef}
          onProgressFrameRef={onProgressFrameRef}
        />
      </div>

      {/* Minimal open top bar */}
      <header className="fixed top-0 right-0 left-0 z-30 flex items-center justify-between px-6 py-6 sm:px-12">
        <div className="flex items-center gap-3">
          <span
            aria-hidden="true"
            className="inline-block h-2 w-2 rounded-full"
            style={{ backgroundColor: SAGE_PALETTE.ink }}
          />
          <span className="text-[14px] font-semibold tracking-[-0.015em]" style={{ color: SAGE_PALETTE.ink }}>
            Star Atlas
          </span>
        </div>

        <nav className="flex items-center gap-3" aria-label="Landing actions">
          <BracketButton href="/demo" variant="ghost" size="sm" className="hidden sm:inline-flex">
            Demo
          </BracketButton>
          <BracketButton
            variant="secondary"
            size="sm"
            onClick={() => void signIn()}
            disabled={isSigningIn || !envConfig.clientId}
          >
            {isSigningIn ? "Connecting..." : "Sign in"}
          </BracketButton>
        </nav>
      </header>

      {/* Precision vertical tick ruler along the right edge (updated via DOM refs, zero setState) */}
      <div
        aria-hidden="true"
        className="pointer-events-none fixed top-1/2 right-6 z-20 hidden -translate-y-1/2 flex-col items-end gap-2 md:flex"
      >
        {Array.from({ length: TICK_COUNT }).map((_, idx) => (
          <span
            key={idx}
            ref={(el) => {
              tickRefs.current[idx] = el;
            }}
            className="block h-px"
            style={{
              width: idx === 0 ? "22px" : idx % 4 === 0 ? "12px" : "6px",
              backgroundColor: idx === 0 ? SAGE_PALETTE.ink : SAGE_PALETTE.inkFaint,
            }}
          />
        ))}
      </div>

      {/* Hero text block (updated via DOM ref, GPU-composited) */}
      <section
        ref={heroRef}
        className="fixed inset-y-0 left-0 z-20 flex w-full max-w-xl flex-col justify-between px-6 pt-28 pb-10 will-change-transform sm:px-12"
      >
        <div className="my-auto space-y-6">
          <h1
            className="text-[clamp(2.85rem,6vw,5.25rem)] leading-[0.98] font-semibold tracking-[-0.035em]"
            style={{ color: SAGE_PALETTE.ink }}
          >
            Notes become
            <br />a living map.
          </h1>

          <p
            className="max-w-sm text-[14.5px] leading-[1.6] font-normal"
            style={{ color: SAGE_PALETTE.inkSoft }}
          >
            Turn lecture PDFs and handwritten notes into layered prerequisite maps.
          </p>

          {!envConfig.configured && (
            <p
              className="max-w-sm border-l-2 pl-3 text-[12px] leading-relaxed"
              style={{ borderColor: SAGE_PALETTE.error, color: SAGE_PALETTE.inkSoft }}
            >
              Google Drive env vars missing in <code>.env.local</code> (
              {envConfig.missingVars.join(", ")}). Try Demo works immediately.
            </p>
          )}

          {driveError && (
            <p
              className="max-w-sm border-l-2 pl-3 text-[12px] leading-relaxed"
              style={{ borderColor: SAGE_PALETTE.error, color: SAGE_PALETTE.error }}
            >
              {driveError.message}
            </p>
          )}

          <div className="flex flex-wrap items-center gap-4 pt-2">
            <BracketButton
              variant="primary"
              onClick={() => void signIn()}
              disabled={isSigningIn || !envConfig.clientId}
            >
              {isSigningIn && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              {isSigningIn ? "Connecting..." : "Sign in with Google"}
            </BracketButton>

            <BracketButton href="/demo" variant="secondary">
              Try Demo
              <ArrowRight className="h-3.5 w-3.5" />
            </BracketButton>
          </div>

          <p
            className="max-w-md pt-2 text-[11.5px] leading-[1.55]"
            style={{ color: SAGE_PALETTE.inkMuted }}
          >
            Your PDFs and progress are saved in your Google Drive. To avoid repeat processing, our
            server also keeps text and explanations generated from your PDFs, including any names or
            emails printed in them, and reuses them only for identical content. PDF content is sent
            to Google&apos;s Gemini using your key. On Gemini&apos;s free tier, Google may use it
            to improve its products, and human reviewers may read it.
          </p>
        </div>
      </section>

      {/* Closing beat when scrolled down (updated via DOM ref, GPU-composited) */}
      <section
        ref={closingRef}
        className="fixed inset-y-0 left-0 z-20 flex w-full max-w-2xl flex-col justify-center px-6 will-change-transform sm:px-12"
        style={{ opacity: 0, pointerEvents: "none", transform: "translate3d(0, 22px, 0)" }}
      >
        <div className="space-y-6">
          <h2
            className="text-[clamp(2.1rem,4.1vw,3.55rem)] leading-[1.04] font-semibold tracking-[-0.03em] text-balance"
            style={{ color: SAGE_PALETTE.ink }}
          >
            Every idea,
            <br />
            <span className="whitespace-nowrap">grounded below it.</span>
          </h2>

          <p
            className="max-w-sm text-[14.5px] leading-[1.6]"
            style={{ color: SAGE_PALETTE.inkSoft }}
          >
            Mark what you understand. Get rigorous, PDF-grounded explanations that build strictly
            from your own foundations.
          </p>

          <div className="flex flex-wrap items-center gap-4 pt-1">
            <BracketButton
              variant="primary"
              onClick={() => void signIn()}
              disabled={isSigningIn || !envConfig.clientId}
            >
              {isSigningIn && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              {isSigningIn ? "Connecting..." : "Sign in with Google"}
            </BracketButton>

            <BracketButton href="/demo" variant="secondary">
              Try Demo
              <ArrowRight className="h-3.5 w-3.5" />
            </BracketButton>
          </div>
        </div>
      </section>

      {/* Scroll runway driving the 3D ribbon -> folded layers choreography */}
      <div className="relative z-10 h-[235vh] w-full sm:h-[260vh]" aria-hidden="true" />
    </div>
  );
}
