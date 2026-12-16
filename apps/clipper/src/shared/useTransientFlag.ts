import { useCallback, useEffect, useMemo, useRef, useState } from "react";

/** Sets a transient value that automatically clears after `durationMs`, cancelling cleanly on re-trigger or unmount. */
export function useTransientFlag<T>(durationMs = 1500) {
  const [value, setValue] = useState<T | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  useEffect(() => clearTimer, [clearTimer]);

  const trigger = useCallback(
    (next: T) => {
      clearTimer();
      setValue(next);
      timerRef.current = setTimeout(() => {
        timerRef.current = null;
        setValue(null);
      }, durationMs);
    },
    [clearTimer, durationMs],
  );

  // Stable identity: callers keep this object in `useCallback` deps, so a fresh `{ value, trigger }`
  // per render invalidated copy/dead-letter handlers on every flag tick.
  return useMemo(() => ({ value, trigger }), [value, trigger]);
}
