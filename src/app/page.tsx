"use client";

import { useEffect } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowRight, CheckCircle2, Cloud, KeyRound, Loader2, Sparkles } from "lucide-react";
import {
  FolderSetupCard,
  GeminiKeySetupCard,
  MissingGoogleEnvNotice,
  ReconnectDriveBanner,
} from "@/components/drive/DriveGate";
import { consumeReturnRoute } from "@/lib/drive/auth";
import { useDrive } from "@/lib/drive/context";
import { ATLAS_PALETTE } from "@/styles/atlas-tokens";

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

  useEffect(() => {
    if (!hydrating && setupStep === "ready") {
      router.replace(consumeReturnRoute() ?? "/dashboard");
    }
  }, [hydrating, router, setupStep]);

  if (hydrating) {
    return (
      <div
        className="font-atlas-sans flex h-screen w-screen flex-col items-center justify-center gap-3"
        style={{ backgroundColor: ATLAS_PALETTE.background, color: ATLAS_PALETTE.textMuted }}
      >
        <Loader2 className="h-6 w-6 animate-spin" style={{ color: ATLAS_PALETTE.gold }} />
        <span className="text-sm">Restoring your session...</span>
      </div>
    );
  }

  const isSigningIn = authStatus === "signing_in";

  const steps = [
    { id: 1, label: "Google Sign-In", done: setupStep !== "signed_out" },
    { id: 2, label: "Drive Folder", done: setupStep === "api_key" || setupStep === "ready" },
    { id: 3, label: "Gemini API Key", done: setupStep === "ready" },
  ];

  return (
    <div
      className="flex min-h-screen w-screen flex-col overflow-y-auto"
      style={{ backgroundColor: ATLAS_PALETTE.background, color: ATLAS_PALETTE.text }}
    >
      <ReconnectDriveBanner />

      <main className="mx-auto flex w-full max-w-2xl flex-1 flex-col items-center justify-center px-6 py-12">
        <div className="mb-8 text-center">
          <div
            className="font-atlas-sans mx-auto mb-3 inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium"
            style={{
              backgroundColor: ATLAS_PALETTE.goldBg,
              borderColor: ATLAS_PALETTE.goldBorder,
              color: ATLAS_PALETTE.gold,
            }}
          >
            <Sparkles className="h-3.5 w-3.5" />
            Private Google Drive Knowledge Atlas
          </div>
          <h1
            className="font-atlas-serif text-4xl font-semibold tracking-tight sm:text-5xl"
            style={{ color: ATLAS_PALETTE.text }}
          >
            Star Atlas
          </h1>
          <p
            className="font-atlas-sans mx-auto mt-3 max-w-lg text-sm leading-relaxed sm:text-base"
            style={{ color: ATLAS_PALETTE.textMuted }}
          >
            Turn lecture PDFs and handwritten notes into an interactive 3D prerequisite tower.
            Your graphs, progress, and PDFs live strictly in your own Google Drive.
          </p>
        </div>

        {/* 3-Step Setup Progress Indicator once signed in */}
        {setupStep !== "signed_out" && (
          <div className="font-atlas-sans mb-6 flex w-full max-w-lg items-center justify-between gap-2">
            {steps.map((step, idx) => (
              <div key={step.id} className="flex flex-1 items-center gap-2">
                <div
                  className="flex items-center gap-1.5 whitespace-nowrap rounded-full border px-2.5 py-1 text-xs font-medium"
                  style={{
                    backgroundColor: step.done ? ATLAS_PALETTE.goldBg : ATLAS_PALETTE.panelSurface,
                    borderColor: step.done ? ATLAS_PALETTE.goldBorder : ATLAS_PALETTE.panelBorder,
                    color: step.done ? ATLAS_PALETTE.gold : ATLAS_PALETTE.textMuted,
                  }}
                >
                  {step.done ? (
                    <CheckCircle2 className="h-3.5 w-3.5" />
                  ) : (
                    <span className="tabular-nums">{step.id}</span>
                  )}
                  <span className="hidden sm:inline">{step.label}</span>
                </div>
                {idx < steps.length - 1 && (
                  <div
                    className="h-px flex-1"
                    style={{ backgroundColor: ATLAS_PALETTE.panelBorder }}
                  />
                )}
              </div>
            ))}
          </div>
        )}

        <div
          className="w-full max-w-lg rounded-xl border p-6 shadow-xl sm:p-8"
          style={{
            backgroundColor: ATLAS_PALETTE.panelBg,
            borderColor: ATLAS_PALETTE.panelBorder,
          }}
        >
          {setupStep === "signed_out" && (
            <div className="space-y-5">
              {!envConfig.configured && (
                <MissingGoogleEnvNotice missingVars={envConfig.missingVars} />
              )}

              {driveError && (
                <div
                  className="font-atlas-sans rounded border px-3 py-2 text-xs"
                  style={{
                    backgroundColor: ATLAS_PALETTE.coralBg,
                    borderColor: ATLAS_PALETTE.coralBorder,
                    color: ATLAS_PALETTE.coral,
                  }}
                >
                  {driveError.message}
                </div>
              )}

              <button
                type="button"
                onClick={() => void signIn()}
                disabled={isSigningIn || !envConfig.clientId}
                className="font-atlas-sans flex w-full items-center justify-center gap-2.5 rounded-md border px-4 py-3 text-sm font-semibold transition-colors disabled:opacity-55"
                style={{
                  backgroundColor: ATLAS_PALETTE.gold,
                  borderColor: ATLAS_PALETTE.gold,
                  color: "#070B16",
                }}
              >
                {isSigningIn ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    Connecting to Google...
                  </>
                ) : (
                  <>
                    <Cloud className="h-4 w-4" />
                    Sign in with Google
                  </>
                )}
              </button>

              <div className="flex items-center gap-3">
                <div className="h-px flex-1" style={{ backgroundColor: ATLAS_PALETTE.panelBorder }} />
                <span className="font-atlas-sans text-xs" style={{ color: ATLAS_PALETTE.textMuted }}>
                  or explore first
                </span>
                <div className="h-px flex-1" style={{ backgroundColor: ATLAS_PALETTE.panelBorder }} />
              </div>

              <Link
                href="/demo"
                className="font-atlas-sans flex w-full items-center justify-center gap-2 rounded-md border px-4 py-2.5 text-sm font-medium transition-colors hover:opacity-90"
                style={{
                  backgroundColor: ATLAS_PALETTE.panelSurface,
                  borderColor: ATLAS_PALETTE.panelBorder,
                  color: ATLAS_PALETTE.text,
                }}
              >
                Try Demo (No Sign-In)
                <ArrowRight className="h-4 w-4" />
              </Link>

              <div
                className="font-atlas-sans grid gap-2 border-t pt-4 text-xs sm:grid-cols-2"
                style={{ borderColor: ATLAS_PALETTE.panelBorder, color: ATLAS_PALETTE.textMuted }}
              >
                <div className="flex items-start gap-2">
                  <Cloud className="mt-0.5 h-3.5 w-3.5 shrink-0" style={{ color: ATLAS_PALETTE.gold }} />
                  <span>Narrow <code>drive.file</code> scope — token stays in memory only.</span>
                </div>
                <div className="flex items-start gap-2">
                  <KeyRound className="mt-0.5 h-3.5 w-3.5 shrink-0" style={{ color: ATLAS_PALETTE.gold }} />
                  <span>One free Gemini key powers OCR, graphs &amp; explanations.</span>
                </div>
              </div>
            </div>
          )}

          {setupStep === "folder" && <FolderSetupCard />}

          {setupStep === "api_key" && (
            <GeminiKeySetupCard
              allowReadOnlySkip={!isFirstTimeUser}
              stepBadgeLabel={isFirstTimeUser ? "Step 3 of 3 (Required)" : "Welcome Back"}
              onVerified={() => router.push(consumeReturnRoute() ?? "/dashboard")}
              onSkipReadOnly={() => router.push(consumeReturnRoute() ?? "/dashboard")}
            />
          )}

          {setupStep === "ready" && (
            <div className="font-atlas-sans flex flex-col items-center justify-center gap-3 py-8 text-sm">
              <Loader2 className="h-5 w-5 animate-spin" style={{ color: ATLAS_PALETTE.gold }} />
              <span style={{ color: ATLAS_PALETTE.textMuted }}>Opening your dashboard...</span>
            </div>
          )}
        </div>
      </main>
    </div>
  );
}
