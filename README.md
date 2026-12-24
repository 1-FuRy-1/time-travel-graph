# Star Atlas — Time-Travel Knowledge Graph

3D inverted-cone prerequisite tower and constrained explanation reader backed by **each user's own Google Drive** and their **own free Gemini API key** (BYOK — no server-side document database and no server-side `GEMINI_API_KEY` fallback).

## Architecture Overview

- **Storage (Browser ↔ Google Drive directly):** Uses the narrow `https://www.googleapis.com/auth/drive.file` scope for user files, plus the optional `https://www.googleapis.com/auth/drive.appdata` scope when users opt in to remembering their Gemini key. Each user stores:
  - `index.json` — lightweight dashboard manifest of graphs
  - `graph_<id>.json` — concept graph + chunks (loaded only when opening `/atlas/[id]`)
  - `explanations_<id>.json` — cached constrained explanations (stored separately so generating one explanation never rewrites the graph)
  - `progress_<id>.json` — per-concept timestamped mastery state (Last-Write-Wins so marking & unmarking sync across devices)
  - `chats_<id>.json` — per-concept study chat histories (deleted when the graph is deleted; never stored in the shared server cache)
  - Source PDFs — uploaded directly from browser to Drive (resumable upload for files > 5 MB)
  - `gemini-key.json` & `groq-key.json` *(optional, hidden `appDataFolder`)* — saved separately only when the user checks **Remember my keys** (unchecked by default); loaded and verified independently on sign-in, deletable via **Settings → Remove saved Gemini/Groq key**
- **AI Processing & Key Storage (Stateless Backend):** PDF processing routes (`/api/verify-key`, `/api/ocr`, `/api/extract`, `/api/merge`) use the user's free Gemini API key (`x-user-api-key` header) from [Google AI Studio](https://aistudio.google.com/apikey). `/api/verify-groq-key` verifies the user's free Groq API key (`x-user-groq-key` header) from [Groq Console](https://console.groq.com/keys) using Groq's zero-token `/openai/v1/models` endpoint. `/api/explain` and `/api/chat` send requests to Groq first (trimmed for free-tier per-minute token limits) and automatically fall back to Gemini when Groq is rate-limited or unavailable; study chat is never put in the shared server cache. In the browser, both keys are held in **JS memory only** (never `sessionStorage` or `localStorage`) and cleared on sign-out or account switch. User keys and Google OAuth tokens are never stored, cached, or logged on the server.

## Required Environment Variables

Create `.env.local` in `time-travel-graph/` with:

```env
NEXT_PUBLIC_GOOGLE_CLIENT_ID=your-oauth-web-client-id.apps.googleusercontent.com
NEXT_PUBLIC_GOOGLE_PICKER_API_KEY=your-google-picker-api-key
NEXT_PUBLIC_GOOGLE_APP_ID=123456789012
```

| Variable | Description |
| :--- | :--- |
| `NEXT_PUBLIC_GOOGLE_CLIENT_ID` | OAuth 2.0 Web Client ID for Google Identity Services (`drive.file` and optional `drive.appdata` scopes). Add your local/prod origins to Authorized JavaScript Origins. |
| `NEXT_PUBLIC_GOOGLE_PICKER_API_KEY` | Google Cloud API Key with the **Google Picker API** enabled (restrict to HTTP referrers). |
| `NEXT_PUBLIC_GOOGLE_APP_ID` | **Numeric Google Cloud Project Number** passed to `setAppId()` alongside `setOAuthToken()` so Google Picker works properly with the `drive.file` scope. |

## Development

```bash
npm install
npm run dev
```

## Verification

```bash
npx tsc --noEmit
npx tsx scripts/test-graph.ts
npm run build
```
