import { useEffect, useState } from "react";

/** Trailing debounce applied between the search `TextInput` and FTS5 / `/api/v1/search`. */
export const MOBILE_SEARCH_QUERY_DEBOUNCE_MS = 250;

export interface DebounceTimeoutApi {
  readonly schedule: (callback: () => void, delayMs: number) => number;
  readonly cancel: (handle: number) => void;
}

const DEFAULT_DEBOUNCE_TIMEOUT_API: DebounceTimeoutApi = {
  schedule: (callback, delayMs) => Number(setTimeout(callback, delayMs)),
  cancel: (handle) => clearTimeout(handle),
};

export interface SearchQueryDebouncer {
  /** Feeds a raw input value; empty input clears immediately instead of waiting for the timer. */
  push(rawInput: string): void;
  cancel(): void;
}

/**
 * Coalesces rapid `TextInput` changes into one trailing query update, so typing a 20-character
 * query issues a single SQLite FTS5 lookup + `/api/v1/search` request instead of twenty.
 *
 * Typing stays responsive because only the query is debounced, never the input state; emptying
 * the input settles `""` synchronously so clearing results is instantaneous.
 */
export function createSearchQueryDebouncer(
  api: DebounceTimeoutApi,
  onSettle: (query: string) => void,
  delayMs: number = MOBILE_SEARCH_QUERY_DEBOUNCE_MS,
): SearchQueryDebouncer {
  let handle: number | null = null;

  const clearTimer = (): void => {
    if (handle === null) return;
    api.cancel(handle);
    handle = null;
  };

  return {
    push(rawInput: string): void {
      clearTimer();
      const trimmed = rawInput.trim();
      if (trimmed.length === 0) {
        onSettle("");
        return;
      }
      handle = api.schedule(() => {
        handle = null;
        onSettle(trimmed);
      }, delayMs);
    },
    cancel: clearTimer,
  };
}

/**
 * Debounces a raw search input into the query actually sent to FTS5 and the remote search API.
 * The returned value is `""` whenever the raw input is empty, even if a previous query is still
 * within its debounce window.
 */
export function useDebouncedSearchQuery(
  rawInput: string,
  delayMs: number = MOBILE_SEARCH_QUERY_DEBOUNCE_MS,
): string {
  const [debouncedQuery, setDebouncedQuery] = useState(() => rawInput.trim());

  useEffect(() => {
    const debouncer = createSearchQueryDebouncer(
      DEFAULT_DEBOUNCE_TIMEOUT_API,
      setDebouncedQuery,
      delayMs,
    );
    debouncer.push(rawInput);
    return () => debouncer.cancel();
  }, [delayMs, rawInput]);

  return rawInput.trim().length === 0 ? "" : debouncedQuery;
}
