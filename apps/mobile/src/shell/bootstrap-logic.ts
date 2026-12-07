import type { WhoAmIScopeResponse } from "@inkade/sdk";
import type { StoredConnectionCredentials } from "../storage/credentials.ts";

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
  readonly onAuthError: (message: string) => void;
  readonly onOfflineFallback: (
    cachedWhoami: WhoAmIScopeResponse | null,
    creds: StoredConnectionCredentials,
  ) => void;
  readonly fallbackErrorMessage: string;
  readonly isActive?: () => boolean;
}

export type MobileBootstrapOutcome =
  | { readonly kind: "cancelled" }
  | { readonly kind: "unconfigured" }
  | { readonly kind: "connected"; readonly whoami: WhoAmIScopeResponse }
  | { readonly kind: "auth_error"; readonly status: 401 | 403; readonly message: string }
  | { readonly kind: "offline_fallback"; readonly cachedWhoami: WhoAmIScopeResponse | null };

function extractHttpStatus(error: unknown): number | null {
  if (typeof error === "object" && error !== null && "status" in error) {
    const status = (error as { readonly status: unknown }).status;
    if (typeof status === "number") return status;
  }
  return null;
}

/**
 * Pure cold-start connection state machine shared by `app/_layout.tsx` and unit tests:
 * - missing credentials -> `unconfigured`
 * - 401 / 403 -> `error` (never falls back offline)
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
      const message = error instanceof Error ? error.message : deps.fallbackErrorMessage;
      deps.onAuthError(message);
      return { kind: "auth_error", status, message };
    }
    const cachedWhoami = deps.loadCachedWhoami(creds);
    deps.onOfflineFallback(cachedWhoami, creds);
    return { kind: "offline_fallback", cachedWhoami };
  }
}
