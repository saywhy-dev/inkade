import { sessionConnectivityStore } from "./session-connectivity-store.ts";

type AuthOfflineListener = (offline: boolean) => void;

let authOfflineFallbackActive = sessionConnectivityStore.getState().authOfflineFallback;
const listeners = new Set<AuthOfflineListener>();

function notifyListeners(active: boolean): void {
  for (const listener of listeners) {
    listener(active);
  }
}

sessionConnectivityStore.subscribe(() => {
  const storeActive = sessionConnectivityStore.getState().authOfflineFallback;
  if (authOfflineFallbackActive === storeActive) return;
  authOfflineFallbackActive = storeActive;
  notifyListeners(storeActive);
});

export function isAuthOfflineFallbackActive(): boolean {
  return authOfflineFallbackActive;
}

export function setAuthOfflineFallbackActive(active: boolean): void {
  sessionConnectivityStore.setAuthOfflineFallback(active);
  if (authOfflineFallbackActive === active) return;
  authOfflineFallbackActive = active;
  notifyListeners(active);
}

export function subscribeAuthOfflineFallback(listener: AuthOfflineListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
