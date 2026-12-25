"use client";

import { Component, memo, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import * as THREE from "three";
import {
  clampFrameDelta,
  dampValue,
  getCanvasDpr,
  isVisibleOpacity,
  prefersReducedMotion,
} from "@/lib/motion";

interface NoteSpec {
  num: string;
  tag: string;
  title: string;
  subtitle: string;
  diagram: "axes" | "wave" | "graph" | "matrix" | "curve" | "bars";
}

const NOTE_SPECS: NoteSpec[] = [
  { num: "01", tag: "FOUNDATIONS", title: "Vectors", subtitle: "Basis & Inner Product", diagram: "axes" },
  { num: "02", tag: "CALCULUS", title: "Gradients", subtitle: "Chain Rule Flow", diagram: "wave" },
  { num: "03", tag: "SCHEDULING", title: "CPM Graph", subtitle: "Critical Path Method", diagram: "graph" },
  { num: "04", tag: "LINEAR ALG", title: "Projection", subtitle: "Q · Kᵀ Subspace Map", diagram: "matrix" },
  { num: "05", tag: "PROBABILITY", title: "Entropy", subtitle: "Distribution & Loss", diagram: "curve" },
  { num: "06", tag: "SYNTHESIS", title: "Attention", subtitle: "Scaled Dot-Product", diagram: "bars" },
];

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

function createNoteTexture(spec: NoteSpec, maxAnisotropy = 4): THREE.CanvasTexture {
  const width = 512;
  const height = 680;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d")!;

  ctx.clearRect(0, 0, width, height);
  const bg = ctx.createLinearGradient(0, 0, 0, height);
  bg.addColorStop(0, "rgba(255, 255, 255, 0.98)");
  bg.addColorStop(0.55, "rgba(246, 249, 244, 0.97)");
  bg.addColorStop(1, "rgba(232, 239, 230, 0.97)");
  drawRoundedRect(ctx, 8, 8, width - 16, height - 16, 28);
  ctx.fillStyle = bg;
  ctx.fill();

  // Top signature lime wash strip
  ctx.save();
  drawRoundedRect(ctx, 8, 8, width - 16, 224, 28);
  ctx.clip();
  const limeGrad = ctx.createLinearGradient(0, 0, width, 230);
  limeGrad.addColorStop(0, "#D4F57A");
  limeGrad.addColorStop(0.68, "#E4F8AD");
  limeGrad.addColorStop(1, "#F2F8E6");
  ctx.fillStyle = limeGrad;
  ctx.fillRect(0, 0, width, 236);
  ctx.restore();

  drawRoundedRect(ctx, 8, 8, width - 16, height - 16, 28);
  ctx.strokeStyle = "rgba(20, 24, 18, 0.14)";
  ctx.lineWidth = 3;
  ctx.stroke();

  ctx.fillStyle = "rgba(20, 24, 18, 0.56)";
  ctx.font = "600 18px system-ui, -apple-system, sans-serif";
  ctx.fillText(`${spec.num}  /  ${spec.tag}`, 38, 58);

  ctx.strokeStyle = "rgba(20, 24, 18, 0.4)";
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  ctx.moveTo(width - 56, 46);
  ctx.lineTo(width - 38, 46);
  ctx.lineTo(width - 38, 64);
  ctx.stroke();

  ctx.fillStyle = "#141812";
  ctx.font = "700 66px system-ui, -apple-system, sans-serif";
  ctx.fillText(spec.title, 36, 152);

  ctx.fillStyle = "rgba(20, 24, 18, 0.68)";
  ctx.font = "500 22px system-ui, -apple-system, sans-serif";
  ctx.fillText(spec.subtitle, 38, 198);

  // Minimalist study diagram area
  ctx.save();
  const dx = 42;
  const dy = 278;
  const dw = width - 84;
  const dh = 186;

  ctx.strokeStyle = "rgba(20, 24, 18, 0.08)";
  ctx.lineWidth = 1.5;
  for (let gx = 0; gx <= 4; gx++) {
    const x = dx + (dw / 4) * gx;
    ctx.beginPath();
    ctx.moveTo(x, dy);
    ctx.lineTo(x, dy + dh);
    ctx.stroke();
  }
  for (let gy = 0; gy <= 3; gy++) {
    const y = dy + (dh / 3) * gy;
    ctx.beginPath();
    ctx.moveTo(dx, y);
    ctx.lineTo(dx + dw, y);
    ctx.stroke();
  }

  ctx.strokeStyle = "#141812";
  ctx.lineWidth = 4;
  if (spec.diagram === "axes") {
    ctx.beginPath();
    ctx.moveTo(dx + 40, dy + dh - 30);
    ctx.lineTo(dx + dw - 60, dy + 42);
    ctx.stroke();
    ctx.strokeStyle = "#6F9226";
    ctx.beginPath();
    ctx.moveTo(dx + 40, dy + dh - 30);
    ctx.lineTo(dx + dw - 110, dy + dh - 56);
    ctx.stroke();
    ctx.fillStyle = "#D4F57A";
    ctx.beginPath();
    ctx.arc(dx + dw - 60, dy + 42, 11, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = "#141812";
    ctx.lineWidth = 3;
    ctx.stroke();
  } else if (spec.diagram === "wave") {
    ctx.beginPath();
    for (let i = 0; i <= 40; i++) {
      const t = i / 40;
      const x = dx + t * dw;
      const y = dy + dh * 0.52 + Math.sin(t * Math.PI * 2.5) * 52;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
    ctx.fillStyle = "#D4F57A";
    ctx.beginPath();
    ctx.arc(dx + dw * 0.62, dy + dh * 0.52 + Math.sin(0.62 * Math.PI * 2.5) * 52, 10, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  } else if (spec.diagram === "graph") {
    const pts: Array<[number, number]> = [
      [dx + 45, dy + dh * 0.5],
      [dx + dw * 0.38, dy + 42],
      [dx + dw * 0.42, dy + dh - 40],
      [dx + dw * 0.72, dy + 54],
      [dx + dw - 42, dy + dh * 0.5],
    ];
    const links: Array<[number, number]> = [[0, 1], [0, 2], [1, 3], [2, 3], [3, 4], [2, 4]];
    ctx.lineWidth = 3;
    links.forEach(([a, b], idx) => {
      ctx.strokeStyle = idx % 2 === 0 ? "#141812" : "rgba(20, 24, 18, 0.3)";
      ctx.beginPath();
      ctx.moveTo(pts[a][0], pts[a][1]);
      ctx.lineTo(pts[b][0], pts[b][1]);
      ctx.stroke();
    });
    pts.forEach(([px, py], i) => {
      ctx.fillStyle = i < 3 ? "#D4F57A" : "#FFFFFF";
      ctx.strokeStyle = "#141812";
      ctx.lineWidth = 3.5;
      ctx.beginPath();
      ctx.arc(px, py, 14, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    });
  } else if (spec.diagram === "matrix") {
    const cols = 5;
    const rows = 3;
    const cw = (dw - 56) / cols;
    const ch = (dh - 34) / rows;
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const strong = (r + c) % 3 === 0;
        drawRoundedRect(ctx, dx + 28 + c * cw + 4, dy + 17 + r * ch + 4, cw - 8, ch - 8, 8);
        ctx.fillStyle = strong ? "#D4F57A" : "rgba(20, 24, 18, 0.08)";
        ctx.fill();
      }
    }
  } else if (spec.diagram === "curve") {
    ctx.beginPath();
    ctx.moveTo(dx + 14, dy + 32);
    ctx.bezierCurveTo(dx + dw * 0.25, dy + dh - 14, dx + dw * 0.55, dy + dh - 20, dx + dw - 14, dy + dh - 28);
    ctx.stroke();
    ctx.fillStyle = "rgba(212, 245, 122, 0.55)";
    ctx.lineTo(dx + dw - 14, dy + dh);
    ctx.lineTo(dx + 14, dy + dh);
    ctx.closePath();
    ctx.fill();
  } else {
    const heights = [0.35, 0.62, 0.92, 0.54, 0.78, 0.42];
    const bw = (dw - 36) / heights.length;
    heights.forEach((h, i) => {
      const bh = h * (dh - 26);
      drawRoundedRect(ctx, dx + 18 + i * bw + 6, dy + dh - bh, bw - 12, bh, 8);
      ctx.fillStyle = i === 2 ? "#D4F57A" : "#141812";
      ctx.fill();
    });
  }
  ctx.restore();

  const lineY = [516, 548, 580];
  const lineW = [dw, dw * 0.86, dw * 0.62];
  lineY.forEach((y, i) => {
    drawRoundedRect(ctx, 42, y, lineW[i], 10, 5);
    ctx.fillStyle = i === 0 ? "rgba(20, 24, 18, 0.68)" : "rgba(20, 24, 18, 0.2)";
    ctx.fill();
  });

  drawRoundedRect(ctx, 42, 616, 170, 28, 14);
  ctx.fillStyle = "#141812";
  ctx.fill();
  ctx.fillStyle = "#F3F7EF";
  ctx.font = "600 13px system-ui, -apple-system, sans-serif";
  ctx.fillText("PREREQUISITE NOTE", 58, 635);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.anisotropy = Math.max(1, Math.min(maxAnisotropy, 8));
  tex.needsUpdate = true;
  return tex;
}

function easeInOutCubic(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

interface RibbonRigProps {
  scrollProgressRef: React.MutableRefObject<number>;
  reducedMotionRef: React.MutableRefObject<boolean>;
  pointerRef: React.MutableRefObject<{ x: number; y: number }>;
  wakeSignalRef: React.MutableRefObject<number>;
  stepScrollRef?: React.MutableRefObject<((nowMs: number) => boolean) | null>;
  onProgressFrameRef?: React.MutableRefObject<((p: number) => void) | null>;
  onReady?: () => void;
  isCompact: boolean;
}

function RibbonRig({
  scrollProgressRef,
  reducedMotionRef,
  pointerRef,
  wakeSignalRef,
  stepScrollRef,
  onProgressFrameRef,
  onReady,
  isCompact,
}: RibbonRigProps) {
  const { camera, gl, invalidate, size } = useThree();
  const count = isCompact ? 12 : 24;
  const meshRefs = useRef<Array<THREE.Mesh | null>>([]);
  const linkGroupRef = useRef<THREE.Group | null>(null);
  const linkMatRef = useRef<THREE.LineBasicMaterial | null>(null);
  const dotInstRef = useRef<THREE.InstancedMesh | null>(null);
  const dotMatRef = useRef<THREE.MeshBasicMaterial | null>(null);
  const fogRef = useRef<THREE.Fog | null>(null);

  const smoothScrollRef = useRef(scrollProgressRef.current);
  const smoothPtrXRef = useRef(0);
  const smoothPtrYRef = useRef(0);
  const lastWallTimeRef = useRef(0);
  const onReadyRef = useRef(onReady);
  const readyFiredRef = useRef(false);
  const readyRafRef = useRef<number | null>(null);

  useEffect(() => {
    onReadyRef.current = onReady;
  }, [onReady]);

  useEffect(() => {
    return () => {
      if (readyRafRef.current !== null) {
        cancelAnimationFrame(readyRafRef.current);
        readyRafRef.current = null;
      }
    };
  }, []);
  const targetPos = useMemo(() => new THREE.Vector3(), []);
  const targetQuat = useMemo(() => new THREE.Quaternion(), []);
  const targetEuler = useMemo(() => new THREE.Euler(), []);
  const tempObj = useMemo(() => new THREE.Object3D(), []);

  const maxAnisotropy = useMemo(
    () => Math.min(gl.capabilities.getMaxAnisotropy(), 8),
    [gl]
  );
  const textures = useMemo(
    () => NOTE_SPECS.map((s) => createNoteTexture(s, maxAnisotropy)),
    [maxAnisotropy]
  );
  const pageGeo = useMemo(() => new THREE.BoxGeometry(1.76, 2.34, 0.042), []);

  // Build ONE lightweight MeshLambertMaterial set per card (replaces 72 PBR MeshStandardMaterials!)
  // Each card is a SINGLE BoxGeometry with [edge, edge, edge, edge, front, back] — 3x fewer meshes & zero internal overdraw.
  const cardMaterials = useMemo(() => {
    const out: Array<{
      materials: THREE.MeshLambertMaterial[];
      front: THREE.MeshLambertMaterial;
      edge: THREE.MeshLambertMaterial;
      back: THREE.MeshLambertMaterial;
    }> = [];

    for (let i = 0; i < 24; i++) {
      const tex = textures[i % textures.length];
      const edge = new THREE.MeshLambertMaterial({
        color: "#E8F0E5",
        transparent: true,
        opacity: 0.88,
      });
      const back = new THREE.MeshLambertMaterial({
        color: "#EFF4EB",
        transparent: true,
        opacity: 0.65,
      });
      const front = new THREE.MeshLambertMaterial({
        map: tex,
        transparent: true,
        opacity: 0.96,
      });
      out.push({
        materials: [edge, edge, edge, edge, front, back],
        front,
        edge,
        back,
      });
    }
    return out;
  }, [textures]);

  const graphLinesGeo = useMemo(() => {
    const layerCount = 4;
    const positions: number[] = [];
    const layerNodes: Array<Array<[number, number, number]>> = [];

    for (let l = 0; l < layerCount; l++) {
      const y = (l - 1.5) * 1.12;
      layerNodes.push([
        [-1.35, y, -0.7],
        [0.0, y, -0.9],
        [1.35, y, -0.55],
        [-0.75, y, 0.65],
        [0.85, y, 0.72],
      ]);
    }

    for (let l = 0; l < layerCount - 1; l++) {
      const low = layerNodes[l];
      const high = layerNodes[l + 1];
      for (let i = 0; i < low.length; i++) {
        const a = low[i];
        const b = high[(i + 1) % high.length];
        positions.push(a[0], a[1], a[2], b[0], b[1], b[2]);
        if (i % 2 === 0) {
          const c = high[i];
          positions.push(a[0], a[1], a[2], c[0], c[1], c[2]);
        }
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
    return geo;
  }, []);

  const dotCoords = useMemo(() => {
    const out: Array<[number, number, number]> = [];
    for (let l = 0; l < 4; l++) {
      const y = (l - 1.5) * 1.12 + 0.06;
      out.push([-1.35, y, -0.7], [0.0, y, -0.9], [1.35, y, -0.55], [-0.75, y, 0.65], [0.85, y, 0.72]);
    }
    return out;
  }, []);

  const dotGeo = useMemo(() => new THREE.CylinderGeometry(0.09, 0.09, 0.05, 16), []);

  // Populate single instanced mesh for all 20 layer dots (1 draw call instead of 20!)
  useEffect(() => {
    const inst = dotInstRef.current;
    if (!inst) return;
    dotCoords.forEach((pos, idx) => {
      tempObj.position.set(pos[0], pos[1], pos[2]);
      tempObj.updateMatrix();
      inst.setMatrixAt(idx, tempObj.matrix);
    });
    inst.instanceMatrix.needsUpdate = true;
  }, [dotCoords, tempObj]);

  useEffect(() => {
    return () => {
      textures.forEach((t) => t.dispose());
      cardMaterials.forEach((set) => {
        set.front.dispose();
        set.edge.dispose();
        set.back.dispose();
      });
      pageGeo.dispose();
      graphLinesGeo.dispose();
      dotGeo.dispose();
    };
  }, [cardMaterials, dotGeo, graphLinesGeo, pageGeo, textures]);

  // Kick off demand-driven frames whenever parent signals scroll/pointer/resize
  useEffect(() => {
    wakeSignalRef.current = performance.now();
    invalidate();
  }, [invalidate, isCompact, wakeSignalRef]);

  useFrame(() => {
    const nowMs = performance.now();
    const elapsedMs = lastWallTimeRef.current > 0 ? nowMs - lastWallTimeRef.current : 16.67;
    lastWallTimeRef.current = nowMs;

    // Gentle delta clamp on wake-up frames so the first tick after an idle pause never spikes
    const delta = clampFrameDelta(elapsedMs);

    const reduced = reducedMotionRef.current;

    // Single unified loop: advance Lenis right here when active (zero double-damping!).
    // `stepScrollRef.current(nowMs)` returns true while Lenis is still gliding toward its target.
    const prevScroll = smoothScrollRef.current;
    const lenisStillMoving = stepScrollRef?.current ? stepScrollRef.current(nowMs) : false;
    const rawScroll = scrollProgressRef.current;

    // Read Lenis's already-smoothed progress directly (no stacked damp layer = zero sluggish delay).
    smoothScrollRef.current = rawScroll;

    smoothPtrXRef.current = reduced
      ? 0
      : dampValue(smoothPtrXRef.current, pointerRef.current.x, 6.0, delta);
    smoothPtrYRef.current = reduced
      ? 0
      : dampValue(smoothPtrYRef.current, pointerRef.current.y, 6.0, delta);

    const ptrErr =
      Math.abs(pointerRef.current.x - smoothPtrXRef.current) +
      Math.abs(pointerRef.current.y - smoothPtrYRef.current);
    if (!reduced && ptrErr < 0.0004) {
      smoothPtrXRef.current = pointerRef.current.x;
      smoothPtrYRef.current = pointerRef.current.y;
    }

    const p = THREE.MathUtils.clamp(smoothScrollRef.current, 0, 1);

    // Drive text overlay & ruler directly from the EXACT same scroll progress `p`
    onProgressFrameRef?.current?.(p);

    // Optional DevTools diagnostic hook (dev only): set window.__STAR_ATLAS_SCROLL_DEBUG__ = true
    if (
      process.env.NODE_ENV !== "production" &&
      typeof window !== "undefined" &&
      (window as unknown as { __STAR_ATLAS_SCROLL_DEBUG__?: boolean })
        .__STAR_ATLAS_SCROLL_DEBUG__
    ) {
      console.log({
        scrollY: Math.round(window.scrollY),
        progress: +p.toFixed(5),
        stepDelta: +(p - prevScroll).toFixed(5),
        dtMs: +(delta * 1000).toFixed(2),
      });
    }

    const foldT = easeInOutCubic(THREE.MathUtils.clamp((p - 0.48) / 0.48, 0, 1));
    const ribbonShift = p * 0.55;

    const px = smoothPtrXRef.current * 0.32;
    const py = smoothPtrYRef.current * 0.2;

    const isPortrait = size.width > 0 && size.height > 0 && size.width / size.height < 0.85;
    const anchorX = isCompact || isPortrait ? 0 : THREE.MathUtils.lerp(1.75, 1.55, foldT);
    const anchorY = isPortrait
      ? THREE.MathUtils.lerp(-1.95, -2.05, foldT)
      : isCompact
        ? -0.35
        : 0.05;

    const camX = isPortrait
      ? THREE.MathUtils.lerp(0.05 + px * 0.4, 0.25 + px * 0.3, foldT)
      : THREE.MathUtils.lerp(0.2 + px, 1.1 + px * 0.6, foldT);
    const camY = isPortrait
      ? THREE.MathUtils.lerp(0.85 + py * 0.4, 2.2 + py * 0.35, foldT)
      : THREE.MathUtils.lerp(0.35 + py, 2.35 + py * 0.5, foldT);
    const desktopCamZ = THREE.MathUtils.lerp(9.4, 8.9, foldT);
    const camZ = isPortrait
      ? THREE.MathUtils.lerp(16.8, 15.6, foldT)
      : THREE.MathUtils.lerp(isCompact ? 11.4 : 9.4, isCompact ? 10.6 : 8.9, foldT);
    camera.position.set(camX, camY, camZ);
    if (fogRef.current) {
      // Keep portrait cards, edges, and dots at the exact same relative fog depth as desktop
      const fogShift = isPortrait ? Math.max(0, camZ - desktopCamZ) : 0;
      fogRef.current.near = 8.5 + fogShift;
      fogRef.current.far = 19.5 + fogShift;
    }
    if (isPortrait) {
      // Shift look target upward relative to the ribbon so the 3D formation rests cleanly in the lower half.
      camera.lookAt(0, anchorY + 1.55, 0);
    } else {
      camera.lookAt(anchorX * 0.48, anchorY * 0.4, 0);
    }

    for (let i = 0; i < count; i++) {
      const mesh = meshRefs.current[i];
      if (!mesh) continue;

      const u = i / Math.max(count - 1, 1);
      const s = u - 0.5;

      // Pure continuous functions of scroll progress `p` (zero wall-clock elapsedTime phase jumps!)
      const helixAngle = s * Math.PI * 1.48 - ribbonShift * 1.65;
      const rxSpan = isPortrait ? 3.55 : isCompact ? 4.8 : 7.8;
      const rySpan = isPortrait ? 1.55 : isCompact ? 2.1 : 3.2;
      const rx = anchorX + s * rxSpan + Math.sin(helixAngle) * (isPortrait ? 0.48 : 0.65);
      const ry = anchorY - s * rySpan + Math.cos(helixAngle * 1.15) * (isPortrait ? 0.5 : 0.72);
      const rz = -Math.abs(s) * (isPortrait ? 3.6 : 4.4) + Math.cos(helixAngle) * (isPortrait ? 0.95 : 1.25) - 0.45;

      const rotX = -0.18 + Math.sin(helixAngle) * 0.24;
      const rotY = -0.52 + s * 0.55 - ribbonShift * 0.22;
      const rotZ = -0.32 + Math.cos(helixAngle) * 0.34;

      const layerIdx = i % 4;
      const slotIdx = Math.floor(i / 4);
      const slotsPerLayer = Math.max(1, Math.ceil(count / 4));
      const slotSpread = slotsPerLayer > 1 ? slotIdx / (slotsPerLayer - 1) - 0.5 : 0;

      const lx = anchorX + slotSpread * (isPortrait ? 1.75 : isCompact ? 2.1 : 2.85);
      const layerGap = isPortrait ? 0.85 : 1.12;
      const ly = (isPortrait ? anchorY : 0) + (layerIdx - 1.5) * layerGap;
      const lz = slotIdx % 2 === 0 ? (isPortrait ? -0.44 : -0.58) : isPortrait ? 0.44 : 0.58;

      targetPos.set(
        THREE.MathUtils.lerp(rx, lx, foldT),
        THREE.MathUtils.lerp(ry, ly, foldT),
        THREE.MathUtils.lerp(rz, lz, foldT)
      );
      targetEuler.set(
        THREE.MathUtils.lerp(rotX, -Math.PI / 2, foldT),
        THREE.MathUtils.lerp(rotY, 0, foldT),
        THREE.MathUtils.lerp(rotZ, 0.22, foldT),
        "XYZ"
      );
      targetQuat.setFromEuler(targetEuler);

      mesh.position.copy(targetPos);
      mesh.quaternion.copy(targetQuat);
      mesh.scale.setScalar(
        isPortrait
          ? THREE.MathUtils.lerp(0.62, 0.44, foldT)
          : THREE.MathUtils.lerp(isCompact ? 0.78 : 0.96, isCompact ? 0.52 : 0.62, foldT)
      );

      // Depth-of-field fade falloff (continuous across all progress values)
      const focusDist = Math.abs(s - (ribbonShift * 0.12 - 0.03));
      const ribbonOpacity = THREE.MathUtils.clamp(1.04 - focusDist * 1.38, 0.24, 0.98);
      const targetOpacity = THREE.MathUtils.lerp(ribbonOpacity, 0.88, foldT);

      // Skip drawing completely hidden cards to reduce GPU overdraw
      const visible = isVisibleOpacity(targetOpacity);
      mesh.visible = visible;
      if (visible) {
        const matSet = cardMaterials[i];
        if (matSet) {
          matSet.front.opacity = targetOpacity;
          matSet.edge.opacity = targetOpacity * 0.88;
          matSet.back.opacity = targetOpacity * 0.64;
        }
      }
    }

    const graphReveal = easeInOutCubic(THREE.MathUtils.clamp((foldT - 0.35) / 0.65, 0, 1));
    const graphScale = isPortrait ? 0.76 : 1;
    const graphY = isPortrait ? anchorY - 0.04 : anchorY - 0.05;
    if (linkGroupRef.current) {
      linkGroupRef.current.position.set(anchorX, graphY, 0);
      linkGroupRef.current.rotation.y = 0.22;
      linkGroupRef.current.scale.setScalar(graphScale);
      linkGroupRef.current.visible = graphReveal > 0.01;
    }
    if (linkMatRef.current) {
      linkMatRef.current.opacity = graphReveal * 0.55;
    }
    if (dotInstRef.current) {
      dotInstRef.current.position.set(anchorX, graphY, 0);
      dotInstRef.current.rotation.y = 0.22;
      dotInstRef.current.scale.setScalar(graphScale);
      dotInstRef.current.visible = graphReveal > 0.01;
    }
    if (dotMatRef.current) {
      dotMatRef.current.opacity = graphReveal * 0.95;
    }

    // Keep rendering every single frame while Lenis or pointer parallax is moving,
    // then stop cleanly at 0% GPU once converged!
    const stillMoving =
      lenisStillMoving ||
      (!reduced &&
        (Math.abs(pointerRef.current.x - smoothPtrXRef.current) > 0 ||
          Math.abs(pointerRef.current.y - smoothPtrYRef.current) > 0));

    if (stillMoving) {
      invalidate();
    }

    // Fire onReady once the first rendered frame is committed to the canvas.
    if (!readyFiredRef.current && onReadyRef.current) {
      readyFiredRef.current = true;
      readyRafRef.current = requestAnimationFrame(() => {
        readyRafRef.current = null;
        onReadyRef.current?.();
      });
    }
  });

  return (
    <>
      <fog ref={fogRef} attach="fog" args={["#EBF0E9", 8.5, 19.5]} />
      <hemisphereLight args={["#FFFFFF", "#C9DF9A", 1.18]} />
      <directionalLight position={[6, 8, 9]} intensity={1.32} color="#FFFFFF" />
      <directionalLight position={[-7, 3, -5]} intensity={0.72} color="#D4F57A" />

      <group>
        {Array.from({ length: count }).map((_, i) => (
          <mesh
            key={i}
            ref={(el) => {
              meshRefs.current[i] = el;
            }}
            geometry={pageGeo}
            material={cardMaterials[i].materials}
          />
        ))}
      </group>

      <group ref={linkGroupRef} visible={false}>
        <lineSegments geometry={graphLinesGeo}>
          <lineBasicMaterial ref={linkMatRef} color="#141812" transparent opacity={0} />
        </lineSegments>
      </group>

      {/* Single instanced draw call for all 20 lime layer nodes */}
      <instancedMesh
        ref={dotInstRef}
        args={[dotGeo, undefined, dotCoords.length]}
        visible={false}
      >
        <meshBasicMaterial ref={dotMatRef} color="#D4F57A" transparent opacity={0.9} />
      </instancedMesh>
    </>
  );
}

interface NoteRibbonSceneProps {
  scrollProgressRef: React.MutableRefObject<number>;
  wakeFnRef: React.MutableRefObject<(() => void) | null>;
  stepScrollRef?: React.MutableRefObject<((nowMs: number) => boolean) | null>;
  onProgressFrameRef?: React.MutableRefObject<((p: number) => void) | null>;
  onReady?: () => void;
}

class SceneErrorBoundary extends Component<
  { onError: () => void; children: ReactNode },
  { hasError: boolean }
> {
  state = { hasError: false };

  static getDerivedStateFromError(): { hasError: boolean } {
    return { hasError: true };
  }

  componentDidCatch(): void {
    this.props.onError();
  }

  render(): ReactNode {
    return this.state.hasError ? null : this.props.children;
  }
}

function canCreateWebGLContext(): boolean {
  if (typeof document === "undefined") return true;
  try {
    const canvas = document.createElement("canvas");
    return Boolean(canvas.getContext("webgl2") || canvas.getContext("webgl"));
  } catch {
    return false;
  }
}

function InvalidateBridge({
  wakeFnRef,
  wakeSignalRef,
}: {
  wakeFnRef: React.MutableRefObject<(() => void) | null>;
  wakeSignalRef: React.MutableRefObject<number>;
}) {
  const { invalidate } = useThree();
  useEffect(() => {
    wakeFnRef.current = () => {
      wakeSignalRef.current = performance.now();
      invalidate();
    };
    return () => {
      wakeFnRef.current = null;
    };
  }, [invalidate, wakeFnRef, wakeSignalRef]);
  return null;
}

export const NoteRibbonScene = memo(function NoteRibbonScene({
  scrollProgressRef,
  wakeFnRef,
  stepScrollRef,
  onProgressFrameRef,
  onReady,
}: NoteRibbonSceneProps) {
  const [isCompact, setIsCompact] = useState(false);
  const [webglUnavailable, setWebglUnavailable] = useState(false);
  const reducedMotionRef = useRef(false);
  const pointerRef = useRef({ x: 0, y: 0 });
  const wakeSignalRef = useRef(0);
  const onReadyRef = useRef(onReady);

  useEffect(() => {
    onReadyRef.current = onReady;
  }, [onReady]);

  useEffect(() => {
    if (!canCreateWebGLContext()) {
      setWebglUnavailable(true);
      onReadyRef.current?.();
      return;
    }

    const checkCompact = () => {
      setIsCompact(window.innerWidth < 768);
      wakeFnRef.current?.();
    };
    checkCompact();
    window.addEventListener("resize", checkCompact, { passive: true });

    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    reducedMotionRef.current = prefersReducedMotion();
    const onMq = (e: MediaQueryListEvent) => {
      reducedMotionRef.current = e.matches;
      wakeFnRef.current?.();
    };
    mq.addEventListener("change", onMq);

    const onPointerMove = (e: PointerEvent) => {
      pointerRef.current.x = (e.clientX / window.innerWidth - 0.5) * 2;
      pointerRef.current.y = -(e.clientY / window.innerHeight - 0.5) * 2;
      wakeFnRef.current?.();
    };
    window.addEventListener("pointermove", onPointerMove, { passive: true });

    return () => {
      window.removeEventListener("resize", checkCompact);
      mq.removeEventListener("change", onMq);
      window.removeEventListener("pointermove", onPointerMove);
    };
  }, [wakeFnRef]);

  if (webglUnavailable) {
    return <div className="pointer-events-none absolute inset-0" aria-hidden="true" />;
  }

  return (
    <div className="pointer-events-none absolute inset-0">
      <SceneErrorBoundary
        onError={() => {
          setWebglUnavailable(true);
          onReadyRef.current?.();
        }}
      >
        <Canvas
          frameloop="demand"
          dpr={isCompact ? [1, 2] : getCanvasDpr(false)}
          camera={{ fov: 36, near: 0.2, far: 40, position: [0.2, 0.35, 9.4] }}
          gl={{ antialias: true, alpha: true, powerPreference: "high-performance" }}
        >
          <InvalidateBridge wakeFnRef={wakeFnRef} wakeSignalRef={wakeSignalRef} />
          <RibbonRig
            scrollProgressRef={scrollProgressRef}
            reducedMotionRef={reducedMotionRef}
            pointerRef={pointerRef}
            wakeSignalRef={wakeSignalRef}
            stepScrollRef={stepScrollRef}
            onProgressFrameRef={onProgressFrameRef}
            onReady={onReady}
            isCompact={isCompact}
          />
        </Canvas>
      </SceneErrorBoundary>
    </div>
  );
});
