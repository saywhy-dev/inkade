import {
  assertValidSyncGroupId,
  isOpenEntityType,
  isPlainRecord,
  syncMutationOpSchema,
  type SyncMutationOp,
} from "@inkade/core";
import {
  enqueueGroupWithCompaction,
  enqueueWithCompaction,
  type AtomicReplicaProjection,
  type BootstrapPhase,
  type EnqueueGroupWithProjectionResult,
  type EnqueueWithProjectionResult,
  type EntityDeleteRef,
  type MutationBatchAtomicity,
  type OutboxMutationRecord,
  type OutboxMutationStatus,
  type ReplicaSyncMeta,
  type SqliteExecutor,
  type StoredSyncEntity,
  type SyncTabRpcForwarder,
} from "@inkade/sync-engine";
import { type BrowserTabRpcClient, type TabMutationRpcRequest } from "@inkade/sync-engine/browser";
import {
  createTxScopedOutboxStore,
  createTxScopedReplicaStore,
  nextClientSeqSql,
  runWithRpcDedup,
  SqliteRpcError,
  upsertOutboxMutationSql,
} from "@inkade/sync-engine/sqlite-adapter";

function generateWebRpcRequestId(): string {
  if (typeof globalThis.crypto?.randomUUID === "function") {
    return `webrpc_${globalThis.crypto.randomUUID()}`;
  }
  return `webrpc_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

const VALID_OUTBOX_STATUSES = new Set<OutboxMutationStatus>([
  "pending",
  "in_flight",
  "conflict",
  "blocked_by_dependency",
]);

const VALID_BOOTSTRAP_PHASES = new Set<BootstrapPhase>(["idle", "hot", "full", "ready"]);

const ALLOWED_REPLICA_META_KEYS = new Set<string>([
  "key",
  "syncEpoch",
  "lastSeq",
  "scopeHash",
  "bootstrapComplete",
  "bootstrapPhase",
  "bootstrapStartSeq",
  "bootstrapCursor",
  "lastChecksumAt",
  "lastPullAt",
  "lastPushAt",
  "serverInstanceId",
  "protocolVersion",
  "workspaceSchemaVersion",
]);

type RawOutboxMutationRecord = Omit<OutboxMutationRecord, "dependsOn" | "nextRetryAt"> & {
  readonly dependsOn?: readonly string[] | undefined;
  readonly nextRetryAt: number | null;
};

function isOutboxMutationRecordLike(value: unknown): value is RawOutboxMutationRecord {
  if (!isPlainRecord(value)) return false;
  if (!syncMutationOpSchema.safeParse(value.op).success) return false;
  const dependsOnValid =
    value.dependsOn === undefined ||
    (Array.isArray(value.dependsOn) && value.dependsOn.every((item) => typeof item === "string"));
  const nextRetryAtValid =
    value.nextRetryAt === null ||
    (typeof value.nextRetryAt === "number" && Number.isFinite(value.nextRetryAt));
  return (
    typeof value.mutationId === "string" &&
    value.mutationId.length > 0 &&
    typeof value.clientId === "string" &&
    value.clientId.length > 0 &&
    typeof value.clientSeq === "number" &&
    Number.isSafeInteger(value.clientSeq) &&
    value.clientSeq >= 0 &&
    typeof value.partitionKey === "string" &&
    value.partitionKey.length > 0 &&
    dependsOnValid &&
    typeof value.status === "string" &&
    VALID_OUTBOX_STATUSES.has(value.status as OutboxMutationStatus) &&
    typeof value.retryCount === "number" &&
    Number.isSafeInteger(value.retryCount) &&
    value.retryCount >= 0 &&
    nextRetryAtValid &&
    typeof value.createdAt === "string" &&
    typeof value.updatedAt === "string"
  );
}

function isValidNullableString(value: unknown): boolean {
  return value === null || typeof value === "string";
}

function isValidNonNegSafeInt(value: unknown): boolean {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function isValidNullableFiniteNumber(value: unknown): boolean {
  return value === null || (typeof value === "number" && Number.isFinite(value));
}

function isValidReplicaMetaEntry(key: string, value: unknown): boolean {
  if (value === undefined) return true;
  switch (key) {
    case "key":
      return value === "primary";
    case "syncEpoch":
    case "scopeHash":
    case "bootstrapCursor":
    case "serverInstanceId":
      return isValidNullableString(value);
    case "lastSeq":
      return isValidNonNegSafeInt(value);
    case "bootstrapComplete":
      return typeof value === "boolean";
    case "bootstrapPhase":
      return typeof value === "string" && VALID_BOOTSTRAP_PHASES.has(value as BootstrapPhase);
    case "bootstrapStartSeq":
    case "protocolVersion":
    case "workspaceSchemaVersion":
      return value === null || isValidNonNegSafeInt(value);
    case "lastChecksumAt":
    case "lastPullAt":
    case "lastPushAt":
      return isValidNullableFiniteNumber(value);
    default:
      return false;
  }
}

function parseReplicaMetaUpdate(value: unknown): Partial<ReplicaSyncMeta> {
  if (!isPlainRecord(value)) {
    throw new Error("Invalid AtomicReplicaProjection.metaUpdate in tab RPC payload");
  }
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(value)) {
    if (!ALLOWED_REPLICA_META_KEYS.has(key)) {
      throw new Error(`Invalid AtomicReplicaProjection.metaUpdate key "${key}" in tab RPC payload`);
    }
    const entryVal = value[key];
    if (!isValidReplicaMetaEntry(key, entryVal)) {
      throw new Error(
        `Invalid AtomicReplicaProjection.metaUpdate field "${key}" in tab RPC payload`,
      );
    }
    if (entryVal !== undefined) {
      out[key] = entryVal;
    }
  }
  return out;
}

interface ParsedEnqueueMutationPayload {
  readonly clientId: string;
  readonly op: SyncMutationOp;
  readonly groupId?: string | undefined;
  readonly nowIso: string;
  readonly nowMs: number;
}

interface ParsedEnqueueGroupPayload {
  readonly clientId: string;
  readonly ops: readonly SyncMutationOp[];
  readonly atomicity: MutationBatchAtomicity;
  readonly groupId?: string | undefined;
  readonly nowIso: string;
  readonly nowMs: number;
}

interface ParsedEnqueueWithProjectionPayload extends ParsedEnqueueMutationPayload {
  readonly projection?: AtomicReplicaProjection | undefined;
}

interface ParsedEnqueueGroupWithProjectionPayload extends ParsedEnqueueGroupPayload {
  readonly projection?: AtomicReplicaProjection | undefined;
}

function isStoredSyncEntityLike(value: unknown): value is StoredSyncEntity {
  if (!isPlainRecord(value)) return false;
  if (typeof value.key !== "string" || value.key.length === 0) return false;
  if (typeof value.entityType !== "string" || !isOpenEntityType(value.entityType)) return false;
  if (typeof value.entityId !== "string" || value.entityId.length === 0) return false;
  if (value.spaceId !== null && typeof value.spaceId !== "string") return false;
  if (
    value.scopeRootType !== null &&
    (typeof value.scopeRootType !== "string" || !isOpenEntityType(value.scopeRootType))
  ) {
    return false;
  }
  if (value.scopeRootId !== null && typeof value.scopeRootId !== "string") return false;
  if (typeof value.syncSeq !== "number" || !Number.isFinite(value.syncSeq)) return false;
  if (
    value.version !== null &&
    (typeof value.version !== "number" || !Number.isFinite(value.version))
  ) {
    return false;
  }
  if (typeof value.updatedAt !== "string") return false;
  return "data" in value;
}

function isEntityDeleteRefLike(value: unknown): value is EntityDeleteRef {
  if (!isPlainRecord(value)) return false;
  return (
    typeof value.entityType === "string" &&
    isOpenEntityType(value.entityType) &&
    typeof value.entityId === "string" &&
    value.entityId.length > 0
  );
}

function parseAtomicReplicaProjection(value: unknown): AtomicReplicaProjection | undefined {
  if (value === undefined || value === null) return undefined;
  if (!isPlainRecord(value)) {
    throw new Error("Invalid AtomicReplicaProjection in tab RPC payload");
  }
  const puts = value.puts;
  if (puts !== undefined && (!Array.isArray(puts) || !puts.every(isStoredSyncEntityLike))) {
    throw new Error("Invalid AtomicReplicaProjection.puts in tab RPC payload");
  }
  const deletes = value.deletes;
  if (deletes !== undefined && (!Array.isArray(deletes) || !deletes.every(isEntityDeleteRefLike))) {
    throw new Error("Invalid AtomicReplicaProjection.deletes in tab RPC payload");
  }
  const metaUpdate =
    value.metaUpdate !== undefined ? parseReplicaMetaUpdate(value.metaUpdate) : undefined;
  return {
    ...(puts !== undefined ? { puts } : {}),
    ...(deletes !== undefined ? { deletes } : {}),
    ...(metaUpdate !== undefined ? { metaUpdate } : {}),
  };
}

function hasProjectionEntries(projection: AtomicReplicaProjection | undefined): projection is AtomicReplicaProjection {
  if (!projection) return false;
  return (
    (projection.puts !== undefined && projection.puts.length > 0) ||
    (projection.deletes !== undefined && projection.deletes.length > 0) ||
    projection.metaUpdate !== undefined
  );
}

async function executeProjectionInTx(
  tx: SqliteExecutor,
  projection: AtomicReplicaProjection | undefined,
): Promise<Pick<EnqueueWithProjectionResult, "appliedEntities" | "deletedEntities">> {
  if (!hasProjectionEntries(projection)) {
    return { appliedEntities: [], deletedEntities: [] };
  }
  const applyRes = await createTxScopedReplicaStore(tx).applyEntriesMonotonic(
    projection.puts ?? [],
    projection.deletes,
    projection.metaUpdate,
  );
  return {
    appliedEntities: applyRes.appliedEntities,
    deletedEntities: applyRes.deletedEntities,
  };
}

async function executeEnqueueWithProjectionInTx(
  tx: SqliteExecutor,
  parsed: ParsedEnqueueWithProjectionPayload,
): Promise<EnqueueWithProjectionResult> {
  const record = await enqueueWithCompaction(createTxScopedOutboxStore(tx), parsed);
  const delta = await executeProjectionInTx(tx, parsed.projection);
  return {
    record,
    appliedEntities: delta.appliedEntities,
    deletedEntities: delta.deletedEntities,
  };
}

async function executeEnqueueGroupWithProjectionInTx(
  tx: SqliteExecutor,
  parsed: ParsedEnqueueGroupWithProjectionPayload,
): Promise<EnqueueGroupWithProjectionResult> {
  const records =
    parsed.ops.length > 0
      ? await enqueueGroupWithCompaction(createTxScopedOutboxStore(tx), parsed)
      : [];
  const delta = await executeProjectionInTx(tx, parsed.projection);
  return {
    records,
    appliedEntities: delta.appliedEntities,
    deletedEntities: delta.deletedEntities,
  };
}

function parseSyncMutationOp(value: unknown): SyncMutationOp {
  const parsed = syncMutationOpSchema.safeParse(value);
  if (!parsed.success) {
    throw new Error(`Invalid SyncMutationOp in tab RPC payload: ${parsed.error.message}`);
  }
  return parsed.data;
}

function parseOptionalGroupId(value: unknown, label: string): string | undefined {
  if (value === undefined) return undefined;
  try {
    return assertValidSyncGroupId(value, "groupId");
  } catch (err) {
    throw new Error(
      `Invalid ${label} RPC payload: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

function parseMutationBatchAtomicity(
  value: unknown,
  groupId: string | undefined,
  label: string,
): MutationBatchAtomicity {
  if (value === "outline_sequence" && groupId === undefined) return value;
  if (value !== "atomic" && value !== "independent") {
    throw new Error(`Invalid ${label} RPC payload: missing or invalid atomicity`);
  }
  if (value === "independent" && groupId !== undefined) {
    throw new Error(`Invalid ${label} RPC payload: independent batch cannot specify groupId`);
  }
  return value;
}

function parseSingleEnqueuePayload(payload: unknown): ParsedEnqueueMutationPayload {
  if (!isPlainRecord(payload) || typeof payload.clientId !== "string" || payload.clientId.length === 0) {
    throw new Error("Invalid sync.enqueue_mutation RPC payload: missing clientId");
  }
  if (
    typeof payload.nowIso !== "string" ||
    typeof payload.nowMs !== "number" ||
    !Number.isFinite(payload.nowMs)
  ) {
    throw new Error("Invalid sync.enqueue_mutation RPC payload: invalid timestamp");
  }
  const groupId = parseOptionalGroupId(payload.groupId, "sync.enqueue_mutation");
  return {
    clientId: payload.clientId,
    op: parseSyncMutationOp(payload.op),
    ...(groupId !== undefined ? { groupId } : {}),
    nowIso: payload.nowIso,
    nowMs: payload.nowMs,
  };
}

function parseGroupEnqueuePayload(payload: unknown): ParsedEnqueueGroupPayload {
  if (!isPlainRecord(payload) || typeof payload.clientId !== "string" || payload.clientId.length === 0) {
    throw new Error("Invalid sync.enqueue_mutation_group RPC payload: missing clientId");
  }
  if (
    !Array.isArray(payload.ops) ||
    typeof payload.nowIso !== "string" ||
    typeof payload.nowMs !== "number" ||
    !Number.isFinite(payload.nowMs)
  ) {
    throw new Error("Invalid sync.enqueue_mutation_group RPC payload: invalid ops or timestamp");
  }
  const groupId = parseOptionalGroupId(payload.groupId, "sync.enqueue_mutation_group");
  const atomicity = parseMutationBatchAtomicity(
    payload.atomicity,
    groupId,
    "sync.enqueue_mutation_group",
  );
  if (atomicity === "outline_sequence" && payload.ops.length === 0) {
    throw new Error("Invalid outline sequence: missing operations");
  }
  return {
    clientId: payload.clientId,
    ops: payload.ops.map((item) => parseSyncMutationOp(item)),
    atomicity,
    ...(groupId !== undefined ? { groupId } : {}),
    nowIso: payload.nowIso,
    nowMs: payload.nowMs,
  };
}

/**
 * Default Leader-side transaction handler for `BrowserTabRpcHost`.
 * Executes inside `runWithRpcDedup`'s exclusive SQLite transaction without opening nested `BEGIN IMMEDIATE`.
 */
export async function executeDefaultWebTabRpcMutationInTx(
  tx: SqliteExecutor,
  request: TabMutationRpcRequest,
): Promise<unknown> {
  switch (request.op) {
    case "sync.enqueue_mutation": {
      const parsed = parseSingleEnqueuePayload(request.payload);
      return enqueueWithCompaction(createTxScopedOutboxStore(tx), parsed);
    }
    case "sync.enqueue_mutation_group": {
      const parsed = parseGroupEnqueuePayload(request.payload);
      return enqueueGroupWithCompaction(createTxScopedOutboxStore(tx), parsed);
    }
    case "sync.enqueue_with_projection": {
      const base = parseSingleEnqueuePayload(request.payload);
      const projection = isPlainRecord(request.payload)
        ? parseAtomicReplicaProjection(request.payload.projection)
        : undefined;
      return executeEnqueueWithProjectionInTx(tx, { ...base, projection });
    }
    case "sync.enqueue_group_with_projection": {
      const base = parseGroupEnqueuePayload(request.payload);
      const projection = isPlainRecord(request.payload)
        ? parseAtomicReplicaProjection(request.payload.projection)
        : undefined;
      return executeEnqueueGroupWithProjectionInTx(tx, { ...base, projection });
    }
    case "outbox.enqueue": {
      const rawRecord = isPlainRecord(request.payload) ? request.payload.record : undefined;
      if (!isOutboxMutationRecordLike(rawRecord)) {
        throw new Error("Invalid outbox.enqueue RPC payload: expected OutboxMutationRecord");
      }
      const clientSeq =
        rawRecord.clientSeq > 0 ? rawRecord.clientSeq : await nextClientSeqSql(tx);
      const nextRecord: OutboxMutationRecord = {
        ...rawRecord,
        clientSeq,
        dependsOn: rawRecord.dependsOn ?? [],
        nextRetryAt: rawRecord.nextRetryAt ?? 0,
      };
      await upsertOutboxMutationSql(tx, nextRecord);
      return nextRecord;
    }
    case "outbox.next_client_seq":
      return { clientSeq: await nextClientSeqSql(tx) };
    default:
      throw new Error(`Unsupported Web tab RPC mutation op "${request.op}"`);
  }
}

async function runForwardWithSelfPromotionFallback<TPayload, TResult>(args: {
  readonly tabRpcClient: BrowserTabRpcClient;
  readonly executor: SqliteExecutor;
  readonly writerGeneration: number;
  readonly getActiveSessionGeneration: () => number;
  readonly assertWriteAllowed: () => void;
  readonly isSelfLeader: () => boolean;
  readonly rpcOp: string;
  readonly payload: TPayload;
  readonly requestId: string;
  readonly sentAtMs: number;
  readonly executeLocalInTx: (tx: SqliteExecutor) => Promise<TResult>;
  readonly onCommitted?: (() => void) | undefined;
}): Promise<TResult> {
  try {
    const response = await args.tabRpcClient.mutate<TPayload, TResult>(
      args.rpcOp,
      args.payload,
      { requestId: args.requestId, sentAtMs: args.sentAtMs },
    );
    return response.result;
  } catch (error) {
    if (error instanceof SqliteRpcError || !args.isSelfLeader()) {
      throw error;
    }
    // Fail closed before touching bare SQLite if the session generation advanced or revoked.
    args.assertWriteAllowed();
    // If Web Locks promoted this tab while retries were draining, execute directly through
    // `runWithRpcDedup` with the exact same `requestId` so partial/crashed Leader commits stay idempotent.
    const dedupRes = await runWithRpcDedup(args.executor, {
      requestId: args.requestId,
      sessionGeneration: args.writerGeneration,
      sentAtMs: args.sentAtMs,
      activeSessionGeneration: args.getActiveSessionGeneration(),
      execute: args.executeLocalInTx,
    });
    args.onCommitted?.();
    return dedupRes.result;
  }
}

export function createWebTabRpcForwarder(args: {
  readonly tabRpcClient: BrowserTabRpcClient;
  readonly executor: SqliteExecutor;
  readonly writerGeneration: number;
  readonly getActiveSessionGeneration: () => number;
  readonly assertWriteAllowed: () => void;
  readonly isSelfLeader: () => boolean;
  readonly onCommitted?: (() => void) | undefined;
}): SyncTabRpcForwarder {
  return {
    enqueueMutation: (input) => {
      const requestId = input.requestId ?? generateWebRpcRequestId();
      return runForwardWithSelfPromotionFallback({
        tabRpcClient: args.tabRpcClient,
        executor: args.executor,
        writerGeneration: args.writerGeneration,
        getActiveSessionGeneration: args.getActiveSessionGeneration,
        assertWriteAllowed: args.assertWriteAllowed,
        isSelfLeader: args.isSelfLeader,
        rpcOp: "sync.enqueue_mutation",
        payload: input,
        requestId,
        sentAtMs: input.nowMs,
        executeLocalInTx: (tx) => enqueueWithCompaction(createTxScopedOutboxStore(tx), input),
        onCommitted: args.onCommitted,
      });
    },
    enqueueMutationGroup: (input) => {
      const requestId = input.requestId ?? generateWebRpcRequestId();
      const groupId = parseOptionalGroupId(input.groupId, "sync.enqueue_mutation_group");
      const rpcPayload = { ...input, atomicity: "atomic" as const, ...(groupId !== undefined ? { groupId } : {}) };
      return runForwardWithSelfPromotionFallback({
        tabRpcClient: args.tabRpcClient,
        executor: args.executor,
        writerGeneration: args.writerGeneration,
        getActiveSessionGeneration: args.getActiveSessionGeneration,
        assertWriteAllowed: args.assertWriteAllowed,
        isSelfLeader: args.isSelfLeader,
        rpcOp: "sync.enqueue_mutation_group",
        payload: rpcPayload,
        requestId,
        sentAtMs: input.nowMs,
        executeLocalInTx: (tx) => enqueueGroupWithCompaction(createTxScopedOutboxStore(tx), rpcPayload),
        onCommitted: args.onCommitted,
      });
    },
    enqueueMutationWithProjection: (input) => {
      const requestId = input.requestId ?? generateWebRpcRequestId();
      return runForwardWithSelfPromotionFallback({
        tabRpcClient: args.tabRpcClient,
        executor: args.executor,
        writerGeneration: args.writerGeneration,
        getActiveSessionGeneration: args.getActiveSessionGeneration,
        assertWriteAllowed: args.assertWriteAllowed,
        isSelfLeader: args.isSelfLeader,
        rpcOp: "sync.enqueue_with_projection",
        payload: input,
        requestId,
        sentAtMs: input.nowMs,
        executeLocalInTx: (tx) => executeEnqueueWithProjectionInTx(tx, input),
        onCommitted: args.onCommitted,
      });
    },
    enqueueMutationGroupWithProjection: (input) => {
      const requestId = input.requestId ?? generateWebRpcRequestId();
      const groupId = parseOptionalGroupId(input.groupId, "sync.enqueue_group_with_projection");
      parseMutationBatchAtomicity(
        input.atomicity,
        groupId,
        "sync.enqueue_group_with_projection",
      );
      return runForwardWithSelfPromotionFallback({
        tabRpcClient: args.tabRpcClient,
        executor: args.executor,
        writerGeneration: args.writerGeneration,
        getActiveSessionGeneration: args.getActiveSessionGeneration,
        assertWriteAllowed: args.assertWriteAllowed,
        isSelfLeader: args.isSelfLeader,
        rpcOp: "sync.enqueue_group_with_projection",
        payload: input,
        requestId,
        sentAtMs: input.nowMs,
        executeLocalInTx: (tx) => executeEnqueueGroupWithProjectionInTx(tx, input),
        onCommitted: args.onCommitted,
      });
    },
  };
}
