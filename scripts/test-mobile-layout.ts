import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  computePinchZoom,
  computeTwoFingerPan,
  computeZoomLimits,
  DEFAULT_MAX_ZOOM,
  DEFAULT_MIN_ZOOM,
} from "../src/lib/staircase-zoom";

const ROOT = process.cwd();

function testPinchZoom() {
  // Small graph (<= 60 concepts) respects [0.42, 1.9]
  const smallZoomIn = computePinchZoom({
    currentZoom: 1.0,
    prevDist: 100,
    nextDist: 200, // fingers spread apart -> zoom in
    nodeCount: 24,
    baseDist: 40,
  });
  assert.equal(smallZoomIn, 0.5);

  const smallZoomInClamped = computePinchZoom({
    currentZoom: 0.5,
    prevDist: 100,
    nextDist: 500,
    nodeCount: 24,
    baseDist: 40,
  });
  assert.equal(smallZoomInClamped, DEFAULT_MIN_ZOOM);

  const smallZoomOut = computePinchZoom({
    currentZoom: 1.0,
    prevDist: 200,
    nextDist: 100, // fingers pinched together -> zoom out
    nodeCount: 24,
    baseDist: 40,
  });
  assert.equal(smallZoomOut, DEFAULT_MAX_ZOOM);

  // Invalid distances safely clamp and do not return NaN
  const invalid = computePinchZoom({
    currentZoom: 1.0,
    prevDist: 0,
    nextDist: 100,
    nodeCount: 24,
    baseDist: 40,
  });
  assert.equal(invalid, 1.0);

  // Large 136-concept graph can zoom in past 0.42 down to computeZoomLimits minZoom
  const { minZoom } = computeZoomLimits(136, 115);
  assert.ok(minZoom < DEFAULT_MIN_ZOOM);
  const largeZoomIn = computePinchZoom({
    currentZoom: 0.4,
    prevDist: 100,
    nextDist: 800,
    nodeCount: 136,
    baseDist: 115,
  });
  assert.equal(largeZoomIn, minZoom);
}

function testTwoFingerPan() {
  // Small graph locks horizontal targetX to 0 while allowing Y/Z pan inside bounds
  const smallPan = computeTwoFingerPan({
    prevMidX: 100,
    prevMidY: 100,
    nextMidX: 250,
    nextMidY: 160,
    currentTargetX: 0,
    currentTargetY: 0,
    currentTargetZ: 0,
    currentDist: 48,
    currentZoom: 1,
    az: 0,
    minX: -20,
    maxX: 20,
    minPanY: -10,
    maxPanY: 10,
    minZ: -15,
    maxZ: 15,
    nodeCount: 30,
  });
  assert.equal(smallPan.targetX, 0, "Small graph must keep targetX locked at 0");
  assert.ok(smallPan.targetY > 0 && smallPan.targetY <= 10);
  assert.ok(smallPan.targetZ < 0 && smallPan.targetZ >= -15);

  // Large graph pans horizontally and clamps within bounds
  const largePan = computeTwoFingerPan({
    prevMidX: 500,
    prevMidY: 100,
    nextMidX: 100,
    nextMidY: 100,
    currentTargetX: 0,
    currentTargetY: 0,
    currentTargetZ: 0,
    currentDist: 80,
    currentZoom: 0.5,
    az: 0,
    minX: -12,
    maxX: 12,
    minPanY: -10,
    maxPanY: 10,
    minZ: -15,
    maxZ: 15,
    nodeCount: 136,
  });
  assert.ok(largePan.targetX > 0 && largePan.targetX <= 14, "Large graph must pan horizontally within clamped bounds");
}

function testStaticMobileWiring() {
  const staircase = readFileSync(path.join(ROOT, "src/components/atlas/StaircaseCanvas.tsx"), "utf8");
  assert.ok(staircase.includes("touch-none"), "StaircaseCanvas must apply touch-none");
  assert.ok(staircase.includes("activePointersRef"), "StaircaseCanvas must track multi-touch pointers in a Map");
  assert.ok(staircase.includes("pointercancel") && staircase.includes("onPointerLeave={handlePointerLeave}"), "Must clean up on pointercancel and pointerleave");
  assert.ok(staircase.includes("computePinchZoom") && staircase.includes("computeTwoFingerPan"), "Must wire pure pinch-zoom and two-finger pan helpers");
  assert.ok(staircase.includes("boundWindowMove") && staircase.includes("boundWindowEnd"), "Must use stable listener refs so removeEventListener detaches cleanly");

  const viewer = readFileSync(path.join(ROOT, "src/components/atlas/AtlasViewer.tsx"), "utf8");
  assert.ok(viewer.includes("h-screen h-[100dvh]"), "AtlasViewer must use 100dvh with h-screen fallback");
  assert.ok(viewer.includes("flex-col overflow-hidden md:flex-row"), "AtlasViewer must stack on <768px and split side-by-side on md+");
  assert.ok(viewer.includes("basis-1/2 md:h-full md:w-1/2"), "AtlasViewer must split 50/50 on mobile and 50/50 on desktop");

  const panel = readFileSync(path.join(ROOT, "src/components/panel/ReadingPanel.tsx"), "utf8");
  assert.ok(panel.includes("min-h-0 flex-1 overflow-y-auto"), "ReadingPanel body must scroll cleanly inside bottom 50% pane");
  assert.ok(panel.includes("shrink-0 border-t px-4 py-3 md:px-6 md:py-4"), "ReadingPanel footer must stay compact & visible on mobile");

  const page = readFileSync(path.join(ROOT, "src/app/page.tsx"), "utf8");
  assert.ok(page.includes("justify-start px-6 pt-24 pb-6"), "Landing hero/closing must anchor upper on mobile");
  assert.ok(page.includes("md:justify-between md:pt-28 md:pb-10"), "Landing hero must preserve desktop layout");
  assert.ok(page.includes("md:justify-center md:pt-0 md:pb-0"), "Landing closing must preserve desktop layout");

  const scene = readFileSync(path.join(ROOT, "src/components/landing/NoteRibbonScene.tsx"), "utf8");
  assert.ok(scene.includes("size.width / size.height < 0.85"), "NoteRibbonScene must adapt framing for portrait screens (< 0.85)");
  assert.ok(scene.includes("frameloop=\"demand\"") && scene.includes("onReady"), "NoteRibbonScene must preserve AGENTS.md motion & reveal rules");
}

function main() {
  testPinchZoom();
  testTwoFingerPan();
  testStaticMobileWiring();
  console.log("PASS: mobile layout, portrait framing, pinch-zoom, 2-finger pan & 50/50 split verified");
}

main();
