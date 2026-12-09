/**
 * Safely captures a pointer on an element (ignoring synthetic events or unsupported environments).
 */
export function trySetPointerCapture(target: Element, pointerId: number): boolean {
  try {
    target.setPointerCapture?.(pointerId);
    return true;
  } catch {
    // intentional-fallback: best-effort check failed; treat as false
    return false;
  }
}

/**
 * Safely releases an active pointer capture if still held (ignoring stale pointerIds or detached nodes).
 */
export function tryReleasePointerCapture(target: Element, pointerId: number): boolean {
  try {
    if (typeof target.hasPointerCapture === "function" && !target.hasPointerCapture(pointerId)) {
      return false;
    }
    target.releasePointerCapture?.(pointerId);
    return true;
  } catch {
    // intentional-fallback: best-effort check failed; treat as false
    return false;
  }
}
