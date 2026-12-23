import type { AttachmentId, OpenEntityType } from "@inkade/core";
import type {
  AutoMergeReviewRecord,
  AutoMergeReviewSummary,
  ClientAliasMapping,
  DeadLetterRecord,
  LeaderElectionEvent,
  LeaderElector,
  LocalOutboxStore,
  LocalPendingBlobRecord,
  LocalPendingBlobSummary,
  OutboxEscapeBundle,
  OutboxMutationRecord,
  OutboxMutationStatus,
  OutboxTxContext,
  RpcDedupRecord,
  SyncDiagnosticEntry,
} from "../types/index.ts";
import { uint8ArrayToBase64 } from "./base64.ts";
import { selectMergeReviewsToPrune } from "./merge-review-retention.ts";

const MAX_DIAGNOSTICS_ENTRIES = 50;

const REQUIRED_NULLABLE_OUTBOX_KEYS = [
  "groupId",
  "derivedFromMutationId",
  "sentContentSnapshot",
  "lastErrorCode",
  "lastErrorMessage",
  "conflictDetail",
] as const;

function assertExplicitOutboxMutationRecord(record: OutboxMutationRecord): OutboxMutationRecord {
  for (const key of REQUIRED_NULLABLE_OUTBOX_KEYS) {
    if (record[key] === undefined) {
      throw new Error(
        `Invalid outbox mutation "${record.mutationId}": missing required explicit nullable field "${key}"`,
      );
    }
  }
  return { ...record };
}

function matchesStatusFilter(
  status: OutboxMutationStatus,
  filter: OutboxMutationStatus | readonly OutboxMutationStatus[] | undefined,
): boolean {
  if (filter === undefined) return true;
  if (Array.isArray(filter)) {
    return filter.includes(status);
  }
  return status === filter;
}

/**
 * Pure in-memory `LocalOutboxStore` supporting atomic transactions with rollback on throw,
 * 50-entry diagnostic ring buffer, alias persistence, merge reviews, pending blobs, and escape bundles.
 */
export class MemoryOutboxStore implements LocalOutboxStore {
  readonly namespace: string;
  private mutations = new Map<string, OutboxMutationRecord>();
  private deadLetters = new Map<string, DeadLetterRecord>();
  private pendingBlobs = new Map<AttachmentId, LocalPendingBlobRecord>();
  private diagnostics: SyncDiagnosticEntry[] = [];
  private mergeReviews = new Map<string, AutoMergeReviewRecord>();
  private aliases = new Map<string, ClientAliasMapping>();
  private rpcDedup = new Map<string, RpcDedupRecord>();
  private rpcDedupPrunedBeforeMs: number | null = null;
  private seqCounter = 0;
  private txTail: Promise<void> = Promise.resolve();

  constructor(namespace: string) {
    this.namespace = namespace;
  }

  enqueue(record: OutboxMutationRecord): Promise<void> {
    const validated = assertExplicitOutboxMutationRecord(record);
    this.mutations.set(validated.mutationId, validated);
    if (validated.clientSeq > this.seqCounter) {
      this.seqCounter = validated.clientSeq;
    }
    return Promise.resolve();
  }

  listMutations(filter?: {
    readonly status?: OutboxMutationStatus | readonly OutboxMutationStatus[] | undefined;
    readonly partitionKey?: string | undefined;
  }): Promise<OutboxMutationRecord[]> {
    const out: OutboxMutationRecord[] = [];
    for (const m of this.mutations.values()) {
      if (!matchesStatusFilter(m.status, filter?.status)) continue;
      if (filter?.partitionKey !== undefined && m.partitionKey !== filter.partitionKey) continue;
      out.push(m);
    }
    out.sort((a, b) => a.clientSeq - b.clientSeq);
    return Promise.resolve(out);
  }

  getMutation(mutationId: string): Promise<OutboxMutationRecord | null> {
    return Promise.resolve(this.mutations.get(mutationId) ?? null);
  }

  updateMutation(
    mutationId: string,
    updater: (prev: OutboxMutationRecord) => OutboxMutationRecord,
  ): Promise<OutboxMutationRecord | null> {
    const prev = this.mutations.get(mutationId);
    if (!prev) return Promise.resolve(null);
    const next = assertExplicitOutboxMutationRecord(updater(prev));
    this.mutations.set(mutationId, next);
    return Promise.resolve(next);
  }

  runAtomicOutboxTx<T>(fn: (tx: OutboxTxContext) => Promise<T>): Promise<T> {
    const run = async (): Promise<T> => {
      const snapMutations = new Map(this.mutations);
      const snapDeadLetters = new Map(this.deadLetters);
      const snapMergeReviews = new Map(this.mergeReviews);
      const snapAliases = new Map(this.aliases);
      const snapRpcDedup = new Map(this.rpcDedup);
      const snapRpcDedupPrunedBeforeMs = this.rpcDedupPrunedBeforeMs;

      const tx: OutboxTxContext = {
        nextClientSeq: () => this.nextClientSeq(),
        getAllMutations: () =>
          Promise.resolve([...this.mutations.values()].sort((a, b) => a.clientSeq - b.clientSeq)),
        putMutation: (record) => {
          const validated = assertExplicitOutboxMutationRecord(record);
          this.mutations.set(validated.mutationId, validated);
          if (validated.clientSeq > this.seqCounter) {
            this.seqCounter = validated.clientSeq;
          }
          return Promise.resolve();
        },
        deleteMutation: (mutationId) => {
          this.mutations.delete(mutationId);
          return Promise.resolve();
        },
        deleteMutations: (mutationIds) => {
          for (const mutationId of mutationIds) {
            this.mutations.delete(mutationId);
          }
          return Promise.resolve();
        },
        putDeadLetter: (record) => {
          this.deadLetters.set(record.mutationId, { ...record });
          return Promise.resolve();
        },
        deleteDeadLetter: (mutationId) => {
          this.deadLetters.delete(mutationId);
          return Promise.resolve();
        },
        putAlias: (entityType, clientEntityId, canonicalEntityId) => {
          this.aliases.set(`${entityType}:${clientEntityId}`, {
            entityType,
            clientEntityId,
            canonicalEntityId,
          });
          return Promise.resolve();
        },
        putMergeReview: (review) => {
          this.mergeReviews.set(review.id, { ...review });
          this.pruneMergeReviews(review.documentId);
          return Promise.resolve();
        },
        getRpcDedup: (requestId) => Promise.resolve(this.rpcDedup.get(requestId) ?? null),
        putRpcDedup: (record) => {
          this.rpcDedup.set(record.requestId, { ...record });
          return Promise.resolve();
        },
        getRpcDedupPrunedBeforeMs: () => Promise.resolve(this.rpcDedupPrunedBeforeMs),
      };

      try {
        return await fn(tx);
      } catch (err) {
        this.mutations = snapMutations;
        this.deadLetters = snapDeadLetters;
        this.mergeReviews = snapMergeReviews;
        this.aliases = snapAliases;
        this.rpcDedup = snapRpcDedup;
        this.rpcDedupPrunedBeforeMs = snapRpcDedupPrunedBeforeMs;
        throw err;
      }
    };

    const nextPromise = this.txTail.then(run, run);
    this.txTail = nextPromise.then(
      () => undefined,
      () => undefined,
    );
    return nextPromise;
  }

  listDeadLetters(): Promise<DeadLetterRecord[]> {
    const out = [...this.deadLetters.values()].sort((a, b) => a.clientSeq - b.clientSeq);
    return Promise.resolve(out);
  }

  putDeadLetter(record: DeadLetterRecord): Promise<void> {
    this.deadLetters.set(record.mutationId, { ...record });
    return Promise.resolve();
  }

  deleteDeadLetter(mutationId: string): Promise<void> {
    this.deadLetters.delete(mutationId);
    return Promise.resolve();
  }

  putPendingBlob(blob: LocalPendingBlobRecord): Promise<void> {
    this.pendingBlobs.set(blob.attachmentId, { ...blob });
    return Promise.resolve();
  }

  getPendingBlob(attachmentId: AttachmentId): Promise<LocalPendingBlobRecord | null> {
    return Promise.resolve(this.pendingBlobs.get(attachmentId) ?? null);
  }

  listPendingBlobs(): Promise<LocalPendingBlobRecord[]> {
    return Promise.resolve([...this.pendingBlobs.values()]);
  }

  listPendingBlobSummaries(): Promise<LocalPendingBlobSummary[]> {
    return Promise.resolve(
      [...this.pendingBlobs.values()].map((blob) => ({
        attachmentId: blob.attachmentId,
        documentId: blob.documentId,
        byteSize: blob.byteSize,
        status: blob.status,
        createdAt: blob.createdAt,
        orphanedAt: blob.orphanedAt,
      })),
    );
  }

  updatePendingBlob(
    attachmentId: AttachmentId,
    patch: Partial<LocalPendingBlobRecord>,
  ): Promise<void> {
    const existing = this.pendingBlobs.get(attachmentId);
    if (!existing) return Promise.resolve();
    this.pendingBlobs.set(attachmentId, { ...existing, ...patch });
    return Promise.resolve();
  }

  deletePendingBlob(attachmentId: AttachmentId): Promise<void> {
    this.pendingBlobs.delete(attachmentId);
    return Promise.resolve();
  }

  appendDiagnostic(entry: SyncDiagnosticEntry): Promise<void> {
    this.diagnostics.push({ ...entry });
    if (this.diagnostics.length > MAX_DIAGNOSTICS_ENTRIES) {
      this.diagnostics = this.diagnostics.slice(-MAX_DIAGNOSTICS_ENTRIES);
    }
    return Promise.resolve();
  }

  listDiagnostics(): Promise<SyncDiagnosticEntry[]> {
    return Promise.resolve([...this.diagnostics]);
  }

  putMergeReview(review: AutoMergeReviewRecord): Promise<void> {
    this.mergeReviews.set(review.id, { ...review });
    this.pruneMergeReviews(review.documentId);
    return Promise.resolve();
  }

  listMergeReviews(): Promise<AutoMergeReviewRecord[]> {
    return Promise.resolve([...this.mergeReviews.values()]);
  }

  listMergeReviewSummaries(): Promise<AutoMergeReviewSummary[]> {
    return Promise.resolve(
      [...this.mergeReviews.values()].map((review) => ({
        id: review.id,
        documentId: review.documentId,
        mergedAt: review.mergedAt,
        dismissed: review.dismissed,
      })),
    );
  }

  /**
   * Bounded retention: keeps the newest `MAX_MERGE_REVIEWS_PER_DOCUMENT` reviews per document and
   * drops dismissed reviews past the retention window (each review holds two full body copies).
   */
  private pruneMergeReviews(documentId: string): void {
    const summaries = [...this.mergeReviews.values()].map((review) => ({
      id: review.id,
      documentId: review.documentId,
      mergedAt: review.mergedAt,
      dismissed: review.dismissed,
    }));
    for (const id of selectMergeReviewsToPrune(summaries, { documentId, nowMs: Date.now() })) {
      this.mergeReviews.delete(id);
    }
  }

  dismissMergeReview(reviewId: string): Promise<void> {
    const existing = this.mergeReviews.get(reviewId);
    if (existing) {
      this.mergeReviews.set(reviewId, { ...existing, dismissed: true });
      this.pruneMergeReviews(existing.documentId);
    }
    return Promise.resolve();
  }

  putAlias(
    entityType: OpenEntityType,
    clientEntityId: string,
    canonicalEntityId: string,
  ): Promise<void> {
    this.aliases.set(`${entityType}:${clientEntityId}`, {
      entityType,
      clientEntityId,
      canonicalEntityId,
    });
    return Promise.resolve();
  }

  listAliases(): Promise<readonly ClientAliasMapping[]> {
    return Promise.resolve([...this.aliases.values()]);
  }

  nextClientSeq(): Promise<number> {
    this.seqCounter += 1;
    return Promise.resolve(this.seqCounter);
  }

  getPendingCount(): Promise<number> {
    let count = 0;
    for (const m of this.mutations.values()) {
      if (m.status === "pending") count += 1;
    }
    return Promise.resolve(count);
  }

  exportEscapeBundle(): Promise<OutboxEscapeBundle> {
    const mutations = [...this.mutations.values()].sort((a, b) => a.clientSeq - b.clientSeq);
    const deadLetters = [...this.deadLetters.values()].sort((a, b) => a.clientSeq - b.clientSeq);
    const pendingBlobs = [...this.pendingBlobs.values()].map((blob) => {
      const { bytes, ...rest } = blob;
      return {
        ...rest,
        base64: uint8ArrayToBase64(bytes),
      };
    });
    return Promise.resolve({
      exportedAt: new Date().toISOString(),
      namespace: this.namespace,
      mutations,
      deadLetters,
      pendingBlobs,
    });
  }

  getRpcDedup(requestId: string): Promise<RpcDedupRecord | null> {
    return Promise.resolve(this.rpcDedup.get(requestId) ?? null);
  }

  putRpcDedup(record: RpcDedupRecord): Promise<void> {
    this.rpcDedup.set(record.requestId, { ...record });
    return Promise.resolve();
  }

  getRpcDedupPrunedBeforeMs(): Promise<number | null> {
    return Promise.resolve(this.rpcDedupPrunedBeforeMs);
  }

  pruneRpcDedup(cutoffMs: number): Promise<number> {
    const safeCutoff = Math.floor(cutoffMs);
    const nextCutoff =
      this.rpcDedupPrunedBeforeMs !== null
        ? Math.max(this.rpcDedupPrunedBeforeMs, safeCutoff)
        : safeCutoff;
    this.rpcDedupPrunedBeforeMs = nextCutoff;
    let deleted = 0;
    for (const [requestId, record] of this.rpcDedup) {
      if (record.createdAt <= safeCutoff) {
        this.rpcDedup.delete(requestId);
        deleted += 1;
      }
    }
    return Promise.resolve(deleted);
  }

  clearAll(): Promise<void> {
    this.mutations.clear();
    this.deadLetters.clear();
    this.pendingBlobs.clear();
    this.diagnostics = [];
    this.mergeReviews.clear();
    this.aliases.clear();
    this.rpcDedup.clear();
    this.rpcDedupPrunedBeforeMs = null;
    this.seqCounter = 0;
    return Promise.resolve();
  }

  close(): Promise<void> {
    return Promise.resolve();
  }
}

/**
 * Single-tab `LeaderElector` that immediately acquires leadership; suited for Mobile,
 * Clipper, `?embed=1`, and single-process test harnesses.
 */
export class SingleTabLeaderElector implements LeaderElector {
  private _isLeader = true;
  private onLeaderChange: ((isLeader: boolean) => void) | undefined;

  get isLeader(): boolean {
    return this._isLeader;
  }

  start(
    onLeaderChange: (isLeader: boolean) => void,
    _onPeerMessage?: (event: LeaderElectionEvent) => void,
  ): Promise<void> {
    this._isLeader = true;
    this.onLeaderChange = onLeaderChange;
    onLeaderChange(true);
    return Promise.resolve();
  }

  broadcast(_event: LeaderElectionEvent): void {
    // Single-tab elector has no peer tabs to broadcast to.
  }

  release(): Promise<void> {
    if (this._isLeader) {
      this._isLeader = false;
      this.onLeaderChange?.(false);
    }
    return Promise.resolve();
  }
}
