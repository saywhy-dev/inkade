export const DEFAULT_HOLD_DURATION_MS = 1500;
export const ALMOST_READY_THRESHOLD = 0.85;
export const DRAIN_SPEED_MULTIPLIER = 2.6;

/**
 * Computes the next normalized [0..1] progress for a press-and-hold fill or early-release drain frame.
 */
export function advanceMobileHoldProgress(
  current: number,
  deltaMs: number,
  holdDurationMs: number,
  direction: "fill" | "drain",
): number {
  const safeDuration = Math.max(100, holdDurationMs);
  const safeDelta = Math.max(0, deltaMs);
  if (direction === "fill") {
    return Math.min(1, Math.max(0, current + safeDelta / safeDuration));
  }
  const drainDelta = (safeDelta * DRAIN_SPEED_MULTIPLIER) / safeDuration;
  return Math.max(0, Math.min(1, current - drainDelta));
}
