import type { AttachmentId, SyncEntityType } from "@inkade/core";
import Dexie, { type Table } from "dexie";
import type {
  AutoMergeReviewRecord,
  ClientAliasMapping,
  DeadLetterRecord,
  LocalOutboxStore,
  LocalPendingBlobRecord,
  OutboxEscapeBundle,
  OutboxMutationRecord,
  OutboxMutationStatus,
  OutboxTxContext,
  SyncDiagnosticEntry,
} from "../types.ts";
import {
  attachDexieLifecycleHandlers,
  attachStrictDurabilityMiddleware,
  buildDexieOptions,
  toUint8Array,
  uint8ArrayToBase64,
  type DexieStoreOptions,
} from "./dexie-options.ts";

export const OUTBOX_DB_PREFIX = "inkade_outbox_" as const;
export const MAX_SYNC_DIAGNOSTICS_ENTRIES = 50 as const;

const PENDING_OUTBOX_STATUSES: readonly OutboxMutationStatus[] = [
  "pending",
  "in_flight",
  "conflict",
  "blocked_by_dependency",
];

interface DiagnosticRow extends SyncDiagnosticEntry {
  readonly seq?: number;
}

interface OutboxMetaRow {
  readonly key: "clientSeq";
  readonly value: number;
}

export function buildOutboxDatabaseName(namespace: string): string {
  return `${OUTBOX_DB_PREFIX}${namespace}`;
}

class OutboxDexieDb extends Dexie {
  declare outboxMutations: Table<OutboxMutationRecord, string>;
  declare deadLetters: Table<DeadLetterRecord, string>;
  declare localPendingBlobs: Table<LocalPendingBlobRecord, AttachmentId>;
  declare syncDiagnosticsLog: Table<DiagnosticRow, number>;
  declare mergeReviews: Table<AutoMergeReviewRecord, string>;
  declare clientAliases: Table<ClientAliasMapping, [SyncEntityType, string]>;
  declare outboxMeta: Table<OutboxMetaRow, "clientSeq">;

  constructor(dbName: string, options: DexieStoreOptions | undefined) {
    super(dbName, buildDexieOptions(options, "strict"));
    this.version(1).stores({
      outbox_mutations:
        "mutationId, clientSeq, status, partitionKey, [partitionKey+clientSeq], nextRetryAt",
      dead_letters: "mutationId, failedAt, partitionKey",
      local_pending_blobs: "attachmentId, documentId, status, orphanedAt, createdAt",
      sync_diagnostics_log: "++seq, id, timestamp, phase",
      merge_reviews: "id, documentId, dismissed, mergedAt",
      client_aliases: "[entityType+clientEntityId], entityType, canonicalEntityId",
      outbox_meta: "key",
    });

    this.outboxMutations = this.table<OutboxMutationRecord, string>("outbox_mutations");
    this.deadLetters = this.table<DeadLetterRecord, string>("dead_letters");
    this.localPendingBlobs = this.table<LocalPendingBlobRecord, AttachmentId>(
      "local_pending_blobs",
    );
    this.syncDiagnosticsLog = this.table<DiagnosticRow, number>("sync_diagnostics_log");
    this.mergeReviews = this.table<AutoMergeReviewRecord, string>("merge_reviews");
    this.clientAliases = this.table<ClientAliasMapping, [SyncEntityType, string]>(
      "client_aliases",
    );
    this.outboxMeta = this.table<OutboxMetaRow, "clientSeq">("outbox_meta");

    attachStrictDurabilityMiddleware(this);
    attachDexieLifecycleHandlers(this, options);
  }
}

function compareMutationsBySeq(a: OutboxMutationRecord, b: OutboxMutationRecord): number {
  if (a.clientSeq !== b.clientSeq) {
    return a.clientSeq - b.clientSeq;
  }
  if (a.mutationId < b.mutationId) return -1;
  if (a.mutationId > b.mutationId) return 1;
  return 0;
}

function stripDiagnosticSeq(row: DiagnosticRow): SyncDiagnosticEntry {
  const { seq: _seq, ...rest } = row;
  return rest;
}

/**
 * Physical Dexie Outbox database (`inkade_outbox_${namespace}`).
 * Never auto-deleted during replica self-heal or quota degradation.
 */
export class DexieOutboxStore implements LocalOutboxStore {
  readonly namespace: string;
  readonly dbName: string;
  private readonly db: OutboxDexieDb;

  constructor(namespace: string, options?: DexieStoreOptions) {
    this.namespace = namespace;
    this.dbName = buildOutboxDatabaseName(namespace);
    this.db = new OutboxDexieDb(this.dbName, options);
  }

  async open(): Promise<void> {
    await this.db.open();
  }

  isOpen(): boolean {
    return this.db.isOpen();
  }

  async enqueue(record: OutboxMutationRecord): Promise<void> {
    await this.db.transaction("rw", [this.db.outboxMutations], async () => {
      await this.db.outboxMutations.put(record);
    });
  }

  async listMutations(filter?: {
    readonly status?: OutboxMutationStatus | readonly OutboxMutationStatus[] | undefined;
    readonly partitionKey?: string | undefined;
  }): Promise<OutboxMutationRecord[]> {
    const statusFilter = filter?.status;
    const statusSet =
      statusFilter === undefined
        ? null
        : new Set(Array.isArray(statusFilter) ? statusFilter : [statusFilter]);

    if (filter?.partitionKey !== undefined) {
      const rows = await this.db.outboxMutations
        .where("[partitionKey+clientSeq]")
        .between([filter.partitionKey, Dexie.minKey], [filter.partitionKey, Dexie.maxKey])
        .toArray();
      const filtered = statusSet === null ? rows : rows.filter((row) => statusSet.has(row.status));
      return filtered.sort(compareMutationsBySeq);
    }

    const rows =
      statusSet === null
        ? await this.db.outboxMutations.orderBy("clientSeq").toArray()
        : await this.db.outboxMutations
            .orderBy("clientSeq")
            .filter((row) => statusSet.has(row.status))
            .toArray();
    return rows.sort(compareMutationsBySeq);
  }

  async getMutation(mutationId: string): Promise<OutboxMutationRecord | null> {
    const row = await this.db.outboxMutations.get(mutationId);
    return row ?? null;
  }

  async updateMutation(
    mutationId: string,
    updater: (prev: OutboxMutationRecord) => OutboxMutationRecord,
  ): Promise<OutboxMutationRecord | null> {
    return this.db.transaction("rw", [this.db.outboxMutations], async () => {
      const prev = await this.db.outboxMutations.get(mutationId);
      if (prev === undefined) {
        return null;
      }
      const next = updater(prev);
      await this.db.outboxMutations.put(next);
      return next;
    });
  }

  async runAtomicOutboxTx<T>(fn: (tx: OutboxTxContext) => Promise<T>): Promise<T> {
    return this.db.transaction(
      "rw",
      [
        this.db.outboxMutations,
        this.db.deadLetters,
        this.db.clientAliases,
        this.db.mergeReviews,
      ],
      async () => {
        const txCtx: OutboxTxContext = {
          getAllMutations: () =>
            this.db.outboxMutations
              .orderBy("clientSeq")
              .toArray()
              .then((rows) => rows.sort(compareMutationsBySeq)),
          putMutation: (record) =>
            this.db.outboxMutations.put(record).then(() => undefined),
          deleteMutation: (mutationId) =>
            this.db.outboxMutations.delete(mutationId),
          putDeadLetter: (record) =>
            this.db.deadLetters.put(record).then(() => undefined),
          deleteDeadLetter: (mutationId) =>
            this.db.deadLetters.delete(mutationId),
          putAlias: (entityType, clientEntityId, canonicalEntityId) =>
            this.db.clientAliases
              .put({ entityType, clientEntityId, canonicalEntityId })
              .then(() => undefined),
          putMergeReview: (review) =>
            this.db.mergeReviews.put(review).then(() => undefined),
        };
        return fn(txCtx);
      },
    );
  }

  async listDeadLetters(): Promise<DeadLetterRecord[]> {
    return this.db.deadLetters.orderBy("failedAt").toArray();
  }

  async putDeadLetter(record: DeadLetterRecord): Promise<void> {
    await this.db.transaction("rw", [this.db.deadLetters], async () => {
      await this.db.deadLetters.put(record);
    });
  }

  async deleteDeadLetter(mutationId: string): Promise<void> {
    await this.db.transaction("rw", [this.db.deadLetters], async () => {
      await this.db.deadLetters.delete(mutationId);
    });
  }

  async putPendingBlob(blob: LocalPendingBlobRecord): Promise<void> {
    await this.db.transaction("rw", [this.db.localPendingBlobs], async () => {
      await this.db.localPendingBlobs.put(blob);
    });
  }

  async getPendingBlob(attachmentId: AttachmentId): Promise<LocalPendingBlobRecord | null> {
    const row = await this.db.localPendingBlobs.get(attachmentId);
    return row ?? null;
  }

  async listPendingBlobs(): Promise<LocalPendingBlobRecord[]> {
    return this.db.localPendingBlobs.orderBy("createdAt").toArray();
  }

  async updatePendingBlob(
    attachmentId: AttachmentId,
    patch: Partial<LocalPendingBlobRecord>,
  ): Promise<void> {
    await this.db.transaction("rw", [this.db.localPendingBlobs], async () => {
      const existing = await this.db.localPendingBlobs.get(attachmentId);
      if (existing === undefined) {
        return;
      }
      await this.db.localPendingBlobs.put({
        ...existing,
        ...patch,
        attachmentId: existing.attachmentId,
      });
    });
  }

  async deletePendingBlob(attachmentId: AttachmentId): Promise<void> {
    await this.db.transaction("rw", [this.db.localPendingBlobs], async () => {
      await this.db.localPendingBlobs.delete(attachmentId);
    });
  }

  async appendDiagnostic(entry: SyncDiagnosticEntry): Promise<void> {
    await this.db.transaction("rw", [this.db.syncDiagnosticsLog], async () => {
      await this.db.syncDiagnosticsLog.add({ ...entry });
      const total = await this.db.syncDiagnosticsLog.count();
      if (total > MAX_SYNC_DIAGNOSTICS_ENTRIES) {
        const excess = total - MAX_SYNC_DIAGNOSTICS_ENTRIES;
        const oldestKeys = await this.db.syncDiagnosticsLog
          .orderBy("seq")
          .limit(excess)
          .primaryKeys();
        await this.db.syncDiagnosticsLog.bulkDelete(oldestKeys);
      }
    });
  }

  /**
   * Returns up to 50 retained diagnostics ordered newest-first (`seq DESC`).
   */
  async listDiagnostics(): Promise<SyncDiagnosticEntry[]> {
    const rows = await this.db.syncDiagnosticsLog
      .orderBy("seq")
      .reverse()
      .limit(MAX_SYNC_DIAGNOSTICS_ENTRIES)
      .toArray();
    return rows.map(stripDiagnosticSeq);
  }

  async putMergeReview(review: AutoMergeReviewRecord): Promise<void> {
    await this.db.transaction("rw", [this.db.mergeReviews], async () => {
      await this.db.mergeReviews.put(review);
    });
  }

  async listMergeReviews(): Promise<AutoMergeReviewRecord[]> {
    return this.db.mergeReviews.orderBy("mergedAt").reverse().toArray();
  }

  async dismissMergeReview(reviewId: string): Promise<void> {
    await this.db.transaction("rw", [this.db.mergeReviews], async () => {
      const existing = await this.db.mergeReviews.get(reviewId);
      if (existing === undefined) {
        return;
      }
      await this.db.mergeReviews.put({ ...existing, dismissed: true });
    });
  }

  async putAlias(
    entityType: SyncEntityType,
    clientEntityId: string,
    canonicalEntityId: string,
  ): Promise<void> {
    await this.db.transaction("rw", [this.db.clientAliases], async () => {
      await this.db.clientAliases.put({
        entityType,
        clientEntityId,
        canonicalEntityId,
      });
    });
  }

  async listAliases(): Promise<readonly ClientAliasMapping[]> {
    return this.db.clientAliases.toArray();
  }

  async nextClientSeq(): Promise<number> {
    return this.db.transaction("rw", [this.db.outboxMeta], async () => {
      const existing = await this.db.outboxMeta.get("clientSeq");
      const next = (existing?.value ?? 0) + 1;
      await this.db.outboxMeta.put({ key: "clientSeq", value: next });
      return next;
    });
  }

  async getPendingCount(): Promise<number> {
    return this.db.outboxMutations
      .where("status")
      .anyOf([...PENDING_OUTBOX_STATUSES])
      .count();
  }

  async exportEscapeBundle(): Promise<OutboxEscapeBundle> {
    return this.db.transaction(
      "r",
      [this.db.outboxMutations, this.db.deadLetters, this.db.localPendingBlobs],
      async () => {
        const [mutations, deadLetters, blobs] = await Promise.all([
          this.db.outboxMutations.orderBy("clientSeq").toArray(),
          this.db.deadLetters.orderBy("failedAt").toArray(),
          this.db.localPendingBlobs.orderBy("createdAt").toArray(),
        ]);
        const pendingBlobs = blobs.map((blob) => {
          const { bytes, ...rest } = blob;
          return {
            ...rest,
            base64: uint8ArrayToBase64(toUint8Array(bytes)),
          };
        });
        return {
          exportedAt: new Date().toISOString(),
          namespace: this.namespace,
          mutations: mutations.sort(compareMutationsBySeq),
          deadLetters,
          pendingBlobs,
        };
      },
    );
  }

  async clearAll(): Promise<void> {
    await this.db.transaction(
      "rw",
      [
        this.db.outboxMutations,
        this.db.deadLetters,
        this.db.localPendingBlobs,
        this.db.syncDiagnosticsLog,
        this.db.mergeReviews,
        this.db.clientAliases,
        this.db.outboxMeta,
      ],
      async () => {
        await Promise.all([
          this.db.outboxMutations.clear(),
          this.db.deadLetters.clear(),
          this.db.localPendingBlobs.clear(),
          this.db.syncDiagnosticsLog.clear(),
          this.db.mergeReviews.clear(),
          this.db.clientAliases.clear(),
          this.db.outboxMeta.clear(),
        ]);
      },
    );
  }

  close(): Promise<void> {
    this.db.close({ disableAutoOpen: true });
    return Promise.resolve();
  }
}
