import {
  CORE_ENTITY_TYPES,
  isPlainRecord,
  resolveSyncOpMetadata,
  sha256Hex,
  SYNC_OP_NAMES,
  SYNC_PUSH_ERROR_CODES,
  type OpenEntityType,
  type SyncMutationOp,
} from "@inkade/core";
import type { DeadLetterRecord, OutboxMutationRecord } from "../types/index.ts";
import { extractReferencedAttachmentIds } from "./attachment-refs.ts";
import { projectDocumentMarkdownToReplicaAndSearch } from "./conflict-resolution-helpers.ts";
import {
  getSyncOpContainerEntityId,
  SyncEngineOperationError,
} from "./engine-helpers.ts";
import {
  collectAffectedEntityRefsForOp,
  reconcileEntityProjectionsFromBaselines,
  type EntityTargetRef,
} from "./engine-baselines.ts";
import type {
  BlockedMutationDetail,
  DeadLetterExportPayload,
  DiscardAffectedEntitySummary,
  DiscardBlockedMutationOptions,
  DiscardDeadLetterOptions,
  DiscardDependentAction,
  DiscardMutationOptions,
  DiscardMutationPreview,
  DiscardPreviewDiff,
  EngineRuntimeContext,
} from "./engine-types.ts";
import {
  pruneDiscardedDailyAppendOptimistic,
  pruneDiscardedNonDailyOptimistic,
} from "./rebase-replica.ts";

export interface DiscardedMutationIdentity {
  readonly entityType: OpenEntityType;
  readonly entityId: string;
  readonly mutationId: string;
}

function toDiscardedIdentity(mutationId: string, op: SyncMutationOp): DiscardedMutationIdentity {
  return {
    entityType: resolveSyncOpMetadata(op).entityType,
    entityId: getSyncOpContainerEntityId(op),
    mutationId,
  };
}

async function pruneDiscardedOptimisticEntity(
  ctx: EngineRuntimeContext,
  op: SyncMutationOp,
): Promise<boolean> {
  if (op.op === SYNC_OP_NAMES.byKey.ObjectUpsert && op.entityType === CORE_ENTITY_TYPES.byKey.Document) {
    const existing = await ctx.replicaStore.getEntity("document", op.entityId);
    if (existing && existing.syncSeq === 0) {
      await ctx.replicaStore.deleteByRoot("document", op.entityId);
      if (ctx.searchIndex) {
        await ctx.searchIndex.removeDocuments([op.entityId]);
      }
      return true;
    }
    return false;
  }
  if (op.op === SYNC_OP_NAMES.byKey.ObjectUpsert && op.entityType === CORE_ENTITY_TYPES.byKey.Space) {
    const existing = await ctx.replicaStore.getEntity("space", op.entityId);
    if (existing && existing.syncSeq === 0) {
      await ctx.replicaStore.deleteByRoot("space", op.entityId);
      return true;
    }
    return false;
  }
  if (op.op === SYNC_OP_NAMES.byKey.DailyAppend) {
    const dailyPrune = await pruneDiscardedDailyAppendOptimistic(ctx.replicaStore, op);
    if (ctx.searchIndex && dailyPrune.deletedDocIds.length > 0) {
      await ctx.searchIndex.removeDocuments(dailyPrune.deletedDocIds);
    }
    return dailyPrune.pruned;
  }
  const nonDailyPrune = await pruneDiscardedNonDailyOptimistic(ctx.replicaStore, op);
  return nonDailyPrune.pruned;
}

async function scheduleChecksumRepairForDiscardedMutationsInLane(
  ctx: EngineRuntimeContext,
  ops: readonly SyncMutationOp[],
): Promise<boolean> {
  const targetRefs: EntityTargetRef[] = [];
  for (const op of ops) {
    targetRefs.push(...collectAffectedEntityRefsForOp(op));
  }
  const recon = await reconcileEntityProjectionsFromBaselines(ctx, targetRefs, {
    nowIso: ctx.nowIso(),
  });
  if (ctx.searchIndex) {
    if (recon.searchDeleteDocIds.length > 0) {
      await ctx.searchIndex.removeDocuments([...new Set(recon.searchDeleteDocIds)]);
    }
    if (recon.searchUpsertDocs.length > 0) {
      await ctx.searchIndex.upsertDocuments([...recon.searchUpsertDocs]);
    }
  }
  let needsChecksumRepair = false;
  for (const op of ops) {
    const refs = collectAffectedEntityRefsForOp(op);
    if (!refs.some((r) => recon.unbaselinedKeys.has(`${r.entityType}:${r.entityId}`))) {
      continue;
    }
    const pruned = await pruneDiscardedOptimisticEntity(ctx, op);
    if (!pruned) {
      needsChecksumRepair = true;
    }
  }
  if (!needsChecksumRepair) return false;
  const meta = await ctx.replicaStore.getMeta();
  if (meta && meta.lastChecksumAt !== null) {
    await ctx.replicaStore.putMeta({ ...meta, lastChecksumAt: null });
  }
  return true;
}

async function stripDeletedMutationRefsInTx(
  tx: { putMutation(record: OutboxMutationRecord): Promise<void> },
  survivors: readonly OutboxMutationRecord[],
  deletedIds: ReadonlySet<string>,
  nowIso: string,
): Promise<void> {
  for (const m of survivors) {
    if (deletedIds.has(m.mutationId)) continue;
    const nextDependsOn = m.dependsOn.filter((dep) => !deletedIds.has(dep));
    const derivedDeleted = Boolean(
      m.derivedFromMutationId && deletedIds.has(m.derivedFromMutationId),
    );
    if (nextDependsOn.length === m.dependsOn.length && !derivedDeleted) continue;
    await tx.putMutation({
      ...m,
      dependsOn: nextDependsOn,
      ...(derivedDeleted ? { derivedFromMutationId: null } : {}),
      updatedAt: nowIso,
    });
  }
}

function collectTransitiveMutationClosure(
  all: readonly OutboxMutationRecord[],
  seedIds: ReadonlySet<string>,
  seedGroupIds: ReadonlySet<string>,
): Set<string> {
  const affectedIds = new Set<string>(seedIds);
  const affectedGroups = new Set<string>(seedGroupIds);
  let expanded = true;
  while (expanded) {
    expanded = false;
    for (const m of all) {
      if (affectedIds.has(m.mutationId)) continue;
      const inGroup = Boolean(m.groupId && affectedGroups.has(m.groupId));
      const linked =
        inGroup ||
        m.dependsOn.some((depId) => affectedIds.has(depId)) ||
        (m.derivedFromMutationId != null && affectedIds.has(m.derivedFromMutationId));
      if (linked) {
        affectedIds.add(m.mutationId);
        if (m.groupId) affectedGroups.add(m.groupId);
        expanded = true;
      }
    }
  }
  return affectedIds;
}

function computeStillBlockedIds(
  all: readonly OutboxMutationRecord[],
  remainingDeadLetters: readonly DeadLetterRecord[],
  candidateIds: ReadonlySet<string>,
  options?: { readonly ignoreDiscardedConflictForCandidates?: boolean },
): Set<string> {
  const ignoreDiscardedConflict = options?.ignoreDiscardedConflictForCandidates ?? false;
  const blockerIds = new Set<string>();
  const blockerGroups = new Set<string>();
  for (const dl of remainingDeadLetters) {
    blockerIds.add(dl.mutationId);
    if (dl.groupId) blockerGroups.add(dl.groupId);
  }
  for (const m of all) {
    const isExternalBlocker =
      m.status === "conflict" ||
      (m.status === "blocked_by_dependency" &&
        (!candidateIds.has(m.mutationId) ||
          (!ignoreDiscardedConflict && m.lastErrorCode === "CONFLICT_DISCARDED_DEPENDENCY")));
    if (isExternalBlocker) {
      blockerIds.add(m.mutationId);
      if (m.groupId) blockerGroups.add(m.groupId);
    }
  }
  let expanded = true;
  while (expanded) {
    expanded = false;
    for (const m of all) {
      if (blockerIds.has(m.mutationId)) continue;
      const inBlockedGroup = Boolean(m.groupId && blockerGroups.has(m.groupId));
      const blockedByEdge =
        inBlockedGroup ||
        m.dependsOn.some((depId) => blockerIds.has(depId)) ||
        (m.derivedFromMutationId != null && blockerIds.has(m.derivedFromMutationId));
      if (blockedByEdge) {
        blockerIds.add(m.mutationId);
        if (m.groupId) blockerGroups.add(m.groupId);
        expanded = true;
      }
    }
  }
  return blockerIds;
}

export async function retryDeadLetter(
  ctx: EngineRuntimeContext,
  mutationId: string,
): Promise<void> {
  await ctx.serializeOutboxOp(async () => {
    const deadLetters = await ctx.outboxStore.listDeadLetters();
    const target = deadLetters.find((d) => d.mutationId === mutationId);
    if (!target) {
      throw new Error(`Dead letter ${mutationId} not found`);
    }
    if (target.errorCode === SYNC_PUSH_ERROR_CODES.byKey.PayloadTooLarge) {
      throw new SyncEngineOperationError(
        "PAYLOAD_TOO_LARGE",
        `Dead letter ${mutationId} exceeds sync protocol payload limits and cannot be retried verbatim`,
      );
    }
    const remainingDeadList = deadLetters.filter((d) => d.mutationId !== mutationId);
    const nowIso = ctx.nowIso();

    await ctx.outboxStore.runAtomicOutboxTx(async (tx) => {
      await tx.deleteDeadLetter(mutationId);
      const retriedRecord: OutboxMutationRecord = {
        mutationId: target.mutationId,
        clientId: target.clientId,
        clientSeq: target.clientSeq,
        partitionKey: target.partitionKey,
        ...(target.groupId !== undefined ? { groupId: target.groupId } : {}),
        dependsOn: [...target.dependsOn],
        ...(target.derivedFromMutationId !== undefined
          ? { derivedFromMutationId: target.derivedFromMutationId }
          : {}),
        op: target.op,
        status: "blocked_by_dependency",
        retryCount: 0,
        nextRetryAt: 0,
        createdAt: target.failedAt,
        updatedAt: nowIso,
        lastErrorCode: "DEPENDENCY_DEAD_LETTERED",
        lastErrorMessage: "Waiting for remaining dead-lettered group/upstream dependency",
      };
      await tx.putMutation(retriedRecord);

      const all = await tx.getAllMutations();
      const seedGroups = new Set<string>(target.groupId ? [target.groupId] : []);
      const affectedIds = collectTransitiveMutationClosure(all, new Set([mutationId]), seedGroups);
      const stillBlocked = computeStillBlockedIds(all, remainingDeadList, affectedIds);

      for (const m of all) {
        if (!affectedIds.has(m.mutationId) || m.status !== "blocked_by_dependency") continue;
        if (!stillBlocked.has(m.mutationId)) {
          await tx.putMutation({
            ...m,
            status: "pending",
            lastErrorCode: null,
            lastErrorMessage: null,
            updatedAt: nowIso,
          });
        }
      }
    });
  });
  await ctx.refreshState();
  ctx.schedulePushOrPoke();
}

const MAX_EXPORT_SANITIZE_DEPTH = 64;

const SENSITIVE_EXPORT_KEY_NORMALIZED = new Set<string>([
  "authorization",
  "cookie",
  "setcookie",
  "accesstoken",
  "refreshtoken",
  "apikey",
  "rawtoken",
  "authtoken",
  "clientsecret",
  "secret",
  "password",
  "passwd",
  "token",
  "bearer",
  "basic",
  "xapikey",
  "xauthtoken",
  "sessionid",
  "credential",
  "credentials",
  "privatekey",
]);

function redactCredentialText(value: string): string {
  return value
    .replace(/\b(Bearer)\s+[A-Za-z0-9._~+/=-]+/gi, "$1 [REDACTED]")
    .replace(/(Authorization\s*[:=]\s*Basic\s+)[^\s"',;}]+/gi, "$1[REDACTED]")
    .replace(
      /\b(Basic)\s+(?=[A-Za-z0-9+/=]{8,}(?:$|[\s"',;}]))(?:[A-Za-z0-9+/=]*[0-9+/=][A-Za-z0-9+/=]*|[A-Za-z0-9+/=]*[a-z][A-Z][A-Za-z0-9+/=]*)/g,
      "$1 [REDACTED]",
    )
    .replace(/([a-z][a-z0-9+.-]*:\/\/)([^/\s?#"'<>]+)@/gi, "$1[REDACTED]@")
    .replace(/(\b(?:set[-_]?cookie|cookie)\s*:\s*)[^\r\n"',}]+/gi, "$1[REDACTED]")
    .replace(/(\bcookie\s*=\s*["']?)[^\s"',;}]+/gi, "$1[REDACTED]")
    .replace(
      /(\b(?:access_?token|refresh_?token|api_?key|raw_?token|auth_?token|client_?secret|password|passwd|secret|token)\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s"',;}]+)/gi,
      (match, prefix: string) => {
        const rest = match.slice(prefix.length);
        const quote = rest[0] === '"' || rest[0] === "'" ? rest[0] : "";
        return `${prefix}${quote}[REDACTED]${quote}`;
      },
    );
}

function sanitizeExportValue(value: unknown, seen: WeakSet<object>, depth: number): unknown {
  if (typeof value === "string") return redactCredentialText(value);
  if (value === null || typeof value !== "object") return value;
  if (seen.has(value)) return "[CIRCULAR]";
  if (depth >= MAX_EXPORT_SANITIZE_DEPTH) return "[REDACTED_MAX_DEPTH]";
  seen.add(value);
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeExportValue(item, seen, depth + 1));
  }
  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    const normalized = key.toLowerCase().replace(/[^a-z0-9]/g, "");
    out[key] = SENSITIVE_EXPORT_KEY_NORMALIZED.has(normalized)
      ? "[REDACTED]"
      : sanitizeExportValue(entry, seen, depth + 1);
  }
  return out;
}

function sortRecordsDeterministic(records: readonly OutboxMutationRecord[]): OutboxMutationRecord[] {
  return [...records].sort((a, b) => {
    if (a.clientSeq !== b.clientSeq) return a.clientSeq - b.clientSeq;
    return a.mutationId.localeCompare(b.mutationId);
  });
}

function toEntitySummary(
  mutationId: string,
  op: SyncMutationOp,
  relation: DiscardAffectedEntitySummary["relation"],
  status: DiscardAffectedEntitySummary["status"],
  groupId: string | null,
): DiscardAffectedEntitySummary {
  return {
    mutationId,
    entityType: resolveSyncOpMetadata(op).entityType,
    entityId: getSyncOpContainerEntityId(op),
    op: op.op,
    relation,
    status,
    groupId,
  };
}

function buildDiscardPreview(
  kind: DiscardMutationPreview["kind"],
  target: Pick<OutboxMutationRecord | DeadLetterRecord, "mutationId" | "groupId" | "op"> & {
    readonly status: DiscardAffectedEntitySummary["status"];
  },
  all: readonly OutboxMutationRecord[],
): DiscardMutationPreview {
  const targetGroupId = target.groupId ?? null;
  const seedGroups = new Set<string>(targetGroupId ? [targetGroupId] : []);
  const affectedIds = collectTransitiveMutationClosure(all, new Set([target.mutationId]), seedGroups);
  affectedIds.delete(target.mutationId);

  const orderedDependents = sortRecordsDeterministic(
    all.filter((m) => affectedIds.has(m.mutationId)),
  );
  const summaries: DiscardAffectedEntitySummary[] = [
    toEntitySummary(target.mutationId, target.op, "target", target.status, targetGroupId),
  ];
  let sameGroupCount = 0;
  let transitiveDependentCount = 0;
  for (const m of orderedDependents) {
    const isGroupSibling = Boolean(targetGroupId && m.groupId === targetGroupId);
    if (isGroupSibling) sameGroupCount += 1;
    else transitiveDependentCount += 1;
    summaries.push(
      toEntitySummary(
        m.mutationId,
        m.op,
        isGroupSibling ? "same_group" : "transitive_dependent",
        m.status,
        m.groupId ?? null,
      ),
    );
  }
  const isAtomicGroup = sameGroupCount > 0;
  const hasDependents = orderedDependents.length > 0;
  const allowedDependentActions: readonly DiscardDependentAction[] = isAtomicGroup
    ? ["drop"]
    : hasDependents
      ? ["drop", "keep_detached"]
      : ["drop"];

  return {
    kind,
    targetMutationId: target.mutationId,
    groupId: targetGroupId,
    isAtomicGroup,
    hasDependents,
    affectedMutationIds: summaries.map((s) => s.mutationId),
    totalCount: summaries.length,
    sameGroupCount,
    transitiveDependentCount,
    entitySummaries: summaries,
    allowedDependentActions,
  };
}

function diffAffectedIds(
  expected: readonly string[],
  actual: readonly string[],
): DiscardPreviewDiff | null {
  const expectedSet = new Set(expected);
  const actualSet = new Set(actual);
  const addedMutationIds = actual.filter((id) => !expectedSet.has(id));
  const removedMutationIds = expected.filter((id) => !actualSet.has(id));
  const hasDuplicates = expectedSet.size !== expected.length;
  if (addedMutationIds.length === 0 && removedMutationIds.length === 0 && !hasDuplicates) {
    return null;
  }
  return {
    expectedMutationIds: [...expected],
    actualMutationIds: [...actual],
    addedMutationIds,
    removedMutationIds: [...new Set(removedMutationIds)],
  };
}

function validateAndResolveDiscardAction(
  preview: DiscardMutationPreview,
  options: DiscardMutationOptions | undefined,
): DiscardDependentAction {
  if (options?.expectedAffectedIds !== undefined) {
    const diff = diffAffectedIds(options.expectedAffectedIds, preview.affectedMutationIds);
    if (diff !== null) {
      throw new SyncEngineOperationError(
        "DISCARD_PREVIEW_STALE",
        `Discard preview for ${preview.targetMutationId} is stale (+${diff.addedMutationIds.length}/-${diff.removedMutationIds.length})`,
        { latestPreview: preview, diff },
      );
    }
  }
  if (preview.hasDependents) {
    if (!options?.dependentAction || options.expectedAffectedIds === undefined) {
      throw new SyncEngineOperationError(
        "DISCARD_CONFIRMATION_REQUIRED",
        `Discarding ${preview.targetMutationId} affects ${preview.totalCount} mutation(s); explicit dependentAction and expectedAffectedIds are required`,
        { latestPreview: preview },
      );
    }
    if (preview.isAtomicGroup && options.dependentAction === "keep_detached") {
      throw new SyncEngineOperationError(
        "ATOMIC_GROUP_CANNOT_DETACH",
        `Cannot detach atomic group ${preview.groupId ?? preview.targetMutationId}; only dependentAction="drop" is permitted`,
        { latestPreview: preview },
      );
    }
    return options.dependentAction;
  }
  return options?.dependentAction ?? "drop";
}

export async function previewDiscardDeadLetter(
  ctx: EngineRuntimeContext,
  mutationId: string,
): Promise<DiscardMutationPreview> {
  const [deadLetters, all] = await Promise.all([
    ctx.outboxStore.listDeadLetters(),
    ctx.outboxStore.listMutations(),
  ]);
  const target = deadLetters.find((d) => d.mutationId === mutationId);
  if (!target) {
    throw new Error(`Dead letter ${mutationId} not found`);
  }
  return buildDiscardPreview("dead_letter", { ...target, status: "dead_letter" }, all);
}

export async function previewDiscardBlockedMutation(
  ctx: EngineRuntimeContext,
  mutationId: string,
): Promise<DiscardMutationPreview> {
  const all = await ctx.outboxStore.listMutations();
  const target = all.find((m) => m.mutationId === mutationId && m.status === "blocked_by_dependency");
  if (!target) {
    throw new Error(`Blocked mutation ${mutationId} not found`);
  }
  return buildDiscardPreview("blocked_mutation", target, all);
}

export async function exportDeadLetterPayload(
  ctx: EngineRuntimeContext,
  mutationId: string,
): Promise<DeadLetterExportPayload> {
  const deadLetters = await ctx.outboxStore.listDeadLetters();
  const target = deadLetters.find((d) => d.mutationId === mutationId);
  if (!target) {
    throw new Error(`Dead letter ${mutationId} not found`);
  }
  const seen = new WeakSet<object>();
  return {
    schemaVersion: 1,
    exportedAt: ctx.nowIso(),
    mutationId: target.mutationId,
    groupId: target.groupId ?? null,
    partitionKey: target.partitionKey,
    errorCode: target.errorCode,
    errorMessage: redactCredentialText(target.errorMessage),
    failedAt: target.failedAt,
    retryable: target.retryable,
    dependsOn: [...target.dependsOn],
    derivedFromMutationId: target.derivedFromMutationId ?? null,
    op: sanitizeExportValue(target.op, seen, 0) as SyncMutationOp,
  };
}

async function dropAffectedMutationsInTx(
  tx: {
    deleteMutation(mutationId: string): Promise<void>;
    putMutation(record: OutboxMutationRecord): Promise<void>;
  },
  targetMutationId: string,
  candidates: readonly OutboxMutationRecord[],
  affectedIds: ReadonlySet<string>,
  nowIso: string,
  discardedOps: SyncMutationOp[],
  discardedIdentities: DiscardedMutationIdentity[],
): Promise<void> {
  const inFlight = candidates.find(
    (m) => affectedIds.has(m.mutationId) && m.status === "in_flight",
  );
  if (inFlight) {
    throw new SyncEngineOperationError(
      "DEPENDENT_MUTATION_IN_FLIGHT",
      `Cannot drop ${targetMutationId} while dependent mutation ${inFlight.mutationId} is in flight`,
    );
  }
  const deletedIds = new Set<string>([targetMutationId]);
  for (const m of candidates) {
    if (!affectedIds.has(m.mutationId)) continue;
    await tx.deleteMutation(m.mutationId);
    deletedIds.add(m.mutationId);
    discardedOps.push(m.op);
    discardedIdentities.push(toDiscardedIdentity(m.mutationId, m.op));
  }
  await stripDeletedMutationRefsInTx(tx, candidates, deletedIds, nowIso);
}

export async function discardDeadLetter(
  ctx: EngineRuntimeContext,
  mutationId: string,
  options?: DiscardDeadLetterOptions,
): Promise<readonly DiscardedMutationIdentity[]> {
  const discardedOutcome = await ctx.serializeOutboxOp(async () => {
    const deadLetters = await ctx.outboxStore.listDeadLetters();
    const target = deadLetters.find((d) => d.mutationId === mutationId);
    if (!target) {
      return null;
    }
    const remainingDeadList = deadLetters.filter((d) => d.mutationId !== mutationId);
    const nowIso = ctx.nowIso();
    const discardedOps: SyncMutationOp[] = [target.op];
    const discardedIdentities: DiscardedMutationIdentity[] = [
      toDiscardedIdentity(target.mutationId, target.op),
    ];

    await ctx.outboxStore.runAtomicOutboxTx(async (tx) => {
      const all = await tx.getAllMutations();
      const latestPreview = buildDiscardPreview(
        "dead_letter",
        { ...target, status: "dead_letter" },
        all,
      );
      const dependentAction = validateAndResolveDiscardAction(latestPreview, options);
      const affectedIds = new Set(latestPreview.affectedMutationIds);
      affectedIds.delete(mutationId);

      if (dependentAction === "drop") {
        await dropAffectedMutationsInTx(
          tx,
          mutationId,
          all,
          affectedIds,
          nowIso,
          discardedOps,
          discardedIdentities,
        );
        await tx.deleteDeadLetter(mutationId);
        return;
      }

      await tx.deleteDeadLetter(mutationId);

      const sanitizedAll = all.map((m) => {
        if (!affectedIds.has(m.mutationId)) return m;
        return {
          ...m,
          dependsOn: m.dependsOn.filter((dep) => dep !== mutationId),
          ...(m.derivedFromMutationId === mutationId ? { derivedFromMutationId: null } : {}),
        };
      });
      const stillBlocked = computeStillBlockedIds(sanitizedAll, remainingDeadList, affectedIds);
      for (const m of sanitizedAll) {
        if (!affectedIds.has(m.mutationId) || m.status !== "blocked_by_dependency") continue;
        if (stillBlocked.has(m.mutationId)) {
          await tx.putMutation({ ...m, updatedAt: nowIso });
        } else {
          await tx.putMutation({
            ...m,
            status: "pending",
            lastErrorCode: null,
            lastErrorMessage: null,
            updatedAt: nowIso,
          });
        }
      }
    });
    const needsChecksumRepair = await scheduleChecksumRepairForDiscardedMutationsInLane(
      ctx,
      discardedOps,
    );
    return { target, discardedOps, discardedIdentities, needsChecksumRepair };
  });

  let discardedIdentities: readonly DiscardedMutationIdentity[] = [];
  if (discardedOutcome) {
    if (
      discardedOutcome.needsChecksumRepair &&
      ctx.state.started &&
      ctx.state.online &&
      ctx.state.isLeader &&
      ctx.canHitNetwork()
    ) {
      ctx.schedulePushOrPoke();
    }
    discardedIdentities = discardedOutcome.discardedIdentities;
  }
  await ctx.refreshState();
  return discardedIdentities;
}

export async function listBlockedMutations(
  ctx: EngineRuntimeContext,
): Promise<OutboxMutationRecord[]> {
  const all = await ctx.outboxStore.listMutations();
  return all.filter((m) => m.status === "blocked_by_dependency");
}

function collectUpstreamBlockers(
  all: readonly OutboxMutationRecord[],
  deadLetters: readonly DeadLetterRecord[],
  start: OutboxMutationRecord,
): { readonly deadLetterBlockerIds: string[]; readonly conflictBlockerIds: string[] } {
  const byId = new Map(all.map((m) => [m.mutationId, m]));
  const deadIds = new Set(deadLetters.map((d) => d.mutationId));
  const deadBlockerIds = new Set<string>();
  const conflictBlockerIds = new Set<string>();
  if (start.groupId) {
    for (const dl of deadLetters) {
      if (dl.groupId === start.groupId) deadBlockerIds.add(dl.mutationId);
    }
    for (const m of all) {
      if (m.status === "conflict" && m.groupId === start.groupId) {
        conflictBlockerIds.add(m.mutationId);
      }
    }
  }

  const visited = new Set<string>([start.mutationId]);
  const queue: string[] = [...start.dependsOn];
  if (start.derivedFromMutationId) queue.push(start.derivedFromMutationId);
  while (queue.length > 0) {
    const depId = queue.pop();
    if (!depId || visited.has(depId)) continue;
    visited.add(depId);
    if (deadIds.has(depId)) deadBlockerIds.add(depId);
    const dep = byId.get(depId);
    if (!dep) continue;
    if (dep.status === "conflict") conflictBlockerIds.add(dep.mutationId);
    for (const parentId of dep.dependsOn) queue.push(parentId);
    if (dep.derivedFromMutationId) queue.push(dep.derivedFromMutationId);
  }
  return {
    deadLetterBlockerIds: [...deadBlockerIds].sort(),
    conflictBlockerIds: [...conflictBlockerIds].sort(),
  };
}

export async function listBlockedMutationDetails(
  ctx: EngineRuntimeContext,
): Promise<BlockedMutationDetail[]> {
  const [all, deadLetters] = await Promise.all([
    ctx.outboxStore.listMutations(),
    ctx.outboxStore.listDeadLetters(),
  ]);
  const blocked = sortRecordsDeterministic(
    all.filter((m) => m.status === "blocked_by_dependency"),
  );
  return blocked.map((mutation) => {
    const { deadLetterBlockerIds, conflictBlockerIds } = collectUpstreamBlockers(
      all,
      deadLetters,
      mutation,
    );
    const canRetryDirectly =
      deadLetterBlockerIds.length === 0 && conflictBlockerIds.length === 0;
    return {
      mutation,
      deadLetterBlockerIds,
      conflictBlockerIds,
      canRetryDirectly,
      allowedActions: canRetryDirectly ? ["retry", "discard"] : ["discard"],
    };
  });
}

export async function retryBlockedMutation(
  ctx: EngineRuntimeContext,
  mutationId: string,
): Promise<void> {
  await ctx.serializeOutboxOp(async () => {
    const deadLetters = await ctx.outboxStore.listDeadLetters();
    const nowIso = ctx.nowIso();
    await ctx.outboxStore.runAtomicOutboxTx(async (tx) => {
      const all = await tx.getAllMutations();
      const target = all.find((m) => m.mutationId === mutationId);
      if (!target || target.status !== "blocked_by_dependency") {
        throw new Error(`Blocked mutation ${mutationId} not found`);
      }
      const upstream = collectUpstreamBlockers(all, deadLetters, target);
      if (upstream.deadLetterBlockerIds.length > 0 || upstream.conflictBlockerIds.length > 0) {
        throw new Error(
          `Blocked mutation ${mutationId} still depends on an unresolved upstream conflict or dead letter`,
        );
      }
      const deadIds = new Set(deadLetters.map((d) => d.mutationId));
      const sanitizedTarget: OutboxMutationRecord = {
        ...target,
        dependsOn: target.dependsOn.filter((dep) => {
          const depRec = all.find((m) => m.mutationId === dep);
          return depRec !== undefined && !deadIds.has(dep);
        }),
        derivedFromMutationId: null,
        status: "pending",
        retryCount: 0,
        nextRetryAt: 0,
        lastErrorCode: null,
        lastErrorMessage: null,
        updatedAt: nowIso,
      };
      await tx.putMutation(sanitizedTarget);

      const nextAll = all.map((m) => (m.mutationId === mutationId ? sanitizedTarget : m));
      const affectedIds = collectTransitiveMutationClosure(nextAll, new Set([mutationId]), new Set());
      affectedIds.delete(mutationId);
      const stillBlocked = computeStillBlockedIds(nextAll, deadLetters, affectedIds);
      for (const m of nextAll) {
        if (!affectedIds.has(m.mutationId) || m.status !== "blocked_by_dependency") continue;
        if (!stillBlocked.has(m.mutationId)) {
          await tx.putMutation({
            ...m,
            status: "pending",
            lastErrorCode: null,
            lastErrorMessage: null,
            updatedAt: nowIso,
          });
        }
      }
    });
  });
  await ctx.refreshState();
  ctx.schedulePushOrPoke();
}

export async function discardBlockedMutation(
  ctx: EngineRuntimeContext,
  mutationId: string,
  options?: DiscardBlockedMutationOptions,
): Promise<readonly DiscardedMutationIdentity[]> {
  const discarded = await ctx.serializeOutboxOp(async () => {
    const deadLetters = await ctx.outboxStore.listDeadLetters();
    const nowIso = ctx.nowIso();
    const txRes = await ctx.outboxStore.runAtomicOutboxTx(async (tx) => {
      const all = await tx.getAllMutations();
      const target = all.find((m) => m.mutationId === mutationId);
      if (!target || target.status !== "blocked_by_dependency") {
        return null;
      }
      const latestPreview = buildDiscardPreview("blocked_mutation", target, all);
      const dependentAction = validateAndResolveDiscardAction(latestPreview, options);
      const affectedIds = new Set(latestPreview.affectedMutationIds);
      affectedIds.delete(mutationId);

      const survivors = all.filter((entry) => entry.mutationId !== mutationId);
      const discardedOps: SyncMutationOp[] = [target.op];
      const discardedIdentities: DiscardedMutationIdentity[] = [
        toDiscardedIdentity(target.mutationId, target.op),
      ];
      if (dependentAction === "drop") {
        await dropAffectedMutationsInTx(
          tx,
          mutationId,
          survivors,
          affectedIds,
          nowIso,
          discardedOps,
          discardedIdentities,
        );
        await tx.deleteMutation(mutationId);
      } else {
        await tx.deleteMutation(mutationId);
        const sanitizedSurvivors = survivors.map((m) => {
          if (!affectedIds.has(m.mutationId)) return m;
          return {
            ...m,
            dependsOn: m.dependsOn.filter((dep) => dep !== mutationId),
            ...(m.derivedFromMutationId === mutationId ? { derivedFromMutationId: null } : {}),
          };
        });
        const stillBlocked = computeStillBlockedIds(sanitizedSurvivors, deadLetters, affectedIds, {
          ignoreDiscardedConflictForCandidates: true,
        });
        for (const m of sanitizedSurvivors) {
          if (!affectedIds.has(m.mutationId) || m.status !== "blocked_by_dependency") continue;
          if (stillBlocked.has(m.mutationId)) {
            await tx.putMutation({ ...m, updatedAt: nowIso });
          } else {
            await tx.putMutation({
              ...m,
              status: "pending",
              lastErrorCode: null,
              lastErrorMessage: null,
              updatedAt: nowIso,
            });
          }
        }
      }
      return { target, discardedOps, discardedIdentities };
    });
    if (!txRes) return null;
    const needsChecksumRepair = await scheduleChecksumRepairForDiscardedMutationsInLane(
      ctx,
      txRes.discardedOps,
    );
    return { ...txRes, needsChecksumRepair };
  });
  let discardedIdentities: readonly DiscardedMutationIdentity[] = [];
  if (discarded) {
    if (
      discarded.needsChecksumRepair &&
      ctx.state.started &&
      ctx.state.online &&
      ctx.state.isLeader &&
      ctx.canHitNetwork()
    ) {
      ctx.schedulePushOrPoke();
    }
    await ctx.recordDiagnostic(
      "info",
      "push",
      `Discarded blocked dependent mutation ${mutationId}`,
      {
        entityId:
          discarded.target.op.op === SYNC_OP_NAMES.byKey.ProsePatch
            ? discarded.target.op.documentId
            : discarded.target.op.entityId,
      },
    );
    discardedIdentities = discarded.discardedIdentities;
  }
  await ctx.refreshState();
  return discardedIdentities;
}

export async function rollbackMergeReview(
  ctx: EngineRuntimeContext,
  reviewId: string,
): Promise<OutboxMutationRecord> {
  const reviews = await ctx.outboxStore.listMergeReviews();
  const review = reviews.find((r) => r.id === reviewId);
  if (!review) {
    throw new Error(`Merge review ${reviewId} not found`);
  }
  const replicaDoc = await ctx.replicaStore.getEntity<Record<string, unknown>>(
    "document",
    review.documentId,
  );
  const replicaVersion =
    replicaDoc?.version ??
    (isPlainRecord(replicaDoc?.data) && typeof replicaDoc.data.version === "number"
      ? replicaDoc.data.version
      : undefined);
  const currentVersion = replicaVersion ?? review.mergedVersion;
  const replicaContentSha =
    replicaDoc?.oversize === true &&
    isPlainRecord(replicaDoc.data) &&
    typeof replicaDoc.data.contentMarkdown === "string"
      ? sha256Hex(replicaDoc.data.contentMarkdown)
      : typeof replicaDoc?.contentSha256 === "string" && replicaDoc.contentSha256.length > 0
        ? replicaDoc.contentSha256
        : isPlainRecord(replicaDoc?.data) && typeof replicaDoc.data.contentSha256 === "string"
          ? replicaDoc.data.contentSha256
          : sha256Hex(review.mergedContentMarkdown);
  const refs = extractReferencedAttachmentIds(review.baseContentMarkdown);

  const mutation = await ctx.enqueueMutation({
    op: "prose.patch",
    documentId: review.documentId,
    baseVersion: currentVersion,
    baseContentSha256: replicaContentSha,
    contentMarkdown: review.baseContentMarkdown,
    contentSha256: sha256Hex(review.baseContentMarkdown),
    referencedAttachmentIds: refs,
  });
  await projectDocumentMarkdownToReplicaAndSearch(ctx, {
    documentId: review.documentId,
    version: currentVersion,
    contentMarkdown: review.baseContentMarkdown,
    includeExcerpt: true,
    nowIso: ctx.nowIso(),
    forceMonotonicZeroSeq: true,
  });
  await ctx.outboxStore.dismissMergeReview(reviewId);
  await ctx.refreshState();
  await ctx.emitLocalProjection({
    kind: "merge_review_rollback",
    action: "rollback_merge_review",
    documentIds: [review.documentId],
  });
  return mutation;
}
