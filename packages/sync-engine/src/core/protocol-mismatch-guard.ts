import {
  isPlainRecord,
  LOCAL_SYNC_STORAGE_VERSION,
  validateSyncMutationOpPure,
} from "@inkade/core/pure";
import type {
  LocalOutboxStore,
  LocalPendingBlobSummary,
  LocalReplicaStore,
  OutboxMutationRecord,
  ReplicaSyncMeta,
} from "../types/index.ts";

export type ProtocolMismatchBlockedReason =
  | "legacy_outbox_mutations"
  | "legacy_unresolved_conflicts"
  | "legacy_uncommitted_drafts"
  | "legacy_pending_blobs"
  | "protocol_version_mismatch"
  | "workspace_schema_regression";

export type ProtocolMismatchRecoveryAction =
  | "sync_with_legacy_client"
  | "export_escape_bundle"
  | "confirm_discard_and_reset_replica";

export interface UncommittedDraftCompatibilityInfo {
  readonly documentId: string;
  readonly baseVersion?: number | undefined;
  readonly baseContentSha256?: string | null | undefined;
  readonly protocolVersion?: number | null | undefined;
  readonly incompatibleReason?: string | undefined;
}

export interface PersistedNamespaceSnapshotSource {
  readonly namespace: string;
  readonly protocolVersion?: number | null | undefined;
  readonly outboxStore: LocalOutboxStore;
  readonly replicaStore?: LocalReplicaStore | undefined;
  readonly uncommittedDrafts?: readonly UncommittedDraftCompatibilityInfo[] | undefined;
  readonly close?: (() => Promise<void> | void) | undefined;
}

export async function closePersistedNamespaceSources(
  sources: readonly PersistedNamespaceSnapshotSource[],
): Promise<void> {
  const cleanups = sources.map((source) => Promise.resolve(source.close?.()));
  await Promise.allSettled(cleanups);
}

export interface ProtocolMismatchNamespaceReport {
  readonly namespace: string;
  readonly active: boolean;
  readonly detectedProtocolVersion: number | null;
  readonly incompatibleMutationCount: number;
  readonly incompatibleConflictCount: number;
  readonly uncommittedDraftCount: number;
  readonly pendingBlobCount: number;
  readonly blockedReasons: readonly ProtocolMismatchBlockedReason[];
}

export interface ProtocolMismatchReport {
  readonly blocked: boolean;
  readonly expectedProtocolVersion: number | null;
  readonly expectedWorkspaceSchemaVersion?: number | null | undefined;
  readonly actualWorkspaceSchemaVersion?: number | string | null | undefined;
  readonly primaryReason: ProtocolMismatchBlockedReason | null;
  readonly totalIncompatibleMutations: number;
  readonly totalIncompatibleConflicts: number;
  readonly totalUncommittedDrafts: number;
  readonly totalPendingBlobs: number;
  readonly namespaces: readonly ProtocolMismatchNamespaceReport[];
  readonly recoveryActions: readonly ProtocolMismatchRecoveryAction[];
  readonly needsDisposableReplicaReset: boolean;
}

const RECOVERY_ACTIONS: readonly ProtocolMismatchRecoveryAction[] = [
  "sync_with_legacy_client",
  "export_escape_bundle",
  "confirm_discard_and_reset_replica",
];

const DOWNGRADE_RECOVERY_ACTIONS: readonly ProtocolMismatchRecoveryAction[] = [
  "sync_with_legacy_client",
  "export_escape_bundle",
];

function hasLegacyKindProperty(op: Record<string, unknown>): boolean {
  return typeof op.kind === "string" || ("kind" in op && op.kind !== undefined);
}

/**
 * Validates that a persisted outbox operation belongs to the active Sync protocol and carries no legacy `.kind` tag.
 */
export function isCompatibleSyncOp(op: unknown): boolean {
  if (!isPlainRecord(op)) {
    return false;
  }
  if (hasLegacyKindProperty(op)) {
    return false;
  }
  return validateSyncMutationOpPure(op).ok;
}

function isUncommittedDraftIncompatible(
  draft: UncommittedDraftCompatibilityInfo,
  expectedProtocolVersion: number,
  assumeNamespaceMismatch: boolean,
): boolean {
  if (draft.incompatibleReason !== undefined && draft.incompatibleReason.length > 0) {
    return true;
  }
  if (
    draft.protocolVersion !== undefined &&
    draft.protocolVersion !== null &&
    draft.protocolVersion !== expectedProtocolVersion
  ) {
    return true;
  }
  if (assumeNamespaceMismatch) {
    return true;
  }
  return draft.baseContentSha256 !== undefined &&
    (draft.baseContentSha256 === null || draft.baseContentSha256.length === 0);
}

function resolveDetectedProtocolVersion(
  source: PersistedNamespaceSnapshotSource,
  replicaMeta: ReplicaSyncMeta | null,
): number | null {
  if (source.protocolVersion !== undefined && source.protocolVersion !== null) {
    return source.protocolVersion;
  }
  if (replicaMeta?.protocolVersion !== undefined && replicaMeta.protocolVersion !== null) {
    return replicaMeta.protocolVersion;
  }
  return null;
}

function countIncompatibleMutations(
  mutations: readonly OutboxMutationRecord[],
  forceVersionMismatch: boolean,
): { readonly incompatibleMutationCount: number; readonly incompatibleConflictCount: number } {
  let incompatibleMutationCount = 0;
  let incompatibleConflictCount = 0;
  for (const mutation of mutations) {
    const incompatible = forceVersionMismatch || !isCompatibleSyncOp(mutation.op);
    if (!incompatible) {
      continue;
    }
    incompatibleMutationCount += 1;
    if (mutation.status === "conflict") {
      incompatibleConflictCount += 1;
    }
  }
  return { incompatibleMutationCount, incompatibleConflictCount };
}

function countIncompatibleDeadLetters(
  deadLetters: readonly { readonly op: unknown }[],
  forceVersionMismatch: boolean,
): number {
  let count = 0;
  for (const deadLetter of deadLetters) {
    if (forceVersionMismatch || !isCompatibleSyncOp(deadLetter.op)) {
      count += 1;
    }
  }
  return count;
}

function countActivePendingBlobs(blobs: readonly LocalPendingBlobSummary[]): number {
  let count = 0;
  for (const blob of blobs) {
    if (blob.status === "pending_upload" || blob.status === "uploading") {
      count += 1;
    }
  }
  return count;
}

function collectBlockedReasons(counts: {
  readonly incompatibleMutationCount: number;
  readonly incompatibleConflictCount: number;
  readonly uncommittedDraftCount: number;
  readonly pendingBlobCount: number;
  readonly hasExplicitVersionMismatch: boolean;
  readonly isStorageDowngrade: boolean;
}): ProtocolMismatchBlockedReason[] {
  const reasons: ProtocolMismatchBlockedReason[] = [];
  if (counts.incompatibleMutationCount > 0) {
    reasons.push("legacy_outbox_mutations");
  }
  if (counts.incompatibleConflictCount > 0) {
    reasons.push("legacy_unresolved_conflicts");
  }
  if (counts.uncommittedDraftCount > 0) {
    reasons.push("legacy_uncommitted_drafts");
  }
  if (counts.pendingBlobCount > 0) {
    reasons.push("legacy_pending_blobs");
  }
  if ((reasons.length > 0 && counts.hasExplicitVersionMismatch) || counts.isStorageDowngrade) {
    reasons.push("protocol_version_mismatch");
  }
  return reasons;
}

function hasLegacyUnversionedReplicaMetaFlags(
  replicaMeta: ReplicaSyncMeta | null,
): boolean {
  return (
    replicaMeta !== null &&
    (replicaMeta.protocolVersion === undefined || replicaMeta.protocolVersion === null) &&
    (replicaMeta.bootstrapComplete || replicaMeta.lastSeq > 0 || replicaMeta.syncEpoch !== null)
  );
}

function resolveVersionMismatchFlags(
  source: PersistedNamespaceSnapshotSource,
  replicaMeta: ReplicaSyncMeta | null,
  active: boolean,
  expectedProtocolVersion: number,
): {
  readonly detectedProtocolVersion: number | null;
  readonly hasExplicitVersionMismatch: boolean;
  readonly isStorageDowngrade: boolean;
  readonly hasLegacyUnversionedReplicaMeta: boolean;
  readonly forceVersionMismatch: boolean;
} {
  const detectedProtocolVersion = resolveDetectedProtocolVersion(source, replicaMeta);
  const replicaProtocolVersion =
    replicaMeta?.protocolVersion !== undefined && replicaMeta?.protocolVersion !== null
      ? replicaMeta.protocolVersion
      : null;
  const isStorageDowngrade =
    (detectedProtocolVersion !== null && detectedProtocolVersion > expectedProtocolVersion) ||
    (replicaProtocolVersion !== null && replicaProtocolVersion > expectedProtocolVersion);
  const hasExplicitVersionMismatch =
    (detectedProtocolVersion !== null && detectedProtocolVersion !== expectedProtocolVersion) ||
    isStorageDowngrade;
  const hasUnstampedLegacyInactiveNamespace =
    !active && detectedProtocolVersion !== expectedProtocolVersion;
  const hasLegacyUnversionedReplicaMeta = hasLegacyUnversionedReplicaMetaFlags(replicaMeta);
  const forceVersionMismatch =
    hasExplicitVersionMismatch ||
    hasUnstampedLegacyInactiveNamespace ||
    hasLegacyUnversionedReplicaMeta;
  return {
    detectedProtocolVersion,
    hasExplicitVersionMismatch,
    isStorageDowngrade,
    hasLegacyUnversionedReplicaMeta,
    forceVersionMismatch,
  };
}

/**
 * Returns true when the source or replica metadata was written by a newer storage version
 * than the currently running client supports (downgrade must fail closed without discarding data).
 */
export async function isNamespaceStorageDowngrade(
  source: PersistedNamespaceSnapshotSource,
  expectedProtocolVersion: number = LOCAL_SYNC_STORAGE_VERSION,
): Promise<boolean> {
  const replicaMeta = source.replicaStore ? await source.replicaStore.getMeta() : null;
  return resolveVersionMismatchFlags(source, replicaMeta, true, expectedProtocolVersion)
    .isStorageDowngrade;
}

async function inspectSingleNamespace(
  source: PersistedNamespaceSnapshotSource,
  active: boolean,
  expectedProtocolVersion: number,
): Promise<{
  readonly report: ProtocolMismatchNamespaceReport;
  readonly isStorageDowngrade: boolean;
  readonly needsDisposableReplicaReset: boolean;
}> {
  const [mutations, deadLetters, blobSummaries, replicaMeta] = await Promise.all([
    source.outboxStore.listMutations(),
    source.outboxStore.listDeadLetters(),
    source.outboxStore.listPendingBlobSummaries(),
    source.replicaStore ? source.replicaStore.getMeta() : Promise.resolve(null),
  ]);

  const {
    detectedProtocolVersion,
    hasExplicitVersionMismatch,
    isStorageDowngrade,
    hasLegacyUnversionedReplicaMeta,
    forceVersionMismatch,
  } = resolveVersionMismatchFlags(source, replicaMeta, active, expectedProtocolVersion);

  const mutationCounts = countIncompatibleMutations(mutations, forceVersionMismatch);
  const incompatibleDeadLetterCount = countIncompatibleDeadLetters(
    deadLetters,
    forceVersionMismatch,
  );
  const incompatibleMutationCount =
    mutationCounts.incompatibleMutationCount + incompatibleDeadLetterCount;
  const incompatibleConflictCount = mutationCounts.incompatibleConflictCount;

  const drafts = source.uncommittedDrafts ?? [];
  let uncommittedDraftCount = 0;
  for (const draft of drafts) {
    if (isUncommittedDraftIncompatible(draft, expectedProtocolVersion, forceVersionMismatch)) {
      uncommittedDraftCount += 1;
    }
  }

  const hasAnyIncompatibleMutationOrDraft =
    incompatibleMutationCount > 0 || uncommittedDraftCount > 0 || forceVersionMismatch;
  const pendingBlobCount = hasAnyIncompatibleMutationOrDraft
    ? countActivePendingBlobs(blobSummaries)
    : 0;

  const blockedReasons = collectBlockedReasons({
    incompatibleMutationCount,
    incompatibleConflictCount,
    uncommittedDraftCount,
    pendingBlobCount,
    hasExplicitVersionMismatch,
    isStorageDowngrade,
  });

  // Never auto-wipe a replica written by a newer storage version; fail closed instead.
  const needsDisposableReplicaReset =
    active &&
    !isStorageDowngrade &&
    blockedReasons.length === 0 &&
    replicaMeta !== null &&
    (hasExplicitVersionMismatch ||
      hasLegacyUnversionedReplicaMeta ||
      (replicaMeta.protocolVersion !== undefined &&
        replicaMeta.protocolVersion !== null &&
        replicaMeta.protocolVersion < expectedProtocolVersion));

  return {
    report: {
      namespace: source.namespace,
      active,
      detectedProtocolVersion,
      incompatibleMutationCount,
      incompatibleConflictCount,
      uncommittedDraftCount,
      pendingBlobCount,
      blockedReasons,
    },
    isStorageDowngrade,
    needsDisposableReplicaReset,
  };
}

/**
 * Scans both active and inactive persisted namespaces for protocol-incompatible mutations,
 * unresolved conflicts, uncommitted drafts, and unuploaded pending blobs without modifying storage.
 */
export async function scanPersistedNamespacesForProtocolMismatch(input: {
  readonly activeNamespace: PersistedNamespaceSnapshotSource;
  readonly inactiveNamespaces?: readonly PersistedNamespaceSnapshotSource[] | undefined;
  readonly expectedProtocolVersion?: number | undefined;
}): Promise<ProtocolMismatchReport> {
  const expectedProtocolVersion = input.expectedProtocolVersion ?? LOCAL_SYNC_STORAGE_VERSION;
  const dedupedInactive: PersistedNamespaceSnapshotSource[] = [];
  const seenNamespaces = new Set<string>([input.activeNamespace.namespace]);

  for (const candidate of input.inactiveNamespaces ?? []) {
    if (!seenNamespaces.has(candidate.namespace)) {
      seenNamespaces.add(candidate.namespace);
      dedupedInactive.push(candidate);
    }
  }

  let activeResult: Awaited<ReturnType<typeof inspectSingleNamespace>>;
  let inactiveResults: Awaited<ReturnType<typeof inspectSingleNamespace>>[];
  try {
    const inspected = await Promise.all([
      inspectSingleNamespace(input.activeNamespace, true, expectedProtocolVersion),
      ...dedupedInactive.map((ns) =>
        inspectSingleNamespace(ns, false, expectedProtocolVersion),
      ),
    ]);
    const [first, ...rest] = inspected;
    if (!first) {
      throw new Error("Expected active namespace inspection result");
    }
    activeResult = first;
    inactiveResults = rest;
  } finally {
    await closePersistedNamespaceSources(dedupedInactive);
  }

  const allResults = [activeResult, ...inactiveResults];
  const namespaces = allResults.map((entry) => entry.report);
  const activeReport = activeResult.report;
  const primaryReason = activeReport.blockedReasons[0] ?? null;
  const blocked = primaryReason !== null;

  let recoveryActions: readonly ProtocolMismatchRecoveryAction[] = [];
  if (blocked) {
    recoveryActions = activeResult.isStorageDowngrade
      ? DOWNGRADE_RECOVERY_ACTIONS
      : RECOVERY_ACTIONS;
  }

  return {
    blocked,
    expectedProtocolVersion,
    primaryReason,
    totalIncompatibleMutations: activeReport.incompatibleMutationCount,
    totalIncompatibleConflicts: activeReport.incompatibleConflictCount,
    totalUncommittedDrafts: activeReport.uncommittedDraftCount,
    totalPendingBlobs: activeReport.pendingBlobCount,
    namespaces,
    recoveryActions,
    needsDisposableReplicaReset: !blocked && activeResult.needsDisposableReplicaReset,
  };
}

/**
 * Discards protocol-incompatible records in a single namespace ONLY after explicit user confirmation.
 * Compatible Sync V4 pending work in the outbox is left intact.
 * Refuses to discard data stamped by a newer storage version (downgrade protection).
 */
export async function discardIncompatibleWorkInNamespaceAfterConfirmation(input: {
  readonly source: PersistedNamespaceSnapshotSource;
  readonly active: boolean;
  readonly expectedProtocolVersion?: number | undefined;
}): Promise<{
  readonly droppedMutationCount: number;
  readonly droppedBlobCount: number;
}> {
  const expectedProtocolVersion = input.expectedProtocolVersion ?? LOCAL_SYNC_STORAGE_VERSION;
  const replicaMeta = input.source.replicaStore
    ? await input.source.replicaStore.getMeta()
    : null;
  const { detectedProtocolVersion, isStorageDowngrade, forceVersionMismatch } =
    resolveVersionMismatchFlags(
      input.source,
      replicaMeta,
      input.active,
      expectedProtocolVersion,
    );
  if (isStorageDowngrade) {
    throw new Error(
      `Refusing to discard pending work from a newer storage version (detected=${String(detectedProtocolVersion)}, expected=${expectedProtocolVersion})`,
    );
  }

  const deadLetters = await input.source.outboxStore.listDeadLetters();
  const droppedMutationCount = await input.source.outboxStore.runAtomicOutboxTx(async (tx) => {
    const all = await tx.getAllMutations();
    let dropped = 0;
    for (const mutation of all) {
      if (forceVersionMismatch || !isCompatibleSyncOp(mutation.op)) {
        await tx.deleteMutation(mutation.mutationId);
        dropped += 1;
      }
    }
    for (const deadLetter of deadLetters) {
      if (forceVersionMismatch || !isCompatibleSyncOp(deadLetter.op)) {
        await tx.deleteDeadLetter(deadLetter.mutationId);
        dropped += 1;
      }
    }
    return dropped;
  });

  let droppedBlobCount = 0;
  if (forceVersionMismatch || droppedMutationCount > 0) {
    const blobs = await input.source.outboxStore.listPendingBlobSummaries();
    for (const blob of blobs) {
      if (blob.status === "pending_upload" || blob.status === "uploading") {
        await input.source.outboxStore.deletePendingBlob(blob.attachmentId);
        droppedBlobCount += 1;
      }
    }
  }

  return { droppedMutationCount, droppedBlobCount };
}
