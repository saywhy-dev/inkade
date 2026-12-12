import { t as inkadeT } from "@inkade/i18n";
import { isInkadeApiError, isLikelyNetworkError, type WhoAmIScopeResponse } from "@inkade/sdk";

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
    | "local_only_failed";
  readonly localCleared: boolean;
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
    return principalKind === "token"
      ? "local_only_requires_owner_revoke"
      : "local_only_failed";
  }
  if (attempt === "offline" || attempt === "timeout") return "local_only_offline_or_timeout";
  if (attempt !== "succeeded") return "local_only_failed";
  // local-auto has no server session cookie: a 204 sign-out response is a no-op, not a revocation.
  if (principalKind === "user" && isLocalAutoAuth) return "local_only_failed";
  return "revoked";
}

export function signOutOutcomeMessage(outcome: SignOutOutcome): string {
  switch (outcome.remoteStatus) {
    case "revoked":
      return inkadeT("mobile.settings.signOutRemoteRevoked");
    case "local_only_requires_owner_revoke":
      return inkadeT("mobile.settings.signOutLocalOwnerRevokeToast");
    case "local_only_offline_or_timeout":
      return inkadeT("mobile.settings.signOutLocalOfflineToast");
    case "local_only_failed":
      return inkadeT("mobile.settings.signOutLocalFailedToast");
  }
}
