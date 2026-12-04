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

/**
 * Returns the diagonal wave step (0..4) for a cell index inside the 3x3 thinking matrix.
 */
export function getThinkingDotDelayStep(index: number): number {
  const safeIndex = Math.max(0, Math.min(8, Math.trunc(index)));
  const row = Math.floor(safeIndex / 3);
  const col = safeIndex % 3;
  return row + col;
}

/**
 * Formats an elapsed second counter as zero-padded MM:SS for tabular-nums readout.
 */
export function formatElapsedTimer(totalSeconds: number): string {
  const safe = Number.isFinite(totalSeconds) ? Math.max(0, Math.floor(totalSeconds)) : 0;
  const minutes = Math.floor(safe / 60);
  const seconds = safe % 60;
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}
