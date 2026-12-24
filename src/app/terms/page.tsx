import type { Metadata } from "next";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { SAGE_PALETTE } from "@/styles/sage-tokens";

export const metadata: Metadata = {
  title: "Terms & Privacy — Star Atlas",
  description:
    "How Star Atlas stores files in your Google Drive, caches processed content on the server, sends data to Google's Gemini API, and handles API keys.",
};

export default function TermsPage() {
  return (
    <div
      className="font-sage min-h-screen w-full"
      style={{ background: SAGE_PALETTE.backdropGradient, color: SAGE_PALETTE.ink }}
    >
      <header
        className="flex items-center justify-between border-b px-6 py-5 sm:px-12"
        style={{ borderColor: SAGE_PALETTE.hairline }}
      >
        <Link href="/" className="flex items-center gap-2.5">
          <span
            aria-hidden="true"
            className="inline-block h-2 w-2 rounded-full"
            style={{ backgroundColor: SAGE_PALETTE.ink }}
          />
          <span className="text-[14px] font-semibold tracking-[-0.015em]">Star Atlas</span>
        </Link>

        <Link
          href="/"
          className="inline-flex items-center gap-1.5 text-xs font-medium underline-offset-4 hover:underline"
          style={{ color: SAGE_PALETTE.inkSoft }}
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          Back to home
        </Link>
      </header>

      <main className="mx-auto max-w-2xl px-6 py-12 sm:px-10 sm:py-16">
        <div className="space-y-3 border-b pb-8" style={{ borderColor: SAGE_PALETTE.hairline }}>
          <p
            className="text-[11px] font-semibold tracking-[0.12em] uppercase"
            style={{ color: SAGE_PALETTE.inkMuted }}
          >
            Terms &amp; Privacy
          </p>
          <h1 className="text-3xl font-semibold tracking-[-0.03em] sm:text-4xl">
            How Star Atlas handles your data
          </h1>
          <p className="text-sm leading-relaxed" style={{ color: SAGE_PALETTE.inkSoft }}>
            This page describes what Star Atlas currently stores, caches, and sends to external
            services. Please read it before using the app.
          </p>
        </div>

        <div className="mt-10 space-y-10 text-[14.5px] leading-[1.7]" style={{ color: SAGE_PALETTE.inkSoft }}>
          <section className="space-y-3">
            <h2 className="text-lg font-semibold tracking-tight" style={{ color: SAGE_PALETTE.ink }}>
              1. What is saved in your Google Drive
            </h2>
            <p>
              Star Atlas has no document database of its own. Using Google&apos;s{" "}
              <code className="text-[13px]">drive.file</code> scope (access only to files you create
              or pick with Star Atlas), the app saves the following inside the folder you choose:
            </p>
            <ul className="list-disc space-y-1.5 pl-5">
              <li>
                <code className="text-[13px]">index.json</code> — your dashboard list of graphs and
                counts.
              </li>
              <li>
                <code className="text-[13px]">graph_&lt;id&gt;.json</code> — extracted text chunks,
                concept nodes, prerequisite edges, and PDF metadata.
              </li>
              <li>
                <code className="text-[13px]">explanations_&lt;id&gt;.json</code> — generated
                explanations saved for your graphs.
              </li>
              <li>
                <code className="text-[13px]">progress_&lt;id&gt;.json</code> — which concepts you
                have marked understood, with timestamps.
              </li>
              <li>Your uploaded source PDFs.</li>
            </ul>
          </section>

          <section className="space-y-3">
            <h2 className="text-lg font-semibold tracking-tight" style={{ color: SAGE_PALETTE.ink }}>
              2. Shared server cache (including names and emails printed in PDFs)
            </h2>
            <p>
              To avoid repeat AI processing and speed up retries, the Star Atlas server stores a
              shared cache on disk containing:
            </p>
            <ul className="list-disc space-y-1.5 pl-5">
              <li>Transcribed text from scanned/handwritten PDF pages (OCR cache).</li>
              <li>Extracted text chunks and concept graphs (extract cache).</li>
              <li>Graph merge plans (merge cache).</li>
              <li>
                Generated explanations, source excerpts, and fetched Wikipedia summaries (explain
                cache).
              </li>
            </ul>
            <p>
              Because OCR transcriptions, extracted chunks, and explanation source excerpts store
              verbatim text from uploaded PDFs,{" "}
              <strong style={{ color: SAGE_PALETTE.ink }}>
                any names, email addresses, or other personal details printed inside a PDF are
                saved in this shared server cache.
              </strong>{" "}
              Do not upload PDFs containing sensitive personal information you do not want cached.
            </p>
            <p>
              Cache entries are keyed by server-computed SHA-256 hashes and are reused only when a
              request has identical content (for merge and explain, version-2 hashes cover the
              inputs that affect the result). The shared cache does{" "}
              <strong style={{ color: SAGE_PALETTE.ink }}>not</strong> store your Google OAuth
              token, your Gemini API key, your Google account ID/email, or your Drive folder/file
              IDs.
            </p>
            <p>
              <strong style={{ color: SAGE_PALETTE.ink }}>Retention:</strong> There is currently no
              automatic expiry for server cache files. Cached entries remain on the server until
              they are deleted manually.
            </p>
          </section>

          <section className="space-y-3">
            <h2 className="text-lg font-semibold tracking-tight" style={{ color: SAGE_PALETTE.ink }}>
              3. Content sent to Google&apos;s Gemini API (and Wikipedia)
            </h2>
            <p>
              Every AI request is routed through the Star Atlas backend using your own Gemini API
              key sent in the <code className="text-[13px]">x-user-api-key</code> header. Our
              server does not store or log your raw API key. Depending on the action, the server
              sends the following to Google&apos;s Gemini API:
            </p>
            <ul className="list-disc space-y-1.5 pl-5">
              <li>
                <strong style={{ color: SAGE_PALETTE.ink }}>OCR:</strong> compressed JPEG images of
                scanned or handwritten pages.
              </li>
              <li>
                <strong style={{ color: SAGE_PALETTE.ink }}>Concept extraction:</strong> extracted
                text chunks and section/page metadata from your PDF.
              </li>
              <li>
                <strong style={{ color: SAGE_PALETTE.ink }}>Merging:</strong> concept titles,
                summaries, origins, and graph structure (without raw chunk text).
              </li>
              <li>
                <strong style={{ color: SAGE_PALETTE.ink }}>Explanations:</strong> target concept
                details, prerequisite and downstream concept titles/summaries, relevant PDF page
                excerpts, and (for external concepts) a fetched Wikipedia summary.
              </li>
            </ul>
            <p>
              For concepts marked as external foundations, the server also sends the concept&apos;s
              lookup title to Wikipedia&apos;s public API to retrieve a short summary. For
              temporary rate limiting and per-minute pacing, the server holds only an in-memory
              SHA-256 hash of your API key; it is not written to disk or logged.
            </p>
          </section>

          <section className="space-y-3">
            <h2 className="text-lg font-semibold tracking-tight" style={{ color: SAGE_PALETTE.ink }}>
              4. Gemini free-tier data use and human review
            </h2>
            <p>
              Under Google&apos;s{" "}
              <a
                href="https://ai.google.dev/gemini-api/terms"
                target="_blank"
                rel="noopener noreferrer"
                className="font-medium underline underline-offset-4"
                style={{ color: SAGE_PALETTE.ink }}
              >
                Gemini API Additional Terms of Service
              </a>
              , services offered free of charge (such as unpaid quota in the Gemini API / Google AI
              Studio) are treated as &ldquo;Unpaid Services.&rdquo; When using Unpaid Services
              outside Google&apos;s regional exceptions (the EEA, Switzerland, and the UK):
            </p>
            <ul className="list-disc space-y-1.5 pl-5">
              <li>
                Google uses the content you submit and generated responses to provide, improve, and
                develop Google products, services, and machine learning technologies.
              </li>
              <li>
                <strong style={{ color: SAGE_PALETTE.ink }}>
                  Human reviewers may read, annotate, and process your API inputs and outputs.
                </strong>{" "}
                Google states that it disconnects this data from your Google Account, API key, and
                Cloud project before reviewers see or annotate it.
              </li>
              <li>
                Google advises not submitting sensitive, confidential, or personal information to
                Unpaid Services.
              </li>
            </ul>
            <p>
              For full details and regional rules, see the{" "}
              <a
                href="https://ai.google.dev/gemini-api/terms"
                target="_blank"
                rel="noopener noreferrer"
                className="underline underline-offset-4"
                style={{ color: SAGE_PALETTE.ink }}
              >
                Gemini API Additional Terms of Service
              </a>
              ,{" "}
              <a
                href="https://ai.google.dev/gemini-api/docs/billing"
                target="_blank"
                rel="noopener noreferrer"
                className="underline underline-offset-4"
                style={{ color: SAGE_PALETTE.ink }}
              >
                Gemini API Billing docs
              </a>
              , and the{" "}
              <a
                href="https://policies.google.com/privacy"
                target="_blank"
                rel="noopener noreferrer"
                className="underline underline-offset-4"
                style={{ color: SAGE_PALETTE.ink }}
              >
                Google Privacy Policy
              </a>
              .
            </p>
          </section>

          <section className="space-y-3">
            <h2 className="text-lg font-semibold tracking-tight" style={{ color: SAGE_PALETTE.ink }}>
              5. Age requirement (18+)
            </h2>
            <p>
              Google&apos;s{" "}
              <a
                href="https://ai.google.dev/gemini-api/terms"
                target="_blank"
                rel="noopener noreferrer"
                className="font-medium underline underline-offset-4"
                style={{ color: SAGE_PALETTE.ink }}
              >
                Gemini API Additional Terms of Service
              </a>{" "}
              state that you must be{" "}
              <strong style={{ color: SAGE_PALETTE.ink }}>18 years of age or older</strong> to use
              the Gemini API, and API clients must not be directed toward or likely to be accessed
              by individuals under 18. Do not use Star Atlas with a Gemini API key if you are under
              18.
            </p>
          </section>

          <section className="space-y-3">
            <h2 className="text-lg font-semibold tracking-tight" style={{ color: SAGE_PALETTE.ink }}>
              6. Use a key from a project with no billing
            </h2>
            <p>
              Star Atlas is intended to be used with a free-tier key created in{" "}
              <a
                href="https://aistudio.google.com/apikey"
                target="_blank"
                rel="noopener noreferrer"
                className="font-medium underline underline-offset-4"
                style={{ color: SAGE_PALETTE.ink }}
              >
                Google AI Studio
              </a>
              . Use a key from a Google Cloud project that has{" "}
              <strong style={{ color: SAGE_PALETTE.ink }}>no billing account linked</strong> so you
              cannot incur unexpected API charges. You are responsible for any usage, quotas, or
              charges associated with the API key you provide. See Google&apos;s{" "}
              <a
                href="https://ai.google.dev/gemini-api/docs/billing"
                target="_blank"
                rel="noopener noreferrer"
                className="underline underline-offset-4"
                style={{ color: SAGE_PALETTE.ink }}
              >
                billing documentation
              </a>{" "}
              for how project billing works.
            </p>
          </section>

          <section className="space-y-3">
            <h2 className="text-lg font-semibold tracking-tight" style={{ color: SAGE_PALETTE.ink }}>
              7. How saved API keys work and how to remove them
            </h2>
            <p>
              By default, your Gemini API key is held in{" "}
              <strong style={{ color: SAGE_PALETTE.ink }}>JavaScript memory only</strong>. It is
              never written to <code className="text-[13px]">sessionStorage</code>,{" "}
              <code className="text-[13px]">localStorage</code>, or cookies, and is cleared when you
              reload the tab, sign out, or switch Google accounts.
            </p>
            <p>
              Only if you tick <strong style={{ color: SAGE_PALETTE.ink }}>Remember my key</strong>{" "}
              (unchecked by default) and allow the optional{" "}
              <code className="text-[13px]">drive.appdata</code> scope, Star Atlas saves your key to{" "}
              <code className="text-[13px]">gemini-key.json</code> in your own Google Drive&apos;s
              hidden app data folder (<code className="text-[13px]">appDataFolder</code>). On
              sign-in or reload, Star Atlas loads and verifies that file before putting the key into
              memory. Temporary rate-limit/outage errors or key rejections do not automatically
              delete the file.
            </p>
            <p>
              <strong style={{ color: SAGE_PALETTE.ink }}>How to remove a saved key:</strong> open{" "}
              <strong style={{ color: SAGE_PALETTE.ink }}>Settings</strong> from the Dashboard and
              choose <strong style={{ color: SAGE_PALETTE.ink }}>Remove saved key</strong>. This
              deletes <code className="text-[13px]">gemini-key.json</code> from your Google Drive
              app data and clears the key from memory. You can also delete or revoke the key at any
              time in{" "}
              <a
                href="https://aistudio.google.com/apikey"
                target="_blank"
                rel="noopener noreferrer"
                className="underline underline-offset-4"
                style={{ color: SAGE_PALETTE.ink }}
              >
                Google AI Studio
              </a>{" "}
              or revoke Star Atlas&apos;s Google Drive access in{" "}
              <a
                href="https://myaccount.google.com/permissions"
                target="_blank"
                rel="noopener noreferrer"
                className="underline underline-offset-4"
                style={{ color: SAGE_PALETTE.ink }}
              >
                your Google Account permissions
              </a>
              .
            </p>
            <p className="text-xs" style={{ color: SAGE_PALETTE.inkMuted }}>
              Note: your Google OAuth access token is kept in tab-scoped{" "}
              <code className="text-[12px]">sessionStorage</code> so your session survives a page
              reload, and cleared on sign-out. The selected Drive folder ID and name are kept in{" "}
              <code className="text-[12px]">localStorage</code>.
            </p>
          </section>

          <section className="space-y-3">
            <h2 className="text-lg font-semibold tracking-tight" style={{ color: SAGE_PALETTE.ink }}>
              8. AI answers can be wrong
            </h2>
            <p>
              OCR transcriptions, extracted prerequisite graphs, and explanations are generated by
              AI models and may contain errors, missing steps, or inaccuracies. Always double-check
              important formulas, definitions, and claims against your own notes and primary course
              materials.
            </p>
          </section>
        </div>

        <div
          className="mt-12 border-t pt-6 text-xs"
          style={{ borderColor: SAGE_PALETTE.hairline, color: SAGE_PALETTE.inkMuted }}
        >
          <Link href="/" className="font-medium underline underline-offset-4" style={{ color: SAGE_PALETTE.ink }}>
            Return to Star Atlas
          </Link>
        </div>
      </main>
    </div>
  );
}
