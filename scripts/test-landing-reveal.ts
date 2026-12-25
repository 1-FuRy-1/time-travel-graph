import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";

const ROOT = process.cwd();

function main() {
  const pageSrc = readFileSync(path.join(ROOT, "src/app/page.tsx"), "utf8");
  const sceneSrc = readFileSync(path.join(ROOT, "src/components/landing/NoteRibbonScene.tsx"), "utf8");

  // 1. NoteRibbonScene exposes onReady, invokes it via requestAnimationFrame inside useFrame,
  //    works with frameloop="demand", and falls back on WebGL unavailability or error.
  assert.ok(/onReady\?:\s*\(\)\s*=>\s*void/.test(sceneSrc), "NoteRibbonScene must expose optional onReady prop");
  assert.ok(sceneSrc.includes("frameloop=\"demand\""), "NoteRibbonScene must keep frameloop=\"demand\"");
  assert.ok(
    sceneSrc.includes("readyFiredRef.current = true") &&
      sceneSrc.includes("requestAnimationFrame") &&
      sceneSrc.includes("onReadyRef.current?.()"),
    "NoteRibbonScene must fire onReady once after first rendered frame via requestAnimationFrame"
  );
  assert.ok(sceneSrc.includes("cancelAnimationFrame(readyRafRef.current)"), "Must cancel pending rAF on unmount");
  assert.ok(
    sceneSrc.includes("canCreateWebGLContext") && sceneSrc.includes("SceneErrorBoundary"),
    "NoteRibbonScene must handle no-WebGL and render error fallbacks"
  );

  // 2. Landing overlay wiring & rules
  assert.ok(pageSrc.includes("onReady={handleSceneReady}"), "Landing page must pass onReady into NoteRibbonScene");
  assert.ok(!pageSrc.includes("Restoring session..."), "Landing page must never show 'Restoring session...'");
  assert.ok(pageSrc.includes("const LOADING_TEXT_DELAY_MS = 150;"), "Must delay 'Loading' text by ~150ms");
  assert.ok(pageSrc.includes("const FONT_READY_TIMEOUT_MS = 700;"), "Must cap document.fonts.ready wait");
  assert.ok(pageSrc.includes("const REVEAL_SAFETY_TIMEOUT_MS = 2500;"), "Must have ~2500ms hard safety timeout");
  assert.ok(pageSrc.includes("const REVEAL_FADE_MS = 280;"), "Must fade overlay out over ~250-300ms");
  assert.ok(
    pageSrc.includes("document.fonts?.ready"),
    "Must wait for document.fonts?.ready"
  );
  assert.ok(
    pageSrc.includes("showLoadingText ? (") && pageSrc.includes(">Loading</span>"),
    "Overlay must display only the word 'Loading' after the delay"
  );
  assert.ok(!pageSrc.includes("backdrop-filter") && !pageSrc.includes("backdropFilter") && !pageSrc.includes("backdrop-blur"), "Overlay must use zero backdrop blur");
  assert.ok(
    pageSrc.includes("SAGE_PALETTE.backdropGradient") && pageSrc.includes("SAGE_PALETTE.ink"),
    "Overlay must use landing sage gradient and #141812 ink token"
  );
  assert.ok(
    pageSrc.includes("const showRevealOverlay = !inOnboarding && setupStep !== \"ready\" && overlayMounted;"),
    "Overlay must render only on public landing view (not onboarding or signed-in redirect) and unmount after fade"
  );
  assert.ok(
    pageSrc.includes("pointerEvents: revealDone ? \"none\" : \"auto\""),
    "Overlay must set pointer-events: none immediately on reveal"
  );
  assert.ok(
    pageSrc.includes("reducedMotion ? \"none\"") && pageSrc.includes("if (reducedMotion)"),
    "Overlay must skip fade and unmount immediately under prefers-reduced-motion"
  );
  assert.ok(!pageSrc.includes("display: \"none\"") && !pageSrc.includes("display: 'none'"), "Landing page must never hide WebGL canvas with display: none");

  console.log("PASS: landing reveal overlay, onReady trigger, instant-load delay, fallbacks & motion rules verified");
}

main();
