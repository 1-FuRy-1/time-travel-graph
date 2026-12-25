<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->

## Star Atlas Motion Rules

Follow these rules on the landing page, dashboard, graph, and any new page (reuse `src/lib/motion.ts`):

- **One animation loop per page:** Motion is never driven directly by raw `scroll` or `wheel` events. When Lenis is used (`/` only), run it with `autoRaf: false` and call `lenis.raf(nowMs)` inside the page's single animation loop.
- **Frame-rate independent damping:** Ease towards targets with `dampValue` / `THREE.MathUtils.damp` using the same default feel as the landing page (`DEFAULT_MOTION_DAMP = 7`, optional `?damp=4|7|10` tuning).
- **Clamp frame time after idle:** Use `clampFrameDelta(elapsedMs)` so the first frame after an idle pause (`> 50ms`) steps gently (`1/60s`) and nothing jumps. Never drive card motion from wall-clock `elapsedTime` when the loop pauses on idle.
- **No React state updates per frame:** Drive 3D transforms and synchronized DOM styles via refs inside the animation loop.
- **Single source of truth for progress:** Text overlays and 3D objects must move from the exact same progress value.
- **Stop rendering when settled & skip hidden objects:** Use `frameloop="demand"` (or stop rAF cleanly once converged) and set `visible = false` for objects at or below `HIDDEN_OPACITY_THRESHOLD`.
- **DPR cap & reduced motion:** Cap WebGL pixel ratio at `MAX_CANVAS_DPR = 1.5` (`1` on compact/phone viewports; landing `NoteRibbonScene` caps mobile at `2` for crisp card text and thin lines) and honor `prefers-reduced-motion: reduce` (disable Lenis and rotational/drift motion).
- **Dashboard gestures:** One scroll gesture or swipe moves exactly one card and snaps (use `createWheelStepGate` to absorb touchpad momentum).
- **Graph scrolling & rendering exception:** Do **not** add Lenis on graph routes (`/atlas/[id]`); scrolling there zooms the 3D scene. As an explicit exception to the stop-when-settled rule, the graph canvas may render continuously for its gentle GPU ripple animation — **pause** animation updates when `document.hidden === true` (`visibilitychange`), and disable all ripple/opening motion (falling back to static `frameloop="demand"`) under `prefers-reduced-motion: reduce`.

## Star Atlas Key Storage Rules

- **API keys (Gemini & Groq) are memory-only in the browser:** Hold verified keys strictly in React state (JS memory). Never write them to `sessionStorage`, `localStorage`, cookies, or logs.
- **Optional account persistence (`drive.appdata`):** Only when the user checks **Remember my keys** (unchecked by default), save each verified key separately inside Google Drive's hidden `appDataFolder` (`https://www.googleapis.com/auth/drive.appdata`): `gemini-key.json` for Gemini and `groq-key.json` for Groq. Adding, updating, or removing one must never overwrite or delete the other. Keep `drive.file` required and treat `drive.appdata` as optional — declining it or load failures must fall back cleanly to entering keys for the current session.
- **Clearing & account isolation:** Clear both keys from memory on sign-out or account switch, and clear the matching key on **Settings → Remove saved Gemini/Groq key** (which also deletes its file from `appDataFolder`). On sign-in or reload, load and verify each saved key file separately before placing it in memory; if rejected (`401`), ask for a new key.
