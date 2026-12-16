import type { WhoAmIScopeResponse } from "@inkade/sdk";
import type { StoredConnectionCredentials } from "../storage/credentials.ts";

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
  readonly fetchWhoami: (creds: StoredConnectionCredentials) => Promise<WhoAmIScopeResponse>;
  readonly onUnconfigured: () => void;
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

/**
 * Pure cold-start connection state machine shared by `app/_layout.tsx` and unit tests:
 * - missing credentials -> `unconfigured`
 * - 401 / 403 -> `error` (never falls back offline; only explicit 401 revocation codes wipe)
 * - transient / network error -> `connected` with `isOnline=false` preserving `cachedWhoami`
 */
export async function runMobileAppBootstrap(
  deps: MobileBootstrapDeps,
): Promise<MobileBootstrapOutcome> {
  const creds = await deps.loadCredentials();
  if (deps.isActive && !deps.isActive()) return { kind: "cancelled" };
  if (!creds) {
    deps.onUnconfigured();
    return { kind: "unconfigured" };
  }

  const generationBeforeFetch = deps.getLifecycleGeneration?.();
  deps.onConnecting(creds);
  try {
    const whoami = await deps.fetchWhoami(creds);
    if (deps.isActive && !deps.isActive()) return { kind: "cancelled" };
    deps.onConnected(creds, whoami);
    return { kind: "connected", whoami };
  } catch (error) {
    if (deps.isActive && !deps.isActive()) return { kind: "cancelled" };
    const status = extractHttpStatus(error);
    if (status === 401 || status === 403) {
      const code = extractAuthErrorCode(error);
      const kind = resolveBootstrapAuthKind(status, code);
      const message = error instanceof Error ? error.message : deps.fallbackErrorMessage;
      await deps.onAuthError(message, {
        status,
        code,
        kind,
        creds,
        ...(generationBeforeFetch !== undefined ? { generation: generationBeforeFetch } : {}),
      });
      return { kind: "auth_error", status, message };
    }
    const cachedWhoami = deps.loadCachedWhoami(creds);
    deps.onOfflineFallback(cachedWhoami, creds);
    return { kind: "offline_fallback", cachedWhoami };
  }
}
