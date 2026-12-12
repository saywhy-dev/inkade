import { clearUserScopedLocalStorage } from "./user-scoped-storage.ts";
import { invokeRegisteredWebSyncSessionPurge } from "./sync-session-purge.ts";
import { recordSessionExitAudit } from "./sync-runtime/session-exit-audit.ts";
import {
  beginSessionExitGuard,
  cancelSessionExitGuard,
  recheckSessionExitRisk,
  SessionExitBlockedError,
  type SessionExitAuthorization,
} from "./sync-runtime/session-exit-guard.ts";

function auditCounts(report: {
  readonly totals: {
    readonly pending: number;
    readonly conflicts: number;
    readonly deadLetters: number;
    readonly attachments: number;
    readonly mergeReviews: number;
    readonly localDrafts: number;
  };
}) {
  return {
    pending: report.totals.pending,
    conflicts: report.totals.conflicts,
    deadLetters: report.totals.deadLetters,
    attachments: report.totals.attachments,
    mergeReviews: report.totals.mergeReviews,
    localDrafts: report.totals.localDrafts,
  };
}

/**
 * Runs the session-exit guard for callers that did not pre-authorize the exit. Throws instead of
 * clearing anything when unsynced local work is present, so no code path can bypass the guard by
 * simply calling `signOutSession()`.
 */
export async function resolveInlineSessionExitAuthorization(): Promise<SessionExitAuthorization> {
  const report = await beginSessionExitGuard();
  if (report.blocked) {
    cancelSessionExitGuard();
    throw new SessionExitBlockedError(report);
  }
  return { kind: "guard_cleared", report };
}

/**
 * Purging another identity's local state on an in-place identity switch is only allowed when the
 * guard proves nothing would be lost. Otherwise the old namespace stays on disk (namespaced by
 * principal, so the new identity cannot read it) and the deferral is audited.
 */
export async function purgeIdentitySwitchLocalState(): Promise<boolean> {
  const report = await beginSessionExitGuard();
  if (report.blocked) {
    cancelSessionExitGuard();
    recordSessionExitAudit({
      kind: "identity_switch_deferred",
      reason: "identity_switch",
      counts: auditCounts(report),
    });
    return false;
  }
  recordSessionExitAudit({ kind: "identity_switch_purged", reason: "identity_switch" });
  await invokeRegisteredWebSyncSessionPurge().catch(() => undefined);
  clearUserScopedLocalStorage();
  return true;
}

/** Public entry for cross-account relogin: defer the old identity purge when it is not safe. */
export async function guardIdentitySwitchBeforeRelogin(): Promise<void> {
  await purgeIdentitySwitchLocalState();
}

/**
 * Final zero-risk verification immediately before a destructive purge. A user who explicitly
 * discarded the inspected data is only blocked by *newly appearing* work (e.g. another tab), not by
 * the very data they just consented to lose.
 */
export async function assertSessionExitMayProceed(
  authorization: SessionExitAuthorization,
): Promise<void> {
  if (authorization.kind === "forced_revocation") return;
  const report = await recheckSessionExitRisk();
  const newlyWritten =
    authorization.kind === "user_confirmed_discard"
      ? report.totals.all > authorization.report.totals.all
      : report.blocked;
  if (!newlyWritten) return;
  cancelSessionExitGuard();
  recordSessionExitAudit({
    kind: "exit_blocked",
    reason: "user_confirmed",
    counts: auditCounts(report),
  });
  throw new SessionExitBlockedError(report);
}

/** Records a content-free decision entry after the purge has been authorised. */
export function recordSessionExitOutcome(authorization: SessionExitAuthorization): void {
  recordSessionExitAudit(
    authorization.kind === "forced_revocation"
      ? { kind: "forced_revocation", reason: authorization.reason }
      : {
          kind:
            authorization.kind === "user_confirmed_discard"
              ? "user_confirmed_discard"
              : "user_sign_out",
          counts: auditCounts(authorization.report),
        },
  );
}
