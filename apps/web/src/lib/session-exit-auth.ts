import { t } from "@inkade/i18n";
import type { SessionIdentity } from "@inkade/client-runtime/controllers";
import { clearUserScopedLocalStorage } from "./user-scoped-storage.ts";
import { invokeRegisteredWebIdentitySwitchPurge } from "./sync-session-purge.ts";
import { quarantineWebIdentitySwitchSharedDrafts, resolveCurrentWebSessionIdentity } from "./sync-runtime/web-session-fence.ts";
import { purgeWebIdentitySwitchAttachmentCaches } from "./sync-runtime/web-session-lifecycle.ts";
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

export interface IdentitySwitchPurgeResult {
  /** Number of previous-owner drafts quarantined before shared keys were cleared. */
  readonly quarantinedDraftCount: number;
}

/** Fail-closed error surfaced when the previous identity's local state cannot be quarantined. */
export class IdentitySwitchBlockedError extends Error {
  constructor() {
    super(t("sync.identitySwitchQuarantineFailed"));
    this.name = "IdentitySwitchBlockedError";
  }
}

/**
 * Purging another identity's local state on an in-place identity switch is only allowed when the
 * guard proves nothing would be lost. Otherwise the old namespace stays on disk (namespaced by
 * principal, so the new identity cannot read it) and the deferral is audited.
 */
export async function purgeIdentitySwitchLocalState(
  previousIdentity?: SessionIdentity,
): Promise<IdentitySwitchPurgeResult> {
  try {
    const report = await beginSessionExitGuard();
    if (report.blocked) {
      cancelSessionExitGuard();
      const identity = previousIdentity ?? resolveCurrentWebSessionIdentity();
      // Fail closed: either every unsynced shared-key draft is verifiably quarantined under the
      // previous owner's key AND all shared keys + SW attachment caches are cleared, or the switch
      // aborts before any replacement credential is written.
      const { quarantinedDraftCount } = quarantineWebIdentitySwitchSharedDrafts(identity);
      clearUserScopedLocalStorage();
      await purgeWebIdentitySwitchAttachmentCaches();
      recordSessionExitAudit({
        kind: "identity_switch_deferred",
        reason: "identity_switch",
        counts: auditCounts(report),
      });
      await invokeRegisteredWebIdentitySwitchPurge(identity);
      return { quarantinedDraftCount };
    }
    recordSessionExitAudit({ kind: "identity_switch_purged", reason: "identity_switch" });
    await invokeRegisteredWebIdentitySwitchPurge(previousIdentity);
    clearUserScopedLocalStorage();
    await purgeWebIdentitySwitchAttachmentCaches();
    return { quarantinedDraftCount: 0 };
  } catch (error) {
    if (error instanceof IdentitySwitchBlockedError) throw error;
    throw new IdentitySwitchBlockedError();
  }
}

/** Public entry for cross-account relogin: defer the old identity purge when it is not safe. */
export async function guardIdentitySwitchBeforeRelogin(
  previousIdentity?: SessionIdentity,
): Promise<IdentitySwitchPurgeResult> {
  return purgeIdentitySwitchLocalState(previousIdentity);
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
  const blocked =
    report.totals.inspectionErrors > 0 ||
    (authorization.kind === "user_confirmed_discard"
      ? report.fingerprint !== authorization.report.fingerprint ||
        report.totals.all > authorization.report.totals.all
      : report.blocked);
  if (!blocked) return;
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
