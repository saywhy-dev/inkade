import type { AttachmentId, SyncEntityType } from "@inkade/core";
import Dexie, { type Table } from "dexie";
import type {
  AutoMergeReviewRecord,
  ClientAliasMapping,
  DeadLetterRecord,
  LocalPendingBlobRecord,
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
