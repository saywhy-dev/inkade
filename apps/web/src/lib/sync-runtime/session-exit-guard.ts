import type { AuthEventOutcome, SessionIdentity } from "@inkade/client-runtime/controllers";
import type { SessionExitAuditReason } from "./session-exit-audit.ts";
import {
  beginWebSessionExitGuard,
  cancelWebSessionExitGuard,
  exportWebSessionExitBackup,
  purgeWebSessionsFenced,
  recheckWebSessionExitRisk,
  SessionExitBlockedError,
  SessionExitExportError,
  syncWebBeforeSessionExit,
} from "./web-session-lifecycle.ts";
import { resolveCurrentWebSessionIdentity } from "./web-session-fence.ts";
import type { SessionExitBackupReceipt, SessionExitRiskReport } from "./types.ts";

export { SessionExitBlockedError, SessionExitExportError };

export type SessionExitAuthorization =
  | { readonly kind: "guard_cleared"; readonly report: SessionExitRiskReport }
  | { readonly kind: "user_confirmed_discard"; readonly report: SessionExitRiskReport }
  | { readonly kind: "forced_revocation"; readonly reason: SessionExitAuditReason };

export type { SessionExitBackupReceipt };

export async function beginSessionExitGuard(): Promise<SessionExitRiskReport> {
  return beginWebSessionExitGuard();
}

export function cancelSessionExitGuard(): void {
  void cancelWebSessionExitGuard().catch((error: unknown) => {
    console.warn("[session-exit-guard] failed cancelling voluntary exit guard", error);
  });
}

export async function recheckSessionExitRisk(): Promise<SessionExitRiskReport> {
  return recheckWebSessionExitRisk();
}

export async function syncBeforeSessionExit(): Promise<SessionExitRiskReport> {
  return syncWebBeforeSessionExit();
}

export async function exportSessionExitBackup(options?: {
  readonly download?: boolean | undefined;
  readonly filename?: string | undefined;
}): Promise<SessionExitBackupReceipt> {
  return exportWebSessionExitBackup(options);
}

export async function performForcedSessionWipe(
  reason: SessionExitAuditReason,
  options?: {
    readonly identity?: SessionIdentity | undefined;
    readonly generation?: number | undefined;
  },
): Promise<AuthEventOutcome> {
  const identity = options?.identity ?? resolveCurrentWebSessionIdentity();
  return purgeWebSessionsFenced(reason, identity, options?.generation);
}

export function authorizeSessionExitDiscard(
  report: SessionExitRiskReport,
): SessionExitAuthorization {
  return { kind: "user_confirmed_discard", report };
}

export function authorizeForcedSessionWipe(
  reason: SessionExitAuditReason,
): SessionExitAuthorization {
  return { kind: "forced_revocation", reason };
}

