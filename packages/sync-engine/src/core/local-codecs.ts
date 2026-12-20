import {
  asDocumentId,
  asOutlineNodeId,
  asSpaceId,
  isFiniteNumberPure,
  isNonEmptyStringPure,
  isNonNegSafeIntPure,
  isNullableFiniteNumberPure,
  isNullableNonNegSafeIntPure,
  isNullableStringPure,
  isOpenEntityTypePure,
  isPlainRecordPure,
} from "@inkade/core/worker-safe";
import type { OutlineBatchConflict, SyncMutationOp } from "@inkade/core";
import type {
  BootstrapPhase,
  EntityDeleteRef,
  ObjectQueryIdPage,
  OutboxMutationStatus,
  ReplicaSyncMeta,
  SqliteBatchStatement,
  SqliteBatchStatementKind,
  StoredSyncEntity,
  SyncConflictDetail,
} from "../types/index.ts";
import type {
  ConfirmedBaselineSlot,
  PersistedDiscardedMutationEntry,
  ReplicaSyncMetaWithProjectionState,
} from "./engine-types.ts";

/**
 * Pure local storage, Worker RPC, and Tab RPC codecs.
 * Must stay free of schema-validation libraries and `@inkade/core` root barrel value imports.
 */

const VALID_BOOTSTRAP_PHASES: ReadonlySet<string> = new Set<BootstrapPhase>([
  "idle",
  "hot",
  "full",
  "ready",
]);

const VALID_OUTBOX_STATUSES: ReadonlySet<string> = new Set<OutboxMutationStatus>([
  "pending",
  "in_flight",
  "conflict",
  "blocked_by_dependency",
]);

const VALID_BATCH_KINDS: ReadonlySet<string> = new Set<SqliteBatchStatementKind>([
  "exec",
  "run",
  "get",
  "all",
]);

const VALID_TAB_RPC_ERROR_CODES: ReadonlySet<string> = new Set<string>([
  "RPC_REQUEST_EXPIRED",
  "RPC_STALE_GENERATION",
  "RPC_HOST_UNAVAILABLE",
  "RPC_INTERNAL_ERROR",
  "PAYLOAD_TOO_LARGE",
]);

type ReplicaMetaFieldKey = keyof ReplicaSyncMetaWithProjectionState;

const VALID_DISCARDED_MUTATION_REASONS: ReadonlySet<string> = new Set([
  "accepted_server",
  "explicit_discard",
]);

function isTrimmedNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function isConfirmedBaselineSlot(value: unknown): value is ConfirmedBaselineSlot {
  if (!isPlainRecordPure(value)) return false;
  if (value.kind === "absent") return true;
  if (value.kind === "present") return parseStoredSyncEntityShape(value.entity) !== null;
  return false;
}

function parseConfirmedBaselines(
  value: unknown,
): Readonly<Record<string, ConfirmedBaselineSlot>> | null {
  if (!isPlainRecordPure(value)) return null;
  const out: Record<string, ConfirmedBaselineSlot> = {};
  for (const key of Object.keys(value)) {
    const slot = value[key];
    if (!isConfirmedBaselineSlot(slot)) return null;
    out[key] = slot.kind === "present" ? { kind: "present", entity: slot.entity } : { kind: "absent" };
  }
  return out;
}

function isPersistedDiscardedMutationEntry(
  value: unknown,
): value is PersistedDiscardedMutationEntry {
  if (!isPlainRecordPure(value)) return false;
  return (
    typeof value.namespace === "string" &&
    isOpenEntityTypePure(value.entityType) &&
    typeof value.entityId === "string" &&
    typeof value.mutationId === "string" &&
    typeof value.reason === "string" &&
    VALID_DISCARDED_MUTATION_REASONS.has(value.reason)
  );
}

function parseDiscardedMutations(
  value: unknown,
): readonly PersistedDiscardedMutationEntry[] | null {
  if (!Array.isArray(value)) return null;
  const out: PersistedDiscardedMutationEntry[] = [];
  for (const entry of value) {
    if (!isPersistedDiscardedMutationEntry(entry)) return null;
    out.push({
      namespace: entry.namespace,
      entityType: entry.entityType,
      entityId: entry.entityId,
      mutationId: entry.mutationId,
      reason: entry.reason,
    });
  }
  return out;
}

const REPLICA_META_FIELD_VALIDATORS: Readonly<Record<ReplicaMetaFieldKey, (v: unknown) => boolean>> = {
  key: (v) => v === "primary",
  syncEpoch: isNullableStringPure,
  lastSeq: isNonNegSafeIntPure,
  scopeHash: isNullableStringPure,
  bootstrapComplete: (v) => typeof v === "boolean",
  bootstrapPhase: (v) => typeof v === "string" && VALID_BOOTSTRAP_PHASES.has(v),
  bootstrapStartSeq: isNullableNonNegSafeIntPure,
  bootstrapCursor: isNullableStringPure,
  lastChecksumAt: isNullableFiniteNumberPure,
  lastPullAt: isNullableFiniteNumberPure,
  lastPushAt: isNullableFiniteNumberPure,
  serverInstanceId: isNullableStringPure,
  protocolVersion: isNullableNonNegSafeIntPure,
  workspaceSchemaVersion: isNullableNonNegSafeIntPure,
  confirmedBaselines: (v) => parseConfirmedBaselines(v) !== null,
  discardedMutations: (v) => parseDiscardedMutations(v) !== null,
};

function isReplicaMetaKey(key: string): key is ReplicaMetaFieldKey {
  return Object.prototype.hasOwnProperty.call(REPLICA_META_FIELD_VALIDATORS, key);
}

function readNullableStringOrDefault(raw: unknown, fallback: string | null): string | null {
  return isNullableStringPure(raw) ? raw : fallback;
}

function readNonNegSafeIntOrDefault(raw: unknown, fallback: number): number {
  return isNonNegSafeIntPure(raw) ? raw : fallback;
}

function readNullableNonNegSafeIntOrDefault(raw: unknown, fallback: number | null): number | null {
  return isNullableNonNegSafeIntPure(raw) ? raw : fallback;
}

function readNullableFiniteNumberOrDefault(raw: unknown, fallback: number | null): number | null {
  return isNullableFiniteNumberPure(raw) ? raw : fallback;
}

function readBootstrapPhaseOrDefault(raw: unknown, fallback: BootstrapPhase): BootstrapPhase {
  switch (raw) {
    case "idle":
    case "hot":
    case "full":
    case "ready":
      return raw;
    default:
      return fallback;
  }
}

/**
 * Validates a full persisted `ReplicaSyncMeta` record, tolerating missing optional fields
 * (without fabricating `protocolVersion`, so D5 can detect unversioned legacy replicas).
 */
export function parseReplicaSyncMeta(
  raw: unknown,
  defaults: ReplicaSyncMeta,
): ReplicaSyncMetaWithProjectionState | null {
  if (!isPlainRecordPure(raw)) return null;
  let recognizedCount = 0;
  for (const key of Object.keys(raw)) {
    if (!isReplicaMetaKey(key)) continue;
    recognizedCount += 1;
    const entry = raw[key];
    if (entry !== undefined && !REPLICA_META_FIELD_VALIDATORS[key](entry)) {
      return null;
    }
  }
  if (recognizedCount === 0) return null;

  const confirmedBaselines =
    raw.confirmedBaselines !== undefined ? parseConfirmedBaselines(raw.confirmedBaselines) : null;
  const discardedMutations =
    raw.discardedMutations !== undefined ? parseDiscardedMutations(raw.discardedMutations) : null;

  return {
    key: "primary",
    syncEpoch: readNullableStringOrDefault(raw.syncEpoch, defaults.syncEpoch),
    lastSeq: readNonNegSafeIntOrDefault(raw.lastSeq, defaults.lastSeq),
    scopeHash: readNullableStringOrDefault(raw.scopeHash, defaults.scopeHash),
    bootstrapComplete:
      typeof raw.bootstrapComplete === "boolean" ? raw.bootstrapComplete : defaults.bootstrapComplete,
    bootstrapPhase: readBootstrapPhaseOrDefault(raw.bootstrapPhase, defaults.bootstrapPhase),
    bootstrapStartSeq: readNullableNonNegSafeIntOrDefault(
      raw.bootstrapStartSeq,
      defaults.bootstrapStartSeq,
    ),
    bootstrapCursor: readNullableStringOrDefault(raw.bootstrapCursor, defaults.bootstrapCursor),
    lastChecksumAt: readNullableFiniteNumberOrDefault(raw.lastChecksumAt, defaults.lastChecksumAt),
    lastPullAt: readNullableFiniteNumberOrDefault(raw.lastPullAt, defaults.lastPullAt),
    lastPushAt: readNullableFiniteNumberOrDefault(raw.lastPushAt, defaults.lastPushAt),
    serverInstanceId: readNullableStringOrDefault(raw.serverInstanceId, defaults.serverInstanceId),
    ...(isNullableNonNegSafeIntPure(raw.protocolVersion)
      ? { protocolVersion: raw.protocolVersion }
      : {}),
    ...(isNullableNonNegSafeIntPure(raw.workspaceSchemaVersion)
      ? { workspaceSchemaVersion: raw.workspaceSchemaVersion }
      : {}),
    ...(confirmedBaselines !== null ? { confirmedBaselines } : {}),
    ...(discardedMutations !== null ? { discardedMutations } : {}),
  };
}

export function parseReplicaSyncMetaPatch(
  raw: unknown,
):
  | { readonly ok: true; readonly value: Partial<ReplicaSyncMetaWithProjectionState> }
  | { readonly ok: false; readonly error: string } {
  if (!isPlainRecordPure(raw)) {
    return { ok: false, error: "Invalid AtomicReplicaProjection.metaUpdate in tab RPC payload" };
  }
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(raw)) {
    if (!isReplicaMetaKey(key)) {
      return {
        ok: false,
        error: `Invalid AtomicReplicaProjection.metaUpdate key "${key}" in tab RPC payload`,
      };
    }
    const entry = raw[key];
    if (entry === undefined) continue;
    if (!REPLICA_META_FIELD_VALIDATORS[key](entry)) {
      return {
        ok: false,
        error: `Invalid AtomicReplicaProjection.metaUpdate field "${key}" in tab RPC payload`,
      };
    }
    out[key] = entry;
  }
  return { ok: true, value: out };
}

export function parseOutboxMutationStatus(value: unknown): value is OutboxMutationStatus {
  return typeof value === "string" && VALID_OUTBOX_STATUSES.has(value);
}

export function parseStoredSyncEntityShape(value: unknown): StoredSyncEntity | null {
  if (!isPlainRecordPure(value)) return null;
  if (
    !isNonEmptyStringPure(value.key) ||
    !isOpenEntityTypePure(value.entityType) ||
    !isTrimmedNonEmptyString(value.entityId) ||
    (value.spaceId !== null && !isTrimmedNonEmptyString(value.spaceId)) ||
    (value.scopeRootType !== null && !isOpenEntityTypePure(value.scopeRootType)) ||
    !isNullableStringPure(value.scopeRootId) ||
    !isFiniteNumberPure(value.syncSeq) ||
    !isNullableFiniteNumberPure(value.version) ||
    typeof value.updatedAt !== "string" ||
    !("data" in value)
  ) {
    return null;
  }
  if (value.oversize !== undefined && typeof value.oversize !== "boolean") return null;
  if (value.contentSha256 !== undefined && typeof value.contentSha256 !== "string") return null;
  if (value.byteSize !== undefined && !isFiniteNumberPure(value.byteSize)) return null;

  return {
    key: value.key,
    entityType: value.entityType,
    entityId: value.entityId,
    spaceId: value.spaceId !== null ? asSpaceId(value.spaceId) : null,
    scopeRootType: value.scopeRootType,
    scopeRootId: value.scopeRootId,
    syncSeq: value.syncSeq,
    version: value.version,
    updatedAt: value.updatedAt,
    data: value.data,
    ...(value.oversize !== undefined ? { oversize: value.oversize } : {}),
    ...(value.contentSha256 !== undefined ? { contentSha256: value.contentSha256 } : {}),
    ...(value.byteSize !== undefined ? { byteSize: value.byteSize } : {}),
  };
}

export function parseEntityDeleteRefShape(value: unknown): EntityDeleteRef | null {
  if (!isPlainRecordPure(value)) return null;
  if (!isOpenEntityTypePure(value.entityType) || !isTrimmedNonEmptyString(value.entityId)) {
    return null;
  }
  return {
    entityType: value.entityType,
    entityId: value.entityId,
  };
}

/**
 * Tolerantly validates persisted Outbox / DeadLetter `op_json` envelopes.
 * Preserves legacy `{ kind: string }` records verbatim so D5 `protocol-mismatch-guard`
 * can inspect and export them without dropping user writes.
 */
export function parseOutboxOpEnvelope(raw: unknown): SyncMutationOp | null {
  if (!isPlainRecordPure(raw)) return null;
  if (!isNonEmptyStringPure(raw.op) && !isNonEmptyStringPure(raw.kind)) return null;
  return raw as SyncMutationOp;
}

const VALID_OUTLINE_CONFLICT_KINDS: ReadonlySet<string> = new Set([
  "field_diverged",
  "edit_after_delete",
  "delete_after_edit",
]);

function isOutlineBatchConflictShape(value: unknown): value is OutlineBatchConflict {
  if (!isPlainRecordPure(value)) return false;
  return (
    isTrimmedNonEmptyString(value.documentId) &&
    isTrimmedNonEmptyString(value.nodeId) &&
    typeof value.kind === "string" &&
    VALID_OUTLINE_CONFLICT_KINDS.has(value.kind) &&
    Array.isArray(value.fields) &&
    isFiniteNumberPure(value.baseVersion) &&
    isFiniteNumberPure(value.serverVersion) &&
    isPlainRecordPure(value.serverNode) &&
    typeof value.baseContentMarkdown === "string" &&
    typeof value.serverContentMarkdown === "string" &&
    typeof value.localContentMarkdown === "string"
  );
}

export function parseSyncConflictDetailShape(raw: unknown): SyncConflictDetail | null {
  if (!isPlainRecordPure(raw)) return null;
  if (
    !isTrimmedNonEmptyString(raw.entityId) ||
    !isFiniteNumberPure(raw.serverVersion) ||
    typeof raw.serverContentMarkdown !== "string" ||
    typeof raw.localContentMarkdown !== "string" ||
    !isFiniteNumberPure(raw.baseVersion) ||
    typeof raw.reason !== "string" ||
    typeof raw.detectedAt !== "string"
  ) {
    return null;
  }
  if (raw.nodeId !== undefined && !isTrimmedNonEmptyString(raw.nodeId)) return null;
  if (raw.outline !== undefined && !isOutlineBatchConflictShape(raw.outline)) return null;
  if (raw.serverSyncSeq !== undefined && !isFiniteNumberPure(raw.serverSyncSeq)) return null;
  if (raw.serverEntity !== undefined && !isPlainRecordPure(raw.serverEntity)) return null;

  return {
    entityId: asDocumentId(raw.entityId),
    serverVersion: raw.serverVersion,
    serverContentMarkdown: raw.serverContentMarkdown,
    localContentMarkdown: raw.localContentMarkdown,
    baseVersion: raw.baseVersion,
    reason: raw.reason,
    detectedAt: raw.detectedAt,
    ...(raw.nodeId !== undefined ? { nodeId: asOutlineNodeId(raw.nodeId) } : {}),
    ...(raw.outline !== undefined ? { outline: raw.outline } : {}),
    ...(raw.serverSyncSeq !== undefined ? { serverSyncSeq: raw.serverSyncSeq } : {}),
    ...(raw.serverEntity !== undefined ? { serverEntity: raw.serverEntity } : {}),
  };
}

function isOptionalString(value: unknown): boolean {
  return value === undefined || typeof value === "string";
}

function isOptionalNonEmptyString(value: unknown): boolean {
  return value === undefined || isNonEmptyStringPure(value);
}

function isOptionalFiniteNumber(value: unknown): boolean {
  return value === undefined || isFiniteNumberPure(value);
}

function isOptionalArray(value: unknown): boolean {
  return value === undefined || Array.isArray(value);
}

function isValidBatchStatement(item: unknown): item is SqliteBatchStatement {
  if (!isPlainRecordPure(item)) return false;
  if (!isNonEmptyStringPure(item.sql)) return false;
  if (item.kind !== undefined && (typeof item.kind !== "string" || !VALID_BATCH_KINDS.has(item.kind))) {
    return false;
  }
  return isOptionalArray(item.params);
}

function isValidOpenOptions(value: unknown): boolean {
  if (!isPlainRecordPure(value)) return false;
  if (!isNonEmptyStringPure(value.namespace)) return false;
  if (value.sessionGeneration !== undefined && !isNonNegSafeIntPure(value.sessionGeneration)) {
    return false;
  }
  return true;
}

const WORKER_REQUEST_VALIDATORS: Readonly<Record<string, (v: Record<string, unknown>) => boolean>> = {
  prewarm: (v) =>
    isOptionalString(v.syncWasmUrl) &&
    (v.locateSyncWasm === undefined || typeof v.locateSyncWasm === "function"),
  open: (v) => isValidOpenOptions(v.options),
  reopen: (v) => v.options === undefined || isValidOpenOptions(v.options),
  exec: (v) => isNonEmptyStringPure(v.sql) && isOptionalNonEmptyString(v.txId),
  run: (v) => isNonEmptyStringPure(v.sql) && isOptionalArray(v.params) && isOptionalNonEmptyString(v.txId),
  get: (v) => isNonEmptyStringPure(v.sql) && isOptionalArray(v.params) && isOptionalNonEmptyString(v.txId),
  all: (v) => isNonEmptyStringPure(v.sql) && isOptionalArray(v.params) && isOptionalNonEmptyString(v.txId),
  batch: (v) =>
    Array.isArray(v.statements) &&
    v.statements.every(isValidBatchStatement) &&
    isOptionalNonEmptyString(v.txId),
  tx_begin: () => true,
  tx_commit: (v) => isNonEmptyStringPure(v.txId),
  tx_rollback: (v) => isNonEmptyStringPure(v.txId),
  tx_abort_active: (v) => isOptionalString(v.reason),
  incremental_vacuum: (v) => isOptionalFiniteNumber(v.pages),
  integrity_check: () => true,
  inspect_diagnostics: () => true,
  destroy_namespace: (v) =>
    isNonEmptyStringPure(v.namespace) && isNonNegSafeIntPure(v.sessionGeneration),
  close: () => true,
};

export function isValidWorkerRequestShape(value: unknown): boolean {
  if (!isPlainRecordPure(value)) return false;
  if (!isNonNegSafeIntPure(value.id)) return false;
  if (!isNonEmptyStringPure(value.kind)) return false;
  if (!Object.prototype.hasOwnProperty.call(WORKER_REQUEST_VALIDATORS, value.kind)) return false;
  const validator = WORKER_REQUEST_VALIDATORS[value.kind];
  return validator ? validator(value) : false;
}

function isEntityKeyString(value: unknown): value is string {
  if (typeof value !== "string" || value.length < 3) return false;
  const colonIdx = value.indexOf(":");
  return colonIdx > 0 && colonIdx < value.length - 1;
}

export type LocalTabRpcRequest =
  | {
      readonly kind: "rpc_mutation_request";
      readonly requestId: string;
      readonly sessionGeneration: number;
      readonly op: string;
      readonly sentAtMs: number;
      readonly payload: unknown;
      readonly senderTabId: string;
    }
  | {
      readonly kind: "rpc_query_ids_request";
      readonly requestId: string;
      readonly sessionGeneration: number;
      readonly ast: Readonly<Record<string, unknown>>;
      readonly scopeFilter: Readonly<Record<string, unknown>>;
      readonly senderTabId: string;
    }
  | {
      readonly kind: "rpc_hydrate_entities_request";
      readonly requestId: string;
      readonly sessionGeneration: number;
      readonly entityKeys: readonly string[];
      readonly senderTabId: string;
    };

export function parseTabRpcRequest(value: unknown): LocalTabRpcRequest | null {
  if (!isPlainRecordPure(value)) return null;
  if (
    !isNonEmptyStringPure(value.requestId) ||
    !isNonNegSafeIntPure(value.sessionGeneration) ||
    !isNonEmptyStringPure(value.kind)
  ) {
    return null;
  }
  const senderTabId = typeof value.senderTabId === "string" ? value.senderTabId : "";
  switch (value.kind) {
    case "rpc_mutation_request":
      if (!isNonEmptyStringPure(value.op) || !isFiniteNumberPure(value.sentAtMs)) return null;
      return {
        kind: "rpc_mutation_request",
        requestId: value.requestId,
        sessionGeneration: value.sessionGeneration,
        op: value.op,
        sentAtMs: value.sentAtMs,
        payload: value.payload,
        senderTabId,
      };
    case "rpc_query_ids_request":
      if (!isPlainRecordPure(value.ast) || !isPlainRecordPure(value.scopeFilter)) return null;
      return {
        kind: "rpc_query_ids_request",
        requestId: value.requestId,
        sessionGeneration: value.sessionGeneration,
        ast: value.ast,
        scopeFilter: value.scopeFilter,
        senderTabId,
      };
    case "rpc_hydrate_entities_request":
      if (!Array.isArray(value.entityKeys) || !value.entityKeys.every(isEntityKeyString)) {
        return null;
      }
      return {
        kind: "rpc_hydrate_entities_request",
        requestId: value.requestId,
        sessionGeneration: value.sessionGeneration,
        entityKeys: value.entityKeys,
        senderTabId,
      };
    default:
      return null;
  }
}

function isValidQueryIdPage(value: unknown): value is ObjectQueryIdPage {
  if (!isPlainRecordPure(value)) return false;
  return (
    Array.isArray(value.entityKeys) &&
    value.entityKeys.every((k) => typeof k === "string") &&
    isFiniteNumberPure(value.totalCount) &&
    typeof value.hasMore === "boolean" &&
    isNullableStringPure(value.nextCursor)
  );
}

const TAB_RPC_REPLY_VALIDATORS: Readonly<Record<string, (v: Record<string, unknown>) => boolean>> = {
  rpc_mutation_response: (v) =>
    isNonEmptyStringPure(v.requestId) &&
    v.ok === true &&
    typeof v.replayed === "boolean" &&
    "result" in v,
  rpc_query_ids_response: (v) =>
    isNonEmptyStringPure(v.requestId) && v.ok === true && isValidQueryIdPage(v.page),
  rpc_hydrate_entities_response: (v) =>
    isNonEmptyStringPure(v.requestId) &&
    v.ok === true &&
    Array.isArray(v.entities) &&
    v.entities.every((item) => parseStoredSyncEntityShape(item) !== null),
  rpc_error_response: (v) =>
    isNonEmptyStringPure(v.requestId) &&
    v.ok === false &&
    typeof v.errorCode === "string" &&
    VALID_TAB_RPC_ERROR_CODES.has(v.errorCode) &&
    typeof v.errorMessage === "string",
  rpc_host_suspended: (v) => isNonNegSafeIntPure(v.sessionGeneration),
  rpc_host_resumed: (v) => isNonNegSafeIntPure(v.sessionGeneration),
};

export function isValidTabRpcResponseOrSignal(value: unknown): boolean {
  if (!isPlainRecordPure(value) || !isNonEmptyStringPure(value.kind)) return false;
  if (!Object.prototype.hasOwnProperty.call(TAB_RPC_REPLY_VALIDATORS, value.kind)) return false;
  const validator = TAB_RPC_REPLY_VALIDATORS[value.kind];
  return validator ? validator(value) : false;
}
