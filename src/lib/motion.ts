/**
 * Shared motion & rendering constants/helpers for Star Atlas pages.
 * Follows the rules documented in AGENTS.md ("Star Atlas Motion Rules").
 */

export const DEFAULT_MOTION_DAMP = 7;
export const ALLOWED_MOTION_DAMPS = [4, 7, 10] as const;
export type MotionDampSpeed = (typeof ALLOWED_MOTION_DAMPS)[number];

export const MAX_CANVAS_DPR = 1.5;
export const HIDDEN_OPACITY_THRESHOLD = 0.03;
export const CONVERGENCE_EPSILON = 0.00004;

/**
 * Parses ?damp=4|7|10 (or numeric value), falling back to DEFAULT_MOTION_DAMP (7).
 */
export function parseDampSpeed(raw: string | number | null | undefined): MotionDampSpeed {
  const num = typeof raw === "number" ? raw : raw ? Number(raw) : DEFAULT_MOTION_DAMP;
  if (num === 4 || num === 7 || num === 10) return num;
  return DEFAULT_MOTION_DAMP;
}

/**
 * Converts a damping speed (4, 7, 10) into a 60Hz-equivalent Lenis lerp factor.
 */
export function dampToLenisLerp(dampSpeed: MotionDampSpeed): number {
  return 1 - Math.exp(-dampSpeed / 60);
}

/**
 * Frame-time clamp protecting frameloop="demand" wake-ups after idle pauses.
 * After any pause > 50ms, returns a single gentle 60Hz frame (1/60s) so nothing jumps.
 */
export function clampFrameDelta(elapsedMs: number): number {
  if (!Number.isFinite(elapsedMs) || elapsedMs > 50) {
    return 1 / 60;
  }
  return Math.min(Math.max(elapsedMs / 1000, 1 / 240), 1 / 30);
}

/**
 * Frame-rate independent exponential damping (matches THREE.MathUtils.damp without importing Three.js).
 */
export function dampValue(current: number, target: number, lambda: number, deltaSec: number): number {
  return current + (target - current) * (1 - Math.exp(-lambda * deltaSec));
}

export function prefersReducedMotion(): boolean {
  if (typeof window === "undefined") return false;
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

export function getCanvasDpr(isCompact: boolean): number | [number, number] {
  return isCompact ? 1 : [1, MAX_CANVAS_DPR];
}

export function isVisibleOpacity(opacity: number): boolean {
  return opacity > HIDDEN_OPACITY_THRESHOLD;
}

/**
 * Prevents touchpad momentum tails from firing multiple discrete card steps per gesture.
 * Allows a new step only after either:
 *  - a quiet gap >= quietMs since the last wheel event, OR
 *  - direction reversed, OR
 *  - a clear spike larger than previous decaying delta (new flick) after cooldownMs.
 */
export function createWheelStepGate(options?: {
  minDelta?: number;
  cooldownMs?: number;
  quietResetMs?: number;
}) {
  const minDelta = options?.minDelta ?? 18;
  const cooldownMs = options?.cooldownMs ?? 380;
  const quietResetMs = options?.quietResetMs ?? 150;

  let lastEventTime = 0;
  let lastStepTime = 0;
  let lastDirection = 0;
  let prevAbsDelta = 0;
  let gestureLocked = false;

  return {
    consume(deltaY: number, nowMs = performance.now()): -1 | 0 | 1 {
      const absDelta = Math.abs(deltaY);
      const direction: -1 | 1 = deltaY >= 0 ? 1 : -1;
      const gap = nowMs - lastEventTime;
      lastEventTime = nowMs;

      if (gap >= quietResetMs) {
        gestureLocked = false;
        prevAbsDelta = 0;
      }

      if (absDelta < minDelta) {
        prevAbsDelta = absDelta;
        return 0;
      }

      const directionChanged = lastDirection !== 0 && direction !== lastDirection;
      const sinceStep = nowMs - lastStepTime;
      const newFlick = absDelta > prevAbsDelta * 1.65 && sinceStep >= cooldownMs;

      prevAbsDelta = absDelta;

      if (!gestureLocked || directionChanged || newFlick) {
        if (sinceStep < cooldownMs && !directionChanged) {
          return 0;
        }
        gestureLocked = true;
        lastStepTime = nowMs;
        lastDirection = direction;
        return direction;
      }

      return 0;
    },
    reset() {
      gestureLocked = false;
      lastDirection = 0;
      prevAbsDelta = 0;
    },
  };
}
