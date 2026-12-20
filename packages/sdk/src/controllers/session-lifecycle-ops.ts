import {
  collectInspectionReportWithAdapter,
  executePhysicalNamespacePurge,
  formatLifecycleError,
  isolateStandalonePersonalDraftsWithAdapter,
  nowIsoFrom,
  preserveIsolatedOwnerEscapeBundleWithAdapter,
  runWithBoundedTimeout,
  type CollectInspectionOptions,
} from "./session-lifecycle-escape.ts";
import type {
  AccountSwitchResult,
  AuthEventOutcome,
  PersistedGenerationFence,
  PlatformSessionAdapter,
  PurgeNamespacesOutcome,
  RemoteRevocationResult,
  SessionExitAuditCounts,
  SessionExitAuditKind,
  SessionExitAuditReason,
  SessionExitRiskReport,
  SessionIdentity,
  SessionLifecyclePhase,
  VoluntaryExitAuthorization,
} from "./session-lifecycle-types.ts";

export class SessionExitBlockedError extends Error {
  readonly report: SessionExitRiskReport;

  constructor(report: SessionExitRiskReport, message?: string) {
    super(message ?? "Session exit blocked: unsynced local data or failed inspection");
    this.name = "SessionExitBlockedError";
    this.report = report;
  }
}

export class StaleSessionGenerationError extends Error {
  readonly expectedGeneration: number;
  readonly actualGeneration: number;

  constructor(expectedGeneration: number, actualGeneration: number) {
    super(`Stale session generation ${actualGeneration} (current ${expectedGeneration})`);
    this.name = "StaleSessionGenerationError";
    this.expectedGeneration = expectedGeneration;
    this.actualGeneration = actualGeneration;
  }
}

export class SharedFenceWriteBlockedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SharedFenceWriteBlockedError";
  }
}

const DEFAULT_PEER_ACK_TIMEOUT_MS = 500;

export function buildAuthOutcome(
  action: AuthEventOutcome["action"],
  generation: number,
  overrides: Partial<AuthEventOutcome>,
): AuthEventOutcome {
  return {
    handled: overrides.handled ?? true,
    action,
    generation,
    localCleared: overrides.localCleared ?? false,
    preservedLocalWork: overrides.preservedLocalWork ?? false,
    retryRequired: overrides.retryRequired ?? false,
    failedNamespaces: overrides.failedNamespaces ?? [],
    isolatedDraftCount: overrides.isolatedDraftCount ?? 0,
    isolatedDraftsVerified: overrides.isolatedDraftsVerified ?? false,
    isolatedDraftIds: overrides.isolatedDraftIds ?? [],
    rejectedCandidateCount: overrides.rejectedCandidateCount ?? 0,
    ...(overrides.ignoredReason ? { ignoredReason: overrides.ignoredReason } : {}),
    ...(overrides.peerAckTimedOut !== undefined ? { peerAckTimedOut: overrides.peerAckTimedOut } : {}),
    ...(overrides.localError ? { localError: overrides.localError } : {}),
    ...(overrides.isolationError ? { isolationError: overrides.isolationError } : {}),
  };
}

export function clearSucceededQuarantines(
  quarantinedNamespaces: Set<string>,
  targets: readonly string[],
  failed: readonly string[],
): void {
  const failedSet = new Set(failed);
  for (const ns of targets) {
    if (!failedSet.has(ns)) quarantinedNamespaces.delete(ns);
  }
}

export async function deleteNamespacesPhysically(
  adapter: PlatformSessionAdapter,
  namespaces: readonly string[],
): Promise<PurgeNamespacesOutcome> {
  const deleteFn = adapter.deleteNamespaceStoragePhysically;
  return executePhysicalNamespacePurge(
    typeof deleteFn === "function" ? (ns) => deleteFn(ns) : undefined,
    namespaces,
  );
}

export async function invokeRemoteRevocation(
  adapter: PlatformSessionAdapter,
): Promise<RemoteRevocationResult> {
  try {
    const res = await adapter.revokeRemoteSession();
    return res ?? { status: "revoked" };
  } catch (error) {
    return { status: "failed", error: formatLifecycleError(error) };
  }
}

async function tryPersistFence(
  adapter: PlatformSessionAdapter,
  fence: PersistedGenerationFence,
): Promise<string | undefined> {
  try {
    await adapter.persistGenerationFence(fence);
    return undefined;
  } catch (error) {
    return formatLifecycleError(error);
  }
}

export async function persistAndBroadcastGenerationFence(
  adapter: PlatformSessionAdapter,
  fence: PersistedGenerationFence,
): Promise<{
  readonly sharedBlocked: boolean;
  readonly error?: string | undefined;
}> {
  const errors: string[] = [];
  let sharedBlocked = false;
  const fenceErr = await tryPersistFence(adapter, fence);
  if (fenceErr) {
    errors.push(`persistGenerationFence failed: ${fenceErr}`);
    if (adapter.ephemeralIsolated !== true) {
      sharedBlocked = true;
    }
  }
  const peerTimeoutMs = adapter.peerAckTimeoutMs ?? DEFAULT_PEER_ACK_TIMEOUT_MS;
  const broadcastRes = await runWithBoundedTimeout(
    () => adapter.broadcastGenerationFence(fence.generation),
    peerTimeoutMs,
  );
  if (broadcastRes.error) {
    errors.push(`broadcastGenerationFence failed: ${broadcastRes.error}`);
  }
  return {
    sharedBlocked,
    ...(errors.length > 0 ? { error: errors.join("; ") } : {}),
  };
}

export async function safeRecordLifecycleAudit(
  adapter: PlatformSessionAdapter,
  kind: SessionExitAuditKind,
  reason: SessionExitAuditReason | null,
  counts: SessionExitAuditCounts,
  generation: number,
  onError: (errMsg: string) => void,
): Promise<void> {
  try {
    await adapter.recordClosedSetAudit({
      at: nowIsoFrom(adapter),
      kind,
      reason,
      counts,
      generation,
    });
  } catch (error) {
    onError(`recordClosedSetAudit failed: ${formatLifecycleError(error)}`);
  }
}

export async function purgePreviousIdentityNamespacesOp(params: {
  readonly adapter: PlatformSessionAdapter;
  readonly quarantinedNamespaces: Set<string>;
  readonly prevIdentity: SessionIdentity;
  readonly startGen: number;
  readonly authorization: VoluntaryExitAuthorization | undefined;
  readonly collectInspection: (
    gen: number,
    options?: CollectInspectionOptions,
  ) => Promise<SessionExitRiskReport>;
  readonly onAuditError: (msg: string) => void;
}): Promise<{
  readonly status: AccountSwitchResult["previousPurgeStatus"];
  readonly error?: string | undefined;
}> {
  const { adapter, quarantinedNamespaces, prevIdentity, startGen, authorization, collectInspection, onAuditError } =
    params;
  const prevNamespaces = adapter.listNamespacesForIdentity
    ? await adapter.listNamespacesForIdentity(prevIdentity)
    : [];
  const report = await collectInspection(startGen, {
    namespacesOverride: prevNamespaces,
    includeSupplemental: false,
  });
  const allowDiscard =
    authorization?.kind === "user_confirmed_discard" &&
    report.totals.inspectionErrors === 0 &&
    report.fingerprint === authorization.report.fingerprint;
  if (!report.blocked || allowDiscard) {
    const purge = await deleteNamespacesPhysically(adapter, prevNamespaces);
    clearSucceededQuarantines(quarantinedNamespaces, prevNamespaces, purge.failedNamespaces);
    for (const failedNs of purge.failedNamespaces) {
      quarantinedNamespaces.add(failedNs);
    }
    await safeRecordLifecycleAudit(
      adapter,
      "identity_switch_purged",
      "identity_switch",
      report.totals,
      startGen,
      onAuditError,
    );
    return {
      status: purge.localCleared ? "purged" : "purge_failed",
      ...(purge.localError ? { error: purge.localError } : {}),
    };
  }
  await safeRecordLifecycleAudit(
    adapter,
    "identity_switch_deferred",
    "identity_switch",
    report.totals,
    startGen,
    onAuditError,
  );
  return { status: "deferred_blocked" };
}

export interface ForcedRevocationExecutionResult {
  readonly nextGen: number;
  readonly nextPhase: SessionLifecyclePhase;
  readonly sharedWritesBlocked: boolean;
  readonly retryRequired: boolean;
  readonly lastError: string | null;
  readonly outcome: AuthEventOutcome;
}

export async function executeForcedRevocationWipeOp(params: {
  readonly adapter: PlatformSessionAdapter;
  readonly quarantinedNamespaces: Set<string>;
  readonly initialSharedWritesBlocked: boolean;
  readonly nextGen: number;
  readonly revokedIdentity: SessionIdentity;
  readonly reason: SessionExitAuditReason;
}): Promise<ForcedRevocationExecutionResult> {
  const { adapter, quarantinedNamespaces, nextGen, revokedIdentity, reason } = params;
  let sharedWritesBlocked = params.initialSharedWritesBlocked;
  await adapter.freezeWrites(nextGen);

  const errors: string[] = [];
  let targetNamespaces: readonly string[] = [];
  let listFailed = false;
  try {
    targetNamespaces = adapter.listNamespacesForIdentity
      ? await adapter.listNamespacesForIdentity(revokedIdentity)
      : await adapter.listNamespaces();
  } catch (error) {
    listFailed = true;
    errors.push(`listNamespaces failed: ${formatLifecycleError(error)}`);
  }
  for (const ns of targetNamespaces) quarantinedNamespaces.add(ns);
  const wipeTargets = [...new Set([...quarantinedNamespaces, ...targetNamespaces])];

  const fenceBase: PersistedGenerationFence = {
    generation: nextGen,
    endpoint: revokedIdentity.endpoint,
    accountId: revokedIdentity.accountId,
    sessionId: revokedIdentity.sessionId,
    ownerKey: revokedIdentity.ownerKey,
    reason,
    retryPending: true,
    quarantinedNamespaces: wipeTargets,
    fencedAt: nowIsoFrom(adapter),
  };
  const fenceErr = await tryPersistFence(adapter, fenceBase);
  if (fenceErr && adapter.ephemeralIsolated !== true) {
    sharedWritesBlocked = true;
    errors.push(`persistGenerationFence failed: ${fenceErr}`);
  }

  const peerTimeoutMs = adapter.peerAckTimeoutMs ?? DEFAULT_PEER_ACK_TIMEOUT_MS;
  const broadcastRes = await runWithBoundedTimeout(
    () => adapter.broadcastGenerationFence(nextGen),
    peerTimeoutMs,
  );
  if (broadcastRes.error) errors.push(`broadcastGenerationFence failed: ${broadcastRes.error}`);

  const isolation = await isolateStandalonePersonalDraftsWithAdapter(
    adapter,
    revokedIdentity,
    nextGen,
  );
  const escapeBundle = await preserveIsolatedOwnerEscapeBundleWithAdapter(
    adapter,
    revokedIdentity,
    wipeTargets,
    nextGen,
  );
  if (escapeBundle.error) errors.push(`escape bundle isolation: ${escapeBundle.error}`);

  let localCleared = false;
  let retryRequired = true;
  let failedNamespaces: readonly string[] = [...quarantinedNamespaces];
  try {
    const purge = await deleteNamespacesPhysically(adapter, wipeTargets);
    clearSucceededQuarantines(quarantinedNamespaces, wipeTargets, purge.failedNamespaces);
    failedNamespaces = purge.failedNamespaces;
    if (purge.localError) errors.push(purge.localError);
    localCleared = !listFailed && purge.localCleared && !sharedWritesBlocked;
    retryRequired = listFailed || purge.retryRequired || sharedWritesBlocked;
  } finally {
    try {
      await adapter.clearCredentialsAndCaches(revokedIdentity);
    } catch (error) {
      localCleared = false;
      retryRequired = true;
      errors.push(`clearCredentialsAndCaches failed: ${formatLifecycleError(error)}`);
    }
  }

  const combinedError = errors.length > 0 ? errors.join("; ") : undefined;
  await tryPersistFence(adapter, {
    ...fenceBase,
    retryPending: retryRequired,
    quarantinedNamespaces: [...quarantinedNamespaces],
    ...(combinedError ? { localError: combinedError } : {}),
  });
  let auditError: string | undefined;
  await safeRecordLifecycleAudit(
    adapter,
    "forced_revocation",
    reason,
    {
      pending: 0,
      conflicts: 0,
      deadLetters: 0,
      attachments: 0,
      mergeReviews: 0,
      localDrafts: isolation.isolatedDraftCount,
    },
    nextGen,
    (msg) => {
      auditError = msg;
    },
  );

  const lastError = combinedError ?? isolation.isolationError ?? auditError ?? null;
  const nextPhase: SessionLifecyclePhase = localCleared ? "revoked" : "cleanup_failed";
  const outcome = buildAuthOutcome(
    localCleared ? "token_revoked" : "token_revoked_cleanup_failed",
    nextGen,
    {
      localCleared,
      preservedLocalWork: false,
      retryRequired,
      peerAckTimedOut: broadcastRes.timedOut,
      ...(combinedError ? { localError: combinedError } : {}),
      failedNamespaces,
      ...isolation,
    },
  );
  return {
    nextGen,
    nextPhase,
    sharedWritesBlocked,
    retryRequired,
    lastError,
    outcome,
  };
}

export async function collectReportForController(
  adapter: PlatformSessionAdapter,
  gen: number,
  options?: CollectInspectionOptions,
): Promise<SessionExitRiskReport> {
  return collectInspectionReportWithAdapter(adapter, gen, options);
}

export async function reconcilePersistedFenceOp(params: {
  readonly adapter: PlatformSessionAdapter;
  readonly quarantinedNamespaces: Set<string>;
  readonly currentGeneration: number;
  readonly currentIdentity: SessionIdentity | null;
  readonly doesFenceMatch: (fence: PersistedGenerationFence) => boolean;
}): Promise<{
  readonly fenced: boolean;
  readonly generation: number;
  readonly nextPhase?: SessionLifecyclePhase | undefined;
  readonly sharedWritesBlocked?: boolean | undefined;
  readonly retryRequired?: boolean | undefined;
  readonly lastError?: string | null | undefined;
  readonly fence: PersistedGenerationFence | null;
}> {
  let fence: PersistedGenerationFence | null;
  try {
    fence = await params.adapter.readPersistedGenerationFence();
  } catch (error) {
    return {
      fenced: true,
      generation: params.currentGeneration,
      nextPhase: "cleanup_failed",
      sharedWritesBlocked: true,
      retryRequired: true,
      lastError: formatLifecycleError(error),
      fence: null,
    };
  }
  if (!fence) {
    return { fenced: false, generation: params.currentGeneration, fence: null };
  }
  const generation = Math.max(params.currentGeneration, fence.generation);
  if (fence.generation >= params.currentGeneration) {
    params.quarantinedNamespaces.clear();
  }
  for (const ns of fence.quarantinedNamespaces) {
    params.quarantinedNamespaces.add(ns);
  }
  const matchesCurrent = params.doesFenceMatch(fence);
  if (fence.reason === "identity_switch" && !matchesCurrent) {
    return {
      fenced: true,
      generation,
      nextPhase: "active",
      retryRequired: fence.retryPending,
      lastError: fence.localError ?? null,
      fence,
    };
  }
  if (fence.retryPending || fence.quarantinedNamespaces.length > 0 || matchesCurrent) {
    return {
      fenced: true,
      generation,
      nextPhase: fence.retryPending ? "cleanup_failed" : "revoked",
      retryRequired: fence.retryPending,
      lastError: fence.localError ?? null,
      fence,
    };
  }
  return { fenced: true, generation, fence };
}

export async function retryPendingRevocationWipeOp(params: {
  readonly adapter: PlatformSessionAdapter;
  readonly quarantinedNamespaces: Set<string>;
  readonly currentGeneration: number;
  readonly doesFenceMatch: (fence: PersistedGenerationFence) => boolean;
}): Promise<{
  readonly generation: number;
  readonly sharedWritesBlocked: boolean;
  readonly retryRequired: boolean;
  readonly lastError: string | null;
  readonly nextPhase: SessionLifecyclePhase;
  readonly outcome: PurgeNamespacesOutcome;
}> {
  const targets = [...params.quarantinedNamespaces];
  const purgeResult = await deleteNamespacesPhysically(params.adapter, targets);
  clearSucceededQuarantines(params.quarantinedNamespaces, targets, purgeResult.failedNamespaces);

  let fence: PersistedGenerationFence | null = null;
  let fenceReadError: string | undefined;
  try {
    fence = await params.adapter.readPersistedGenerationFence();
  } catch (error) {
    fenceReadError = formatLifecycleError(error);
  }
  let generation = params.currentGeneration;
  let combinedError = purgeResult.localError;
  let retryRequired = purgeResult.retryRequired;
  let localCleared = purgeResult.localCleared;
  let sharedWritesBlocked = false;

  if (fenceReadError) {
    sharedWritesBlocked = true;
    retryRequired = true;
    localCleared = false;
    combinedError = [combinedError, fenceReadError].filter(Boolean).join("; ");
  } else if (fence) {
    generation = Math.max(generation, fence.generation);
    const { localError: _omitPrevError, ...fenceWithoutError } = fence;
    const persistErr = await tryPersistFence(params.adapter, {
      ...fenceWithoutError,
      retryPending: purgeResult.retryRequired,
      quarantinedNamespaces: [...params.quarantinedNamespaces],
      ...(purgeResult.localError ? { localError: purgeResult.localError } : {}),
    });
    if (persistErr && params.adapter.ephemeralIsolated !== true) {
      sharedWritesBlocked = true;
      retryRequired = true;
      localCleared = false;
      combinedError = [combinedError, `persistGenerationFence failed: ${persistErr}`]
        .filter(Boolean)
        .join("; ");
    }
  }

  const isExternalIdentitySwitch =
    fence !== null && fence.reason === "identity_switch" && !params.doesFenceMatch(fence);

  return {
    generation,
    sharedWritesBlocked,
    retryRequired,
    lastError: combinedError ?? null,
    nextPhase: isExternalIdentitySwitch ? "active" : localCleared ? "revoked" : "cleanup_failed",
    outcome: {
      localCleared,
      retryRequired,
      failedNamespaces: purgeResult.failedNamespaces,
      ...(combinedError ? { localError: combinedError } : {}),
    },
  };
}
