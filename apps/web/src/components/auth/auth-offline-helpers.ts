import {
  InkadeApiError,
  inkadeQueryKeys,
  type SessionBootAuthenticatedResponse,
  type SessionBootResponse,
  type SessionBootUnauthenticatedStatus,
  type WhoAmIScopeResponse,
} from "@inkade/sdk";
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
  queryClient.removeQueries({ queryKey: inkadeQueryKeys.spacesPrefix() });
  queryClient.removeQueries({ queryKey: inkadeQueryKeys.workspaceSummary() });
}

export function normalizeSessionBootWhoami(
  boot: SessionBootAuthenticatedResponse,
): WhoAmIScopeResponse {
  if (boot.whoami.serverInstanceId || !boot.bootstrap.serverInstanceId) {
    return boot.whoami;
  }
  return {
    ...boot.whoami,
    serverInstanceId: boot.bootstrap.serverInstanceId,
  };
}

export function seedSessionBootCaches(
  queryClient: QueryClient,
  boot: SessionBootResponse,
): void {
  queryClient.setQueryData(inkadeQueryKeys.bootstrap(), boot.bootstrap);
  if (boot.authenticated && boot.authStatus === "authenticated") {
    queryClient.setQueryData(inkadeQueryKeys.whoami(), normalizeSessionBootWhoami(boot));
    queryClient.setQueryData(inkadeQueryKeys.spaces(false), boot.spaces);
    queryClient.setQueryData(inkadeQueryKeys.workspaceSummary(), boot.workspaceSummary);
  }
}

export function sessionBootStatusToAuthError(
  authStatus: SessionBootUnauthenticatedStatus,
): InkadeApiError {
  switch (authStatus) {
    case "token_revoked":
      return new InkadeApiError(401, "TOKEN_REVOKED", "API token has been revoked");
    case "session_expired":
      return new InkadeApiError(401, "SESSION_EXPIRED", "Session has expired");
    case "forbidden":
      return new InkadeApiError(403, "FORBIDDEN", "Access to requested workspace is forbidden");
    case "invalid_token":
      return new InkadeApiError(401, "UNAUTHORIZED", "Invalid API token");
    case "unauthenticated":
      return new InkadeApiError(401, "UNAUTHORIZED", "Authentication required");
  }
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
