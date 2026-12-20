import { t as inkadeT } from "@inkade/i18n";
import { isInkadeApiError, isLikelyNetworkError, type WhoAmIScopeResponse } from "@inkade/sdk";
import type { MobileUnsyncedDataReport } from "../storage/sync-sqlite-store.ts";
import { AUDIT_PRINCIPAL_KINDS } from "@inkade/core";

export type RemoteSignOutAttempt =
  | "succeeded"
  | "owner_required"
  | "offline"
  | "timeout"
  | "failed"
  | "skipped";

export interface SignOutOutcome {
  /** Only `revoked` means the server positively confirmed remote credential invalidation. */
  readonly remoteStatus:
    | "revoked"
    | "local_only_requires_owner_revoke"
    | "local_only_offline_or_timeout"
    | "local_only_failed"
    /** Local unsynced work still exists; nothing remote or local was touched. */
    | "blocked_unsynced";
  readonly localCleared: boolean;
  /** Present when local SQLite/storage cleanup failed so callers never mistake dirty state for clean. */
  readonly localError?: string | undefined;
  /** Present only when `remoteStatus` is `blocked_unsynced`. */
  readonly unsynced?: MobileUnsyncedDataReport | undefined;
}

/**
 * Runs one bounded remote revocation attempt. A 403 is an explicit owner-governance refusal, not a
 * transport failure; network failures and timeouts stay distinguishable so the UI never conflates
 * "local disconnect" with "server confirmed revocation".
 */
export async function attemptRemoteSignOut(
  task: () => Promise<unknown>,
  timeoutMs: number,
): Promise<RemoteSignOutAttempt> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const request = Promise.resolve().then(task).then(
    () => "succeeded" as const,
    (error: unknown): RemoteSignOutAttempt => {
      if (isInkadeApiError(error) && error.status === 403) return "owner_required";
      if (isLikelyNetworkError(error)) return "offline";
      return "failed";
    },
  );
  try {
    return await Promise.race([
      request,
      new Promise<"timeout">((resolve) => {
        timer = setTimeout(() => resolve("timeout"), timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

export function resolveRemoteStatus(
  attempt: RemoteSignOutAttempt,
  principalKind: WhoAmIScopeResponse["principalKind"],
  isLocalAutoAuth: boolean,
): SignOutOutcome["remoteStatus"] {
  if (attempt === "owner_required") {
    return principalKind === AUDIT_PRINCIPAL_KINDS.byKey.Token
      ? "local_only_requires_owner_revoke"
      : "local_only_failed";
  }
  if (attempt === "offline" || attempt === "timeout") return "local_only_offline_or_timeout";
  if (attempt !== "succeeded") return "local_only_failed";
  // local-auto has no server session cookie: a 204 sign-out response is a no-op, not a revocation.
  if (principalKind === AUDIT_PRINCIPAL_KINDS.byKey.User && isLocalAutoAuth) return "local_only_failed";
  return "revoked";
}

export function signOutOutcomeMessage(outcome: SignOutOutcome): string {
  let base: string;
  switch (outcome.remoteStatus) {
    case "revoked":
      base = inkadeT("mobile.settings.signOutRemoteRevoked");
      break;
    case "local_only_requires_owner_revoke":
      base = inkadeT("mobile.settings.signOutLocalOwnerRevokeToast");
      break;
    case "local_only_offline_or_timeout":
      base = inkadeT("mobile.settings.signOutLocalOfflineToast");
      break;
    case "local_only_failed":
      base = inkadeT("mobile.settings.signOutLocalFailedToast");
      break;
    case "blocked_unsynced":
      return inkadeT("mobile.settings.signOutBlockedUnsyncedToast", {
        count: outcome.unsynced?.totalCount ?? 0,
      });
  }
  if (!outcome.localCleared && outcome.localError) {
    return `${base} (${outcome.localError})`;
  }
  return base;
}
