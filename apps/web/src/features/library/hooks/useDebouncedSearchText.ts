import { useEffect, useState } from "react";

/**
 * Debounces a search string before it reaches a query key. Search surfaces that fire one request per
 * keystroke (each returning up to 100 unvirtualized cards) need this to stay responsive.
 */
export function useDebouncedSearchText(value: string, delayMs = 250): string {
  const [debounced, setDebounced] = useState(value);

  useEffect(() => {
    if (value === debounced) return;
    // An emptied query should clear immediately: keeping stale results while "no filter" is typed
    // reads as a frozen feed.
    if (value.length === 0) {
      setDebounced("");
      return;
    }
    const timer = window.setTimeout(() => setDebounced(value), delayMs);
    return () => window.clearTimeout(timer);
  }, [debounced, delayMs, value]);

  return debounced;
}
