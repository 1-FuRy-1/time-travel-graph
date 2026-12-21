import { useMemo } from "react";
import * as THREE from "three";
import { ATLAS_PALETTE, TOWER_GEOMETRY } from "@/styles/atlas-tokens";

interface AtlasGridProps {
  maxDepth: number;
}

export function AtlasGrid({ maxDepth }: AtlasGridProps) {
  const ringGeometry = useMemo(() => {
    const { innerRadius, radiusStep, yStep } = TOWER_GEOMETRY;
    const segments = 128;
    const positions: number[] = [];

    for (let d = 0; d <= maxDepth; d++) {
      const r = innerRadius + d * radiusStep;
      const y = d * yStep;

      for (let i = 0; i < segments; i++) {
        const a0 = (i / segments) * Math.PI * 2;
        const a1 = ((i + 1) / segments) * Math.PI * 2;
        positions.push(
          Math.cos(a0) * r,
          y,
          Math.sin(a0) * r,
          Math.cos(a1) * r,
          y,
          Math.sin(a1) * r
        );
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
    return geo;
  }, [maxDepth]);

  return (
    <lineSegments geometry={ringGeometry}>
      <lineBasicMaterial color={ATLAS_PALETTE.grid} transparent opacity={0.42} />
    </lineSegments>
  );
}
