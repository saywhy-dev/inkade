import { isSqlitePlainRecord, parseJsonUnknown } from "../sqlite/tx.ts";
import type {
  SqliteBatchStatement,
  SqliteIntegrityCheckResult,
  SqliteJournalMode,
  SqlitePragmaSnapshot,
  SqliteStatementResult,
  SqliteSynchronousMode,
} from "../types/index.ts";

export type BrowserVfsKind = "opfs" | "idb" | "memory";
export type BrowserWasmKind = "sync" | "async" | "custom";

export interface BrowserSqliteDriverInfo {
  readonly namespace: string;
  readonly sessionGeneration: number;
  readonly vfsKind: BrowserVfsKind;
  readonly wasmKind: BrowserWasmKind;
  readonly journalMode: string;
  readonly pragmas: SqlitePragmaSnapshot;
  readonly fallbackReason: string | null;
  readonly sqliteVersion: string;
  readonly sqliteFilename: string;
}

export interface OutboxMutationDiagnosticSummary {
  readonly mutationId: string;
  readonly entityId: string;
  readonly entityType: string;
  readonly opKind: string;
  readonly partitionKey: string;
  readonly clientSeq: number;
  readonly status: string;
  readonly updatedAt: string;
  readonly byteSize: number;
  readonly attachmentIds: readonly string[];
  readonly referencedIds: readonly string[];
}

export interface PendingBlobDiagnosticSummary {
  readonly attachmentId: string;
  readonly documentId: string | null;
  readonly status: string;
  readonly byteSize: number;
  readonly blobStorageRef: string | null;
  readonly orphanedAt: string | null;
}

export interface RpcDedupDiagnosticSummary {
  readonly requestId: string;
  readonly sessionGeneration: number;
  readonly createdAt: number;
}

export interface SqlitePageStats {
  readonly pageSize: number;
  readonly pageCount: number;
  readonly freelistCount: number;
}

export interface BrowserSqliteDiagnosticsSnapshot {
  readonly namespace: string;
  readonly vfsKind: BrowserVfsKind;
  readonly wasmKind: BrowserWasmKind;
  readonly journalMode: string;
  readonly fallbackReason: string | null;
  readonly pragmas: SqlitePragmaSnapshot;
  readonly pageStats: SqlitePageStats;
  readonly counts: {
    readonly outboxMutations: number;
    readonly deadLetters: number;
    readonly pendingBlobs: number;
    readonly externalBlobs: number;
    readonly entities: number;
    readonly rpcDedup: number;
  };
  readonly outboxMutations: readonly OutboxMutationDiagnosticSummary[];
  readonly pendingBlobs: readonly PendingBlobDiagnosticSummary[];
  readonly rpcDedup: readonly RpcDedupDiagnosticSummary[];
  readonly syncMeta: {
    readonly syncEpoch: string | null;
    readonly lastSeq: number;
    readonly bootstrapComplete: boolean;
    readonly bootstrapPhase: string;
    readonly protocolVersion: number | null;
    readonly workspaceSchemaVersion: number | null;
  } | null;
  readonly sqliteFilename: string;
}

export interface DestroyNamespaceResult {
  readonly ok: boolean;
  readonly namespace: string;
  readonly sessionGeneration: number;
  readonly deletedOpfsFiles: readonly string[];
  readonly deletedExternalBlobDir: boolean;
  readonly deletedIdbDatabases: readonly string[];
  readonly deletedAttachmentCache: boolean;
  readonly errors: readonly string[];
}

export interface BrowserSqliteOpenOptions {
  readonly namespace: string;
  readonly sessionGeneration?: number | undefined;
  readonly preferredVfs?: "auto" | "opfs" | "idb" | undefined;
  readonly fallbackReason?: string | undefined;
  readonly journalMode?: SqliteJournalMode | undefined;
  readonly synchronous?: SqliteSynchronousMode | undefined;
  readonly cacheSizeKiB?: number | undefined;
  readonly syncWasmUrl?: string | undefined;
  readonly asyncWasmUrl?: string | undefined;
  readonly locateSyncWasm?: ((file: string) => string) | undefined;
  readonly locateAsyncWasm?: ((file: string) => string) | undefined;
}

export interface WorkerRpcPortLike {
  onmessage: ((event: { readonly data: unknown }) => void) | null;
  postMessage(message: unknown): void;
  start?(): void;
  close?(): void;
}

export type WorkerRequestMessage =
  | { readonly id: number; readonly kind: "open"; readonly options: BrowserSqliteOpenOptions }
  | { readonly id: number; readonly kind: "exec"; readonly sql: string; readonly txId?: string | undefined }
  | {
      readonly id: number;
      readonly kind: "run";
      readonly sql: string;
      readonly params?: readonly unknown[] | undefined;
      readonly txId?: string | undefined;
    }
  | {
      readonly id: number;
      readonly kind: "get";
      readonly sql: string;
      readonly params?: readonly unknown[] | undefined;
      readonly txId?: string | undefined;
    }
  | {
      readonly id: number;
      readonly kind: "all";
      readonly sql: string;
      readonly params?: readonly unknown[] | undefined;
      readonly txId?: string | undefined;
    }
  | {
      readonly id: number;
      readonly kind: "batch";
      readonly statements: readonly SqliteBatchStatement[];
      readonly txId?: string | undefined;
    }
  | { readonly id: number; readonly kind: "tx_begin" }
  | { readonly id: number; readonly kind: "tx_commit"; readonly txId: string }
  | { readonly id: number; readonly kind: "tx_rollback"; readonly txId: string }
  | { readonly id: number; readonly kind: "tx_abort_active"; readonly reason?: string | undefined }
  | { readonly id: number; readonly kind: "incremental_vacuum"; readonly pages?: number | undefined }
  | { readonly id: number; readonly kind: "integrity_check" }
  | { readonly id: number; readonly kind: "inspect_diagnostics" }
  | {
      readonly id: number;
      readonly kind: "destroy_namespace";
      readonly namespace: string;
      readonly sessionGeneration: number;
    }
  | { readonly id: number; readonly kind: "close" }
  | { readonly id: number; readonly kind: "reopen"; readonly options?: BrowserSqliteOpenOptions | undefined };

export interface SerializedRpcError {
  readonly name: string;
  readonly message: string;
  readonly code?: string | undefined;
}

export type WorkerResponseMessage =
  | { readonly id: number; readonly ok: true; readonly result: unknown }
  | { readonly id: number; readonly ok: false; readonly error: SerializedRpcError };

export type WorkerSqlStatementResult = SqliteStatementResult;
export type WorkerIntegrityResult = SqliteIntegrityCheckResult;

/**
 * Creates a bidirectional in-memory `WorkerRpcPortLike` pair matching Web `MessageChannel`
 * asynchronous delivery semantics for Node/Bun testing without DOM Workers.
 */
export interface OutboxDiagnosticRow {
  readonly mutation_id: string;
  readonly client_seq: number;
  readonly partition_key: string;
  readonly op_json: string;
  readonly status: string;
  readonly updated_at: string;
}

const SAFE_DIAGNOSTIC_ID_RE = /^[A-Za-z0-9:_-]{1,128}$/;
const ATTACHMENT_ID_KEYS = ["blobId", "coverBlobId"] as const;
const REF_ID_KEYS = [
  "documentId",
  "targetId",
  "spaceId",
  "scopeId",
  "projectId",
  "parentId",
  "parentTaskId",
  "milestoneId",
  "nodeId",
  "parentNodeId",
  "annotationId",
  "noteNodeId",
  "srcId",
  "dstId",
  "sourceRefId",
  "guidanceDocId",
  "descriptionDocId",
  "fallbackStateId",
] as const;
const OP_SUB_RECORD_KEYS = ["payload", "patch", "transitionParams", "input"] as const;

function resolvePartitionParts(partitionKey: string): {
  readonly entityType: string;
  readonly entityId: string;
} {
  const colonIdx = partitionKey.indexOf(":");
  if (colonIdx <= 0) {
    return {
      entityType: "unknown",
      entityId: colonIdx === 0 ? partitionKey.slice(1) : partitionKey,
    };
  }
  const prefix = partitionKey.slice(0, colonIdx);
  return {
    entityType: prefix === "doc" ? "document" : prefix,
    entityId: partitionKey.slice(colonIdx + 1),
  };
}

function addSafeId(target: Set<string>, value: unknown): void {
  if (typeof value === "string" && SAFE_DIAGNOSTIC_ID_RE.test(value)) {
    target.add(value);
  }
}

function scanSafeIdsRecord(
  rec: Readonly<Record<string, unknown>>,
  attachments: Set<string>,
  refs: Set<string>,
): void {
  for (const key of ATTACHMENT_ID_KEYS) addSafeId(attachments, rec[key]);
  if (Array.isArray(rec.referencedAttachmentIds)) {
    for (const id of rec.referencedAttachmentIds) addSafeId(attachments, id);
  }
  for (const key of REF_ID_KEYS) addSafeId(refs, rec[key]);
  if (isSqlitePlainRecord(rec.embeddedEntity)) {
    addSafeId(refs, rec.embeddedEntity.entityId);
  }
}

function resolveDiagnosticEntityType(
  parsed: Readonly<Record<string, unknown>>,
  opKind: string,
  fallbackType: string,
): string {
  if (typeof parsed.entityType === "string") return parsed.entityType;
  if (opKind === "prose.patch" || opKind === "outline.batch" || opKind === "daily.append") {
    return "document";
  }
  if (opKind === "relation.mutate" && typeof parsed.relation === "string") {
    return parsed.relation;
  }
  return fallbackType;
}

export function summarizeOutboxDiagnosticRow(
  row: OutboxDiagnosticRow,
): OutboxMutationDiagnosticSummary {
  const partition = resolvePartitionParts(row.partition_key);
  let opKind = "unknown";
  let entityType = partition.entityType;
  let entityId = partition.entityId;
  const attachments = new Set<string>();
  const refs = new Set<string>();
  try {
    const parsed = parseJsonUnknown(row.op_json);
    if (isSqlitePlainRecord(parsed)) {
      if (typeof parsed.op === "string") opKind = parsed.op;
      if (typeof parsed.documentId === "string") entityId = parsed.documentId;
      else if (typeof parsed.entityId === "string") entityId = parsed.entityId;
      entityType = resolveDiagnosticEntityType(parsed, opKind, entityType);
      scanSafeIdsRecord(parsed, attachments, refs);
      for (const subKey of OP_SUB_RECORD_KEYS) {
        const sub = parsed[subKey];
        if (isSqlitePlainRecord(sub)) scanSafeIdsRecord(sub, attachments, refs);
      }
      if (Array.isArray(parsed.operations)) {
        for (const item of parsed.operations) {
          if (isSqlitePlainRecord(item)) {
            addSafeId(refs, item.id);
            addSafeId(refs, item.parentId);
            if (isSqlitePlainRecord(item.embeddedEntity)) {
              addSafeId(refs, item.embeddedEntity.entityId);
            }
          }
        }
      }
    }
  } catch {
    // intentional-fallback: keep partition fallback if malformed op_json is encountered during diagnostics.
  }
  for (const attId of attachments) refs.add(attId);
  refs.delete(entityId);
  return {
    mutationId: row.mutation_id,
    entityId,
    entityType,
    opKind,
    partitionKey: row.partition_key,
    clientSeq: row.client_seq,
    status: row.status,
    updatedAt: row.updated_at,
    byteSize: row.op_json.length,
    attachmentIds: [...attachments].sort(),
    referencedIds: [...refs].sort(),
  };
}

export function createInMemoryWorkerPortPair(): {
  readonly clientPort: WorkerRpcPortLike;
  readonly workerPort: WorkerRpcPortLike;
} {
  let clientClosed = false;
  let workerClosed = false;

  const clientPort: WorkerRpcPortLike = {
    onmessage: null,
    postMessage(message: unknown) {
      if (clientClosed || workerClosed) return;
      queueMicrotask(() => {
        if (!workerClosed) {
          workerPort.onmessage?.({ data: message });
        }
      });
    },
    close() {
      clientClosed = true;
      clientPort.onmessage = null;
    },
  };

  const workerPort: WorkerRpcPortLike = {
    onmessage: null,
    postMessage(message: unknown) {
      if (clientClosed || workerClosed) return;
      queueMicrotask(() => {
        if (!clientClosed) {
          clientPort.onmessage?.({ data: message });
        }
      });
    },
    close() {
      workerClosed = true;
      workerPort.onmessage = null;
    },
  };

  return { clientPort, workerPort };
}
