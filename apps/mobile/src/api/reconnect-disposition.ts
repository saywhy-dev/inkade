import { AUDIT_PRINCIPAL_KINDS, normalizeBaseUrl } from "@inkade/core";
import type { SessionIdentity, SessionLifecyclePhase } from "@inkade/client-runtime/controllers";
import type { WhoAmIScopeResponse } from "@inkade/sdk";
import type { MobileAuthMode, StoredConnectionCredentials } from "../storage/credentials.ts";
import type { ConnectionState } from "../store/app-store.ts";

export type ReconnectDisposition =
  | "resume_same_principal"
  | "block_principal_mismatch"
  | "purge_and_connect";

function resolvePrincipalAccountId(whoami: WhoAmIScopeResponse): string | null {
  if (whoami.principalKind === AUDIT_PRINCIPAL_KINDS.byKey.User) {
    return whoami.userId ? `user:${whoami.userId}` : null;
  }
  return whoami.tokenId ? `token:${whoami.tokenId}` : null;
}

/**
 * Classifies how `/connect` should handle reconnecting over an existing mobile session:
 * resumes in-place on same principal recovery, blocks unsynced principal switches, or purges first.
 */
export function resolveReconnectDisposition(input: {
  readonly previousConnection: ConnectionState;
  readonly previousLifecycleIdentity: SessionIdentity | null;
  readonly previousLifecyclePhase: SessionLifecyclePhase;
  readonly previousCreds: StoredConnectionCredentials | null;
  readonly sessionExpired: boolean;
  readonly nextBaseUrl: string;
  readonly nextAuthMode: MobileAuthMode;
  readonly nextToken?: string | undefined;
  readonly nextWhoami: WhoAmIScopeResponse;
  readonly hasUnsyncedWork: boolean;
}): ReconnectDisposition {
  const isRecoverableExpired =
    input.sessionExpired || input.previousLifecyclePhase === "paused_session_expired";
  if (!isRecoverableExpired) {
    return "purge_and_connect";
  }

  const nextEndpoint = normalizeBaseUrl(input.nextBaseUrl);
  const nextAccountId = resolvePrincipalAccountId(input.nextWhoami);

  let prevEndpoint: string | null = null;
  let prevAccountId: string | null = null;
  if (input.previousConnection.status === "connected") {
    prevEndpoint = normalizeBaseUrl(input.previousConnection.baseUrl);
    prevAccountId = resolvePrincipalAccountId(input.previousConnection.whoami);
  } else if (input.previousLifecycleIdentity) {
    prevEndpoint = input.previousLifecycleIdentity.endpoint;
    const rawAccountId = input.previousLifecycleIdentity.accountId;
    prevAccountId = rawAccountId === "user:" || rawAccountId === "token:" ? null : rawAccountId;
  } else if (input.previousCreds) {
    prevEndpoint = normalizeBaseUrl(input.previousCreds.baseUrl);
  }

  const matchesBootstrapCreds =
    input.previousCreds !== null &&
    normalizeBaseUrl(input.previousCreds.baseUrl) === nextEndpoint &&
    input.previousCreds.authMode === input.nextAuthMode &&
    (input.nextAuthMode !== "token" || input.previousCreds.token === input.nextToken);

  const isSamePrincipal =
    prevEndpoint !== null &&
    prevEndpoint === nextEndpoint &&
    ((prevAccountId !== null && nextAccountId !== null && prevAccountId === nextAccountId) ||
      ((prevAccountId === null || prevAccountId === `${input.nextAuthMode}:bootstrap`) &&
        matchesBootstrapCreds));

  if (isSamePrincipal) {
    return "resume_same_principal";
  }
  return input.hasUnsyncedWork ? "block_principal_mismatch" : "purge_and_connect";
}
