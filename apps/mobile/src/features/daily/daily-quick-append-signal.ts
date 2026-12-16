const quickAppendOpenListeners = new Set<() => void>();

/**
 * Requests the mounted Daily tab to expand its inline quick-append dock when the
 * floating capture FAB is tapped on Daily.
 */
export function emitDailyQuickAppendOpen(): void {
  for (const listener of quickAppendOpenListeners) {
    listener();
  }
}

/**
 * Subscribes to quick-append open requests from the tabs layout capture button.
 */
export function subscribeDailyQuickAppendOpen(listener: () => void): () => void {
  quickAppendOpenListeners.add(listener);
  return () => {
    quickAppendOpenListeners.delete(listener);
  };
}
