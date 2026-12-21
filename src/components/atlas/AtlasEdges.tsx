import { useMemo } from "react";
import * as THREE from "three";
import { ATLAS_PALETTE, TOWER_GEOMETRY } from "@/styles/atlas-tokens";
import type { AtlasNodeLayout } from "@/types/atlas";
import type { ConceptEdge } from "@/types/graph";

interface AtlasEdgesProps {
  edges: ConceptEdge[];
  positions: Record<string, AtlasNodeLayout>;
  understoodSet: Set<string>;
  activeEdgeIds: Set<string>;
}

/**
 * Samples a quadratic Bézier curve between `a` and `b` bowing radially outward
 * from the tower's vertical Y axis.
 */
function sampleOutwardCurve(
  a: AtlasNodeLayout,
  b: AtlasNodeLayout,
  segments: number
): THREE.Vector3[] {
  const start = new THREE.Vector3(a.x, a.y, a.z);
  const end = new THREE.Vector3(b.x, b.y, b.z);
  const mid = new THREE.Vector3().addVectors(start, end).multiplyScalar(0.5);

  const radialLen = Math.hypot(mid.x, mid.z);
  const chordLen = start.distanceTo(end);
  const bow = Math.max(0.45, chordLen * TOWER_GEOMETRY.curveBowFactor);

  if (radialLen > 1e-4) {
    mid.x += (mid.x / radialLen) * bow;
    mid.z += (mid.z / radialLen) * bow;
  } else {
    mid.x += bow;
  }

  const curve = new THREE.QuadraticBezierCurve3(start, mid, end);
  return curve.getPoints(segments);
}

/**
 * Builds a single batched camera-independent thick cross-ribbon geometry
 * (two perpendicular ribbons per curve segment) so curved active paths read
 * thickly from any azimuth or elevation without one component per edge.
 */
function buildBatchedThickCurves(
  curves: THREE.Vector3[][],
  halfWidth: number
): THREE.BufferGeometry {
  const vertices: number[] = [];
  const dir = new THREE.Vector3();
  const sideA = new THREE.Vector3();
  const sideB = new THREE.Vector3();
  const up = new THREE.Vector3(0, 1, 0);
  const fallback = new THREE.Vector3(1, 0, 0);

  const pushQuad = (
    p0: THREE.Vector3,
    p1: THREE.Vector3,
    normal: THREE.Vector3,
    hw: number
  ) => {
    const nx = normal.x * hw;
    const ny = normal.y * hw;
    const nz = normal.z * hw;

    vertices.push(
      p0.x + nx, p0.y + ny, p0.z + nz,
      p0.x - nx, p0.y - ny, p0.z - nz,
      p1.x - nx, p1.y - ny, p1.z - nz,

      p0.x + nx, p0.y + ny, p0.z + nz,
      p1.x - nx, p1.y - ny, p1.z - nz,
      p1.x + nx, p1.y + ny, p1.z + nz
    );
  };

  for (const pts of curves) {
    for (let i = 0; i < pts.length - 1; i++) {
      const p0 = pts[i];
      const p1 = pts[i + 1];
      dir.subVectors(p1, p0);
      if (dir.lengthSq() < 1e-8) continue;
      dir.normalize();

      sideA.crossVectors(dir, up);
      if (sideA.lengthSq() < 1e-4) {
        sideA.crossVectors(dir, fallback);
      }
      sideA.normalize();
      sideB.crossVectors(dir, sideA).normalize();

      pushQuad(p0, p1, sideA, halfWidth);
      pushQuad(p0, p1, sideB, halfWidth);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(vertices, 3));
  return geo;
}

export function AtlasEdges({
  edges,
  positions,
  understoodSet,
  activeEdgeIds,
}: AtlasEdgesProps) {
  const { faintGeo, goldPathGeo, goldHaloGeo, coralPathGeo, coralHaloGeo } = useMemo(() => {
    const faintPositions: number[] = [];
    const goldCurves: THREE.Vector3[][] = [];
    const coralCurves: THREE.Vector3[][] = [];
    const segs = TOWER_GEOMETRY.curveSegments;

    for (const edge of edges) {
      const a = positions[edge.source];
      const b = positions[edge.target];
      if (!a || !b) continue;

      const pts = sampleOutwardCurve(a, b, segs);

      if (activeEdgeIds.has(edge.id)) {
        if (understoodSet.has(edge.source)) {
          goldCurves.push(pts);
        } else {
          coralCurves.push(pts);
        }
      } else {
        for (let i = 0; i < pts.length - 1; i++) {
          faintPositions.push(
            pts[i].x,
            pts[i].y,
            pts[i].z,
            pts[i + 1].x,
            pts[i + 1].y,
            pts[i + 1].z
          );
        }
      }
    }

    const fGeo = new THREE.BufferGeometry();
    fGeo.setAttribute("position", new THREE.Float32BufferAttribute(faintPositions, 3));

    return {
      faintGeo: fGeo,
      goldPathGeo: buildBatchedThickCurves(goldCurves, 0.045),
      goldHaloGeo: buildBatchedThickCurves(goldCurves, 0.115),
      coralPathGeo: buildBatchedThickCurves(coralCurves, 0.05),
      coralHaloGeo: buildBatchedThickCurves(coralCurves, 0.125),
    };
  }, [edges, positions, understoodSet, activeEdgeIds]);

  return (
    <group>
      {/* All non-active curved links in one faint batched draw call */}
      <lineSegments geometry={faintGeo}>
        <lineBasicMaterial color={ATLAS_PALETTE.textMuted} transparent opacity={0.18} />
      </lineSegments>

      {/* Active path — understood prerequisite segments (gold) */}
      <mesh geometry={goldPathGeo} raycast={() => null}>
        <meshBasicMaterial color={ATLAS_PALETTE.gold} side={THREE.DoubleSide} />
      </mesh>
      <mesh geometry={goldHaloGeo} raycast={() => null}>
        <meshBasicMaterial
          color={ATLAS_PALETTE.gold}
          transparent
          opacity={0.18}
          blending={THREE.AdditiveBlending}
          depthWrite={false}
          side={THREE.DoubleSide}
        />
      </mesh>

      {/* Active path — missing prerequisite segments (coral) */}
      <mesh geometry={coralPathGeo} raycast={() => null}>
        <meshBasicMaterial color={ATLAS_PALETTE.coral} side={THREE.DoubleSide} />
      </mesh>
      <mesh geometry={coralHaloGeo} raycast={() => null}>
        <meshBasicMaterial
          color={ATLAS_PALETTE.coral}
          transparent
          opacity={0.2}
          blending={THREE.AdditiveBlending}
          depthWrite={false}
          side={THREE.DoubleSide}
        />
      </mesh>
    </group>
  );
}
