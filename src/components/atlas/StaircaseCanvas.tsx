"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import * as THREE from "three";
import { ChevronDown, ChevronUp, RotateCcw } from "lucide-react";
import { BracketButton } from "@/components/ui/BracketButton";
import { renderInlineMathToHtml, sanitizeExplanationText } from "@/lib/math-render";
import { clampFrameDelta, getCanvasDpr } from "@/lib/motion";
import {
  TILE_HEIGHT,
  TILE_SIZE,
  type StaircaseLayoutResult,
  type StaircaseNodeLayout,
  type StaircaseTileData,
} from "@/lib/staircase-layout";
import {
  clampCameraPan,
  computePinchZoom,
  computeTwoFingerPan,
  computeZoomLimits,
} from "@/lib/staircase-zoom";
import type { ConceptEdge, StoredDocument } from "@/types/graph";

interface StaircaseCanvasProps {
  doc: StoredDocument;
  layout: StaircaseLayoutResult;
  understoodSet: Set<string>;
  selectedNodeId: string | null;
  missingNodeIds: Set<string>;
  activePathNodeIds: Set<string>;
  activePathEdges: ConceptEdge[];
  focusNonce: number;
  onSelectNode: (nodeId: string) => void;
}

function smoothEase(x: number): number {
  const c = x < 0 ? 0 : x > 1 ? 1 : x;
  return c * c * (3 - 2 * c);
}

/** Exact faceted 5-pointed 3D star geometry from the approved HTML preview. */
function createStarGeometry(): THREE.BufferGeometry {
  const pts = Array.from({ length: 10 }, (_, k) => {
    const a = Math.PI / 2 + (k * Math.PI) / 5;
    const r = k % 2 ? 0.34 : 0.76;
    return [Math.cos(a) * r, Math.sin(a) * r, 0];
  });
  const verts = pts.flatMap((p, k) => {
    const q = pts[(k + 1) % 10];
    return [
      0, 0, 0.36, p[0], p[1], p[2], q[0], q[1], q[2],
      0, 0, -0.36, q[0], q[1], q[2], p[0], p[1], p[2],
    ];
  });
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(verts, 3));
  geo.computeVertexNormals();
  return geo;
}

// Unified tile shader used by BOTH the base sheet AND the rising tiled staircase steps
const TILE_VERT = /* glsl */ `
  attribute vec3 aFlatPos;
  attribute vec3 aHomePos;
  attribute float aRadius;
  attribute float aStepIndex;

  uniform float uTime;
  uniform float uCalm;
  uniform float uStagger;
  uniform float uRippleSpeed;
  uniform float uIsStepTile;

  varying vec3 vNormal;
  varying float vWave;
  varying float vOn;
  varying float vLift;

  float ease(float x) {
    float c = clamp(x, 0.0, 1.0);
    return c * c * (3.0 - 2.0 * c);
  }

  void main() {
    // Phase 1: centre-out pond ripple lighting the dull tile sheet
    float front = (uTime - 0.6) * uRippleSpeed;
    float w = exp(-pow(aRadius - front, 2.0) / 2.2);
    float on = ease((front - aRadius) / 1.5 + 0.5);
    float rippleLift = (uCalm > 0.5) ? 0.0 : (w * 0.58 + sin(uTime * 1.45 - aRadius * 0.55) * 0.045 * on);

    // Phase 2: step tile strips peel straight out of the sheet and rise into staircase steps
    float stepLift = 0.0;
    if (uIsStepTile > 0.5) {
      stepLift = (uCalm > 0.5) ? 1.0 : ease((uTime - 2.05 - aStepIndex * uStagger) / 1.15);
    }

    vec3 basePos = mix(aFlatPos, aHomePos, stepLift);
    // Keep subtle ripple breath on lifted steps once settled
    float yOff = mix(rippleLift, sin(uTime * 1.5 - aStepIndex * 0.65) * 0.03 * stepLift, stepLift);
    vec3 worldPos = basePos + position + vec3(0.0, (uCalm > 0.5 ? 0.0 : yOff), 0.0);

    gl_Position = projectionMatrix * viewMatrix * vec4(worldPos, 1.0);
    vNormal = normal;
    vWave = (uCalm > 0.5) ? 0.0 : (w * (1.0 - stepLift * 0.7));
    vOn = (uCalm > 0.5) ? 1.0 : max(on, stepLift);
    vLift = stepLift;
  }
`;

const TILE_FRAG = /* glsl */ `
  uniform float uFly;
  uniform float uIsStepTile;

  varying vec3 vNormal;
  varying float vWave;
  varying float vOn;
  varying float vLift;

  void main() {
    vec3 dull = vec3(0.682, 0.714, 0.635);    // #aeb6a2
    vec3 lit = vec3(0.894, 0.984, 0.627);     // #e4fba0
    vec3 stepWhite = vec3(0.945, 0.972, 0.91); // crisp frosted white-sage step tile
    vec3 emisCol = vec3(0.659, 0.863, 0.165); // #a8dc2a

    vec3 L = normalize(vec3(-7.0, 6.0, 5.0));
    float diff = max(dot(normalize(vNormal), L), 0.0);
    float hemi = mix(0.74, 1.0, vNormal.y * 0.5 + 0.5);
    float shade = hemi * 0.62 + diff * 0.44;

    vec3 baseCol = mix(dull, lit, vOn);
    // Settled staircase tiles keep exact sheet material, softening lightly toward frosted white-lime
    if (uIsStepTile > 0.5) {
      baseCol = mix(baseCol, stepWhite, vLift * 0.42);
    }

    vec3 col = baseCol * shade + emisCol * (vWave * 0.72 + vOn * (uIsStepTile > 0.5 ? 0.11 : 0.14));
    float alpha = (uIsStepTile > 0.5) ? 1.0 : clamp(1.0 - uFly * 0.68, 0.0, 1.0);
    gl_FragColor = vec4(col, alpha);
  }
`;

// Instanced flat-shaded Phong star shader matching HTML lighting + per-star color & wave glow
const STAR_VERT = /* glsl */ `
  attribute vec3 aColor;
  attribute float aGlow;

  varying vec3 vColor;
  varying float vGlow;
  varying vec3 vWorldPos;

  void main() {
    vec4 wp = modelMatrix * instanceMatrix * vec4(position, 1.0);
    vWorldPos = wp.xyz;
    vColor = aColor;
    vGlow = aGlow;
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const STAR_FRAG = /* glsl */ `
  varying vec3 vColor;
  varying float vGlow;
  varying vec3 vWorldPos;

  void main() {
    vec3 N = normalize(cross(dFdx(vWorldPos), dFdy(vWorldPos)));
    vec3 V = normalize(cameraPosition - vWorldPos);
    vec3 L = normalize(vec3(-7.0, 6.0, 5.0));
    vec3 H = normalize(L + V);

    vec3 skyCol = vec3(1.0, 1.0, 1.0);
    vec3 gndCol = vec3(0.706, 0.761, 0.624);
    vec3 hemi = mix(gndCol, skyCol, N.y * 0.5 + 0.5) * 0.62;

    float diff = max(dot(N, L), 0.0) * 0.70;
    float spec = pow(max(dot(N, H), 0.0), 80.0) * 0.52;

    vec3 emis = vec3(0.561, 0.749, 0.125) * (vGlow * 0.55);
    vec3 col = vColor * (hemi + diff + vec3(0.18)) + vec3(spec) + emis;
    gl_FragColor = vec4(col, 1.0);
  }
`;

function buildTileInstancedGeo(tiles: StaircaseTileData[]): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(TILE_SIZE, TILE_HEIGHT, TILE_SIZE);
  const count = Math.max(1, tiles.length);
  const flat = new Float32Array(count * 3);
  const home = new Float32Array(count * 3);
  const rad = new Float32Array(count);
  const stepIdx = new Float32Array(count);

  for (let i = 0; i < tiles.length; i++) {
    const t = tiles[i];
    flat[i * 3 + 0] = t.flatX;
    flat[i * 3 + 1] = t.flatY;
    flat[i * 3 + 2] = t.flatZ;

    home[i * 3 + 0] = t.homeX;
    home[i * 3 + 1] = t.homeY;
    home[i * 3 + 2] = t.homeZ;

    rad[i] = t.r;
    stepIdx[i] = t.stepIndex;
  }

  g.setAttribute("aFlatPos", new THREE.InstancedBufferAttribute(flat, 3));
  g.setAttribute("aHomePos", new THREE.InstancedBufferAttribute(home, 3));
  g.setAttribute("aRadius", new THREE.InstancedBufferAttribute(rad, 1));
  g.setAttribute("aStepIndex", new THREE.InstancedBufferAttribute(stepIdx, 1));
  return g;
}

interface LabelBox {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

function boxesOverlap(a: LabelBox, b: LabelBox): boolean {
  return !(a.right < b.left || a.left > b.right || a.bottom < b.top || a.top > b.bottom);
}

const LIME_HEX = new THREE.Color(0xcdf25f);
const CORAL_HEX = new THREE.Color(0xf07866);
const WHITE_HEX = new THREE.Color(0xf2f6ee);
const EDGE_NORMAL = new THREE.Color(0x7d8c74);
const EDGE_SELECTED = new THREE.Color(0x000000);
const RING_NORMAL = new THREE.Color(0x5c6b54);
const RING_SELECTED = new THREE.Color(0x141812);
const RING_MISSING = new THREE.Color(0xc0493a);

const CAMERA_FOV = 30;

interface CameraGoal {
  az: number;
  pol: number;
  zoom: number;
  targetX: number;
  targetY: number;
  targetZ: number;
  dist: number;
}

/**
 * Projects every real step corner, star bound (including selected scale + wave lift),
 * and resting label margin through a real PerspectiveCamera so the entire staircase fits
 * strictly inside the visible pane BELOW the Reset view / Replay intro buttons with
 * clean margin on every side.
 */
function solveFittedCamera(
  layout: StaircaseLayoutResult,
  az: number,
  pol: number,
  paneWidth: number,
  paneHeight: number,
  fovDeg = CAMERA_FOV
): CameraGoal {
  const safeW = Math.max(240, paneWidth);
  const safeH = Math.max(240, paneHeight);
  const aspect = safeW / safeH;

  // Dynamic safe NDC rectangle measured from actual pixel margins:
  // Top clears Reset view / Replay intro bar (~52px + breathing room).
  const isShortPane = safeH < 520;
  const padLeftPx = isShortPane ? 14 : 22;
  const padRightPx = isShortPane ? 14 : 22;
  const padTopPx = isShortPane ? 54 : 74;
  const padBottomPx = isShortPane ? 14 : 22;

  const safeMinX = -1 + (padLeftPx / safeW) * 2;
  const safeMaxX = 1 - (padRightPx / safeW) * 2;
  const safeMaxY = 1 - (padTopPx / safeH) * 2;
  const safeMinY = -1 + (padBottomPx / safeH) * 2;

  const targetSpanX = Math.max(0.6, safeMaxX - safeMinX);
  const targetSpanY = Math.max(0.6, safeMaxY - safeMinY);
  const targetMidX = (safeMinX + safeMaxX) * 0.5;
  const targetMidY = (safeMinY + safeMaxY) * 0.5;

  const pts: THREE.Vector3[] = [];
  for (const s of layout.steps) {
    const hw = s.widthTiles * 0.5;
    const hd = s.depthTiles * 0.5;
    pts.push(
      new THREE.Vector3(-hw, s.y - 0.08, s.z - hd),
      new THREE.Vector3(hw, s.y - 0.08, s.z - hd),
      new THREE.Vector3(-hw, s.y + 0.08, s.z + hd),
      new THREE.Vector3(hw, s.y + 0.08, s.z + hd)
    );
  }
  for (const n of layout.nodes) {
    pts.push(
      // Include selected scale (1.2x * 0.76) + max wave lift (+0.34) + ring margin
      new THREE.Vector3(n.x, n.y + 1.45, n.z),
      new THREE.Vector3(n.x - 1.05, n.y, n.z),
      new THREE.Vector3(n.x + 1.05, n.y, n.z),
      // Extra margin beneath stars for resting 2-line wrapped labels
      new THREE.Vector3(n.x, n.y - 1.75, n.z + 0.55)
    );
  }

  let minY = Infinity, maxY = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const p of pts) {
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
    if (p.z < minZ) minZ = p.z;
    if (p.z > maxZ) maxZ = p.z;
  }

  let targetY = (minY + maxY) * 0.5;
  let targetZ = (minZ + maxZ) * 0.5;
  let dist = Math.max(maxY - minY, maxZ - minZ, layout.maxRowWidth) * 2.4 + 14;

  const cam = new THREE.PerspectiveCamera(fovDeg, aspect, 0.1, 600);
  const v = new THREE.Vector3();
  const upDir = new THREE.Vector3();
  const forward = new THREE.Vector3();
  const right = new THREE.Vector3();
  const worldUp = new THREE.Vector3(0, 1, 0);

  for (let iter = 0; iter < 12; iter++) {
    cam.position.set(
      Math.sin(az) * Math.cos(pol) * dist,
      targetY + Math.sin(pol) * dist,
      targetZ + Math.cos(az) * Math.cos(pol) * dist
    );
    cam.lookAt(0, targetY, targetZ);
    cam.updateMatrixWorld(true);

    let ndcMinX = Infinity, ndcMaxX = -Infinity;
    let ndcMinY = Infinity, ndcMaxY = -Infinity;
    for (const p of pts) {
      v.copy(p).project(cam);
      if (v.x < ndcMinX) ndcMinX = v.x;
      if (v.x > ndcMaxX) ndcMaxX = v.x;
      if (v.y < ndcMinY) ndcMinY = v.y;
      if (v.y > ndcMaxY) ndcMaxY = v.y;
    }

    const spanX = Math.max(0.05, ndcMaxX - ndcMinX);
    const spanY = Math.max(0.05, ndcMaxY - ndcMinY);
    const ndcMidY = (ndcMinY + ndcMaxY) * 0.5;

    // Shift look-at target along screen-up so the projected bounding box centers strictly at targetMidY
    cam.getWorldDirection(forward);
    right.crossVectors(forward, worldUp).normalize();
    upDir.crossVectors(right, forward).normalize();
    const halfViewH = Math.tan(((fovDeg * Math.PI) / 180) * 0.5) * dist;
    const shiftWorld = (ndcMidY - targetMidY) * halfViewH;
    targetY += upDir.y * shiftWorld;
    targetZ += upDir.z * shiftWorld;

    const scale = Math.max(spanX / targetSpanX, spanY / targetSpanY);
    dist *= scale;

    if (
      Math.abs(ndcMidY - targetMidY) < 0.004 &&
      Math.abs(Math.max(spanX / targetSpanX, spanY / targetSpanY) - 1) < 0.004 &&
      Math.abs((ndcMinX + ndcMaxX) * 0.5 - targetMidX) < 0.05
    ) {
      break;
    }
  }

  // Cap extreme zoom-out on huge graphs (e.g. 300 concepts) so stars/labels stay readable;
  // users can drag to pan & scroll to zoom smoothly.
  if (layout.nodes.length > 60 && dist > 115) {
    dist = 115;
    targetY = Math.min(layout.maxPanY, layout.minPanY + 6.5);
    targetZ = Math.max(layout.minZ + 12, layout.maxZ - 14);
  }

  return { az, pol, zoom: 1, targetX: 0, targetY, targetZ, dist };
}

interface StarPickResult {
  nodeId: string;
  label: string;
  distance: number;
}

interface StaircaseInnerProps {
  layout: StaircaseLayoutResult;
  understoodSet: Set<string>;
  selectedNodeId: string | null;
  hoveredNodeId: string | null;
  missingNodeIds: Set<string>;
  activePathNodeIds: Set<string>;
  activePathEdges: ConceptEdge[];
  timeRef: React.MutableRefObject<number>;
  hiddenRef: React.MutableRefObject<boolean>;
  reducedMotionRef: React.MutableRefObject<boolean>;
  camCurrentRef: React.MutableRefObject<CameraGoal>;
  camTargetRef: React.MutableRefObject<CameraGoal>;
  fittedCamRef: React.MutableRefObject<CameraGoal>;
  userMovedCamRef: React.MutableRefObject<boolean>;
  labelRefs: React.MutableRefObject<Map<string, HTMLButtonElement>>;
  pickStarAtClientRef: React.MutableRefObject<
    ((clientX: number, clientY: number, radius?: number) => StarPickResult | null) | null
  >;
  ensureNodeVisibleRef: React.MutableRefObject<((nodeId: string) => void) | null>;
  onSelectNode: (nodeId: string) => void;
  onHoverNode: (nodeId: string | null) => void;
  onIntroSettled: () => void;
}

function StaircaseInner({
  layout,
  understoodSet,
  selectedNodeId,
  hoveredNodeId,
  missingNodeIds,
  activePathNodeIds,
  activePathEdges,
  timeRef,
  hiddenRef,
  reducedMotionRef,
  camCurrentRef,
  camTargetRef,
  fittedCamRef,
  userMovedCamRef,
  labelRefs,
  pickStarAtClientRef,
  ensureNodeVisibleRef,
  onSelectNode,
  onHoverNode,
  onIntroSettled,
}: StaircaseInnerProps) {
  const { camera, size, gl } = useThree();

  const starGeo = useMemo(() => createStarGeometry(), []);
  const starEdgesGeo = useMemo(() => new THREE.EdgesGeometry(starGeo, 1), [starGeo]);
  // Slightly larger invisible hitbox box for reliable clicking on stars
  const hitGeo = useMemo(() => new THREE.BoxGeometry(1.9, 1.9, 1.35), []);
  // Thin, subtle external-concept ring (tube radius 0.02 vs old 0.048)
  const ringGeo = useMemo(() => new THREE.TorusGeometry(0.92, 0.02, 8, 40), []);

  useEffect(() => {
    return () => {
      starGeo.dispose();
      starEdgesGeo.dispose();
      hitGeo.dispose();
      ringGeo.dispose();
    };
  }, [starGeo, starEdgesGeo, hitGeo, ringGeo]);

  // Split unified sheet tiles cleanly into grounded background tiles vs rising step-strip tiles
  // (EXACT same size, gap, colour, and shader — zero rectangular holes, zero depth artifacts!)
  const { groundTiles, stepTiles } = useMemo(() => {
    const gt: StaircaseTileData[] = [];
    const st: StaircaseTileData[] = [];
    for (const t of layout.tiles) {
      if (t.stepIndex >= 0) st.push(t);
      else gt.push(t);
    }
    return { groundTiles: gt, stepTiles: st };
  }, [layout.tiles]);

  const groundTilesGeo = useMemo(() => buildTileInstancedGeo(groundTiles), [groundTiles]);
  const stepTilesGeo = useMemo(() => buildTileInstancedGeo(stepTiles), [stepTiles]);

  useEffect(() => {
    return () => {
      groundTilesGeo.dispose();
      stepTilesGeo.dispose();
    };
  }, [groundTilesGeo, stepTilesGeo]);

  const starInstancedGeo = useMemo(() => {
    const g = starGeo.clone();
    const count = Math.max(1, layout.nodes.length);
    g.setAttribute("aColor", new THREE.InstancedBufferAttribute(new Float32Array(count * 3), 3));
    g.setAttribute("aGlow", new THREE.InstancedBufferAttribute(new Float32Array(count), 1));
    return g;
  }, [starGeo, layout.nodes.length]);

  useEffect(() => {
    return () => {
      starInstancedGeo.dispose();
    };
  }, [starInstancedGeo]);

  const baseEdgeVerts = useMemo(
    () => (starEdgesGeo.getAttribute("position") as THREE.BufferAttribute).array as Float32Array,
    [starEdgesGeo]
  );
  const edgeVertsPerStar = baseEdgeVerts.length / 3;

  const batchedEdgesGeo = useMemo(() => {
    const count = layout.nodes.length;
    const total = Math.max(1, count * edgeVertsPerStar * 3);
    const posAttr = new THREE.BufferAttribute(new Float32Array(total), 3);
    posAttr.setUsage(THREE.DynamicDrawUsage);
    const colAttr = new THREE.BufferAttribute(new Float32Array(total), 3);
    colAttr.setUsage(THREE.DynamicDrawUsage);
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", posAttr);
    g.setAttribute("color", colAttr);
    g.setDrawRange(0, count * edgeVertsPerStar);
    return g;
  }, [layout.nodes.length, edgeVertsPerStar]);

  useEffect(() => {
    return () => {
      batchedEdgesGeo.dispose();
    };
  }, [batchedEdgesGeo]);

  const externalNodes = useMemo(
    () => layout.nodes.filter((n) => n.isExternal),
    [layout.nodes]
  );

  // Links strictly for the selected concept
  const { missingLinksGeo, knownLinksGeo } = useMemo(() => {
    const missPos: number[] = [];
    const knownPos: number[] = [];
    for (const edge of activePathEdges) {
      const a = layout.byId[edge.source];
      const b = layout.byId[edge.target];
      if (!a || !b) continue;
      const start = new THREE.Vector3(a.x, a.y, a.z);
      const end = new THREE.Vector3(b.x, b.y, b.z);
      const mid = start.clone().add(end).multiplyScalar(0.5);
      mid.y += 1.05;
      const pts = new THREE.QuadraticBezierCurve3(start, mid, end).getPoints(24);
      const bucket = understoodSet.has(edge.source) ? knownPos : missPos;
      for (let i = 0; i < pts.length - 1; i++) {
        bucket.push(pts[i].x, pts[i].y, pts[i].z, pts[i + 1].x, pts[i + 1].y, pts[i + 1].z);
      }
    }
    const mg = new THREE.BufferGeometry();
    mg.setAttribute("position", new THREE.Float32BufferAttribute(missPos, 3));
    const kg = new THREE.BufferGeometry();
    kg.setAttribute("position", new THREE.Float32BufferAttribute(knownPos, 3));
    return { missingLinksGeo: mg, knownLinksGeo: kg };
  }, [activePathEdges, layout.byId, understoodSet]);

  useEffect(() => {
    return () => {
      missingLinksGeo.dispose();
      knownLinksGeo.dispose();
    };
  }, [missingLinksGeo, knownLinksGeo]);

  const groundMatRef = useRef<THREE.ShaderMaterial | null>(null);
  const stepMatRef = useRef<THREE.ShaderMaterial | null>(null);
  const starsMeshRef = useRef<THREE.InstancedMesh | null>(null);
  const hitsMeshRef = useRef<THREE.InstancedMesh | null>(null);
  const ringsMeshRef = useRef<THREE.InstancedMesh | null>(null);
  const pathGroupRef = useRef<THREE.Group | null>(null);

  const dummy = useMemo(() => new THREE.Object3D(), []);
  const tmpVec = useMemo(() => new THREE.Vector3(), []);
  const tmpVec2 = useMemo(() => new THREE.Vector3(), []);
  const tmpQuat = useMemo(() => new THREE.Quaternion(), []);
  const tmpEuler = useMemo(() => new THREE.Euler(0, 0, 0, "XYZ"), []);
  const tmpScale = useMemo(() => new THREE.Vector3(), []);
  const introDoneRef = useRef(false);
  const liveStarPositionsRef = useRef<Array<{ node: StaircaseNodeLayout; x: number; y: number; z: number; rise: number }>>([]);
  const lastFitKeyRef = useRef<string>("");

  // Recompute exact full-staircase camera fit whenever layout OR real left-pane pixel size changes
  useEffect(() => {
    if (size.width <= 0 || size.height <= 0) return;
    const fitKey = `${layout.nodes.length}:${layout.totalHeight.toFixed(2)}:${Math.round(size.width)}x${Math.round(size.height)}`;
    if (lastFitKeyRef.current === fitKey) return;
    const isInitial = lastFitKeyRef.current === "";
    lastFitKeyRef.current = fitKey;

    const fitted = solveFittedCamera(layout, 0, layout.defaultPolar, size.width, size.height, CAMERA_FOV);
    fittedCamRef.current = fitted;

    if (isInitial || !userMovedCamRef.current) {
      camTargetRef.current = { ...fitted };
      if (isInitial) {
        camCurrentRef.current = { ...fitted };
      }
    }
  }, [camCurrentRef, camTargetRef, fittedCamRef, layout, size.height, size.width, userMovedCamRef]);

  // Glide view position smoothly so the selected star sits near the middle of the pane.
  // Moves ONLY position (targetX on large graphs, targetY, targetZ) — keeps zoom, dist, az, and pol untouched!
  // Smooth & interruptible via useFrame damping; instant jump for reduced motion.
  useEffect(() => {
    ensureNodeVisibleRef.current = (nodeId: string) => {
      const node = layout.byId[nodeId];
      if (!node) return;
      userMovedCamRef.current = true;
      const clamped = clampCameraPan({
        targetX: node.x,
        targetY: node.y,
        targetZ: node.z,
        minX: layout.minX,
        maxX: layout.maxX,
        minPanY: layout.minPanY,
        maxPanY: layout.maxPanY,
        minZ: layout.minZ,
        maxZ: layout.maxZ,
        nodeCount: layout.nodes.length,
      });
      camTargetRef.current.targetX = clamped.targetX;
      camTargetRef.current.targetY = clamped.targetY;
      camTargetRef.current.targetZ = clamped.targetZ;
      if (reducedMotionRef.current) {
        camCurrentRef.current.targetX = clamped.targetX;
        camCurrentRef.current.targetY = clamped.targetY;
        camCurrentRef.current.targetZ = clamped.targetZ;
      }
    };

    return () => {
      ensureNodeVisibleRef.current = null;
    };
  }, [camCurrentRef, camTargetRef, ensureNodeVisibleRef, layout, reducedMotionRef, userMovedCamRef]);

  // Direct raycaster against live visible star positions (bypasses stale InstancedMesh.boundingSphere!)
  useEffect(() => {
    const raycaster = new THREE.Raycaster();
    const ndc = new THREE.Vector2();
    const sphere = new THREE.Sphere();
    const hitPt = new THREE.Vector3();

    pickStarAtClientRef.current = (clientX: number, clientY: number, radius = 0.96) => {
      const rect = gl.domElement.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return null;
      ndc.set(
        ((clientX - rect.left) / rect.width) * 2 - 1,
        1 - ((clientY - rect.top) / rect.height) * 2
      );
      raycaster.setFromCamera(ndc, camera);

      const live = liveStarPositionsRef.current;
      let best: StarPickResult | null = null;
      for (let i = 0; i < live.length; i++) {
        const item = live[i];
        if (item.rise <= 0.08) continue;
        sphere.center.set(item.x, item.y, item.z);
        sphere.radius = radius * (item.node.nodeId === selectedNodeId ? 1.18 : 1.0);
        if (raycaster.ray.intersectSphere(sphere, hitPt)) {
          const d = raycaster.ray.origin.distanceTo(hitPt);
          if (!best || d < best.distance) {
            best = { nodeId: item.node.nodeId, label: item.node.label, distance: d };
          }
        }
      }
      return best;
    };

    return () => {
      pickStarAtClientRef.current = null;
    };
  }, [camera, gl.domElement, pickStarAtClientRef, selectedNodeId]);

  const rippleSpeed = Math.max(6.2, layout.sheetMaxRadius * 0.68);

  const groundUniforms = useMemo(
    () => ({
      uTime: { value: 0 },
      uCalm: { value: 0 },
      uStagger: { value: layout.introStaggerPerStep },
      uRippleSpeed: { value: rippleSpeed },
      uFly: { value: 0 },
      uIsStepTile: { value: 0 },
    }),
    [layout.introStaggerPerStep, rippleSpeed]
  );

  const stepUniforms = useMemo(
    () => ({
      uTime: { value: 0 },
      uCalm: { value: 0 },
      uStagger: { value: layout.introStaggerPerStep },
      uRippleSpeed: { value: rippleSpeed },
      uFly: { value: 0 },
      uIsStepTile: { value: 1 },
    }),
    [layout.introStaggerPerStep, rippleSpeed]
  );

  useFrame((_, rawDelta) => {
    if (hiddenRef.current) return;

    const calm = reducedMotionRef.current;
    const dt = clampFrameDelta(rawDelta * 1000);
    if (!calm) {
      timeRef.current += dt;
    }

    const t = calm ? 99 : timeRef.current;
    if (t >= layout.introEndSec && !introDoneRef.current) {
      introDoneRef.current = true;
      onIntroSettled();
    } else if (t < 1.0 && introDoneRef.current) {
      introDoneRef.current = false;
    }

    // Damped camera orbit + pan
    const k = calm ? 1 : 1 - Math.exp(-7 * dt);
    const cur = camCurrentRef.current;
    const tgt = camTargetRef.current;
    cur.az += (tgt.az - cur.az) * k;
    cur.pol += (tgt.pol - cur.pol) * k;
    cur.zoom += (tgt.zoom - cur.zoom) * k;
    cur.dist += (tgt.dist - cur.dist) * k;
    cur.targetX += (tgt.targetX - cur.targetX) * k;
    cur.targetY += (tgt.targetY - cur.targetY) * k;
    cur.targetZ += (tgt.targetZ - cur.targetZ) * k;

    const dist = cur.dist * cur.zoom;
    camera.position.set(
      cur.targetX + Math.sin(cur.az) * Math.cos(cur.pol) * dist,
      cur.targetY + Math.sin(cur.pol) * dist,
      cur.targetZ + Math.cos(cur.az) * Math.cos(cur.pol) * dist
    );
    camera.lookAt(cur.targetX, cur.targetY, cur.targetZ);

    const fly = smoothEase((t - 2.05) / 1.35);

    if (groundMatRef.current) {
      groundMatRef.current.uniforms.uTime.value = t;
      groundMatRef.current.uniforms.uCalm.value = calm ? 1 : 0;
      groundMatRef.current.uniforms.uFly.value = fly;
    }
    if (stepMatRef.current) {
      stepMatRef.current.uniforms.uTime.value = t;
      stepMatRef.current.uniforms.uCalm.value = calm ? 1 : 0;
      stepMatRef.current.uniforms.uFly.value = fly;
    }

    // Show selected concept's links cleanly once the stars settle
    if (pathGroupRef.current) {
      pathGroupRef.current.visible = t >= layout.introEndSec - 0.15 && activePathEdges.length > 0;
    }

    const starsMesh = starsMeshRef.current;
    const hitsMesh = hitsMeshRef.current;
    const ringsMesh = ringsMeshRef.current;
    const colAttr = starInstancedGeo.getAttribute("aColor") as THREE.InstancedBufferAttribute;
    const colArr = colAttr.array as Float32Array;
    const glowAttr = starInstancedGeo.getAttribute("aGlow") as THREE.InstancedBufferAttribute;
    const glowArr = glowAttr.array as Float32Array;

    const ePosAttr = batchedEdgesGeo.getAttribute("position") as THREE.BufferAttribute;
    const ePosArr = ePosAttr.array as Float32Array;
    const eColAttr = batchedEdgesGeo.getAttribute("color") as THREE.BufferAttribute;
    const eColArr = eColAttr.array as Float32Array;

    let ringIdx = 0;

    // Label visibility rules:
    //  - <= 25 concepts: ALWAYS show every name (zero culling drops!)
    //  - 26..60 concepts: show all non-overlapping names
    //  - > 60 concepts: show only selected, path, hovered, and nearby stars
    const forceAllLabels = layout.nodes.length <= 25;
    const showAllIfNoOverlap = layout.nodes.length <= 60;
    const anchor = selectedNodeId ? layout.byId[selectedNodeId] : null;
    const anchorX = anchor ? anchor.x : cur.targetX;
    const anchorY = anchor ? anchor.y : cur.targetY;
    const anchorZ = anchor ? anchor.z : cur.targetZ;

    const labelCandidates: Array<{
      id: string;
      x: number;
      y: number;
      dist: number;
      priority: number;
    }> = [];

    for (let i = 0; i < layout.nodes.length; i++) {
      const n: StaircaseNodeLayout = layout.nodes[i];
      // Stars emerge AFTER their step tile strip begins lifting (2.05 -> 2.85)
      const rise = calm
        ? 1
        : smoothEase((t - 2.9 - n.depthIndex * layout.introStaggerPerStep) / 1.05);
      const wave =
        calm || t < layout.introEndSec
          ? 0
          : Math.pow(
              Math.max(0, Math.sin(t * 1.85 - n.depthIndex * 0.9 - n.colInRow * 0.14)),
              8
            );

      const rotX = -0.3;
      const sway = calm ? 0.45 : Math.sin(t * 0.9 + n.depthIndex + n.colInRow) * 0.6;
      const rotY = (1 - rise) * 6.28 + sway;

      const px = THREE.MathUtils.lerp(n.flatX, n.x, rise);
      const py = THREE.MathUtils.lerp(n.flatY, n.y, rise) + wave * 0.34;
      const pz = THREE.MathUtils.lerp(n.flatZ, n.z, rise);

      // Keep live star coordinates current for direct click raycasting
      if (!liveStarPositionsRef.current[i]) {
        liveStarPositionsRef.current[i] = { node: n, x: px, y: py, z: pz, rise };
      } else {
        liveStarPositionsRef.current[i].node = n;
        liveStarPositionsRef.current[i].x = px;
        liveStarPositionsRef.current[i].y = py;
        liveStarPositionsRef.current[i].z = pz;
        liveStarPositionsRef.current[i].rise = rise;
      }

      const isSel = n.nodeId === selectedNodeId;
      const isHov = n.nodeId === hoveredNodeId;
      const isKnown = understoodSet.has(n.nodeId);
      const isMiss = missingNodeIds.has(n.nodeId);
      const sc = Math.max(0.001, rise) * (isSel ? 1.2 : isHov ? 1.1 : 1.0);

      tmpEuler.set(rotX, rotY, 0);
      tmpQuat.setFromEuler(tmpEuler);

      if (starsMesh) {
        if (rise <= 0.001) {
          tmpVec.set(px, -9999, pz);
          tmpScale.set(0.0001, 0.0001, 0.0001);
        } else {
          tmpVec.set(px, py, pz);
          tmpScale.set(sc, sc, sc);
        }
        dummy.position.copy(tmpVec);
        dummy.quaternion.copy(tmpQuat);
        dummy.scale.copy(tmpScale);
        dummy.updateMatrix();
        starsMesh.setMatrixAt(i, dummy.matrix);
      }

      // Larger invisible click hitbox synced with the star
      if (hitsMesh) {
        if (rise <= 0.05) {
          dummy.position.set(px, -9999, pz);
          dummy.scale.set(0.0001, 0.0001, 0.0001);
        } else {
          dummy.position.set(px, py, pz);
          dummy.quaternion.identity();
          dummy.scale.set(1, 1, 1);
        }
        dummy.updateMatrix();
        hitsMesh.setMatrixAt(i, dummy.matrix);
      }

      const fillCol = isKnown ? LIME_HEX : isMiss ? CORAL_HEX : WHITE_HEX;
      colArr[i * 3 + 0] = fillCol.r;
      colArr[i * 3 + 1] = fillCol.g;
      colArr[i * 3 + 2] = fillCol.b;
      glowArr[i] = wave;

      // Crisp faceted edges
      const eCol = isSel ? EDGE_SELECTED : EDGE_NORMAL;
      const baseOff = i * edgeVertsPerStar * 3;
      if (rise <= 0.001) {
        for (let v = 0; v < edgeVertsPerStar * 3; v++) ePosArr[baseOff + v] = -9999;
      } else {
        for (let v = 0; v < edgeVertsPerStar; v++) {
          tmpVec2
            .set(
              baseEdgeVerts[v * 3 + 0] * sc,
              baseEdgeVerts[v * 3 + 1] * sc,
              baseEdgeVerts[v * 3 + 2] * sc
            )
            .applyQuaternion(tmpQuat);
          const idx = baseOff + v * 3;
          ePosArr[idx + 0] = px + tmpVec2.x;
          ePosArr[idx + 1] = py + tmpVec2.y;
          ePosArr[idx + 2] = pz + tmpVec2.z;
          eColArr[idx + 0] = eCol.r;
          eColArr[idx + 1] = eCol.g;
          eColArr[idx + 2] = eCol.b;
        }
      }

      // Thin subtle ring marking external concepts
      if (n.isExternal && ringsMesh) {
        if (rise <= 0.001) {
          dummy.position.set(px, -9999, pz);
          dummy.scale.set(0.0001, 0.0001, 0.0001);
        } else {
          dummy.position.set(px, py, pz);
          dummy.rotation.set(Math.PI * 0.42, sway * 0.25, 0);
          dummy.scale.set(sc, sc, sc);
        }
        dummy.updateMatrix();
        ringsMesh.setMatrixAt(ringIdx, dummy.matrix);
        ringsMesh.setColorAt(ringIdx, isSel ? RING_SELECTED : isMiss ? RING_MISSING : RING_NORMAL);
        ringIdx++;
      }

      // Labels fixed strictly to each star's RESTING home position (never bob or swap!)
      if (fly > 0.25 || calm) {
        const isPath = activePathNodeIds.has(n.nodeId);
        if (!forceAllLabels) {
          if (!isSel && !isHov && !isPath) {
            if (!showAllIfNoOverlap) {
              const dAnchor = Math.hypot(n.x - anchorX, n.y - anchorY, n.z - anchorZ);
              const dCameraTarget = Math.hypot(
                n.x - cur.targetX,
                n.y - cur.targetY,
                n.z - cur.targetZ
              );
              if (Math.min(dAnchor, dCameraTarget) > 9.5) continue;
            }
          }
        }

        let priority = 4;
        if (isSel) priority = 0;
        else if (isHov) priority = 1;
        else if (isPath) priority = 2;
        else if (showAllIfNoOverlap) priority = 3;

        tmpVec.set(n.x, n.y - 0.88, n.z + 0.55);
        const camDist = camera.position.distanceTo(tmpVec);
        tmpVec.project(camera);
        if (tmpVec.z >= -1 && tmpVec.z <= 1) {
          const sx = (tmpVec.x + 1) * size.width * 0.5;
          const sy = (1 - tmpVec.y) * size.height * 0.5;
          if (sx >= -60 && sx <= size.width + 60 && sy >= -30 && sy <= size.height + 30) {
            labelCandidates.push({ id: n.nodeId, x: sx, y: sy, dist: camDist, priority });
          }
        }
      }
    }

    if (starsMesh) starsMesh.instanceMatrix.needsUpdate = true;
    if (hitsMesh) {
      hitsMesh.instanceMatrix.needsUpdate = true;
      // Keep InstancedMesh raycast boundingSphere valid after instances move off (0, -9999, 0)!
      if (!hitsMesh.boundingSphere) {
        hitsMesh.boundingSphere = new THREE.Sphere();
      }
      hitsMesh.boundingSphere.set(
        new THREE.Vector3(0, layout.totalHeight * 0.5, layout.center[2]),
        Math.max(layout.maxRowWidth, layout.totalHeight, Math.abs(layout.maxZ - layout.minZ)) + 20
      );
    }
    colAttr.needsUpdate = true;
    glowAttr.needsUpdate = true;
    ePosAttr.needsUpdate = true;
    eColAttr.needsUpdate = true;
    if (ringsMesh) {
      ringsMesh.instanceMatrix.needsUpdate = true;
      if (ringsMesh.instanceColor) ringsMesh.instanceColor.needsUpdate = true;
    }

    const labelAlpha = calm ? 1 : smoothEase((t - 2.95) / 0.85);
    const visible = new Map<string, { x: number; y: number }>();

    if (forceAllLabels) {
      // <= 25 concepts: show every name, always!
      for (const c of labelCandidates) {
        visible.set(c.id, { x: c.x, y: c.y });
      }
    } else {
      labelCandidates.sort((a, b) =>
        a.priority !== b.priority ? a.priority - b.priority : a.dist - b.dist
      );
      const accepted: LabelBox[] = [];
      const padX = 4;
      const padY = 3;

      for (const c of labelCandidates) {
        const el = labelRefs.current.get(c.id);
        if (!el) continue;
        const w = el.offsetWidth || 88;
        const h = el.offsetHeight || 22;
        const box: LabelBox = {
          left: c.x - w * 0.5 - padX,
          right: c.x + w * 0.5 + padX,
          top: c.y - padY,
          bottom: c.y + h + padY,
        };
        if (!accepted.some((b) => boxesOverlap(box, b))) {
          accepted.push(box);
          visible.set(c.id, { x: c.x, y: c.y });
        }
      }
    }

    for (const n of layout.nodes) {
      const el = labelRefs.current.get(n.nodeId);
      if (!el) continue;
      const pt = visible.get(n.nodeId);
      if (pt) {
        el.style.left = `${Math.round(pt.x)}px`;
        el.style.top = `${Math.round(pt.y)}px`;
        el.style.opacity = String(labelAlpha);
        el.style.pointerEvents = labelAlpha > 0.85 ? "auto" : "none";
      } else {
        el.style.opacity = "0";
        el.style.pointerEvents = "none";
      }
    }
  });

  return (
    <group>
      <hemisphereLight args={["#ffffff", "#b4c29f", 0.62]} />
      <directionalLight position={[-7, 6, 5]} intensity={0.7} color="#ffffff" />

      {/* Grounded background sheet tiles (fade softly once step strips lift off, no depth hole!) */}
      {groundTiles.length > 0 && (
        <instancedMesh
          key={`ground-tiles-${groundTiles.length}`}
          args={[groundTilesGeo, undefined, groundTiles.length]}
          frustumCulled={false}
          raycast={() => null}
        >
          <shaderMaterial
            ref={groundMatRef}
            vertexShader={TILE_VERT}
            fragmentShader={TILE_FRAG}
            uniforms={groundUniforms}
            transparent
            depthWrite={false}
          />
        </instancedMesh>
      )}

      {/* Step tile strips — EXACT same tile size, gap, colour & material as the sheet, lifting into steps */}
      {stepTiles.length > 0 && (
        <instancedMesh
          key={`step-tiles-${stepTiles.length}`}
          args={[stepTilesGeo, undefined, stepTiles.length]}
          frustumCulled={false}
          raycast={() => null}
        >
          <shaderMaterial
            ref={stepMatRef}
            vertexShader={TILE_VERT}
            fragmentShader={TILE_FRAG}
            uniforms={stepUniforms}
          />
        </instancedMesh>
      )}

      {/* Visual faceted 3D stars (1 draw call) */}
      <instancedMesh
        key={`stars-${layout.nodes.length}`}
        ref={starsMeshRef}
        args={[starInstancedGeo, undefined, layout.nodes.length]}
        frustumCulled={false}
        raycast={() => null}
      >
        <shaderMaterial vertexShader={STAR_VERT} fragmentShader={STAR_FRAG} />
      </instancedMesh>

      {/* Slightly larger invisible click hitbox per star (100% reliable picking!) */}
      <instancedMesh
        key={`hits-${layout.nodes.length}`}
        ref={hitsMeshRef}
        args={[hitGeo, undefined, layout.nodes.length]}
        frustumCulled={false}
        onPointerOver={(e) => {
          e.stopPropagation();
          if (e.instanceId === undefined) return;
          const n = layout.nodes[e.instanceId];
          if (n) {
            onHoverNode(n.nodeId);
            document.body.style.cursor = "pointer";
          }
        }}
        onPointerOut={() => {
          onHoverNode(null);
          document.body.style.cursor = "default";
        }}
      >
        <meshBasicMaterial transparent opacity={0} depthWrite={false} colorWrite={false} />
      </instancedMesh>

      {/* Crisp faceted edges for all stars (1 batched draw call) */}
      <lineSegments geometry={batchedEdgesGeo} raycast={() => null} frustumCulled={false}>
        <lineBasicMaterial vertexColors />
      </lineSegments>

      {/* Thin subtle rings marking external concepts */}
      {externalNodes.length > 0 && (
        <instancedMesh
          key={`ext-rings-${externalNodes.length}`}
          ref={ringsMeshRef}
          args={[ringGeo, undefined, externalNodes.length]}
          frustumCulled={false}
          raycast={() => null}
        >
          <meshBasicMaterial transparent opacity={0.68} />
        </instancedMesh>
      )}

      {/* Curved prerequisite links ONLY for the selected concept */}
      <group ref={pathGroupRef} visible={false}>
        <lineSegments geometry={missingLinksGeo} raycast={() => null}>
          <lineBasicMaterial color="#e4604e" />
        </lineSegments>
        <lineSegments geometry={knownLinksGeo} raycast={() => null}>
          <lineBasicMaterial color="#6f9418" />
        </lineSegments>
      </group>
    </group>
  );
}

export function StaircaseCanvas({
  doc,
  layout,
  understoodSet,
  selectedNodeId,
  missingNodeIds,
  activePathNodeIds,
  activePathEdges,
  focusNonce,
  onSelectNode,
}: StaircaseCanvasProps) {
  const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null);
  const [reducedMotion, setReducedMotion] = useState(false);
  const [tabHidden, setTabHidden] = useState(false);
  const [isCompact, setIsCompact] = useState(false);
  const [introActive, setIntroActive] = useState(true);

  const defaultCam = useMemo<CameraGoal>(
    () => ({
      az: 0,
      pol: layout.defaultPolar,
      zoom: 1,
      targetX: 0,
      targetY: layout.center[1],
      targetZ: layout.center[2],
      dist: Math.max(layout.maxRowWidth, layout.totalHeight) * 2.2 + 12,
    }),
    [layout.center, layout.defaultPolar, layout.maxRowWidth, layout.totalHeight]
  );

  const camCurrentRef = useRef<CameraGoal>({ ...defaultCam });
  const camTargetRef = useRef<CameraGoal>({ ...defaultCam });
  const fittedCamRef = useRef<CameraGoal>({ ...defaultCam });
  const userMovedCamRef = useRef(false);
  const lastIntroGraphIdRef = useRef<string | null>(null);
  const pickStarAtClientRef = useRef<
    ((clientX: number, clientY: number, radius?: number) => StarPickResult | null) | null
  >(null);
  const ensureNodeVisibleRef = useRef<((nodeId: string) => void) | null>(null);
  const timeRef = useRef(0);
  const reducedMotionRef = useRef(false);
  const hiddenRef = useRef(false);
  const labelRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
  const stageRef = useRef<HTMLDivElement | null>(null);

  // Play the intro ONLY when a graph first opens (doc.id changes) or when Replay intro is clicked.
  // Explanation saves, progress toggles, or re-renders must never restart the intro or reset zoom/position.
  useEffect(() => {
    if (lastIntroGraphIdRef.current === doc.id) return;
    lastIntroGraphIdRef.current = doc.id;
    userMovedCamRef.current = false;
    timeRef.current = reducedMotionRef.current ? 99 : 0;
    setIntroActive(!reducedMotionRef.current);
  }, [doc.id]);

  // Frame the selected concept when picked from Search / List (never shifting an already-visible star out of view!)
  const lastFocusRef = useRef(0);
  useEffect(() => {
    if (focusNonce === lastFocusRef.current) return;
    lastFocusRef.current = focusNonce;
    if (!selectedNodeId) return;
    ensureNodeVisibleRef.current?.(selectedNodeId);
  }, [focusNonce, selectedNodeId]);

  const resetView = useCallback(() => {
    userMovedCamRef.current = false;
    camTargetRef.current = { ...fittedCamRef.current };
  }, []);

  const replayIntro = useCallback(() => {
    timeRef.current = 0;
    userMovedCamRef.current = false;
    camTargetRef.current = { ...fittedCamRef.current };
    setIntroActive(!reducedMotionRef.current);
  }, []);

  const skipIntro = useCallback(() => {
    if (timeRef.current >= layout.introEndSec) {
      setIntroActive(false);
      return;
    }
    timeRef.current = layout.introEndSec + 0.5;
    setIntroActive(false);
  }, [layout.introEndSec]);

  const panVertically = useCallback(
    (dir: 1 | -1) => {
      const stepY = 2.8;
      const stepZ = -5.2;
      const panScale = Math.max(0.35, Math.min(1, (camCurrentRef.current.dist * camCurrentRef.current.zoom) / 48));
      const nextY = camTargetRef.current.targetY + dir * stepY * panScale;
      const nextZ = camTargetRef.current.targetZ + dir * stepZ * panScale;
      const clamped = clampCameraPan({
        targetX: camTargetRef.current.targetX,
        targetY: nextY,
        targetZ: nextZ,
        minX: layout.minX,
        maxX: layout.maxX,
        minPanY: layout.minPanY,
        maxPanY: layout.maxPanY,
        minZ: layout.minZ,
        maxZ: layout.maxZ,
        nodeCount: layout.nodes.length,
      });
      userMovedCamRef.current = true;
      camTargetRef.current.targetX = clamped.targetX;
      camTargetRef.current.targetY = clamped.targetY;
      camTargetRef.current.targetZ = clamped.targetZ;
    },
    [layout.maxPanY, layout.maxX, layout.maxZ, layout.minPanY, layout.minX, layout.minZ, layout.nodes.length]
  );

  useEffect(() => {
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const sync = (matches: boolean) => {
      reducedMotionRef.current = matches;
      setReducedMotion(matches);
      if (matches) {
        timeRef.current = 99;
        setIntroActive(false);
      }
    };
    sync(mq.matches);
    const onMq = (e: MediaQueryListEvent) => sync(e.matches);
    mq.addEventListener("change", onMq);

    const onResize = () => setIsCompact(window.innerWidth < 768);
    onResize();
    window.addEventListener("resize", onResize);

    const onVis = () => {
      hiddenRef.current = document.hidden;
      setTabHidden(document.hidden);
    };
    hiddenRef.current = document.hidden;
    setTabHidden(document.hidden);
    document.addEventListener("visibilitychange", onVis);

    return () => {
      mq.removeEventListener("change", onMq);
      window.removeEventListener("resize", onResize);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, []);

  useEffect(() => {
    if (!introActive) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      skipIntro();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [introActive, skipIntro]);

  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      userMovedCamRef.current = true;
      const { minZoom, maxZoom } = computeZoomLimits(
        layout.nodes.length,
        fittedCamRef.current.dist
      );
      camTargetRef.current.zoom = Math.max(
        minZoom,
        Math.min(maxZoom, camTargetRef.current.zoom * (1 + e.deltaY * 0.001))
      );
    };
    const onContext = (e: MouseEvent) => e.preventDefault();
    el.addEventListener("wheel", onWheel, { passive: false });
    el.addEventListener("contextmenu", onContext);
    return () => {
      el.removeEventListener("wheel", onWheel);
      el.removeEventListener("contextmenu", onContext);
    };
  }, [layout.nodes.length]);

  // Multi-touch pointer tracking (1-finger orbit/tap, 2-finger pinch-zoom + pan)
  const activePointersRef = useRef<Map<number, { x: number; y: number }>>(new Map());
  const gestureRef = useRef<{
    singleId: number | null;
    downX: number;
    downY: number;
    lastX: number;
    lastY: number;
    downEl: Element | null;
    moved: number;
    isPan: boolean;
    wasMultiTouch: boolean;
    prevPinchDist: number;
    prevMidX: number;
    prevMidY: number;
  }>({
    singleId: null,
    downX: 0,
    downY: 0,
    lastX: 0,
    lastY: 0,
    downEl: null,
    moved: 0,
    isPan: false,
    wasMultiTouch: false,
    prevPinchDist: 0,
    prevMidX: 0,
    prevMidY: 0,
  });
  const listenersAttachedRef = useRef(false);

  const handlePointerWindowMoveRef = useRef<((ev: PointerEvent) => void) | null>(null);
  const handlePointerWindowEndRef = useRef<((ev: PointerEvent) => void) | null>(null);

  const boundWindowMove = useCallback((ev: PointerEvent) => {
    handlePointerWindowMoveRef.current?.(ev);
  }, []);

  const boundWindowEnd = useCallback((ev: PointerEvent) => {
    handlePointerWindowEndRef.current?.(ev);
  }, []);

  const detachWindowPointerListeners = useCallback(() => {
    if (!listenersAttachedRef.current) return;
    listenersAttachedRef.current = false;
    window.removeEventListener("pointermove", boundWindowMove);
    window.removeEventListener("pointerup", boundWindowEnd);
    window.removeEventListener("pointercancel", boundWindowEnd);
  }, [boundWindowEnd, boundWindowMove]);

  useEffect(() => {
    return () => {
      detachWindowPointerListeners();
      activePointersRef.current.clear();
    };
  }, [detachWindowPointerListeners]);

  const handleSelectWithFrame = useCallback(
    (nodeId: string) => {
      if (introActive) skipIntro();
      onSelectNode(nodeId);
      ensureNodeVisibleRef.current?.(nodeId);
    },
    [introActive, onSelectNode, skipIntro]
  );

  // Sync latest window pointer handlers without re-binding listeners mid-gesture
  useEffect(() => {
    handlePointerWindowMoveRef.current = (ev: PointerEvent) => {
      const pointers = activePointersRef.current;
      if (!pointers.has(ev.pointerId)) return;
      pointers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
      const g = gestureRef.current;

      if (pointers.size >= 2) {
        const [p1, p2] = Array.from(pointers.values());
        const nextDist = Math.hypot(p2.x - p1.x, p2.y - p1.y);
        const nextMidX = (p1.x + p2.x) * 0.5;
        const nextMidY = (p1.y + p2.y) * 0.5;

        if (!g.wasMultiTouch || g.prevPinchDist <= 0) {
          g.wasMultiTouch = true;
          g.moved = 999;
          g.prevPinchDist = nextDist;
          g.prevMidX = nextMidX;
          g.prevMidY = nextMidY;
          userMovedCamRef.current = true;
          return;
        }

        userMovedCamRef.current = true;
        g.moved = 999;
        camTargetRef.current.zoom = computePinchZoom({
          currentZoom: camTargetRef.current.zoom,
          prevDist: g.prevPinchDist,
          nextDist,
          nodeCount: layout.nodes.length,
          baseDist: fittedCamRef.current.dist,
        });

        const panNext = computeTwoFingerPan({
          prevMidX: g.prevMidX,
          prevMidY: g.prevMidY,
          nextMidX,
          nextMidY,
          currentTargetX: camTargetRef.current.targetX,
          currentTargetY: camTargetRef.current.targetY,
          currentTargetZ: camTargetRef.current.targetZ,
          currentDist: camCurrentRef.current.dist,
          currentZoom: camTargetRef.current.zoom,
          az: camCurrentRef.current.az,
          minX: layout.minX,
          maxX: layout.maxX,
          minPanY: layout.minPanY,
          maxPanY: layout.maxPanY,
          minZ: layout.minZ,
          maxZ: layout.maxZ,
          nodeCount: layout.nodes.length,
        });
        camTargetRef.current.targetX = panNext.targetX;
        camTargetRef.current.targetY = panNext.targetY;
        camTargetRef.current.targetZ = panNext.targetZ;

        g.prevPinchDist = nextDist;
        g.prevMidX = nextMidX;
        g.prevMidY = nextMidY;
        return;
      }

      if (ev.pointerId !== g.singleId) return;
      const dx = ev.clientX - g.lastX;
      const dy = ev.clientY - g.lastY;
      g.moved += Math.abs(dx) + Math.abs(dy);
      if (g.moved > 6) userMovedCamRef.current = true;

      if (g.isPan) {
        const panScale = Math.max(
          0.25,
          Math.min(1.4, (camCurrentRef.current.dist * camCurrentRef.current.zoom) / 48)
        );
        const cosAz = Math.cos(camCurrentRef.current.az);
        const sinAz = Math.sin(camCurrentRef.current.az);
        const clamped = clampCameraPan({
          targetX: camTargetRef.current.targetX - dx * 0.045 * panScale * cosAz,
          targetY: camTargetRef.current.targetY + dy * 0.04 * panScale,
          targetZ:
            camTargetRef.current.targetZ -
            dy * 0.075 * panScale +
            dx * 0.045 * panScale * sinAz,
          minX: layout.minX,
          maxX: layout.maxX,
          minPanY: layout.minPanY,
          maxPanY: layout.maxPanY,
          minZ: layout.minZ,
          maxZ: layout.maxZ,
          nodeCount: layout.nodes.length,
        });
        camTargetRef.current.targetX = clamped.targetX;
        camTargetRef.current.targetY = clamped.targetY;
        camTargetRef.current.targetZ = clamped.targetZ;
      } else {
        camTargetRef.current.az = Math.max(-0.85, Math.min(0.85, camTargetRef.current.az - dx * 0.005));
        camTargetRef.current.pol = Math.max(0.24, Math.min(1.18, camTargetRef.current.pol + dy * 0.004));
      }
      g.lastX = ev.clientX;
      g.lastY = ev.clientY;
    };

    handlePointerWindowEndRef.current = (ev: PointerEvent) => {
      const pointers = activePointersRef.current;
      if (!pointers.has(ev.pointerId)) return;
      pointers.delete(ev.pointerId);
      const g = gestureRef.current;

      if (pointers.size >= 2) {
        const [p1, p2] = Array.from(pointers.values());
        g.prevPinchDist = Math.hypot(p2.x - p1.x, p2.y - p1.y);
        g.prevMidX = (p1.x + p2.x) * 0.5;
        g.prevMidY = (p1.y + p2.y) * 0.5;
        g.wasMultiTouch = true;
        g.moved = 999;
        return;
      }

      if (pointers.size === 1) {
        // Transitioning 2 -> 1 finger: reset drag origin & suppress tap so there is no camera jump
        const entry = pointers.entries().next().value as [number, { x: number; y: number }];
        g.singleId = entry[0];
        g.lastX = entry[1].x;
        g.lastY = entry[1].y;
        g.isPan = false;
        g.wasMultiTouch = true;
        g.moved = 999;
        g.prevPinchDist = 0;
        return;
      }

      detachWindowPointerListeners();
      const shouldPick = ev.type === "pointerup" && !g.wasMultiTouch && g.moved <= 6;
      const downEl = g.downEl;
      const moved = g.moved;
      g.singleId = null;
      g.downEl = null;
      g.prevPinchDist = 0;

      if (shouldPick) {
        const upEl = document.elementFromPoint(ev.clientX, ev.clientY);
        const picked = pickStarAtClientRef.current?.(ev.clientX, ev.clientY, 0.96) ?? null;
        if (process.env.NODE_ENV !== "production") {
          console.debug("[star-pick]", {
            downEl: downEl?.tagName,
            upEl: upEl?.tagName,
            picked: picked?.label ?? null,
            moved,
          });
        }
        if (introActive) {
          skipIntro();
        }
        if (picked) {
          handleSelectWithFrame(picked.nodeId);
        }
      }
    };
  }, [detachWindowPointerListeners, handleSelectWithFrame, introActive, layout, skipIntro]);

  // Drag + pinch-zoom + 2-finger pan + reliable click selection via direct raycast
  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest("[data-atlas-control='true']")) return;
    const pointers = activePointersRef.current;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

    const g = gestureRef.current;
    if (pointers.size === 1) {
      g.singleId = e.pointerId;
      g.downX = e.clientX;
      g.downY = e.clientY;
      g.lastX = e.clientX;
      g.lastY = e.clientY;
      g.downEl = document.elementFromPoint(e.clientX, e.clientY);
      g.moved = 0;
      g.isPan = e.shiftKey || e.button === 2 || e.button === 1;
      g.wasMultiTouch = false;
      g.prevPinchDist = 0;
    } else if (pointers.size >= 2) {
      const [p1, p2] = Array.from(pointers.values());
      g.wasMultiTouch = true;
      g.moved = 999;
      g.prevPinchDist = Math.hypot(p2.x - p1.x, p2.y - p1.y);
      g.prevMidX = (p1.x + p2.x) * 0.5;
      g.prevMidY = (p1.y + p2.y) * 0.5;
      userMovedCamRef.current = true;
    }

    if (!listenersAttachedRef.current) {
      listenersAttachedRef.current = true;
      window.addEventListener("pointermove", boundWindowMove);
      window.addEventListener("pointerup", boundWindowEnd);
      window.addEventListener("pointercancel", boundWindowEnd);
    }
  };

  const handlePointerLeave = (e: React.PointerEvent<HTMLDivElement>) => {
    // Clean up stray uncaptured mouse pointers on leave while keeping active touch drags alive
    if (e.pointerType === "mouse" && e.buttons === 0 && activePointersRef.current.has(e.pointerId)) {
      handlePointerWindowEndRef.current?.(e.nativeEvent);
    }
  };

  const handleIntroSettled = useCallback(() => {
    setIntroActive(false);
    // Snap/ease cleanly to exact fitted frame after intro if user didn't drag/zoom
    if (!userMovedCamRef.current) {
      camTargetRef.current = { ...fittedCamRef.current };
    }
  }, []);

  const frameloop = reducedMotion || tabHidden ? "demand" : "always";

  return (
    <div
      ref={stageRef}
      className="relative h-full w-full overflow-hidden touch-none select-none"
      style={{
        background:
          "radial-gradient(circle at 10% 85%, #dcf58a 0, transparent 50%), #eef2ec",
      }}
      onPointerDown={handlePointerDown}
      onPointerLeave={handlePointerLeave}
    >
      <Canvas
        frameloop={frameloop}
        dpr={getCanvasDpr(isCompact)}
        camera={{ fov: CAMERA_FOV, near: 0.1, far: 600, position: [0, 12, 24] }}
        gl={{ antialias: true, alpha: true, powerPreference: "high-performance" }}
      >
        <StaircaseInner
          layout={layout}
          understoodSet={understoodSet}
          selectedNodeId={selectedNodeId}
          hoveredNodeId={hoveredNodeId}
          missingNodeIds={missingNodeIds}
          activePathNodeIds={activePathNodeIds}
          activePathEdges={activePathEdges}
          timeRef={timeRef}
          hiddenRef={hiddenRef}
          reducedMotionRef={reducedMotionRef}
          camCurrentRef={camCurrentRef}
          camTargetRef={camTargetRef}
          fittedCamRef={fittedCamRef}
          userMovedCamRef={userMovedCamRef}
          labelRefs={labelRefs}
          pickStarAtClientRef={pickStarAtClientRef}
          ensureNodeVisibleRef={ensureNodeVisibleRef}
          onSelectNode={handleSelectWithFrame}
          onHoverNode={setHoveredNodeId}
          onIntroSettled={handleIntroSettled}
        />
      </Canvas>

      {/* Rounded frosted labels fixed to each star's resting position (compact so they never block adjacent stars) */}
      <div className="pointer-events-none absolute inset-0 overflow-hidden">
        {doc.graph.nodes.map((node) => {
          const isSel = node.id === selectedNodeId;
          return (
            <button
              key={node.id}
              type="button"
              ref={(el) => {
                if (el) labelRefs.current.set(node.id, el);
                else labelRefs.current.delete(node.id);
              }}
              onClick={(e) => {
                e.stopPropagation();
                // If clicking directly on top of a visible star, select THAT star rather than this label!
                const starUnderPointer = pickStarAtClientRef.current?.(e.clientX, e.clientY, 0.78);
                if (starUnderPointer && starUnderPointer.nodeId !== node.id) {
                  handleSelectWithFrame(starUnderPointer.nodeId);
                  return;
                }
                handleSelectWithFrame(node.id);
              }}
              className="font-sage absolute w-max max-w-[96px] -translate-x-1/2 cursor-pointer rounded-[8px] border px-[6px] py-[2.5px] text-center text-[10.5px] leading-[1.18] font-semibold transition-colors max-[700px]:max-w-[64px] max-[700px]:px-[4px] max-[700px]:py-[2px] max-[700px]:text-[8.5px]"
              style={{
                opacity: 0,
                pointerEvents: "none",
                backgroundColor: isSel ? "#141812" : "rgba(255, 255, 255, 0.88)",
                color: isSel ? "#ffffff" : "#141812",
                borderColor: isSel ? "#141812" : "rgba(20, 24, 18, 0.14)",
              }}
              dangerouslySetInnerHTML={{
                __html: renderInlineMathToHtml(sanitizeExplanationText(node.label)),
              }}
            />
          );
        })}
      </div>

      {/* Top-left controls */}
      <div
        data-atlas-control="true"
        className="absolute top-3 left-3 flex flex-wrap items-center gap-2"
        onPointerDown={(e) => e.stopPropagation()}
      >
        <BracketButton onClick={resetView} variant="secondary" size="sm">
          <RotateCcw className="h-3.5 w-3.5" />
          Reset view
        </BracketButton>
        <BracketButton onClick={replayIntro} variant="secondary" size="sm">
          Replay intro
        </BracketButton>
      </div>

      {/* Subtle vertical pan controls for tall graphs */}
      {layout.isTall && (
        <div
          data-atlas-control="true"
          className="font-sage absolute right-3 top-1/2 flex -translate-y-1/2 flex-col items-center gap-1.5"
          onPointerDown={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            onClick={() => panVertically(1)}
            className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-full border bg-white/80 text-[#141812] shadow-sm transition-colors hover:bg-[#d4f57a]"
            style={{ borderColor: "rgba(20, 24, 18, 0.16)" }}
            title="Pan up the staircase (or Shift+drag)"
            aria-label="Pan up"
          >
            <ChevronUp className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => panVertically(-1)}
            className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-full border bg-white/80 text-[#141812] shadow-sm transition-colors hover:bg-[#d4f57a]"
            style={{ borderColor: "rgba(20, 24, 18, 0.16)" }}
            title="Pan down the staircase (or Shift+drag)"
            aria-label="Pan down"
          >
            <ChevronDown className="h-4 w-4" />
          </button>
        </div>
      )}

      {/* Hidden cleanly as soon as intro completes */}
      {introActive && !reducedMotion && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            skipIntro();
          }}
          className="font-sage absolute bottom-4 left-1/2 -translate-x-1/2 cursor-pointer rounded-full border px-3.5 py-1.5 text-[11px] font-medium"
          style={{
            backgroundColor: "rgba(247, 250, 244, 0.90)",
            borderColor: "rgba(20, 24, 18, 0.15)",
            color: "#3e473a",
          }}
        >
          Click or press any key to skip
        </button>
      )}
    </div>
  );
}
