"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { CameraControls } from "@react-three/drei";
import type CameraControlsImpl from "camera-controls";
import * as THREE from "three";
import { AtlasEdges } from "@/components/atlas/AtlasEdges";
import { AtlasGems } from "@/components/atlas/AtlasGems";
import { AtlasGrid } from "@/components/atlas/AtlasGrid";
import { ATLAS_PALETTE, TOWER_GEOMETRY } from "@/styles/atlas-tokens";
import type { AtlasLayoutResult } from "@/types/atlas";
import type { ConceptNode, StoredDocument } from "@/types/graph";

interface StarAtlasCanvasProps {
  doc: StoredDocument;
  layout: AtlasLayoutResult;
  understoodNodeIds: string[];
  selectedNodeId: string | null;
  activePathNodeIds: Set<string>;
  activeEdgeIds: Set<string>;
  onSelectNode: (nodeId: string) => void;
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

interface TowerSceneControllerProps {
  nodes: ConceptNode[];
  layout: AtlasLayoutResult;
  selectedNodeId: string | null;
  hoveredNodeId: string | null;
  activePathNodeIds: Set<string>;
  labelRefs: React.MutableRefObject<Map<string, HTMLDivElement>>;
  fpsRef: React.MutableRefObject<HTMLSpanElement | null>;
  lastInteractionRef: React.MutableRefObject<number>;
  reducedMotionRef: React.MutableRefObject<boolean>;
  controlsRef: React.MutableRefObject<CameraControlsImpl | null>;
}

function TowerSceneController({
  nodes,
  layout,
  selectedNodeId,
  hoveredNodeId,
  activePathNodeIds,
  labelRefs,
  fpsRef,
  lastInteractionRef,
  reducedMotionRef,
  controlsRef,
}: TowerSceneControllerProps) {
  const { camera, size } = useThree();
  const projected = useMemo(() => new THREE.Vector3(), []);
  const frameAccum = useRef({ frames: 0, elapsed: 0 });
  const initialFramedRef = useRef(false);

  // Frame the full inverted-cone tower cleanly at a three-quarter view on initial mount
  useEffect(() => {
    const controls = controlsRef.current;
    if (!controls || initialFramedRef.current) return;
    initialFramedRef.current = true;

    const towerHeight = layout.maxDepth * TOWER_GEOMETRY.yStep;
    const midY = towerHeight * 0.5;
    const dist = Math.max(layout.maxRadius * 2.45, towerHeight * 1.9);

    controls.setLookAt(dist * 0.72, midY + dist * 0.36, dist * 0.72, 0, midY, 0, false);
  }, [controlsRef, layout.maxDepth, layout.maxRadius]);

  useFrame((_, rawDelta) => {
    // Clamp delta to <= 0.1s so tab switches never cause camera jumps
    const delta = Math.min(rawDelta, 0.1);

    // Live FPS readout via DOM ref (zero React re-renders)
    frameAccum.current.frames += 1;
    frameAccum.current.elapsed += rawDelta;
    if (frameAccum.current.elapsed >= 0.4) {
      const fps = Math.round(frameAccum.current.frames / frameAccum.current.elapsed);
      if (fpsRef.current) {
        fpsRef.current.textContent = `${fps} FPS`;
      }
      frameAccum.current.frames = 0;
      frameAccum.current.elapsed = 0;
    }

    // Slow idle azimuth rotation after 10 seconds with no user input
    const controls = controlsRef.current;
    if (controls && !reducedMotionRef.current) {
      const idleMs = performance.now() - lastInteractionRef.current;
      if (idleMs >= 10_000) {
        controls.azimuthAngle += delta * 0.085;
      }
    }

    // Screen-space 2D bounding-box collision culling for camera-facing labels (zero setState)
    const width = size.width;
    const height = size.height;

    const candidates: Array<{
      id: string;
      x: number;
      y: number;
      dist: number;
      priority: number;
    }> = [];

    for (const node of nodes) {
      const pos = layout.positions[node.id];
      if (!pos) continue;

      projected.set(pos.x, pos.y + 0.68, pos.z);
      const dist = camera.position.distanceTo(projected);
      projected.project(camera);

      // Cull behind camera or outside viewport clip volume
      if (projected.z < -1 || projected.z > 1) continue;
      const sx = (projected.x * 0.5 + 0.5) * width;
      const sy = (-projected.y * 0.5 + 0.5) * height;
      if (sx < -40 || sx > width + 40 || sy < -20 || sy > height + 20) continue;

      let priority = 3; // regular
      if (node.id === selectedNodeId) priority = 0;
      else if (node.id === hoveredNodeId) priority = 1;
      else if (activePathNodeIds.has(node.id)) priority = 2;

      candidates.push({ id: node.id, x: sx, y: sy, dist, priority });
    }

    // Priority order: selected -> hovered -> active path -> nearest to camera
    candidates.sort((a, b) => {
      if (a.priority !== b.priority) return a.priority - b.priority;
      return a.dist - b.dist;
    });

    const acceptedBoxes: LabelBox[] = [];
    const padX = 6;
    const padY = 4;

    const visibleIds = new Set<string>();
    const posById = new Map<string, { x: number; y: number }>();

    for (const c of candidates) {
      const el = labelRefs.current.get(c.id);
      if (!el) continue;

      const labelW = el.offsetWidth || 90;
      const labelH = el.offsetHeight || 18;

      const box: LabelBox = {
        left: c.x - labelW / 2 - padX,
        right: c.x + labelW / 2 + padX,
        top: c.y - labelH - padY,
        bottom: c.y + padY,
      };

      const collides = acceptedBoxes.some((b) => boxesOverlap(box, b));
      if (!collides) {
        acceptedBoxes.push(box);
        visibleIds.add(c.id);
        posById.set(c.id, { x: c.x, y: c.y });
      }
    }

    for (const node of nodes) {
      const el = labelRefs.current.get(node.id);
      if (!el) continue;

      if (visibleIds.has(node.id)) {
        const pt = posById.get(node.id)!;
        el.style.opacity = "1";
        el.style.transform = `translate3d(${Math.round(pt.x)}px, ${Math.round(pt.y)}px, 0) translate(-50%, -100%)`;
      } else {
        el.style.opacity = "0";
      }
    }
  });

  return null;
}

export function StarAtlasCanvas({
  doc,
  layout,
  understoodNodeIds,
  selectedNodeId,
  activePathNodeIds,
  activeEdgeIds,
  onSelectNode,
}: StarAtlasCanvasProps) {
  const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null);
  const understoodSet = useMemo(() => new Set(understoodNodeIds), [understoodNodeIds]);

  const controlsRef = useRef<CameraControlsImpl | null>(null);
  const labelRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const fpsRef = useRef<HTMLSpanElement | null>(null);
  const lastInteractionRef = useRef<number>(0);
  const reducedMotionRef = useRef<boolean>(false);

  // Initialize idle timer and track prefers-reduced-motion + user input events
  useEffect(() => {
    lastInteractionRef.current = performance.now();

    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    reducedMotionRef.current = mq.matches;
    const onMqChange = (e: MediaQueryListEvent) => {
      reducedMotionRef.current = e.matches;
    };
    mq.addEventListener("change", onMqChange);

    const markActive = () => {
      lastInteractionRef.current = performance.now();
    };

    window.addEventListener("pointerdown", markActive, { passive: true });
    window.addEventListener("pointermove", markActive, { passive: true });
    window.addEventListener("wheel", markActive, { passive: true });
    window.addEventListener("touchstart", markActive, { passive: true });
    window.addEventListener("keydown", markActive, { passive: true });

    return () => {
      mq.removeEventListener("change", onMqChange);
      window.removeEventListener("pointerdown", markActive);
      window.removeEventListener("pointermove", markActive);
      window.removeEventListener("wheel", markActive);
      window.removeEventListener("touchstart", markActive);
      window.removeEventListener("keydown", markActive);
    };
  }, []);

  return (
    <div
      className="relative h-full w-full overflow-hidden"
      style={{ backgroundColor: ATLAS_PALETTE.background }}
    >
      <Canvas
        dpr={[1, 2]}
        camera={{ fov: 42, near: 0.2, far: 400, position: [30, 26, 30] }}
        gl={{ antialias: true, alpha: false }}
      >
        <color attach="background" args={[ATLAS_PALETTE.background]} />

        {/* Clean 3-point lighting setup for crisp faceted 3D gems */}
        <hemisphereLight args={["#9BB5E0", "#0B1224", 0.72]} />
        <directionalLight position={[22, 34, 20]} intensity={1.65} color="#FFF6E5" />
        <directionalLight position={[-24, 14, -22]} intensity={0.9} color="#7DA8E8" />

        <AtlasGrid maxDepth={layout.maxDepth} />

        <AtlasEdges
          edges={doc.graph.edges}
          positions={layout.positions}
          understoodSet={understoodSet}
          activeEdgeIds={activeEdgeIds}
        />

        <AtlasGems
          nodes={doc.graph.nodes}
          positions={layout.positions}
          understoodSet={understoodSet}
          selectedNodeId={selectedNodeId}
          hoveredNodeId={hoveredNodeId}
          onSelectNode={onSelectNode}
          onHoverNode={setHoveredNodeId}
        />

        <CameraControls
          ref={controlsRef}
          makeDefault
          smoothTime={0.35}
          minDistance={8}
          maxDistance={120}
          maxPolarAngle={Math.PI * 0.92}
          onStart={() => {
            lastInteractionRef.current = performance.now();
          }}
        />

        <TowerSceneController
          nodes={doc.graph.nodes}
          layout={layout}
          selectedNodeId={selectedNodeId}
          hoveredNodeId={hoveredNodeId}
          activePathNodeIds={activePathNodeIds}
          labelRefs={labelRefs}
          fpsRef={fpsRef}
          lastInteractionRef={lastInteractionRef}
          reducedMotionRef={reducedMotionRef}
          controlsRef={controlsRef}
        />
      </Canvas>

      {/* Camera-facing screen-space label layer (updated via refs in useFrame, zero overlap) */}
      <div className="pointer-events-none absolute inset-0 overflow-hidden">
        {doc.graph.nodes.map((node) => {
          const isSelected = node.id === selectedNodeId;
          const isUnderstood = understoodSet.has(node.id);
          const isActivePath = activePathNodeIds.has(node.id);

          let textColor: string = ATLAS_PALETTE.text;
          if (isSelected) textColor = ATLAS_PALETTE.coral;
          else if (isUnderstood) textColor = ATLAS_PALETTE.gold;
          else if (isActivePath) textColor = ATLAS_PALETTE.coral;

          return (
            <div
              key={node.id}
              ref={(el) => {
                if (el) labelRefs.current.set(node.id, el);
                else labelRefs.current.delete(node.id);
              }}
              className="font-atlas-serif absolute top-0 left-0 whitespace-nowrap rounded px-1.5 py-0.5 text-[11px] leading-none tracking-tight will-change-transform"
              style={{
                opacity: 0,
                color: textColor,
                fontWeight: isSelected || isActivePath ? 700 : 500,
                backgroundColor: "#070B16",
                border: isSelected
                  ? `1px solid ${ATLAS_PALETTE.coralBorder}`
                  : "1px solid transparent",
              }}
            >
              {node.label}
            </div>
          );
        })}
      </div>

      {/* Subtle live FPS readout (DOM ref updated in useFrame, zero React re-renders) */}
      <div
        className="font-atlas-sans pointer-events-none absolute top-3 left-3 rounded border px-2 py-0.5 text-[11px] font-medium tabular-nums"
        style={{
          backgroundColor: ATLAS_PALETTE.panelBg,
          borderColor: ATLAS_PALETTE.panelBorder,
          color: ATLAS_PALETTE.textMuted,
        }}
      >
        <span ref={fpsRef}>-- FPS</span>
      </div>

      {/* Compact static bottom-left legend */}
      <div
        className="font-atlas-sans pointer-events-none absolute bottom-3 left-3 flex flex-wrap items-center gap-x-4 gap-y-1.5 rounded border px-3 py-2 text-[11px]"
        style={{
          backgroundColor: ATLAS_PALETTE.panelBg,
          borderColor: ATLAS_PALETTE.panelBorder,
          color: ATLAS_PALETTE.text,
        }}
      >
        <span className="flex items-center gap-1.5">
          <svg width="11" height="11" viewBox="-10 -10 20 20" aria-hidden="true">
            <polygon points="0,-9 8,0 0,9 -8,0" fill={ATLAS_PALETTE.gold} />
          </svg>
          In-doc Understood
        </span>
        <span className="flex items-center gap-1.5">
          <svg width="11" height="11" viewBox="-10 -10 20 20" aria-hidden="true">
            <polygon points="0,-9 8,0 0,9 -8,0" fill={ATLAS_PALETTE.innerCore} stroke={ATLAS_PALETTE.text} strokeWidth="2" />
          </svg>
          In-doc Unknown
        </span>
        <span className="flex items-center gap-1.5">
          <svg width="11" height="11" viewBox="-10 -10 20 20" aria-hidden="true">
            <polygon points="0,-9 9,7 -9,7" fill={ATLAS_PALETTE.gold} />
          </svg>
          External Understood
        </span>
        <span className="flex items-center gap-1.5">
          <svg width="11" height="11" viewBox="-10 -10 20 20" aria-hidden="true">
            <polygon points="0,-9 9,7 -9,7" fill={ATLAS_PALETTE.innerCore} stroke={ATLAS_PALETTE.text} strokeWidth="2" />
          </svg>
          External Unknown
        </span>
        <span className="flex items-center gap-1.5">
          <span className="inline-block h-1 w-4" style={{ backgroundColor: ATLAS_PALETTE.gold }} />
          Known Path
        </span>
        <span className="flex items-center gap-1.5">
          <span className="inline-block h-1 w-4" style={{ backgroundColor: ATLAS_PALETTE.coral }} />
          Missing Path
        </span>
      </div>
    </div>
  );
}
