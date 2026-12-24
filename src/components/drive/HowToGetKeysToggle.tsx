"use client";

import { useState } from "react";
import { ChevronDown, ChevronUp } from "lucide-react";
import { ATLAS_PALETTE } from "@/styles/atlas-tokens";
import { SAGE_PALETTE } from "@/styles/sage-tokens";

export function HowToGetKeysToggle({ theme = "sage" }: { theme?: "sage" | "dark" }) {
  const [open, setOpen] = useState(false);
  const isSage = theme === "sage";

  const ink = isSage ? SAGE_PALETTE.ink : ATLAS_PALETTE.text;
  const soft = isSage ? SAGE_PALETTE.inkSoft : ATLAS_PALETTE.textMuted;
  const border = isSage ? SAGE_PALETTE.hairlineStrong : ATLAS_PALETTE.panelBorder;
  const bg = isSage ? "rgba(255, 255, 255, 0.55)" : ATLAS_PALETTE.panelSurface;

  return (
    <div className={isSage ? "font-sage space-y-2" : "font-atlas-sans space-y-2"}>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="inline-flex cursor-pointer items-center gap-1.5 text-xs font-medium underline underline-offset-4 transition-opacity hover:opacity-80"
        style={{ color: ink }}
      >
        <span>How to get your keys</span>
        {open ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
      </button>

      {open && (
        <div
          className="space-y-4 rounded-xl border p-4 text-xs leading-relaxed"
          style={{ backgroundColor: bg, borderColor: border, color: soft }}
        >
          <div className="space-y-1.5">
            <h3 className="font-semibold" style={{ color: ink }}>
              Gemini API key (free tier)
            </h3>
            <ol className="list-decimal space-y-1 pl-4">
              <li>
                Open{" "}
                <a
                  href="https://aistudio.google.com/apikey"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="underline underline-offset-4"
                  style={{ color: ink }}
                >
                  aistudio.google.com/apikey
                </a>{" "}
                and sign in with a Google account (must be 18+).
              </li>
              <li>Click &ldquo;Create API key&rdquo; and select or create a Google Cloud project on the free tier.</li>
              <li>
                <strong style={{ color: ink }}>Do not enable billing</strong> on that project (leave no billing account linked).
              </li>
              <li>Copy the key (starts with <code>AIza</code>) and paste it in the Gemini field below.</li>
            </ol>
          </div>

          <div className="space-y-1.5 border-t pt-3" style={{ borderColor: isSage ? SAGE_PALETTE.hairline : ATLAS_PALETTE.panelBorder }}>
            <h3 className="font-semibold" style={{ color: ink }}>
              Groq API key (free tier)
            </h3>
            <ol className="list-decimal space-y-1 pl-4">
              <li>
                Open{" "}
                <a
                  href="https://console.groq.com/keys"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="underline underline-offset-4"
                  style={{ color: ink }}
                >
                  console.groq.com/keys
                </a>{" "}
                and sign in or create an account (must be 18+).
              </li>
              <li>Select your project and click &ldquo;Create API Key&rdquo;.</li>
              <li>
                <strong style={{ color: ink }}>Do not enable billing</strong> (stay on the free tier; no payment method needed).
              </li>
              <li>Copy the key right away — it is shown only once (starts with <code>gsk_</code>) — and paste it in the Groq field below.</li>
            </ol>
          </div>
        </div>
      )}
    </div>
  );
}
