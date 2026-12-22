import {
  inkadeQueryKeys,
  type SessionBootAuthenticatedResponse,
  type SessionBootResponse,
  type SessionBootUnauthenticatedStatus,
  type WhoAmIScopeResponse,
} from "@inkade/sdk";
import type { QueryClient } from "@tanstack/react-query";
import type { StoredConnectionCredentials } from "../storage/credentials.ts";
import type { LocalVaultId } from "../storage/local-vault-id.ts";

export interface MobileBootstrapAuthDetails {
  readonly status: 401 | 403;
  readonly code: string | null;
  readonly kind: "session_expired" | "resource_forbidden" | "token_revoked";
  readonly creds: StoredConnectionCredentials;
  readonly generation?: number | undefined;
}

export interface MobileBootstrapDeps {
  readonly loadCredentials: () => Promise<StoredConnectionCredentials | null>;
  readonly loadCachedWhoami: (creds: StoredConnectionCredentials) => WhoAmIScopeResponse | null;
  readonly fetchSessionBoot: (creds: StoredConnectionCredentials) => Promise<SessionBootResponse>;
  readonly queryClient?: QueryClient | undefined;
  readonly onUnconfigured: () => void;
  readonly isLocalVaultEnabled?: (() => boolean) | undefined;
  readonly ensureLocalVault?: (() => LocalVaultId | Promise<LocalVaultId>) | undefined;
  readonly onLocalVaultReady?: ((vaultId: LocalVaultId) => void) | undefined;
  readonly onConnecting: (creds: StoredConnectionCredentials) => void;
  readonly onConnected: (
    creds: StoredConnectionCredentials,
    whoami: WhoAmIScopeResponse,
  ) => void;
  readonly onAuthError: (
    message: string,
    details: MobileBootstrapAuthDetails,
  ) => void | Promise<void>;
  readonly onOfflineFallback: (
    cachedWhoami: WhoAmIScopeResponse | null,
    creds: StoredConnectionCredentials,
  ) => void;
  readonly getLifecycleGeneration?: (() => number) | undefined;
  readonly fallbackErrorMessage: string;
  readonly isActive?: () => boolean;
}

export type MobileBootstrapOutcome =
  | { readonly kind: "cancelled" }
  | { readonly kind: "unconfigured" }
  | { readonly kind: "local_only"; readonly vaultId: LocalVaultId }
  | { readonly kind: "connected"; readonly whoami: WhoAmIScopeResponse }
  | { readonly kind: "auth_error"; readonly status: 401 | 403; readonly message: string }
  | { readonly kind: "offline_fallback"; readonly cachedWhoami: WhoAmIScopeResponse | null };

const REVOKED_AUTH_CODES = new Set([
  "TOKEN_REVOKED",
  "SESSION_REVOKED",
  "REVOKED",
  "AUTH_REVOKED",
]);

function extractHttpStatus(error: unknown): number | null {
  if (typeof error === "object" && error !== null && "status" in error) {
    const status = (error as { readonly status: unknown }).status;
    if (typeof status === "number") return status;
  }
  return null;
}

function extractAuthErrorCode(error: unknown): string | null {
  if (typeof error === "object" && error !== null && "code" in error) {
    const code = (error as { readonly code: unknown }).code;
    if (typeof code === "string" && code.trim().length > 0) {
      return code.trim().toUpperCase();
    }
  }
  return null;
}

function resolveBootstrapAuthKind(
  status: 401 | 403,
  code: string | null,
): MobileBootstrapAuthDetails["kind"] {
  if (status === 401 && code !== null && REVOKED_AUTH_CODES.has(code)) {
    return "token_revoked";
  }
  return status === 403 ? "resource_forbidden" : "session_expired";
}

export function resolveMobileBootstrapHttpAuthError(
  error: unknown,
  creds: StoredConnectionCredentials,
  fallbackErrorMessage: string,
  generation?: number,
): { readonly message: string; readonly details: MobileBootstrapAuthDetails } | null {
  const status = extractHttpStatus(error);
  if (status !== 401 && status !== 403) return null;
  const code = extractAuthErrorCode(error);
  const kind = resolveBootstrapAuthKind(status, code);
  const message = error instanceof Error ? error.message : fallbackErrorMessage;
  return {
    message,
    details: {
      status,
      code,
      kind,
      creds,
      ...(generation !== undefined ? { generation } : {}),
    },
  };
}

export function normalizeMobileSessionBootWhoami(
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

export function seedMobileSessionBootCaches(
  queryClient: QueryClient,
  boot: SessionBootResponse,
): WhoAmIScopeResponse | null {
  queryClient.setQueryData(inkadeQueryKeys.bootstrap(), boot.bootstrap);
  if (boot.authenticated && boot.authStatus === "authenticated") {
    const normalizedWhoami = normalizeMobileSessionBootWhoami(boot);
    queryClient.setQueryData(inkadeQueryKeys.sessionBoot(), boot);
    queryClient.setQueryData(inkadeQueryKeys.whoami(), normalizedWhoami);
    queryClient.setQueryData(inkadeQueryKeys.spaces(false), boot.spaces);
    queryClient.setQueryData(inkadeQueryKeys.workspaceSummary(), boot.workspaceSummary);
    return normalizedWhoami;
  }
  queryClient.removeQueries({ queryKey: inkadeQueryKeys.sessionBoot() });
  queryClient.removeQueries({ queryKey: inkadeQueryKeys.whoami() });
  queryClient.removeQueries({ queryKey: inkadeQueryKeys.spacesPrefix() });
  queryClient.removeQueries({ queryKey: inkadeQueryKeys.workspaceSummary() });
  return null;
}

export function sessionBootStatusToMobileAuthDetails(
  authStatus: SessionBootUnauthenticatedStatus,
): {
  readonly status: 401 | 403;
  readonly code: string;
  readonly kind: MobileBootstrapAuthDetails["kind"];
  readonly message: string;
} {
  switch (authStatus) {
    case "token_revoked":
      return {
        status: 401,
        code: "TOKEN_REVOKED",
        kind: "token_revoked",
        message: "API token has been revoked",
      };
    case "session_expired":
      return {
        status: 401,
        code: "SESSION_EXPIRED",
        kind: "session_expired",
        message: "Session has expired",
      };
    case "forbidden":
      return {
        status: 403,
        code: "FORBIDDEN",
        kind: "resource_forbidden",
        message: "Access to requested workspace is forbidden",
      };
    case "invalid_token":
      return {
        status: 401,
        code: "UNAUTHORIZED",
        kind: "session_expired",
        message: "Invalid API token",
      };
    case "unauthenticated":
      return {
        status: 401,
        code: "UNAUTHORIZED",
        kind: "session_expired",
        message: "Authentication required",
      };
  }
}

/**
 * Pure cold-start connection state machine shared by `app/_layout.tsx` and unit tests:
 * - missing credentials -> `unconfigured`
 * - `sessionBoot()` unauthenticated / HTTP 401 / 403 -> `auth_error` (never falls back offline; `token_revoked` triggers physical wipe)
 * - transient / network error -> `offline_fallback` preserving `cachedWhoami`
 */
export async function runMobileAppBootstrap(
  deps: MobileBootstrapDeps,
): Promise<MobileBootstrapOutcome> {
  const creds = await deps.loadCredentials();
  if (deps.isActive && !deps.isActive()) return { kind: "cancelled" };
  if (!creds) {
    if (
      deps.isLocalVaultEnabled?.() &&
      deps.ensureLocalVault &&
      deps.onLocalVaultReady
    ) {
      const vaultId = await deps.ensureLocalVault();
      if (deps.isActive && !deps.isActive()) return { kind: "cancelled" };
      deps.onLocalVaultReady(vaultId);
      return { kind: "local_only", vaultId };
    }
    deps.onUnconfigured();
    return { kind: "unconfigured" };
  }

  const generationBeforeFetch = deps.getLifecycleGeneration?.();
  deps.onConnecting(creds);
  let boot: SessionBootResponse;
  try {
    boot = await deps.fetchSessionBoot(creds);
  } catch (error) {
    if (deps.isActive && !deps.isActive()) return { kind: "cancelled" };
    const authFailure = resolveMobileBootstrapHttpAuthError(
      error,
      creds,
      deps.fallbackErrorMessage,
      generationBeforeFetch,
    );
    if (authFailure) {
      await deps.onAuthError(authFailure.message, authFailure.details);
      return { kind: "auth_error", status: authFailure.details.status, message: authFailure.message };
    }
    const cachedWhoami = deps.loadCachedWhoami(creds);
    deps.onOfflineFallback(cachedWhoami, creds);
    return { kind: "offline_fallback", cachedWhoami };
  }
  if (deps.isActive && !deps.isActive()) return { kind: "cancelled" };
  if (boot.authenticated && boot.authStatus === "authenticated") {
    const whoami = deps.queryClient
      ? (seedMobileSessionBootCaches(deps.queryClient, boot) ??
        normalizeMobileSessionBootWhoami(boot))
      : normalizeMobileSessionBootWhoami(boot);
    deps.onConnected(creds, whoami);
    return { kind: "connected", whoami };
  }
  if (deps.queryClient) {
    seedMobileSessionBootCaches(deps.queryClient, boot);
  }
  const authErr = sessionBootStatusToMobileAuthDetails(boot.authStatus);
  await deps.onAuthError(authErr.message, {
    status: authErr.status,
    code: authErr.code,
    kind: authErr.kind,
    creds,
    ...(generationBeforeFetch !== undefined ? { generation: generationBeforeFetch } : {}),
  });
  return { kind: "auth_error", status: authErr.status, message: authErr.message };
}
