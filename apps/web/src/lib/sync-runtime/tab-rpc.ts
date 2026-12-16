import { isPlainRecord, type SyncMutationOp } from "@inkade/core";
import {
  enqueueGroupWithCompaction,
  enqueueWithCompaction,
  type OutboxMutationRecord,
  type SqliteExecutor,
  type SyncTabRpcForwarder,
} from "@inkade/sync-engine";
import { type BrowserTabRpcClient, type TabMutationRpcRequest } from "@inkade/sync-engine/browser";
import {
  createTxScopedOutboxStore,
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

function isOutboxMutationRecordLike(value: unknown): value is OutboxMutationRecord {
  if (!isPlainRecord(value)) return false;
  return (
    typeof value.mutationId === "string" &&
    typeof value.clientId === "string" &&
    typeof value.clientSeq === "number" &&
    typeof value.partitionKey === "string" &&
    Array.isArray(value.dependsOn) &&
    isPlainRecord(value.op) &&
    typeof value.status === "string" &&
    typeof value.retryCount === "number" &&
    typeof value.nextRetryAt === "number" &&
    typeof value.createdAt === "string" &&
    typeof value.updatedAt === "string"
  );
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
  readonly groupId?: string | undefined;
  readonly nowIso: string;
  readonly nowMs: number;
}

function parseSyncMutationOp(value: unknown): SyncMutationOp {
  if (!isPlainRecord(value) || typeof value.op !== "string") {
    throw new Error("Invalid SyncMutationOp in tab RPC payload");
  }
  const opValue: unknown = value;
  return opValue as SyncMutationOp;
}

function parseSingleEnqueuePayload(payload: unknown): ParsedEnqueueMutationPayload {
  if (!isPlainRecord(payload) || typeof payload.clientId !== "string") {
    throw new Error("Invalid sync.enqueue_mutation RPC payload: missing clientId");
  }
  if (typeof payload.nowIso !== "string" || typeof payload.nowMs !== "number") {
    throw new Error("Invalid sync.enqueue_mutation RPC payload: missing timestamp");
  }
  return {
    clientId: payload.clientId,
    op: parseSyncMutationOp(payload.op),
    ...(typeof payload.groupId === "string" ? { groupId: payload.groupId } : {}),
    nowIso: payload.nowIso,
    nowMs: payload.nowMs,
  };
}

function parseGroupEnqueuePayload(payload: unknown): ParsedEnqueueGroupPayload {
  if (!isPlainRecord(payload) || typeof payload.clientId !== "string") {
    throw new Error("Invalid sync.enqueue_mutation_group RPC payload: missing clientId");
  }
  if (
    !Array.isArray(payload.ops) ||
    typeof payload.nowIso !== "string" ||
    typeof payload.nowMs !== "number"
  ) {
    throw new Error("Invalid sync.enqueue_mutation_group RPC payload: invalid ops or timestamp");
  }
  return {
    clientId: payload.clientId,
    ops: payload.ops.map((item) => parseSyncMutationOp(item)),
    ...(typeof payload.groupId === "string" ? { groupId: payload.groupId } : {}),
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
    case "outbox.enqueue": {
      const rawRecord = isPlainRecord(request.payload) ? request.payload.record : undefined;
      if (!isOutboxMutationRecordLike(rawRecord)) {
        throw new Error("Invalid outbox.enqueue RPC payload: expected OutboxMutationRecord");
      }
      const clientSeq =
        rawRecord.clientSeq > 0 ? rawRecord.clientSeq : await nextClientSeqSql(tx);
      const nextRecord: OutboxMutationRecord =
        clientSeq === rawRecord.clientSeq ? rawRecord : { ...rawRecord, clientSeq };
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
    // If Web Locks promoted this tab while retries were draining, execute directly through
    // `runWithRpcDedup` with the exact same `requestId` so partial/crashed Leader commits stay idempotent.
    const dedupRes = await runWithRpcDedup(args.executor, {
      requestId: args.requestId,
      sessionGeneration: args.writerGeneration,
      sentAtMs: args.sentAtMs,
      activeSessionGeneration: args.writerGeneration,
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
      return runForwardWithSelfPromotionFallback({
        tabRpcClient: args.tabRpcClient,
        executor: args.executor,
        writerGeneration: args.writerGeneration,
        isSelfLeader: args.isSelfLeader,
        rpcOp: "sync.enqueue_mutation_group",
        payload: input,
        requestId,
        sentAtMs: input.nowMs,
        executeLocalInTx: (tx) => enqueueGroupWithCompaction(createTxScopedOutboxStore(tx), input),
        onCommitted: args.onCommitted,
      });
    },
  };
}
