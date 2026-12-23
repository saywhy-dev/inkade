import type { OpenEntityType } from "../open-objects/types.ts";
import { normalizeTagKey, stripTagPrefix } from "../normalizers-pure.ts";
import type { SyncMutationOp } from "../types/sync-ops.ts";
import type { SyncPushMutationResult } from "../types/sync.ts";
import { isPlainRecord } from "../utils/object.ts";
import { resolveSyncOpMetadata, SYNC_OP_NAMES } from "./op-metadata.ts";
import {
  CORE_ENTITY_TYPES,
  SYNC_MUTATION_STATUSES,
  type SyncMutationStatus,
} from "../domain-constants-pure.ts";

export type LocalFirstMutationSettlementStatus =
  | "unknown"
  | "saved_locally"
  | "in_flight"
  | "applied"
  | "conflict"
  | "rejected"
  | "blocked"
  | "discarded";

export type LocalFirstAppliedOutcome = Exclude<
  Exclude<SyncMutationStatus, "conflict">,
  "rejected"
>;

export interface LocalFirstSettlementIdentity {
  readonly namespace: string;
  readonly entityType: OpenEntityType;
  readonly entityId: string;
  readonly mutationId: string;
}

export type LocalFirstMutationSettlement =
  | (LocalFirstSettlementIdentity & { readonly status: "unknown" })
  | (LocalFirstSettlementIdentity & { readonly status: "saved_locally" })
  | (LocalFirstSettlementIdentity & { readonly status: "in_flight" })
  | (LocalFirstSettlementIdentity & {
      readonly status: "applied";
      readonly outcome: LocalFirstAppliedOutcome;
      readonly serverVersion?: number | undefined;
      readonly canonicalEntityId?: string | undefined;
    })
  | (LocalFirstSettlementIdentity & {
      readonly status: "conflict";
      readonly reason?: string | undefined;
      readonly baseVersion?: number | undefined;
      readonly serverVersion?: number | undefined;
    })
  | (LocalFirstSettlementIdentity & {
      readonly status: "rejected";
      readonly errorCode?: string | undefined;
      readonly errorMessage?: string | undefined;
      readonly retryable?: boolean | undefined;
    })
  | (LocalFirstSettlementIdentity & {
      readonly status: "blocked";
      readonly errorCode?: string | undefined;
      readonly errorMessage?: string | undefined;
      readonly blockedByProtocolMismatch?: boolean | undefined;
    })
  | (LocalFirstSettlementIdentity & {
      readonly status: "discarded";
      readonly reason: "accepted_server" | "explicit_discard";
    });

export interface AppliedMutationObservation {
  readonly namespace: string;
  readonly entityType: OpenEntityType;
  readonly entityId: string;
  readonly mutationId: string;
  readonly outcome: LocalFirstAppliedOutcome;
  readonly serverVersion?: number | undefined;
  readonly canonicalEntityId?: string | undefined;
}

export interface ResolveLocalFirstSettlementInput {
  readonly identity: LocalFirstSettlementIdentity;
  readonly protocolMismatchBlocked?: boolean | undefined;
  readonly outboxEntry?: {
    readonly status: "pending" | "in_flight" | "conflict" | "blocked_by_dependency";
    readonly lastErrorCode?: string | null | undefined;
    readonly lastErrorMessage?: string | null | undefined;
    readonly conflict?: {
      readonly reason?: string | undefined;
      readonly baseVersion?: number | undefined;
      readonly serverVersion?: number | undefined;
    } | null | undefined;
  } | null | undefined;
  readonly deadLetterEntry?: {
    readonly errorCode?: string | undefined;
    readonly errorMessage?: string | undefined;
    readonly retryable?: boolean | undefined;
  } | null | undefined;
  readonly appliedObservation?: AppliedMutationObservation | null | undefined;
  readonly discardedReason?: "accepted_server" | "explicit_discard" | null | undefined;
}

/**
 * Pure projection of a mutation's settlement state from direct identity-matched facts.
 * Never infers `applied` from queue absence, higher replica versions, cache hits, or enqueue success.
 */
export function resolveLocalFirstMutationSettlement(
  input: ResolveLocalFirstSettlementInput,
): LocalFirstMutationSettlement {
  const { identity, outboxEntry, deadLetterEntry, appliedObservation, discardedReason } = input;
  if (outboxEntry) {
    if (input.protocolMismatchBlocked && (outboxEntry.status === "pending" || outboxEntry.status === "in_flight")) {
      return {
        ...identity,
        status: "blocked",
        errorCode: "PROTOCOL_VERSION_MISMATCH_BLOCKED",
        errorMessage: "Blocked by Sync protocol mismatch guard",
        blockedByProtocolMismatch: true,
      };
    }
    switch (outboxEntry.status) {
      case "pending":
        return { ...identity, status: "saved_locally" };
      case "in_flight":
        return { ...identity, status: "in_flight" };
      case "conflict":
        return {
          ...identity,
          status: "conflict",
          ...(outboxEntry.conflict?.reason !== undefined ? { reason: outboxEntry.conflict.reason } : {}),
          ...(outboxEntry.conflict?.baseVersion !== undefined ? { baseVersion: outboxEntry.conflict.baseVersion } : {}),
          ...(outboxEntry.conflict?.serverVersion !== undefined ? { serverVersion: outboxEntry.conflict.serverVersion } : {}),
        };
      case "blocked_by_dependency":
        return {
          ...identity,
          status: "blocked",
          ...(outboxEntry.lastErrorCode ? { errorCode: outboxEntry.lastErrorCode } : {}),
          ...(outboxEntry.lastErrorMessage ? { errorMessage: outboxEntry.lastErrorMessage } : {}),
        };
    }
  }
  if (deadLetterEntry) {
    return {
      ...identity,
      status: "rejected",
      ...(deadLetterEntry.errorCode !== undefined ? { errorCode: deadLetterEntry.errorCode } : {}),
      ...(deadLetterEntry.errorMessage !== undefined ? { errorMessage: deadLetterEntry.errorMessage } : {}),
      ...(deadLetterEntry.retryable !== undefined ? { retryable: deadLetterEntry.retryable } : {}),
    };
  }
  if (discardedReason) {
    return { ...identity, status: "discarded", reason: discardedReason };
  }
  if (
    appliedObservation &&
    appliedObservation.namespace === identity.namespace &&
    appliedObservation.entityType === identity.entityType &&
    appliedObservation.entityId === identity.entityId &&
    appliedObservation.mutationId === identity.mutationId
  ) {
    return {
      ...identity,
      status: "applied",
      outcome: appliedObservation.outcome,
      ...(appliedObservation.serverVersion !== undefined
        ? { serverVersion: appliedObservation.serverVersion }
        : {}),
      ...(appliedObservation.canonicalEntityId !== undefined
        ? { canonicalEntityId: appliedObservation.canonicalEntityId }
        : {}),
    };
  }
  return { ...identity, status: "unknown" };
}

interface FrozenAckTarget {
  readonly mutationId: string;
  readonly groupId?: string | null | undefined;
  readonly op: SyncMutationOp;
}

type SyncSlot<T> = { readonly index: number; readonly envelope: T };
type SyncExecutionUnit<T> =
  | { readonly kind: "single"; readonly slots: readonly [SyncSlot<T>] }
  | { readonly kind: "group"; readonly groupId: string; readonly slots: readonly SyncSlot<T>[] };

/** A group's first member determines when it executes, even if the wire interleaves groups. */
export function partitionSyncMutationUnits<T extends FrozenAckTarget>(
  batch: readonly T[],
): SyncExecutionUnit<T>[] {
  const units: SyncExecutionUnit<T>[] = [];
  const groups = new Map<string, SyncSlot<T>[]>();
  for (const [index, envelope] of batch.entries()) {
    const slot = { index, envelope };
    const { groupId } = envelope;
    if (!groupId) {
      units.push({ kind: "single", slots: [slot] });
      continue;
    }
    let group = groups.get(groupId);
    if (!group) {
      group = [];
      groups.set(groupId, group);
      units.push({ kind: "group", groupId, slots: group });
    }
    group.push(slot);
  }
  return units;
}

export interface ClassifiedPushBatchAcks<TMutation extends FrozenAckTarget> {
  readonly settled: readonly {
    readonly mutation: TMutation;
    readonly result: SyncPushMutationResult;
  }[];
  readonly deferred: readonly TMutation[];
  readonly missingMutationIds: readonly string[];
  readonly duplicateMutationIds: readonly string[];
  readonly unknownMutationIds: readonly string[];
  readonly mismatchedTargetMutationIds: readonly string[];
}

/** A natural-key binding may already exist under a different row ID. */
function matchesBinding(
  op: Extract<SyncMutationOp, { op: "relation.mutate" }>,
  entity: unknown,
  aliases: ReadonlyMap<string, string>,
): boolean {
  if (op.relation === CORE_ENTITY_TYPES.byKey.ObjectBlob && op.action === "unbind") return entity === undefined;
  if (!isPlainRecord(entity)) return false;
  if (op.relation === CORE_ENTITY_TYPES.byKey.EntityPropertySchema && op.action === "upsert") {
    return entity.entityType === op.entityType && entity.scopeType === op.scopeType &&
      (entity.scopeId === op.scopeId || (entity.scopeId === null && op.scopeId === undefined));
  }
  if (op.relation !== CORE_ENTITY_TYPES.byKey.EntityTag && op.relation !== CORE_ENTITY_TYPES.byKey.ObjectBlob) return false;
  const targetId = aliases.get(`${op.targetType}:${op.targetId}`) ?? op.targetId;
  if (op.relation === CORE_ENTITY_TYPES.byKey.EntityTag) {
    return entity.entityType === op.targetType && entity.entityId === targetId &&
      typeof entity.tagKey === "string" && normalizeTagKey(entity.tagKey) === normalizeTagKey(op.tagKey);
  }
  const { source = "explicit", sourceRefId = "" } = op;
  return entity.objectType === op.targetType && entity.objectId === targetId &&
    entity.blobId === op.blobId && entity.role === op.role &&
    entity.source === source && entity.sourceRefId === sourceRefId;
}

function matchesCanonicalId(
  op: SyncMutationOp,
  res: SyncPushMutationResult,
  canonicalId: string,
  aliases: ReadonlyMap<string, string>,
): boolean {
  if (res.status !== SYNC_MUTATION_STATUSES.byKey.Applied) return false;
  if (op.op === SYNC_OP_NAMES.byKey.DailyAppend) return true;
  if (op.op === SYNC_OP_NAMES.byKey.ObjectUpsert && op.entityType === CORE_ENTITY_TYPES.byKey.WorkspaceTag) {
    const { renameTo, mergeInto } = op.payload;
    const target = renameTo ?? mergeInto;
    return target !== undefined && canonicalId === stripTagPrefix(target);
  }
  return op.op === SYNC_OP_NAMES.byKey.RelationMutate && res.entityId === op.entityId &&
    matchesBinding(op, res.entity, aliases);
}

function matchesAckTarget(
  op: SyncMutationOp,
  res: SyncPushMutationResult,
  aliases: ReadonlyMap<string, string>,
): boolean {
  const { entityType } = resolveSyncOpMetadata(op);
  if (res.entityType !== undefined && res.entityType !== entityType) return false;
  const id = op.op === SYNC_OP_NAMES.byKey.ProsePatch ? op.documentId : op.entityId;
  const alias = aliases.get(`${entityType}:${id}`);
  if (res.entityId !== undefined && res.entityId !== id && res.entityId !== alias &&
      !(op.op === SYNC_OP_NAMES.byKey.DailyAppend && res.entityId === op.nodeId)) return false;

  const { canonicalEntityId, entity } = res;
  if (res.status === SYNC_MUTATION_STATUSES.byKey.Redirected) {
    if (op.op !== SYNC_OP_NAMES.byKey.ObjectUpsert || !canonicalEntityId ||
        (alias !== undefined && alias !== canonicalEntityId)) return false;
    if (op.entityType !== CORE_ENTITY_TYPES.byKey.Document && op.entityType !== CORE_ENTITY_TYPES.byKey.Task) return false;
    const daily = op.entityType === CORE_ENTITY_TYPES.byKey.Document && op.payload.dailyDate;
    // Daily creation may resolve by date alone. For other creates require both sides of the ID mapping.
    if (!daily && (res.entityType !== op.entityType || res.entityId !== op.entityId ||
        !isPlainRecord(entity) || entity.id !== canonicalEntityId)) return false;
  } else if (canonicalEntityId !== undefined && canonicalEntityId !== id && canonicalEntityId !== alias &&
      !matchesCanonicalId(op, res, canonicalEntityId, aliases)) return false;

  if (!isPlainRecord(entity)) return true;
  if (op.op === SYNC_OP_NAMES.byKey.ObjectUpsert && op.entityType === CORE_ENTITY_TYPES.byKey.DocumentAsset && "assetId" in entity) {
    return entity.id === op.payload.annotationId && entity.assetId === op.entityId;
  }
  if (entity.id === undefined) return true;
  if (canonicalEntityId !== undefined) return entity.id === canonicalEntityId;
  return entity.id === id || entity.id === alias;
}

/** Validate in execution order, not response order. An ambiguous unit exports no aliases. */
export function classifyPushBatchAcks<T extends FrozenAckTarget>(
  frozenBatch: readonly T[],
  results: readonly SyncPushMutationResult[],
  knownAliases?: ReadonlyMap<string, string>,
): ClassifiedPushBatchAcks<T> {
  const frozenIds = new Set(frozenBatch.map((m) => m.mutationId));
  const byId = new Map<string, SyncPushMutationResult | null>();
  const unknownMutationIds: string[] = [];
  for (const result of results) {
    const { mutationId } = result;
    if (!frozenIds.has(mutationId)) unknownMutationIds.push(mutationId);
    else byId.set(mutationId, byId.has(mutationId) ? null : result);
  }

  const missingMutationIds: string[] = [];
  const duplicateMutationIds: string[] = [];
  const mismatchedTargetMutationIds: string[] = [];
  const settled: { mutation: T; result: SyncPushMutationResult }[] = [];
  const deferred: T[] = [];
  let aliases = new Map(knownAliases);
  for (const { slots } of partitionSyncMutationUnits(frozenBatch)) {
    let tentative = aliases;
    const start = settled.length;
    for (const { envelope: mutation } of slots) {
      const { mutationId, op } = mutation;
      const result = byId.get(mutationId);
      if (result === undefined) missingMutationIds.push(mutationId);
      else if (result === null) duplicateMutationIds.push(mutationId);
      else if (!matchesAckTarget(op, result, tentative)) mismatchedTargetMutationIds.push(mutationId);
      else {
        settled.push({ mutation, result });
        if (result.status === SYNC_MUTATION_STATUSES.byKey.Redirected && result.canonicalEntityId && op.op === SYNC_OP_NAMES.byKey.ObjectUpsert) {
          if (tentative === aliases) tentative = new Map(aliases);
          tentative.set(`${op.entityType}:${op.entityId}`, result.canonicalEntityId);
        }
      }
    }
    if (settled.length - start === slots.length) aliases = tentative;
    else {
      settled.length = start;
      for (const { envelope } of slots) deferred.push(envelope);
    }
  }
  return { settled, deferred, missingMutationIds, duplicateMutationIds, unknownMutationIds, mismatchedTargetMutationIds };
}
