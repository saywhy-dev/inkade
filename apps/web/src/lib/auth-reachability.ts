type AuthOfflineListener = (offline: boolean) => void;

let authOfflineFallbackActive = false;
const listeners = new Set<AuthOfflineListener>();

export function isAuthOfflineFallbackActive(): boolean {
  return authOfflineFallbackActive;
}

export function setAuthOfflineFallbackActive(active: boolean): void {
  if (authOfflineFallbackActive === active) return;
  authOfflineFallbackActive = active;
  for (const listener of listeners) {
    listener(active);
  }
}

export function subscribeAuthOfflineFallback(listener: AuthOfflineListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
