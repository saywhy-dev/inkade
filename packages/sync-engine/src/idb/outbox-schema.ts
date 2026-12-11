import type { AttachmentId, SyncEntityType } from "@inkade/core";
import Dexie, { type Table } from "dexie";
import type {
  AutoMergeReviewRecord,
  AutoMergeReviewSummary,
  ClientAliasMapping,
  DeadLetterRecord,
  LocalPendingBlobRecord,
  LocalPendingBlobSummary,
  OutboxMutationRecord,
  OutboxMutationStatus,
  SyncDiagnosticEntry,
} from "../types/index.ts";
import {
  attachDexieLifecycleHandlers,
  attachStrictDurabilityMiddleware,
  buildDexieOptions,
  type DexieStoreOptions,
} from "./dexie-options.ts";

export const OUTBOX_DB_PREFIX = "inkade_outbox_" as const;
export const MAX_SYNC_DIAGNOSTICS_ENTRIES = 50 as const;

export const PENDING_OUTBOX_STATUSES: readonly OutboxMutationStatus[] = [
  "pending",
  "in_flight",
  "conflict",
  "blocked_by_dependency",
];

export interface DiagnosticRow extends SyncDiagnosticEntry {
  readonly seq?: number;
}

export interface OutboxMetaRow {
  readonly key: "clientSeq";
  readonly value: number;
}

/**
 * Payload-free mirrors of the two body-heavy stores.
 *
 * IndexedDB has no column projection: reading `local_pending_blobs` / `merge_reviews` structured-
 * clones every staged `bytes` / markdown body even when the caller only wants a count. These tables
 * therefore mirror the metadata subset the engine heartbeat needs and are kept in sync by
 * `DexieOutboxStore` inside the same transaction.
 */
export type PendingBlobSummaryRow = LocalPendingBlobSummary;
export type MergeReviewSummaryRow = AutoMergeReviewSummary;

export function toPendingBlobSummary(row: LocalPendingBlobRecord): LocalPendingBlobSummary {
  return {
    attachmentId: row.attachmentId,
    documentId: row.documentId,
    byteSize: row.byteSize,
    status: row.status,
    createdAt: row.createdAt,
    orphanedAt: row.orphanedAt,
  };
}

export function toMergeReviewSummary(row: AutoMergeReviewRecord): AutoMergeReviewSummary {
  return {
    id: row.id,
    documentId: row.documentId,
    mergedAt: row.mergedAt,
    dismissed: row.dismissed,
  };
}

export function buildOutboxDatabaseName(namespace: string): string {
  return `${OUTBOX_DB_PREFIX}${namespace}`;
}

export function compareMutationsBySeq(a: OutboxMutationRecord, b: OutboxMutationRecord): number {
  if (a.clientSeq !== b.clientSeq) {
    return a.clientSeq - b.clientSeq;
  }
  if (a.mutationId < b.mutationId) return -1;
  if (a.mutationId > b.mutationId) return 1;
  return 0;
}

export function stripDiagnosticSeq(row: DiagnosticRow): SyncDiagnosticEntry {
  const { seq: _seq, ...rest } = row;
  return rest;
}

export class OutboxDexieDb extends Dexie {
  declare outboxMutations: Table<OutboxMutationRecord, string>;
  declare deadLetters: Table<DeadLetterRecord, string>;
  declare localPendingBlobs: Table<LocalPendingBlobRecord, AttachmentId>;
  declare pendingBlobSummaries: Table<PendingBlobSummaryRow, AttachmentId>;
  declare syncDiagnosticsLog: Table<DiagnosticRow, number>;
  declare mergeReviews: Table<AutoMergeReviewRecord, string>;
  declare mergeReviewSummaries: Table<MergeReviewSummaryRow, string>;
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

    // v2 adds payload-free summary tables so the engine heartbeat never structured-clones staged
    // blob bytes or merge-review bodies; the upgrade backfills them from existing rows.
    this.version(2)
      .stores({
        outbox_mutations:
          "mutationId, clientSeq, status, partitionKey, [partitionKey+clientSeq], nextRetryAt",
        dead_letters: "mutationId, failedAt, partitionKey",
        local_pending_blobs: "attachmentId, documentId, status, orphanedAt, createdAt",
        pending_blob_summaries: "attachmentId, status, createdAt",
        sync_diagnostics_log: "++seq, id, timestamp, phase",
        merge_reviews: "id, documentId, dismissed, mergedAt",
        merge_review_summaries: "id, documentId, mergedAt",
        client_aliases: "[entityType+clientEntityId], entityType, canonicalEntityId",
        outbox_meta: "key",
      })
      .upgrade(async (tx) => {
        const blobs = (await tx.table("local_pending_blobs").toArray()) as LocalPendingBlobRecord[];
        if (blobs.length > 0) {
          await tx.table("pending_blob_summaries").bulkPut(blobs.map(toPendingBlobSummary));
        }
        const reviews = (await tx.table("merge_reviews").toArray()) as AutoMergeReviewRecord[];
        if (reviews.length > 0) {
          await tx.table("merge_review_summaries").bulkPut(reviews.map(toMergeReviewSummary));
        }
      });

    // v3 indexes groupId on dead_letters so atomic group retries/inspections preserve group metadata.
    this.version(3).stores({
      outbox_mutations:
        "mutationId, clientSeq, status, partitionKey, [partitionKey+clientSeq], nextRetryAt",
      dead_letters: "mutationId, failedAt, partitionKey, groupId",
      local_pending_blobs: "attachmentId, documentId, status, orphanedAt, createdAt",
      pending_blob_summaries: "attachmentId, status, createdAt",
      sync_diagnostics_log: "++seq, id, timestamp, phase",
      merge_reviews: "id, documentId, dismissed, mergedAt",
      merge_review_summaries: "id, documentId, mergedAt",
      client_aliases: "[entityType+clientEntityId], entityType, canonicalEntityId",
      outbox_meta: "key",
    });

    this.outboxMutations = this.table<OutboxMutationRecord, string>("outbox_mutations");
    this.deadLetters = this.table<DeadLetterRecord, string>("dead_letters");
    this.localPendingBlobs = this.table<LocalPendingBlobRecord, AttachmentId>(
      "local_pending_blobs",
    );
    this.pendingBlobSummaries = this.table<PendingBlobSummaryRow, AttachmentId>(
      "pending_blob_summaries",
    );
    this.syncDiagnosticsLog = this.table<DiagnosticRow, number>("sync_diagnostics_log");
    this.mergeReviews = this.table<AutoMergeReviewRecord, string>("merge_reviews");
    this.mergeReviewSummaries = this.table<MergeReviewSummaryRow, string>(
      "merge_review_summaries",
    );
    this.clientAliases = this.table<ClientAliasMapping, [SyncEntityType, string]>(
      "client_aliases",
    );
    this.outboxMeta = this.table<OutboxMetaRow, "clientSeq">("outbox_meta");

    attachStrictDurabilityMiddleware(this);
    attachDexieLifecycleHandlers(this, options);
  }
}
