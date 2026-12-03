/**
 * Clamps a numeric `value` into `[min, max]`, falling back to finite `min` (or `0`) for non-finite inputs.
 */
export function clamp(value: number, min: number, max: number): number {
  const safeMin = Number.isFinite(min) ? min : 0;
  const safeMax = Number.isFinite(max) ? Math.max(safeMin, max) : safeMin;
  if (!Number.isFinite(value)) return safeMin;
  return Math.min(safeMax, Math.max(safeMin, value));
}
