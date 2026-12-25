export const LARGE_GRAPH_NODE_THRESHOLD = 60;
export const DEFAULT_MIN_ZOOM = 0.42;
export const DEFAULT_MAX_ZOOM = 1.9;
export const LARGE_GRAPH_MIN_DIST = 14;

/**
 * Computes wheel zoom limits for the 3D staircase camera.
 * - Small graphs (<= 60 concepts) keep the exact original [0.42, 1.9] range.
 * - Large graphs (> 60 concepts) can zoom in close enough (down to ~14 world units)
 *   so neighbouring stars and labels are clearly separated and easy to pick.
 */
export function computeZoomLimits(
  nodeCount: number,
  baseDist: number
): { minZoom: number; maxZoom: number } {
  if (nodeCount <= LARGE_GRAPH_NODE_THRESHOLD) {
    return { minZoom: DEFAULT_MIN_ZOOM, maxZoom: DEFAULT_MAX_ZOOM };
  }
  const safeBase = Math.max(1, baseDist);
  const minZoom = Math.min(DEFAULT_MIN_ZOOM, Math.max(0.08, LARGE_GRAPH_MIN_DIST / safeBase));
  return { minZoom, maxZoom: DEFAULT_MAX_ZOOM };
}

/**
 * Clamps camera pan targets so any star in a zoomed-in large graph can be reached
 * while small graphs keep their exact original horizontal-locked behavior.
 */
export function clampCameraPan(params: {
  targetX: number;
  targetY: number;
  targetZ: number;
  minX: number;
  maxX: number;
  minPanY: number;
  maxPanY: number;
  minZ: number;
  maxZ: number;
  nodeCount: number;
}): { targetX: number; targetY: number; targetZ: number } {
  const {
    targetX,
    targetY,
    targetZ,
    minX,
    maxX,
    minPanY,
    maxPanY,
    minZ,
    maxZ,
    nodeCount,
  } = params;

  const isLarge = nodeCount > LARGE_GRAPH_NODE_THRESHOLD;
  const clampedX = isLarge
    ? Math.max(minX - 2, Math.min(maxX + 2, targetX))
    : 0;
  const topY = isLarge ? maxPanY + 1 : maxPanY;
  const clampedY = Math.max(minPanY, Math.min(topY, targetY));
  const clampedZ = Math.max(minZ - 2, Math.min(maxZ + 2, targetZ));

  return { targetX: clampedX, targetY: clampedY, targetZ: clampedZ };
}

/**
 * Computes updated camera zoom factor from a two-finger pinch gesture.
 * Spreading fingers apart (`nextDist > prevDist`) reduces zoom multiplier (zooms in);
 * pinching together (`nextDist < prevDist`) increases it (zooms out).
 */
export function computePinchZoom(params: {
  currentZoom: number;
  prevDist: number;
  nextDist: number;
  nodeCount: number;
  baseDist: number;
}): number {
  const { currentZoom, prevDist, nextDist, nodeCount, baseDist } = params;
  const { minZoom, maxZoom } = computeZoomLimits(nodeCount, baseDist);
  if (prevDist <= 0 || nextDist <= 0 || !Number.isFinite(prevDist) || !Number.isFinite(nextDist)) {
    return Math.max(minZoom, Math.min(maxZoom, currentZoom));
  }
  const scaled = currentZoom * (prevDist / nextDist);
  return Math.max(minZoom, Math.min(maxZoom, scaled));
}

/**
 * Applies a two-finger midpoint pan delta using the exact same distance-scaled
 * projection and clamping as desktop `Shift+drag` panning.
 */
export function computeTwoFingerPan(params: {
  prevMidX: number;
  prevMidY: number;
  nextMidX: number;
  nextMidY: number;
  currentTargetX: number;
  currentTargetY: number;
  currentTargetZ: number;
  currentDist: number;
  currentZoom: number;
  az: number;
  minX: number;
  maxX: number;
  minPanY: number;
  maxPanY: number;
  minZ: number;
  maxZ: number;
  nodeCount: number;
}): { targetX: number; targetY: number; targetZ: number } {
  const dx = params.nextMidX - params.prevMidX;
  const dy = params.nextMidY - params.prevMidY;
  const panScale = Math.max(
    0.25,
    Math.min(1.4, (params.currentDist * params.currentZoom) / 48)
  );
  const cosAz = Math.cos(params.az);
  const sinAz = Math.sin(params.az);

  return clampCameraPan({
    targetX: params.currentTargetX - dx * 0.045 * panScale * cosAz,
    targetY: params.currentTargetY + dy * 0.04 * panScale,
    targetZ:
      params.currentTargetZ -
      dy * 0.075 * panScale +
      dx * 0.045 * panScale * sinAz,
    minX: params.minX,
    maxX: params.maxX,
    minPanY: params.minPanY,
    maxPanY: params.maxPanY,
    minZ: params.minZ,
    maxZ: params.maxZ,
    nodeCount: params.nodeCount,
  });
}
