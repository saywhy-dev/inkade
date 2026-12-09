import type { AttachmentId, SyncEntityType } from "@inkade/core";
import Dexie from "dexie";
import type {
  AutoMergeReviewRecord,
  AutoMergeReviewSummary,
  ClientAliasMapping,
  DeadLetterRecord,
  LocalOutboxStore,
  LocalPendingBlobRecord,
  LocalPendingBlobSummary,
  OutboxEscapeBundle,
  OutboxMutationRecord,
  OutboxMutationStatus,
  OutboxTxContext,
  SyncDiagnosticEntry,
} from "../types/index.ts";
import { toUint8Array, uint8ArrayToBase64, type DexieStoreOptions } from "./dexie-options.ts";
import { selectMergeReviewsToPrune } from "../core/merge-review-retention.ts";
import {
  buildOutboxDatabaseName,
  compareMutationsBySeq,
  MAX_SYNC_DIAGNOSTICS_ENTRIES,
  OutboxDexieDb,
  PENDING_OUTBOX_STATUSES,
  stripDiagnosticSeq,
  toMergeReviewSummary,
  toPendingBlobSummary,
} from "./outbox-schema.ts";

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
        this.db.mergeReviewSummaries,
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
          putMergeReview: async (review) => {
            await this.db.mergeReviews.put(review);
            await this.db.mergeReviewSummaries.put(toMergeReviewSummary(review));
            await this.pruneMergeReviews(review.documentId);
          },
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
    await this.db.transaction(
      "rw",
      [this.db.localPendingBlobs, this.db.pendingBlobSummaries],
      async () => {
        await this.db.localPendingBlobs.put(blob);
        await this.db.pendingBlobSummaries.put(toPendingBlobSummary(blob));
      },
    );
  }

  async getPendingBlob(attachmentId: AttachmentId): Promise<LocalPendingBlobRecord | null> {
    const row = await this.db.localPendingBlobs.get(attachmentId);
    return row ?? null;
  }

  async listPendingBlobs(): Promise<LocalPendingBlobRecord[]> {
    return this.db.localPendingBlobs.orderBy("createdAt").toArray();
  }

  /** Reads the payload-free mirror table so no staged blob bytes are structured-cloned. */
  async listPendingBlobSummaries(): Promise<LocalPendingBlobSummary[]> {
    return this.db.pendingBlobSummaries.orderBy("createdAt").toArray();
  }

  async updatePendingBlob(
    attachmentId: AttachmentId,
    patch: Partial<LocalPendingBlobRecord>,
  ): Promise<void> {
    await this.db.transaction(
      "rw",
      [this.db.localPendingBlobs, this.db.pendingBlobSummaries],
      async () => {
        const existing = await this.db.localPendingBlobs.get(attachmentId);
        if (existing === undefined) {
          return;
        }
        const next = {
          ...existing,
          ...patch,
          attachmentId: existing.attachmentId,
        };
        await this.db.localPendingBlobs.put(next);
        await this.db.pendingBlobSummaries.put(toPendingBlobSummary(next));
      },
    );
  }

  async deletePendingBlob(attachmentId: AttachmentId): Promise<void> {
    await this.db.transaction(
      "rw",
      [this.db.localPendingBlobs, this.db.pendingBlobSummaries],
      async () => {
        await this.db.localPendingBlobs.delete(attachmentId);
        await this.db.pendingBlobSummaries.delete(attachmentId);
      },
    );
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
    await this.db.transaction(
      "rw",
      [this.db.mergeReviews, this.db.mergeReviewSummaries],
      async () => {
        await this.db.mergeReviews.put(review);
        await this.db.mergeReviewSummaries.put(toMergeReviewSummary(review));
        await this.pruneMergeReviews(review.documentId);
      },
    );
  }

  async listMergeReviews(): Promise<AutoMergeReviewRecord[]> {
    return this.db.mergeReviews.orderBy("mergedAt").reverse().toArray();
  }

  /** Reads the payload-free mirror table so no review body copy is structured-cloned. */
  async listMergeReviewSummaries(): Promise<AutoMergeReviewSummary[]> {
    return this.db.mergeReviewSummaries.orderBy("mergedAt").toArray();
  }

  /**
   * Bounded retention: keeps the newest `MAX_MERGE_REVIEWS_PER_DOCUMENT` reviews per document and
   * drops dismissed reviews past the retention window (each review holds two full body copies).
   */
  private async pruneMergeReviews(documentId: string): Promise<void> {
    const summaries = await this.db.mergeReviewSummaries.toArray();
    const ids = selectMergeReviewsToPrune(summaries, { documentId, nowMs: Date.now() });
    if (ids.length === 0) return;
    await this.db.mergeReviews.bulkDelete([...ids]);
    await this.db.mergeReviewSummaries.bulkDelete([...ids]);
  }

  async dismissMergeReview(reviewId: string): Promise<void> {
    await this.db.transaction(
      "rw",
      [this.db.mergeReviews, this.db.mergeReviewSummaries],
      async () => {
        const existing = await this.db.mergeReviews.get(reviewId);
        if (existing === undefined) {
          return;
        }
        const next = { ...existing, dismissed: true };
        await this.db.mergeReviews.put(next);
        await this.db.mergeReviewSummaries.put(toMergeReviewSummary(next));
        await this.pruneMergeReviews(existing.documentId);
      },
    );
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
        this.db.pendingBlobSummaries,
        this.db.syncDiagnosticsLog,
        this.db.mergeReviews,
        this.db.mergeReviewSummaries,
        this.db.clientAliases,
        this.db.outboxMeta,
      ],
      async () => {
        await Promise.all([
          this.db.outboxMutations.clear(),
          this.db.deadLetters.clear(),
          this.db.localPendingBlobs.clear(),
          this.db.pendingBlobSummaries.clear(),
          this.db.syncDiagnosticsLog.clear(),
          this.db.mergeReviews.clear(),
          this.db.mergeReviewSummaries.clear(),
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
