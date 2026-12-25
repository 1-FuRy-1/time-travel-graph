# Star Atlas — Time-Travel Knowledge Graph

**Live site:** [https://staratlas-gamma.vercel.app](https://staratlas-gamma.vercel.app)

**Star Atlas** turns dense lecture PDFs and scanned notes into an interactive **3D prerequisite knowledge staircase**, paired with prerequisite-aware study explanations and per-concept study chat.

Instead of reading a 200-page PDF linearly and falling down jargon rabbit holes, Star Atlas extracts the hidden prerequisite graph inside your notes, marks concepts you already understand, and explains advanced topics using only what you know—flagging any missing foundations so you can step back and learn them first.

All graphs, progress, explanations, study chats, and uploaded PDFs live in **each user's own Google Drive**, and users bring their own free **Gemini** and **Groq** API keys (BYOK — no server-side user database and no server-side LLM key fallback).

---

## Key Features

- **3D Faceted Star Staircase (`/atlas/[id]`):** Built with React Three Fiber and GPU-instanced Three.js geometry. Concepts sit on tiled steps ordered by topological prerequisite depth (foundations lowest):
  - **Lime star** — Understood concept
  - **White star** — Unknown concept
  - **Coral star & curved links** — Missing prerequisites for the selected concept
  - **Thin outer ring** — External assumed prerequisite grounded with a Wikipedia summary
  - Includes a skippable pond-ripple intro, smooth zoom/pan (with extra zoom and horizontal panning for large 60+ concept graphs), Search (`/`), and a grouped **List** view.
- **Digital & Scanned PDF Ingestion (Up to 200 Pages per Run):**
  - Parses PDFs completely in the browser using `pdfjs-dist` — raw PDF files never touch the app server.
  - Automatically detects scanned pages (`< 80` chars or `< 12` words, avoiding false positives on digital slides with charts) and includes a manual **Force OCR** toggle.
  - Auto-chunks large ranges into disjoint slices (`<= 13` pages / `<= 42,000` chars), merges them in waves into a cycle-free Directed Acyclic Graph (DAG), and supports **Attach PDF** to expand existing graphs.
  - Protects long runs with a `beforeunload` tab-close warning and chunked resumable Google Drive PDF uploads (`2 MiB` chunks for files `> 5 MB`) that resume across network interruptions or `Reconnect Drive`.
- **Prerequisite-Aware Explanations & Study Chat:**
  - Explanations intersect your understood concepts with the target concept's topological ancestors, use full referenced + adjacent PDF pages, render LaTeX math (`$...$`, `$$...$$`, `\(...\)`, `\[...\]`, and bare LaTeX) via KaTeX with plain-text fallback, and render horizontally scrollable Markdown tables.
  - Per-concept **Study Chat** answers short, direct follow-up questions grounded in the graph and notes, persists per concept in Google Drive, and is never stored in the shared server cache.
- **Subject Folders & Rolling Dashboard (`/dashboard`):**
  - Organize graphs into Google Drive **Subject Folders** (create, rename, move graphs, and trash folders safely to Google Drive Trash while automatically rescuing any PDF shared with a surviving graph).
  - Split layout with a rolling folder list on the left and vertical-roll glass graph capsules (plus a plain List toggle) on the right.
- **Dedicated Settings & Transparent Terms (`/settings`, `/terms`):**
  - Manage Google account sign-out, active Drive folder, and independent Gemini/Groq API keys without losing in-memory keys on navigation.
  - `/terms` opens signed out and documents eligibility (18+, unavailable in the EEA, UK, and Switzerland), hosting, Drive storage, 30-day cache expiry, and Gemini/Groq data-use policies.

---

## Architecture Overview

### Tech Stack
- **Framework:** Next.js (App Router), React, TypeScript, Tailwind CSS
- **3D & Motion:** Three.js, `@react-three/fiber`, `@react-three/drei`, Lenis (landing scroll)
- **PDF & Math:** `pdfjs-dist` (client-side worker in `public/pdf.worker.min.mjs`), KaTeX
- **AI & Grounding:** Google Gemini API (`@google/genai`), GroqCloud API, Wikipedia REST API
- **Validation & Persistence:** Zod, Google Identity Services + Google Drive API + Google Picker API, Upstash Redis (`@upstash/redis`)

### Storage: Browser ↔ Google Drive Directly
Star Atlas has **no user or document database of its own**. The browser talks directly to Google Drive using the narrow `drive.file` scope (required) and optional `drive.appdata` scope (only if the user opts into saving keys):

| File / Folder in User's Drive | Purpose |
| :--- | :--- |
| `index.json` | Dashboard manifest of Subject folders, graphs, concept counts, and tombstones |
| Subject subfolders | App-created folders grouping related graphs and their source PDFs |
| `graph_<id>.json` | Concept DAG (nodes, edges, topological depths) and per-page PDF text chunks |
| `explanations_<id>.json` | Saved concept explanations (versioned; older prompt/prereq versions remain visible with a Regenerate option) |
| `progress_<id>.json` | Per-concept timestamped mastery state synced via a single-flight queue and Last-Write-Wins (LWW) merge |
| `chats_<id>.json` | Per-concept study chat histories (deleted when the graph is deleted; never cached on the server) |
| Source PDFs | Uploaded directly from browser to Drive (resumable 2 MiB chunks above 5 MB) |
| `gemini-key.json` & `groq-key.json` *(optional, hidden `appDataFolder`)* | Saved separately only when the user checks **Remember my keys** (unchecked by default); removable anytime in **Settings** |

### Stateless Backend, AI Routing & Shared Cache
- **API Routes (`src/app/api/`):**
  - `POST /api/ocr` — Transcribes up to 2 compressed scanned page images per batch via Gemini Vision (`maxDuration = 180`).
  - `POST /api/extract` — Extracts concepts, prerequisites, and external terms into a cycle-free DAG via Gemini (`maxDuration = 180`).
  - `POST /api/merge` — Generates compact cross-slice merge diffs and deterministically applies them (`maxDuration = 180`).
  - `POST /api/explain` — Generates prerequisite-aware explanations via **Groq** first (`openai/gpt-oss-120b`, strict JSON schema, source trimmed to stay within free-tier TPM limits) with automatic fallback to **Gemini**, plus Wikipedia summaries for external nodes (`maxDuration = 240`).
  - `POST /api/chat` — Answers per-concept study questions via **Groq** first with automatic **Gemini** fallback; never cached (`maxDuration = 240`).
  - `POST /api/verify-key` & `POST /api/verify-groq-key` — Lightweight key verification (`maxDuration = 60` / `30`).
  - `GET /api/limits` — Returns active client/server upload and chunking limits.
- **Gemini Model Chain & Pacing:** `gemini-3.5-flash-lite` → `gemini-3.1-flash-lite` → `gemini-3.8-flash`, serialized per-key in-memory pacer (`<= 15 req/min`, `4100 ms` minimum spacing) covering retries and fallbacks.
- **Key Handling:** Both API keys stay strictly in **JS memory** in the browser (never `localStorage`, `sessionStorage`, or cookies) and are cleared on sign-out or account switch. Server routes never store or log API keys or OAuth tokens.
- **Shared Cache & Rate Limiting (Upstash Redis):**
  - Caches OCR, extract, merge, and explain responses in Upstash Redis as one key per entry (`cache:<namespace>:<sha256>`) with **30-day automatic expiry (`2,592,000` s)**. Study chat is never cached.
  - Rate limits use atomic Redis Lua scripts (`rl:<bucket>:ip|user:<sha256>:<window>`, `65` s TTL) enforcing per-user hashed-key limits alongside a 4× looser per-IP limit.
  - In local development when Upstash env vars are unset, caching falls back to local JSON files under `data/` (gitignored) and rate limiting falls back to in-memory counters. Cache or Redis failures fail open so requests still succeed.

### Project Structure

```text
src/
├── app/
│   ├── page.tsx                  # Landing page (3D glassy note ribbon) + onboarding wizard
│   ├── dashboard/page.tsx        # Split folder roll + vertical-roll graph capsule deck / list
│   ├── atlas/[id]/page.tsx       # 3D Star Staircase + Reading Panel + Study Chat
│   ├── settings/page.tsx         # Account, Drive folder, and Gemini/Groq API key management
│   ├── terms/page.tsx            # Public Terms & Privacy page (opens signed out)
│   └── api/                      # Stateless OCR, extract, merge, explain, chat, verify & limits routes
├── components/
│   ├── atlas/                    # StaircaseCanvas (R3F), AtlasViewer, AtlasListView
│   ├── dashboard/                # DashboardDeck, FolderRoll, DashboardModals, FolderModals
│   ├── drive/                    # DriveGate, Reconnect banners, Key modals, HowToGetKeysToggle
│   ├── landing/                  # NoteRibbonScene (R3F), SageOnboarding
│   ├── panel/                    # TopBar, ReadingPanel, ConceptChat
│   └── ui/                       # BracketButton, ModalPortal
├── config/                       # limits.ts, gemini.ts, groq.ts
├── lib/
│   ├── drive/                    # auth.ts, client.ts, sync.ts, context.tsx
│   ├── graph.ts                  # DFS cycle breaking, Kahn topological sort, stateless merge engine
│   ├── pdf-client.ts             # Client-side pdfjs-dist extraction, OCR detection & image compression
│   ├── llm.ts & groq.ts          # Model chains, pacer, LaTeX-safe JSON repair, Groq/Gemini clients
│   ├── math-render.ts            # KaTeX math renderer, stray-backslash cleaner, Markdown tables
│   ├── cache.ts, rate-limit.ts & redis.ts  # Upstash Redis + local dev fallbacks
│   └── ...                       # prompts.ts, staircase-layout.ts, progress-queue.ts, motion.ts, etc.
└── types/                        # Zod schemas & TypeScript types (graph.ts, drive.ts, atlas.ts)
scripts/
└── test-*.ts                     # Unit & mocked integration test suites (no live API keys needed)
```

---

## Forking & Local Setup

Follow these steps if you want to fork or clone Star Atlas and run or modify it locally.

### 1. Prerequisites
- **Node.js 20+** and **npm**
- A **Google Cloud** account (free — no billing required) for OAuth + Google Drive/Picker credentials
- **Free API keys** for in-app testing (entered in the browser UI, not `.env.local`):
  - A free Gemini API key from [Google AI Studio](https://aistudio.google.com/apikey) *(do not link a billing account)*
  - A free Groq API key from [Groq Console](https://console.groq.com/keys) *(do not enable billing)*
- *(Optional for local dev; required for multi-instance production hosting)* A free [Upstash Redis](https://console.upstash.com) database

### 2. Fork, Clone & Install

```bash
git clone https://github.com/<your-username>/time-travel-graph.git
cd time-travel-graph
npm install
```

### 3. Set Up Google Cloud (Required for Sign-In & Drive)
1. Create a new project in [Google Cloud Console](https://console.cloud.google.com/) and note your **Project Number** (numeric ID on the project dashboard — this becomes `NEXT_PUBLIC_GOOGLE_APP_ID`).
2. Enable both APIs under **APIs & Services → Library**:
   - **Google Drive API**
   - **Google Picker API**
3. Configure **Google Auth platform**:
   - **Branding / Audience:** Choose **External** (leave in **Testing** while developing) and add your own Google email under **Audience → Test users**.
   - **Data Access → Add or remove scopes:** Add both scopes and click **Save**:
     - `https://www.googleapis.com/auth/drive.file`
     - `https://www.googleapis.com/auth/drive.appdata`
   - **Clients → Create Client (Web application):** Add your local URLs to **Authorized JavaScript origins**:
     - `http://localhost:3000`
     - `http://localhost:3001` *(optional, if you test production builds on 3001)*
     - Copy the resulting Client ID for `NEXT_PUBLIC_GOOGLE_CLIENT_ID`.
4. Create a Picker API key under **APIs & Services → Credentials → Create credentials → API key**:
   - Under **Application restrictions → Websites**, add:
     - `http://localhost:3000/*`
     - `http://localhost:3001/*`
     - `https://docs.google.com/*` *(required by Google Picker's iframe)*
   - Under **API restrictions**, restrict the key to **Google Picker API** and **Google Drive API**.
   - Copy the key for `NEXT_PUBLIC_GOOGLE_PICKER_API_KEY`.

### 4. (Optional) Set Up Upstash Redis
If you skip this step in local development, Star Atlas automatically falls back to local JSON cache files in `data/` and in-memory rate limiting.

To test Redis caching and rate limiting locally (or before deploying to Vercel):
1. Create a free Redis database at [console.upstash.com](https://console.upstash.com) (turn **Eviction** **On**; do not add a payment method for the free tier).
2. Open the database's **Details → Connect → REST** tab (keep **Read-Only Token** Off) and copy `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN`.

### 5. Configure `.env.local`
Copy `.env.example` to `.env.local` and fill in your values (`.env.local` is gitignored — never commit real keys or tokens):

```env
NEXT_PUBLIC_GOOGLE_CLIENT_ID=your-oauth-web-client-id.apps.googleusercontent.com
NEXT_PUBLIC_GOOGLE_PICKER_API_KEY=your-google-picker-api-key
NEXT_PUBLIC_GOOGLE_APP_ID=123456789012

# Optional in local dev (falls back to data/ + in-memory); set in production
UPSTASH_REDIS_REST_URL=
UPSTASH_REDIS_REST_TOKEN=
```

| Variable | Required | Description |
| :--- | :--- | :--- |
| `NEXT_PUBLIC_GOOGLE_CLIENT_ID` | Yes | OAuth 2.0 Web Client ID for Google Identity Services (`drive.file` + optional `drive.appdata`). |
| `NEXT_PUBLIC_GOOGLE_PICKER_API_KEY` | Yes | Google Cloud API key restricted to Google Picker & Drive APIs and your HTTP referrers. |
| `NEXT_PUBLIC_GOOGLE_APP_ID` | Yes | Numeric Google Cloud Project Number passed to Google Picker's `setAppId()`. |
| `UPSTASH_REDIS_REST_URL` | Prod / Optional Dev | Upstash Redis REST endpoint for 30-day shared caches and rate limiting. |
| `UPSTASH_REDIS_REST_TOKEN` | Prod / Optional Dev | Upstash Redis Standard REST token (not read-only). |

### 6. Run Locally

```bash
npm run dev
```

Open `http://localhost:3000`, scroll to sign in with your test Google account, create or pick a Drive folder, and enter your free Gemini and Groq keys in the onboarding screen.

To test a production build locally:

```bash
npm run build
npx next start -p 3001
```

### 7. Testing & Verification
All test suites in `scripts/test-*.ts` use mocks/stubs and require **no live API keys or Google sign-in**. All three checks should pass with exit code `0`:

**TypeScript check:**
```bash
npx tsc --noEmit
```

**Run all test suites (macOS / Linux / Git Bash):**
```bash
for f in scripts/test-*.ts; do echo "=== $f ===" && npx tsx "$f" || exit 1; done
```

**Run all test suites (Windows PowerShell):**
```powershell
Get-ChildItem scripts/test-*.ts | ForEach-Object { Write-Host "=== $($_.Name) ==="; npx tsx $_.FullName; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE } }
```

**Production build:**
```bash
npm run build
```

### 8. Key Notes for Local Modifications
1. **Read `AGENTS.md` first:** It documents Star Atlas's motion rules (single animation loop, `prefers-reduced-motion`, DPR caps, demand rendering) and strict key-storage/privacy invariants (keys in JS memory only unless saved to `appDataFolder`, zero logging of keys/tokens/PDF text).
2. **Preserve core invariants:**
   - Keep `pdfjs-dist` v6 cleanup on `loadingTask.destroy()` inside `finally`.
   - Enforce `assertValidFolderId` (`parents: [folderId]`) on Drive writes and never trash/rename the user's main folder.
   - Keep `/atlas/[id]` progress and explanation saves non-disruptive (never remount or reset the 3D staircase when saving).
   - Never commit `.env.local`, `data/`, or real API keys/tokens.
