import { InkadeApiError, inkadeQueryKeys } from "@inkade/sdk";
import type { QueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { sessionConnectivityStore } from "../../lib/session-connectivity-store.ts";
import { clearCachedSessionSnapshot } from "../../lib/session-snapshot.ts";

const EXPLICIT_REVOCATION_CODES = new Set([
  "TOKEN_REVOKED",
  "SESSION_REVOKED",
  "REVOKED",
  "AUTH_REVOKED",
]);

/**
 * Reconciles workspace/account query state on non-revocation 403 without physically deleting
 * SQLite replicas, outboxes, offline queues, or locally authored drafts.
 */
export function reconcileForbiddenAccessLocalState(
  snapshotOrigin: string | undefined,
  queryClient: QueryClient,
): void {
  clearCachedSessionSnapshot(snapshotOrigin);
  clearCachedSessionSnapshot();
  queryClient.removeQueries({ queryKey: inkadeQueryKeys.bootstrap() });
  queryClient.removeQueries({ queryKey: inkadeQueryKeys.whoami() });
}

export function isInPlaceSessionExpiredError(error: unknown): boolean {
  return error instanceof InkadeApiError && error.status === 401 && !isTokenRevokedError(error);
}

export function isTokenRevokedError(error: unknown): boolean {
  return (
    error instanceof InkadeApiError &&
    (error.status === 401 || error.status === 403) &&
    EXPLICIT_REVOCATION_CODES.has(error.code.toUpperCase())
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
