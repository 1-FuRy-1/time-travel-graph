import type { Metadata } from "next";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { SAGE_PALETTE } from "@/styles/sage-tokens";

export const metadata: Metadata = {
  title: "Terms & Privacy — Star Atlas",
  description:
    "Eligibility, availability, Google Drive storage, Upstash Redis 30-day shared cache, Vercel hosting, Gemini and Groq BYOK data handling, and API key storage for Star Atlas.",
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
            This page describes eligibility, regional availability, and what Star Atlas currently
            stores, caches, and sends to external services. Please read it before using the app.
          </p>
        </div>

        <div className="mt-10 space-y-10 text-[14.5px] leading-[1.7]" style={{ color: SAGE_PALETTE.inkSoft }}>
          <section className="space-y-3">
            <h2 className="text-lg font-semibold tracking-tight" style={{ color: SAGE_PALETTE.ink }}>
              1. Eligibility &amp; regional availability
            </h2>
            <ul className="list-disc space-y-1.5 pl-5">
              <li>
                <strong style={{ color: SAGE_PALETTE.ink }}>18+ only:</strong> You must be{" "}
                <strong style={{ color: SAGE_PALETTE.ink }}>18 years of age or older</strong> to use
                Star Atlas. This matches the minimum age requirements of both Google&apos;s Gemini
                API and GroqCloud. Do not use Star Atlas if you are under 18.
              </li>
              <li>
                <strong style={{ color: SAGE_PALETTE.ink }}>Not available in EEA, UK, or Switzerland:</strong>{" "}
                Star Atlas is{" "}
                <strong style={{ color: SAGE_PALETTE.ink }}>
                  not available in the European Economic Area (EEA), the United Kingdom (UK), or
                  Switzerland
                </strong>
                . Do not use Star Atlas from those regions.
              </li>
            </ul>
          </section>

          <section className="space-y-3">
            <h2 className="text-lg font-semibold tracking-tight" style={{ color: SAGE_PALETTE.ink }}>
              2. Hosting &amp; what is saved in your Google Drive
            </h2>
            <p>
              Star Atlas is hosted on <strong style={{ color: SAGE_PALETTE.ink }}>Vercel</strong> and
              has <strong style={{ color: SAGE_PALETTE.ink }}>no user or document database</strong>{" "}
              of its own. Using Google&apos;s{" "}
              <code className="text-[13px]">drive.file</code> scope (required — access only to
              files you create or pick with Star Atlas), the app saves your study data inside the
              folder you choose in your own Google Drive:
            </p>
            <ul className="list-disc space-y-1.5 pl-5">
              <li>
                <code className="text-[13px]">index.json</code> — your dashboard list of folders,
                graphs, and counts.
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
              <li>
                <code className="text-[13px]">chats_&lt;id&gt;.json</code> — your study chat
                messages for each concept in that graph (deleted when you delete that graph).
              </li>
              <li>Your uploaded source PDFs.</li>
              <li>
                <strong style={{ color: SAGE_PALETTE.ink }}>Subject folders:</strong> subfolders
                inside your main Star Atlas folder used to organize graphs, their JSON files, and
                uploaded PDFs. Existing graphs in the main folder remain under{" "}
                <em>Ungrouped</em> unless you move them. Deleting a subject folder moves the folder
                and everything inside it —{" "}
                <strong style={{ color: SAGE_PALETTE.ink }}>
                  including any files you added by hand inside that folder
                </strong>{" "}
                — to Google Drive Trash rather than permanently erasing it, so you can restore it
                from Trash later. If a PDF is shared with a graph outside the folder being deleted,
                Star Atlas moves that PDF to the surviving graph&apos;s folder first so it is not
                lost. The main Star Atlas folder is never trashed or renamed by Star Atlas.
              </li>
            </ul>
            <p>
              Separately, if you opt in to remember your API keys, Star Atlas uses Google&apos;s
              optional <code className="text-[13px]">drive.appdata</code> scope (see Section 8).
            </p>
          </section>

          <section className="space-y-3">
            <h2 className="text-lg font-semibold tracking-tight" style={{ color: SAGE_PALETTE.ink }}>
              3. Shared cache &amp; rate limiting (Upstash Redis, 30-day expiry)
            </h2>
            <p>
              To avoid repeat AI processing and speed up retries, the Star Atlas server stores a
              shared cache in <strong style={{ color: SAGE_PALETTE.ink }}>Upstash Redis</strong>{" "}
              (with one Redis key per entry) containing:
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
                saved in this shared cache.
              </strong>{" "}
              Do not upload PDFs containing personal, confidential, or sensitive information.
            </p>
            <p>
              Cache entries are keyed by server-computed SHA-256 hashes (
              <code className="text-[13px]">cache:&lt;namespace&gt;:&lt;sha256&gt;</code>) and are
              reused only when a request has identical content (merge keys cover version-2 inputs;
              explanation keys cover version-3 inputs including provider, model, prompt version,
              prerequisites, source excerpts, and Wikipedia summary).{" "}
              <strong style={{ color: SAGE_PALETTE.ink }}>
                Study chat messages are never stored in the shared server cache.
              </strong>{" "}
              The shared cache does <strong style={{ color: SAGE_PALETTE.ink }}>not</strong> store
              your Google OAuth token, your Gemini or Groq API keys, your Google account ID/email,
              or your Drive folder/file IDs.
            </p>
            <p>
              <strong style={{ color: SAGE_PALETTE.ink }}>Retention:</strong> Every cached entry in
              Upstash Redis{" "}
              <strong style={{ color: SAGE_PALETTE.ink }}>expires automatically after 30 days</strong>{" "}
              (2,592,000 seconds).
            </p>
            <p>
              <strong style={{ color: SAGE_PALETTE.ink }}>Rate limiting:</strong> To prevent abuse,
              the server stores short-lived rate-limit counters in Upstash Redis using SHA-256
              hashes of your API key and client IP address (never raw keys or raw IP addresses).
              These counters expire automatically after 65 seconds. In local development without
              Redis configured, the app falls back to local JSON cache files and an in-memory rate
              limiter.
            </p>
          </section>

          <section className="space-y-3">
            <h2 className="text-lg font-semibold tracking-tight" style={{ color: SAGE_PALETTE.ink }}>
              4. Content sent to Google&apos;s Gemini API, Groq, and Wikipedia
            </h2>
            <p>
              Every AI request is routed through the Star Atlas backend using your own API keys sent
              in request headers (<code className="text-[13px]">x-user-api-key</code> for Gemini and{" "}
              <code className="text-[13px]">x-user-groq-key</code> for Groq). Our server does not
              store or log your raw API keys. Depending on the action, the server sends:
            </p>
            <ul className="list-disc space-y-1.5 pl-5">
              <li>
                <strong style={{ color: SAGE_PALETTE.ink }}>Gemini OCR:</strong> compressed JPEG
                images of scanned or handwritten pages.
              </li>
              <li>
                <strong style={{ color: SAGE_PALETTE.ink }}>Gemini concept extraction:</strong>{" "}
                extracted text chunks and section/page metadata from your PDF.
              </li>
              <li>
                <strong style={{ color: SAGE_PALETTE.ink }}>Gemini merging:</strong> concept titles,
                summaries, origins, and graph structure (without raw chunk text).
              </li>
              <li>
                <strong style={{ color: SAGE_PALETTE.ink }}>Groq explanations (primary):</strong>{" "}
                target concept details, known/missing prerequisite and downstream concept
                titles/summaries, trimmed PDF source excerpts sized to fit Groq&apos;s free-tier
                per-minute token limit, and (for external concepts) a fetched Wikipedia summary.
              </li>
              <li>
                <strong style={{ color: SAGE_PALETTE.ink }}>Gemini explanations (fallback):</strong>{" "}
                if Groq is rate-limited, unavailable, times out, returns an unusable response, or
                no Groq key is supplied, the server automatically sends the explanation request to
                Gemini instead (with the same concept details, prerequisites, relevant PDF page
                excerpts, and optional Wikipedia summary).
              </li>
              <li>
                <strong style={{ color: SAGE_PALETTE.ink }}>Groq study chat (primary):</strong> the
                graph&apos;s concept list, current concept details and prerequisite status, relevant
                trimmed PDF source excerpts, recent chat messages for that concept, and your latest
                question.
              </li>
              <li>
                <strong style={{ color: SAGE_PALETTE.ink }}>Gemini study chat (fallback):</strong>{" "}
                if Groq is rate-limited, unavailable, times out, returns an unusable response, or
                no Groq key is supplied, the same study chat context and question are sent to
                Gemini instead.
              </li>
              <li>
                <strong style={{ color: SAGE_PALETTE.ink }}>Key verification:</strong> lightweight
                model-lookup requests (a metadata lookup for Gemini and a zero-token{" "}
                <code className="text-[13px]">GET /openai/v1/models</code> request for Groq).
              </li>
            </ul>
            <p>
              For concepts marked as external foundations, the server also sends the concept&apos;s
              lookup title to Wikipedia&apos;s public API to retrieve a short summary. For
              per-minute Gemini request pacing, the server holds only an in-memory SHA-256 hash of
              the Gemini key; it is not written to disk or logged.
            </p>
          </section>

          <section className="space-y-3">
            <h2 className="text-lg font-semibold tracking-tight" style={{ color: SAGE_PALETTE.ink }}>
              5. Gemini API data use (required BYOK)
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
              , how Google handles submitted content (PDF text, scanned page images, concept graphs,
              and prompts/responses) depends on whether your API key is on an Unpaid (free) or Paid
              project:
            </p>
            <ul className="list-disc space-y-1.5 pl-5">
              <li>
                <strong style={{ color: SAGE_PALETTE.ink }}>Free / unpaid Gemini API keys:</strong>{" "}
                Google may use submitted content and generated responses to provide, improve, and
                develop Google products, services, and machine learning technologies, and{" "}
                <strong style={{ color: SAGE_PALETTE.ink }}>
                  human reviewers may read, annotate, and process it
                </strong>{" "}
                (Google states it disconnects this data from your Google Account, API key, and
                Cloud project before reviewers see it).{" "}
                <strong style={{ color: SAGE_PALETTE.ink }}>
                  Do not upload personal, confidential, or sensitive information.
                </strong>
              </li>
              <li>
                <strong style={{ color: SAGE_PALETTE.ink }}>Paid Gemini API projects:</strong>{" "}
                Keys linked to an active Google Cloud billing account are governed by Google&apos;s{" "}
                <strong style={{ color: SAGE_PALETTE.ink }}>Paid Services</strong> data terms,
                under which Google does not use your prompts or responses to improve its models.
              </li>
            </ul>
            <p>
              Read the{" "}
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
              6. GroqCloud API data use (BYOK)
            </h2>
            <p>
              Star Atlas prompts for a Groq API key at setup to generate explanations and study chat
              replies (if Groq is unavailable, rate-limited, times out, returns an unusable
              response, or no Groq key is supplied, requests fall back to Gemini — see Section 5).
              Under GroqCloud&apos;s current documentation and legal terms:
            </p>
            <ul className="list-disc space-y-1.5 pl-5">
              <li>
                Groq does <strong style={{ color: SAGE_PALETTE.ink }}>not</strong> train models on
                your API inputs or outputs without permission and does not routinely retain standard
                inference content.
              </li>
              <li>
                Groq may temporarily log inputs and outputs for up to{" "}
                <strong style={{ color: SAGE_PALETTE.ink }}>30 days</strong> strictly for
                reliability troubleshooting or abuse monitoring, unless you enable{" "}
                <strong style={{ color: SAGE_PALETTE.ink }}>Zero Data Retention (ZDR)</strong> in
                your GroqCloud Data Controls.
              </li>
              <li>
                You must be <strong style={{ color: SAGE_PALETTE.ink }}>18 years of age or older</strong>{" "}
                to use GroqCloud services.
              </li>
            </ul>
            <p>
              Read the{" "}
              <a
                href="https://groq.com/privacy-policy"
                target="_blank"
                rel="noopener noreferrer"
                className="font-medium underline underline-offset-4"
                style={{ color: SAGE_PALETTE.ink }}
              >
                Groq Privacy Policy
              </a>{" "}
              and{" "}
              <a
                href="https://console.groq.com/docs/legal"
                target="_blank"
                rel="noopener noreferrer"
                className="font-medium underline underline-offset-4"
                style={{ color: SAGE_PALETTE.ink }}
              >
                GroqCloud Legal Documentation
              </a>{" "}
              for full details.
            </p>
          </section>

          <section className="space-y-3">
            <h2 className="text-lg font-semibold tracking-tight" style={{ color: SAGE_PALETTE.ink }}>
              7. API keys &amp; billing responsibility
            </h2>
            <p>
              Star Atlas is intended for use with free-tier keys created in{" "}
              <a
                href="https://aistudio.google.com/apikey"
                target="_blank"
                rel="noopener noreferrer"
                className="font-medium underline underline-offset-4"
                style={{ color: SAGE_PALETTE.ink }}
              >
                Google AI Studio
              </a>{" "}
              and the{" "}
              <a
                href="https://console.groq.com/keys"
                target="_blank"
                rel="noopener noreferrer"
                className="font-medium underline underline-offset-4"
                style={{ color: SAGE_PALETTE.ink }}
              >
                Groq Console
              </a>
              . Use keys from projects with{" "}
              <strong style={{ color: SAGE_PALETTE.ink }}>no billing account linked</strong> if you
              want to avoid unexpected API charges. You are responsible for any usage, quotas,
              billing settings, or charges associated with the API keys you supply. See Google&apos;s{" "}
              <a
                href="https://ai.google.dev/gemini-api/docs/billing"
                target="_blank"
                rel="noopener noreferrer"
                className="underline underline-offset-4"
                style={{ color: SAGE_PALETTE.ink }}
              >
                Gemini billing documentation
              </a>{" "}
              for how project billing works.
            </p>
          </section>

          <section className="space-y-3">
            <h2 className="text-lg font-semibold tracking-tight" style={{ color: SAGE_PALETTE.ink }}>
              8. How saved API keys work and how to remove them
            </h2>
            <p>
              By default, both your Gemini and Groq API keys are held in{" "}
              <strong style={{ color: SAGE_PALETTE.ink }}>JavaScript memory only</strong>. Neither
              key is ever written to <code className="text-[13px]">sessionStorage</code>,{" "}
              <code className="text-[13px]">localStorage</code>, or cookies, and both are cleared
              when you reload the tab, sign out, or switch Google accounts.
            </p>
            <p>
              Only if you tick <strong style={{ color: SAGE_PALETTE.ink }}>Remember my keys</strong>{" "}
              (unchecked by default) and allow the optional{" "}
              <code className="text-[13px]">drive.appdata</code> scope, Star Atlas saves each key
              separately inside your own Google Drive&apos;s hidden app data folder (
              <code className="text-[13px]">appDataFolder</code>):{" "}
              <code className="text-[13px]">gemini-key.json</code> for Gemini and{" "}
              <code className="text-[13px]">groq-key.json</code> for Groq. Adding or removing one
              key never overwrites the other. On sign-in or reload, Star Atlas loads and verifies
              each saved file separately before putting valid keys into memory. Temporary
              rate-limit/outage errors or key rejections do not automatically delete saved key
              files.
            </p>
            <p>
              <strong style={{ color: SAGE_PALETTE.ink }}>How to remove saved keys:</strong> open{" "}
              <strong style={{ color: SAGE_PALETTE.ink }}>Settings</strong> from the Dashboard and
              choose <strong style={{ color: SAGE_PALETTE.ink }}>Remove saved Gemini key</strong>{" "}
              and/or <strong style={{ color: SAGE_PALETTE.ink }}>Remove saved Groq key</strong>.
              Each deletes only its own file from your Google Drive app data and clears that key
              from memory. You can also delete or revoke keys at any time in{" "}
              <a
                href="https://aistudio.google.com/apikey"
                target="_blank"
                rel="noopener noreferrer"
                className="underline underline-offset-4"
                style={{ color: SAGE_PALETTE.ink }}
              >
                Google AI Studio
              </a>
              , the{" "}
              <a
                href="https://console.groq.com/keys"
                target="_blank"
                rel="noopener noreferrer"
                className="underline underline-offset-4"
                style={{ color: SAGE_PALETTE.ink }}
              >
                Groq Console
              </a>
              , or revoke Star Atlas&apos;s Google Drive access in{" "}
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
              9. AI accuracy &amp; study disclaimer
            </h2>
            <p>
              OCR transcriptions, extracted prerequisite graphs, explanations, and study chat
              replies are generated by AI models and may contain errors, missing steps, or
              inaccuracies. Always verify important formulas, definitions, and claims against your
              own notes and official course materials.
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
