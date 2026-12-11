import { InkadeApiError, inkadeQueryKeys } from "@inkade/sdk";
import type { QueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { sessionConnectivityStore } from "../../lib/session-connectivity-store.ts";
import { clearCachedSessionSnapshot } from "../../lib/session-snapshot.ts";
import { removeStorageKeysByPrefix } from "../../lib/storage.ts";

export function purgeWebSyncSessionsLazy(): void {
  void import("../../lib/sync-runtime.ts")
    .then((mod) => mod.purgeActiveWebSyncSessions())
    .catch(() => undefined);
}

const REVOKED_WORKSPACE_LOCAL_STORAGE_PREFIXES = [
  "inkade:new-doc-draft:v1:",
  "inkade:doc-emergency-draft:v1:",
  "inkade:outline-emergency-ops:v1:",
  "inkade:offline-create-queue:v1:",
  "inkade:inbox:binding-",
  "inkade:qc-offline-queue",
  "inkade:qc-cached-spaces",
  "inkade:quick-capture-draft",
] as const;

export function purgeRevokedWorkspaceLocalState(
  snapshotOrigin: string | undefined,
  queryClient: QueryClient,
): void {
  clearCachedSessionSnapshot(snapshotOrigin);
  clearCachedSessionSnapshot();
  queryClient.removeQueries({ queryKey: inkadeQueryKeys.bootstrap() });
  queryClient.removeQueries({ queryKey: inkadeQueryKeys.whoami() });
  if (typeof window !== "undefined") {
    removeStorageKeysByPrefix(window.localStorage, [...REVOKED_WORKSPACE_LOCAL_STORAGE_PREFIXES]);
  }
}

export function isInPlaceSessionExpiredError(error: unknown): boolean {
  return error instanceof InkadeApiError && error.status === 401 && error.code !== "TOKEN_REVOKED";
}

export function isTokenRevokedError(error: unknown): boolean {
  return (
    error instanceof InkadeApiError &&
    (error.status === 403 || (error.status === 401 && error.code === "TOKEN_REVOKED"))
  );
}

export function extractAuthReason(error: unknown): { readonly reason?: string } {
  return error instanceof Error && error.message ? { reason: error.message } : {};
}

export function useNavigatorOnlineConnectivitySync(): void {
  useEffect(() => {
    const initialOnline = typeof navigator === "undefined" || navigator.onLine !== false;
    sessionConnectivityStore.setNavigatorOnline(initialOnline);
    if (typeof window === "undefined") return;
    const onOnline = (): void => sessionConnectivityStore.setNavigatorOnline(true);
    const onOffline = (): void => sessionConnectivityStore.setNavigatorOnline(false);
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    return () => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
    };
  }, []);
}
