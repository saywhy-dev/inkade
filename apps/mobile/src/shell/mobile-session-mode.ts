/**
 * Pure five-state mobile session mode helpers (Stage 4 · K08).
 *
 * Kept dependency-free so `app-store.ts`, route gates, providers, and tests can
 * import it without introducing circular dependencies with SQLite or API modules.
 */

export type MobileSessionMode =
  | "local_only"
  | "bound_online"
  | "bound_offline"
  | "auth_expired"
  | "protocol_blocked";

export interface DeriveMobileSessionModeInput {
  readonly hasRemoteCredentials: boolean;
  readonly hasActiveLocalVault: boolean;
  readonly isOnline: boolean;
  readonly sessionExpired: boolean;
  readonly protocolMismatchBlocked: boolean;
  readonly remoteBootSucceeded: boolean;
  readonly hasOfflineCachedWhoami: boolean;
}

/**
 * Pure session mode state-machine derivation matching G1 §1.2.
 * Returns `null` only on fresh unconfigured cold start (no credentials and no local vault).
 */
export function deriveMobileSessionMode(
  input: DeriveMobileSessionModeInput,
): MobileSessionMode | null {
  if (input.protocolMismatchBlocked) {
    return "protocol_blocked";
  }
  if (input.hasRemoteCredentials) {
    if (input.sessionExpired) {
      return "auth_expired";
    }
    if (input.remoteBootSucceeded && input.isOnline) {
      return "bound_online";
    }
    if (input.hasOfflineCachedWhoami || !input.isOnline) {
      return "bound_offline";
    }
    return "bound_offline";
  }
  if (input.hasActiveLocalVault) {
    return "local_only";
  }
  return null;
}

export interface MobileRouteGateInput {
  readonly connectionStatus: "booting" | "unconfigured" | "connecting" | "connected" | "error";
  readonly sessionMode: MobileSessionMode | null;
  readonly sessionExpired: boolean;
}

export function isMobileWorkspaceQueryEnabled(state: {
  readonly connection: { readonly status: string };
  readonly sessionMode: MobileSessionMode | null;
}): boolean {
  return state.sessionMode === "local_only" || state.connection.status === "connected";
}

export function isMobileWorkspaceReady(input: MobileRouteGateInput): boolean {
  if (input.sessionMode === "local_only" || input.sessionMode === "protocol_blocked") {
    return true;
  }
  if (input.sessionMode === "auth_expired" || input.sessionExpired) {
    return false;
  }
  return input.connectionStatus === "connected";
}

export function resolveMobileGateRedirect(
  input: MobileRouteGateInput,
): "/connect" | "/connect?mode=reauth" | null {
  if (input.sessionMode === "local_only" || input.sessionMode === "protocol_blocked") {
    return null;
  }
  if (input.sessionMode === "auth_expired") {
    return "/connect?mode=reauth";
  }
  if (input.connectionStatus === "connected" && input.sessionExpired) {
    return "/connect?mode=reauth";
  }
  if (input.connectionStatus === "unconfigured" || input.connectionStatus === "error") {
    return "/connect";
  }
  return null;
}
