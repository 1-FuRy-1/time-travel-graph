import { useLayoutEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import { ATLAS_PALETTE, TOWER_GEOMETRY } from "@/styles/atlas-tokens";
import type { AtlasNodeLayout } from "@/types/atlas";
import type { ConceptNode } from "@/types/graph";

interface AtlasGemsProps {
  nodes: ConceptNode[];
  positions: Record<string, AtlasNodeLayout>;
  understoodSet: Set<string>;
  selectedNodeId: string | null;
  hoveredNodeId: string | null;
  onSelectNode: (nodeId: string) => void;
  onHoverNode: (nodeId: string | null) => void;
}

export function AtlasGems({
  nodes,
  positions,
  understoodSet,
  selectedNodeId,
  hoveredNodeId,
  onSelectNode,
  onHoverNode,
}: AtlasGemsProps) {
  const {
    octUnderstood,
    octUnknown,
    tetUnderstood,
    tetUnknown,
  } = useMemo(() => {
    const ou: ConceptNode[] = [];
    const ok: ConceptNode[] = [];
    const tu: ConceptNode[] = [];
    const tk: ConceptNode[] = [];

    for (const node of nodes) {
      if (!positions[node.id]) continue;
      const known = understoodSet.has(node.id);
      if (node.origin === "external") {
        if (known) tu.push(node);
        else tk.push(node);
      } else {
        if (known) ou.push(node);
        else ok.push(node);
      }
    }

    return {
      octUnderstood: ou,
      octUnknown: ok,
      tetUnderstood: tu,
      tetUnknown: tk,
    };
  }, [nodes, positions, understoodSet]);

  const geometries = useMemo(() => {
    const r = TOWER_GEOMETRY.gemRadius;
    return {
      octahedron: new THREE.OctahedronGeometry(r, 0),
      tetrahedron: new THREE.TetrahedronGeometry(r * 1.18, 0),
      selectionRing: new THREE.RingGeometry(r * 1.55, r * 1.78, 32),
    };
  }, []);

  const octUnderstoodRef = useRef<THREE.InstancedMesh>(null);
  const octHaloRef = useRef<THREE.InstancedMesh>(null);
  const octWireRef = useRef<THREE.InstancedMesh>(null);
  const octCoreRef = useRef<THREE.InstancedMesh>(null);

  const tetUnderstoodRef = useRef<THREE.InstancedMesh>(null);
  const tetHaloRef = useRef<THREE.InstancedMesh>(null);
  const tetWireRef = useRef<THREE.InstancedMesh>(null);
  const tetCoreRef = useRef<THREE.InstancedMesh>(null);

  useLayoutEffect(() => {
    const dummy = new THREE.Object3D();

    const applyList = (
      mesh: THREE.InstancedMesh | null,
      list: ConceptNode[],
      scaleMult = 1
    ) => {
      if (!mesh) return;
      for (let i = 0; i < list.length; i++) {
        const node = list[i];
        const pos = positions[node.id];
        const isSelected = node.id === selectedNodeId;
        const isHovered = node.id === hoveredNodeId;
        const s = (isSelected ? 1.38 : isHovered ? 1.2 : 1) * scaleMult;
        dummy.position.set(pos.x, pos.y, pos.z);
        dummy.rotation.set(0.25, pos.angle, 0);
        dummy.scale.set(s, s, s);
        dummy.updateMatrix();
        mesh.setMatrixAt(i, dummy.matrix);
      }
      mesh.instanceMatrix.needsUpdate = true;
    };

    applyList(octUnderstoodRef.current, octUnderstood, 1);
    applyList(octHaloRef.current, octUnderstood, TOWER_GEOMETRY.haloScale);
    applyList(octWireRef.current, octUnknown, 1);
    applyList(octCoreRef.current, octUnknown, TOWER_GEOMETRY.coreScale);

    applyList(tetUnderstoodRef.current, tetUnderstood, 1);
    applyList(tetHaloRef.current, tetUnderstood, TOWER_GEOMETRY.haloScale);
    applyList(tetWireRef.current, tetUnknown, 1);
    applyList(tetCoreRef.current, tetUnknown, TOWER_GEOMETRY.coreScale);
  }, [
    octUnderstood,
    octUnknown,
    tetUnderstood,
    tetUnknown,
    positions,
    selectedNodeId,
    hoveredNodeId,
  ]);

  const selectedPos = selectedNodeId ? positions[selectedNodeId] : null;
  const selectedIsUnderstood = selectedNodeId ? understoodSet.has(selectedNodeId) : false;

  return (
    <group>
      {/* In-document Understood: solid faceted gold octahedrons + subtle additive halo */}
      {octUnderstood.length > 0 && (
        <>
          <instancedMesh
            key={`oct-u-${octUnderstood.length}`}
            ref={octUnderstoodRef}
            args={[geometries.octahedron, undefined, octUnderstood.length]}
            onClick={(e) => {
              e.stopPropagation();
              if (e.instanceId !== undefined) onSelectNode(octUnderstood[e.instanceId].id);
            }}
            onPointerOver={(e) => {
              e.stopPropagation();
              if (e.instanceId !== undefined) onHoverNode(octUnderstood[e.instanceId].id);
              document.body.style.cursor = "pointer";
            }}
            onPointerOut={() => {
              onHoverNode(null);
              document.body.style.cursor = "default";
            }}
          >
            <meshStandardMaterial
              color={ATLAS_PALETTE.gold}
              emissive={ATLAS_PALETTE.gold}
              emissiveIntensity={0.34}
              roughness={0.32}
              metalness={0.45}
              flatShading
            />
          </instancedMesh>
          <instancedMesh
            key={`oct-h-${octUnderstood.length}`}
            ref={octHaloRef}
            args={[geometries.octahedron, undefined, octUnderstood.length]}
            raycast={() => null}
          >
            <meshBasicMaterial
              color={ATLAS_PALETTE.gold}
              transparent
              opacity={0.14}
              blending={THREE.AdditiveBlending}
              depthWrite={false}
            />
          </instancedMesh>
        </>
      )}

      {/* In-document Unknown: crisp wireframe octahedron + opaque dark inner core (0.92 scale) */}
      {octUnknown.length > 0 && (
        <>
          <instancedMesh
            key={`oct-c-${octUnknown.length}`}
            ref={octCoreRef}
            args={[geometries.octahedron, undefined, octUnknown.length]}
            onClick={(e) => {
              e.stopPropagation();
              if (e.instanceId !== undefined) onSelectNode(octUnknown[e.instanceId].id);
            }}
            onPointerOver={(e) => {
              e.stopPropagation();
              if (e.instanceId !== undefined) onHoverNode(octUnknown[e.instanceId].id);
              document.body.style.cursor = "pointer";
            }}
            onPointerOut={() => {
              onHoverNode(null);
              document.body.style.cursor = "default";
            }}
          >
            <meshStandardMaterial
              color={ATLAS_PALETTE.innerCore}
              roughness={0.85}
              metalness={0.1}
              flatShading
            />
          </instancedMesh>
          <instancedMesh
            key={`oct-w-${octUnknown.length}`}
            ref={octWireRef}
            args={[geometries.octahedron, undefined, octUnknown.length]}
            raycast={() => null}
          >
            <meshBasicMaterial color={ATLAS_PALETTE.text} wireframe />
          </instancedMesh>
        </>
      )}

      {/* External Understood: solid faceted gold tetrahedrons + subtle additive halo */}
      {tetUnderstood.length > 0 && (
        <>
          <instancedMesh
            key={`tet-u-${tetUnderstood.length}`}
            ref={tetUnderstoodRef}
            args={[geometries.tetrahedron, undefined, tetUnderstood.length]}
            onClick={(e) => {
              e.stopPropagation();
              if (e.instanceId !== undefined) onSelectNode(tetUnderstood[e.instanceId].id);
            }}
            onPointerOver={(e) => {
              e.stopPropagation();
              if (e.instanceId !== undefined) onHoverNode(tetUnderstood[e.instanceId].id);
              document.body.style.cursor = "pointer";
            }}
            onPointerOut={() => {
              onHoverNode(null);
              document.body.style.cursor = "default";
            }}
          >
            <meshStandardMaterial
              color={ATLAS_PALETTE.gold}
              emissive={ATLAS_PALETTE.gold}
              emissiveIntensity={0.34}
              roughness={0.32}
              metalness={0.45}
              flatShading
            />
          </instancedMesh>
          <instancedMesh
            key={`tet-h-${tetUnderstood.length}`}
            ref={tetHaloRef}
            args={[geometries.tetrahedron, undefined, tetUnderstood.length]}
            raycast={() => null}
          >
            <meshBasicMaterial
              color={ATLAS_PALETTE.gold}
              transparent
              opacity={0.14}
              blending={THREE.AdditiveBlending}
              depthWrite={false}
            />
          </instancedMesh>
        </>
      )}

      {/* External Unknown: crisp wireframe tetrahedron + opaque dark inner core (0.92 scale) */}
      {tetUnknown.length > 0 && (
        <>
          <instancedMesh
            key={`tet-c-${tetUnknown.length}`}
            ref={tetCoreRef}
            args={[geometries.tetrahedron, undefined, tetUnknown.length]}
            onClick={(e) => {
              e.stopPropagation();
              if (e.instanceId !== undefined) onSelectNode(tetUnknown[e.instanceId].id);
            }}
            onPointerOver={(e) => {
              e.stopPropagation();
              if (e.instanceId !== undefined) onHoverNode(tetUnknown[e.instanceId].id);
              document.body.style.cursor = "pointer";
            }}
            onPointerOut={() => {
              onHoverNode(null);
              document.body.style.cursor = "default";
            }}
          >
            <meshStandardMaterial
              color={ATLAS_PALETTE.innerCore}
              roughness={0.85}
              metalness={0.1}
              flatShading
            />
          </instancedMesh>
          <instancedMesh
            key={`tet-w-${tetUnknown.length}`}
            ref={tetWireRef}
            args={[geometries.tetrahedron, undefined, tetUnknown.length]}
            raycast={() => null}
          >
            <meshBasicMaterial color={ATLAS_PALETTE.text} wireframe />
          </instancedMesh>
        </>
      )}

      {/* Selection halo ring around currently selected gem */}
      {selectedPos && (
        <mesh
          geometry={geometries.selectionRing}
          position={[selectedPos.x, selectedPos.y, selectedPos.z]}
          rotation={[-Math.PI / 2, 0, 0]}
          raycast={() => null}
        >
          <meshBasicMaterial
            color={selectedIsUnderstood ? ATLAS_PALETTE.gold : ATLAS_PALETTE.coral}
            side={THREE.DoubleSide}
          />
        </mesh>
      )}
    </group>
  );
}
