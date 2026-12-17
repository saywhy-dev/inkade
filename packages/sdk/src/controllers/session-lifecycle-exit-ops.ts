import {
  executeVerifiedBackupExport,
  formatLifecycleError,
  isExactSameIdentityState,
  isSameIdentity,
  nowIsoFrom,
  SessionExitExportError,
  type CollectInspectionOptions,
} from "./session-lifecycle-escape.ts";
import {
  clearSucceededQuarantines,
  deleteNamespacesPhysically,
  invokeRemoteRevocation,
  persistAndBroadcastGenerationFence,
  purgePreviousIdentityNamespacesOp,
  StaleSessionGenerationError,
} from "./session-lifecycle-ops.ts";
import type {
  AccountSwitchInput,
  AccountSwitchResult,
  PlatformSessionAdapter,
  SessionExitAuditCounts,
  SessionExitAuditKind,
  SessionExitAuditReason,
  SessionExitBackupReceipt,
  SessionExitRiskReport,
  SessionIdentity,
  SessionLifecyclePhase,
  VoluntaryExitAuthorization,
  VoluntaryExitResult,
  WorkspaceSwitchInput,
  WorkspaceSwitchResult,
} from "./session-lifecycle-types.ts";

export interface ControllerExitStateOps {
  readonly adapter: PlatformSessionAdapter;
  readonly quarantinedNamespaces: Set<string>;
  readonly getPhase: () => SessionLifecyclePhase;
  readonly setPhase: (phase: SessionLifecyclePhase) => void;
  readonly getGeneration: () => number;
  readonly advanceGeneration: () => number;
  readonly getIdentity: () => SessionIdentity | null;
  readonly setIdentity: (id: SessionIdentity | null) => void;
  readonly setWritesFrozen: (frozen: boolean) => void;
  readonly setSharedWritesBlocked: (blocked: boolean) => void;
  readonly setActiveExitGeneration: (gen: number | null) => void;
  readonly getLastRiskReport: () => SessionExitRiskReport | null;
  readonly setLastBackupReceipt: (receipt: SessionExitBackupReceipt | null) => void;
  readonly setRetryRequired: (retry: boolean) => void;
  readonly setLastError: (err: string | null) => void;
  readonly emit: () => void;
  readonly collectInspection: (
    gen: number,
    options?: CollectInspectionOptions,
  ) => Promise<SessionExitRiskReport>;
  readonly assertExitRecheck: (
    authorization: VoluntaryExitAuthorization,
    recheck: SessionExitRiskReport,
  ) => void;
  readonly recordAudit: (
    kind: SessionExitAuditKind,
    reason: SessionExitAuditReason | null,
    counts: SessionExitAuditCounts,
    generation: number,
  ) => Promise<void>;
}

function isRevokedPhase(phase: SessionLifecyclePhase): boolean {
  return phase === "revoked" || phase === "cleanup_failed";
}

function workspaceSwitchFail(
  ops: ControllerExitStateOps,
  reason: Exclude<WorkspaceSwitchResult["reason"], "switched">,
  error?: string,
): WorkspaceSwitchResult {
  return {
    switched: false,
    reason,
    generation: ops.getGeneration(),
    identity: ops.getIdentity(),
    ...(error ? { error } : {}),
  };
}

function accountSwitchFail(
  ops: ControllerExitStateOps,
  reason: Exclude<AccountSwitchResult["reason"], "switched">,
  error?: string,
): AccountSwitchResult {
  return {
    switched: false,
    reason,
    previousPurgeStatus: "none",
    generation: ops.getGeneration(),
    identity: ops.getIdentity(),
    ...(error ? { error } : {}),
  };
}

export async function exportVerifiedBackupOp(
  ops: ControllerExitStateOps,
  options?: { readonly filename?: string | undefined; readonly deliver?: boolean | undefined },
): Promise<SessionExitBackupReceipt> {
  const gen = ops.getGeneration();
  await ops.adapter.freezeWrites(gen);
  ops.setWritesFrozen(true);
  ops.setPhase("exporting_backup");
  ops.emit();

  try {
    const receipt = await executeVerifiedBackupExport(ops.adapter, options);
    ops.setLastBackupReceipt(receipt);
    await ops.recordAudit(
      "backup_exported",
      null,
      {
        pending: receipt.mutations,
        conflicts: 0,
        deadLetters: receipt.deadLetters,
        attachments: receipt.attachments,
        mergeReviews: 0,
        localDrafts: receipt.supplementalDrafts,
      },
      gen,
    );
    const recheck = await ops.collectInspection(gen, { flushDrafts: false });
    ops.setPhase(recheck.blocked ? "voluntary_exit_blocked" : "voluntary_exit_frozen");
    ops.emit();
    return receipt;
  } catch (error) {
    ops.setPhase(
      ops.getLastRiskReport()?.blocked ? "voluntary_exit_blocked" : "voluntary_exit_frozen",
    );
    ops.emit();
    if (error instanceof SessionExitExportError) throw error;
    throw new SessionExitExportError("Backup export failed before verification", { cause: error });
  }
}

export async function completeVoluntaryExitOp(
  ops: ControllerExitStateOps,
  authorization: VoluntaryExitAuthorization,
): Promise<VoluntaryExitResult> {
  if (authorization.generation !== undefined && authorization.generation !== ops.getGeneration()) {
    throw new StaleSessionGenerationError(ops.getGeneration(), authorization.generation);
  }
  const gen = ops.getGeneration();
  await ops.adapter.freezeWrites(gen);
  ops.setWritesFrozen(true);

  const recheck = await ops.collectInspection(gen);
  ops.assertExitRecheck(authorization, recheck);

  const remoteRes = await invokeRemoteRevocation(ops.adapter);
  const targetIdentity = ops.getIdentity();
  const namespaces = recheck.namespaces.map((n) => n.namespace);
  const nextGen = ops.advanceGeneration();

  const purge = await deleteNamespacesPhysically(ops.adapter, namespaces);
  clearSucceededQuarantines(ops.quarantinedNamespaces, namespaces, purge.failedNamespaces);
  for (const failedNs of purge.failedNamespaces) {
    ops.quarantinedNamespaces.add(failedNs);
  }

  let credentialError: string | undefined;
  if (targetIdentity) {
    try {
      await ops.adapter.clearCredentialsAndCaches(targetIdentity);
    } catch (error) {
      credentialError = formatLifecycleError(error);
    }
  }

  let combinedError = [purge.localError, credentialError].filter(Boolean).join("; ") || undefined;
  let localCleared = purge.localCleared && credentialError === undefined;
  let retryRequired = purge.retryRequired || credentialError !== undefined;

  const fenceOutcome = await persistAndBroadcastGenerationFence(ops.adapter, {
    generation: nextGen,
    endpoint: targetIdentity?.endpoint ?? "",
    accountId: targetIdentity?.accountId ?? "",
    sessionId: targetIdentity?.sessionId ?? "",
    ownerKey: targetIdentity?.ownerKey ?? "",
    reason: authorization.kind === "user_confirmed_discard" ? "user_confirmed" : "session_revoked",
    retryPending: retryRequired,
    quarantinedNamespaces: [...ops.quarantinedNamespaces],
    fencedAt: nowIsoFrom(ops.adapter),
    ...(combinedError ? { localError: combinedError } : {}),
  });
  if (fenceOutcome.sharedBlocked) {
    ops.setSharedWritesBlocked(true);
    localCleared = false;
    retryRequired = true;
  }
  if (fenceOutcome.error) {
    combinedError = [combinedError, fenceOutcome.error].filter(Boolean).join("; ");
  }

  await ops.recordAudit(
    authorization.kind === "user_confirmed_discard" ? "user_confirmed_discard" : "user_sign_out",
    authorization.kind === "user_confirmed_discard" ? "user_confirmed" : null,
    recheck.totals,
    nextGen,
  );

  ops.setIdentity(null);
  ops.setActiveExitGeneration(null);
  ops.setWritesFrozen(false);
  ops.setRetryRequired(retryRequired);
  ops.setLastError(combinedError ?? null);
  ops.setPhase(localCleared ? "signed_out" : "cleanup_failed");
  ops.emit();

  return {
    remoteStatus: remoteRes.status,
    ...(remoteRes.error ? { remoteError: remoteRes.error } : {}),
    localCleared,
    retryRequired,
    ...(combinedError ? { localError: combinedError } : {}),
    failedNamespaces: purge.failedNamespaces,
    report: recheck,
    generation: nextGen,
  };
}

export async function switchWorkspaceOp(
  ops: ControllerExitStateOps,
  input: WorkspaceSwitchInput,
): Promise<WorkspaceSwitchResult> {
  if (isRevokedPhase(ops.getPhase())) return workspaceSwitchFail(ops, "revoked");
  const cleanTarget = input.targetWorkspaceId.trim();
  const startIdentity = ops.getIdentity();
  if (!cleanTarget || !startIdentity) return workspaceSwitchFail(ops, "invalid_target");
  if (input.expectedGeneration !== undefined && input.expectedGeneration !== ops.getGeneration()) {
    return workspaceSwitchFail(ops, "stale_generation");
  }

  const startGen = ops.getGeneration();
  let verified: SessionIdentity | null;
  try {
    verified = await input.verifyWorkspace(cleanTarget, startGen);
  } catch (error) {
    return workspaceSwitchFail(ops, "verification_failed", formatLifecycleError(error));
  }

  if (isRevokedPhase(ops.getPhase())) return workspaceSwitchFail(ops, "revoked");
  if (
    ops.getGeneration() !== startGen ||
    !isExactSameIdentityState(ops.getIdentity(), startIdentity)
  ) {
    return workspaceSwitchFail(ops, "stale_generation");
  }
  if (!verified) return workspaceSwitchFail(ops, "verification_failed");

  await ops.adapter.freezeWrites(startGen);
  if (isRevokedPhase(ops.getPhase())) return workspaceSwitchFail(ops, "revoked");
  if (
    ops.getGeneration() !== startGen ||
    !isExactSameIdentityState(ops.getIdentity(), startIdentity)
  ) {
    return workspaceSwitchFail(ops, "stale_generation");
  }

  const nextGen = ops.advanceGeneration();
  ops.setIdentity(verified);
  ops.setWritesFrozen(false);
  ops.setPhase("active");
  await input.onActivateWorkspace?.(verified, nextGen);
  await ops.adapter.releaseWrites(nextGen);
  ops.emit();
  return { switched: true, reason: "switched", generation: nextGen, identity: verified };
}

export async function switchAccountOp(
  ops: ControllerExitStateOps,
  input: AccountSwitchInput,
): Promise<AccountSwitchResult> {
  if (isRevokedPhase(ops.getPhase())) return accountSwitchFail(ops, "revoked");
  if (input.expectedGeneration !== undefined && input.expectedGeneration !== ops.getGeneration()) {
    return accountSwitchFail(ops, "stale_generation");
  }

  const startGen = ops.getGeneration();
  const prevIdentity = ops.getIdentity();
  let verifiedNext: SessionIdentity | null = input.nextIdentity;
  if (input.verifyAccount) {
    try {
      verifiedNext = await input.verifyAccount(input.nextIdentity, startGen);
    } catch (error) {
      return accountSwitchFail(ops, "verification_failed", formatLifecycleError(error));
    }
  }
  if (isRevokedPhase(ops.getPhase())) return accountSwitchFail(ops, "revoked");
  if (!verifiedNext) return accountSwitchFail(ops, "verification_failed");
  if (ops.getGeneration() !== startGen || !isExactSameIdentityState(ops.getIdentity(), prevIdentity)) {
    return accountSwitchFail(ops, "stale_generation");
  }

  let previousPurgeStatus: AccountSwitchResult["previousPurgeStatus"] = "none";
  let purgeError: string | undefined;
  if (prevIdentity && !isSameIdentity(prevIdentity, verifiedNext)) {
    await ops.adapter.freezeWrites(startGen);
    if (isRevokedPhase(ops.getPhase())) return accountSwitchFail(ops, "revoked");
    if (input.purgePreviousNamespaces) {
      const res = await purgePreviousIdentityNamespacesOp({
        adapter: ops.adapter,
        quarantinedNamespaces: ops.quarantinedNamespaces,
        prevIdentity,
        startGen,
        authorization: input.authorization,
        collectInspection: ops.collectInspection,
        onAuditError: (msg) => ops.setLastError(msg),
      });
      previousPurgeStatus = res.status;
      purgeError = res.error;
    }
    await ops.adapter.clearCredentialsAndCaches(prevIdentity);
  }

  const nextGen = ops.advanceGeneration();
  const fenceIdentity =
    prevIdentity && !isSameIdentity(prevIdentity, verifiedNext) ? prevIdentity : null;
  const hasPendingQuarantine = ops.quarantinedNamespaces.size > 0;
  const fenceOutcome = await persistAndBroadcastGenerationFence(ops.adapter, {
    generation: nextGen,
    endpoint: fenceIdentity?.endpoint ?? verifiedNext.endpoint,
    accountId: fenceIdentity?.accountId ?? "",
    sessionId: fenceIdentity?.sessionId ?? "",
    ownerKey: fenceIdentity?.ownerKey ?? "",
    reason: "identity_switch",
    retryPending: hasPendingQuarantine,
    quarantinedNamespaces: [...ops.quarantinedNamespaces],
    fencedAt: nowIsoFrom(ops.adapter),
    ...(purgeError ? { localError: purgeError } : {}),
  });
  const combinedError = [purgeError, fenceOutcome.error].filter(Boolean).join("; ") || undefined;

  ops.setIdentity(verifiedNext);
  ops.setWritesFrozen(false);
  ops.setActiveExitGeneration(null);
  ops.setSharedWritesBlocked(fenceOutcome.sharedBlocked);
  ops.setRetryRequired(hasPendingQuarantine || fenceOutcome.sharedBlocked);
  ops.setPhase("active");
  ops.setLastError(combinedError ?? null);
  await input.onActivateAccount?.(verifiedNext, nextGen);
  await ops.adapter.releaseWrites(nextGen);
  ops.emit();

  return {
    switched: true,
    reason: "switched",
    previousPurgeStatus,
    generation: nextGen,
    identity: verifiedNext,
    ...(combinedError ? { error: combinedError } : {}),
  };
}
