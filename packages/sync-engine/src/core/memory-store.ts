import {
  computeSyncEntityChecksum,
  isPlainRecord,
  type AttachmentId,
  type DocumentId,
  type SpaceId,
  type SyncChecksumBucket,
  type SyncEntityType,
} from "@inkade/core";
import type {
  AutoMergeReviewRecord,
  ClientAliasMapping,
  DeadLetterRecord,
  EntityDeleteRef,
  LeaderElectionEvent,
  LeaderElector,
  LocalOutboxStore,
  LocalPendingBlobRecord,
  LocalReplicaStore,
  OutboxEscapeBundle,
  OutboxMutationRecord,
  OutboxMutationStatus,
  OutboxTxContext,
  ReplicaSyncMeta,
  StoredSyncEntity,
  SyncDiagnosticEntry,
} from "../types.ts";

const MAX_DIAGNOSTICS_ENTRIES = 50;
const BASE64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/**
 * Runtime-neutral Base64 encoder for `Uint8Array` (works in Web, Mobile, Worker, Clipper, Bun/Node).
 */
export function uint8ArrayToBase64(bytes: Uint8Array): string {
  let out = "";
  const len = bytes.length;
  for (let i = 0; i < len; i += 3) {
    const b0 = bytes[i] ?? 0;
    const hasB1 = i + 1 < len;
    const hasB2 = i + 2 < len;
    const b1 = hasB1 ? (bytes[i + 1] ?? 0) : 0;
    const b2 = hasB2 ? (bytes[i + 2] ?? 0) : 0;

    const c0 = b0 >> 2;
    const c1 = ((b0 & 0x03) << 4) | (b1 >> 4);
    const c2 = ((b1 & 0x0f) << 2) | (b2 >> 6);
    const c3 = b2 & 0x3f;

    out += BASE64_ALPHABET[c0] ?? "";
    out += BASE64_ALPHABET[c1] ?? "";
    out += hasB1 ? (BASE64_ALPHABET[c2] ?? "") : "=";
    out += hasB2 ? (BASE64_ALPHABET[c3] ?? "") : "=";
  }
  return out;
}

/**
 * Runtime-neutral Base64 decoder to `Uint8Array`.
 */
export function base64ToUint8Array(base64: string): Uint8Array {
  const clean = base64.replace(/[\r\n\s]/g, "");
  if (clean.length === 0) return new Uint8Array(0);
  const padding = clean.endsWith("==") ? 2 : clean.endsWith("=") ? 1 : 0;
  const outputLen = Math.floor((clean.length * 3) / 4) - padding;
  const bytes = new Uint8Array(outputLen);
  let byteIdx = 0;
  for (let i = 0; i < clean.length; i += 4) {
    const c0 = BASE64_ALPHABET.indexOf(clean[i] ?? "A");
    const c1 = BASE64_ALPHABET.indexOf(clean[i + 1] ?? "A");
    const c2 = clean[i + 2] === "=" ? 0 : BASE64_ALPHABET.indexOf(clean[i + 2] ?? "A");
    const c3 = clean[i + 3] === "=" ? 0 : BASE64_ALPHABET.indexOf(clean[i + 3] ?? "A");

    if (byteIdx < outputLen) bytes[byteIdx++] = (c0 << 2) | (c1 >> 4);
    if (byteIdx < outputLen) bytes[byteIdx++] = ((c1 & 0x0f) << 4) | (c2 >> 2);
    if (byteIdx < outputLen) bytes[byteIdx++] = ((c2 & 0x03) << 6) | c3;
  }
  return bytes;
}

function createDefaultReplicaMeta(): ReplicaSyncMeta {
  return {
    key: "primary",
    syncEpoch: null,
    lastSeq: 0,
    scopeHash: null,
    bootstrapComplete: false,
    bootstrapPhase: "idle",
    bootstrapStartSeq: null,
    bootstrapCursor: null,
    lastChecksumAt: null,
    lastPullAt: null,
    lastPushAt: null,
    serverInstanceId: null,
  };
}

function entityStoreKey(entityType: SyncEntityType, entityId: string): string {
  return `${entityType}:${entityId}`;
}

function shouldSkipStaleEntity(
  incoming: StoredSyncEntity,
  current: StoredSyncEntity,
): boolean {
  if (incoming.version !== null && current.version !== null) {
    if (incoming.version < current.version) {
      return true;
    }
    if (
      incoming.version === current.version &&
      incoming.syncSeq > 0 &&
      current.syncSeq > 0 &&
      incoming.syncSeq < current.syncSeq
    ) {
      return true;
    }
    return false;
  }
  if (
    incoming.syncSeq > 0 &&
    current.syncSeq > 0 &&
    incoming.syncSeq < current.syncSeq
  ) {
    return true;
  }
  return false;
}

/**
 * Pure in-memory `LocalReplicaStore` with monotonic version/seq guards,
 * cascade root deletion, and server-compatible bucket checksum computation.
 */
export class MemoryReplicaStore implements LocalReplicaStore {
  readonly namespace: string;
  private meta: ReplicaSyncMeta | null = null;
  private readonly entities = new Map<string, StoredSyncEntity>();
  private searchChunks: {
    readonly generation: string;
    readonly seq: number;
    readonly chunks: readonly string[];
  } | null = null;

  constructor(namespace: string) {
    this.namespace = namespace;
  }

  getMeta(): Promise<ReplicaSyncMeta | null> {
    return Promise.resolve(this.meta ? { ...this.meta } : null);
  }

  putMeta(meta: ReplicaSyncMeta): Promise<void> {
    this.meta = { ...meta };
    return Promise.resolve();
  }

  getEntity<T = unknown>(
    entityType: SyncEntityType,
    entityId: string,
  ): Promise<StoredSyncEntity<T> | null> {
    const found = this.entities.get(entityStoreKey(entityType, entityId));
    return Promise.resolve(found ? (found as StoredSyncEntity<T>) : null);
  }

  listEntities<T = unknown>(
    entityType: SyncEntityType,
    filter?: {
      readonly spaceId?: SpaceId | undefined;
      readonly documentId?: DocumentId | undefined;
    },
  ): Promise<StoredSyncEntity<T>[]> {
    const out: StoredSyncEntity<T>[] = [];
    for (const entity of this.entities.values()) {
      if (entity.entityType !== entityType) continue;
      if (filter?.spaceId !== undefined && entity.spaceId !== filter.spaceId) continue;
      if (filter?.documentId !== undefined && entity.documentId !== filter.documentId) continue;
      out.push(entity as StoredSyncEntity<T>);
    }
    return Promise.resolve(out);
  }

  listAllEntities(): Promise<StoredSyncEntity[]> {
    return Promise.resolve([...this.entities.values()]);
  }

  applyEntriesMonotonic(
    entries: readonly StoredSyncEntity[],
    deletes?: readonly EntityDeleteRef[],
    metaUpdate?: Partial<ReplicaSyncMeta>,
  ): Promise<{ readonly appliedCount: number; readonly skippedStaleCount: number }> {
    let appliedCount = 0;
    let skippedStaleCount = 0;

    for (const incoming of entries) {
      const key = entityStoreKey(incoming.entityType, incoming.entityId);
      const current = this.entities.get(key);
      if (current && shouldSkipStaleEntity(incoming, current)) {
        skippedStaleCount += 1;
        continue;
      }
      const normalizedSyncSeq =
        incoming.syncSeq === 0 && current && current.syncSeq > 0
          ? current.syncSeq
          : incoming.syncSeq;
      this.entities.set(key, {
        ...incoming,
        key,
        syncSeq: normalizedSyncSeq,
      });
      appliedCount += 1;
    }

    for (const del of deletes ?? []) {
      if (del.entityType === "space") {
        this.deleteByRootSync("space", del.entityId);
      } else if (del.entityType === "document") {
        this.deleteByRootSync("document", del.entityId);
      } else if (del.entityType === "document_highlight") {
        this.deleteHighlightAndCommentsSync(del.entityId);
      } else {
        this.entities.delete(entityStoreKey(del.entityType, del.entityId));
      }
    }

    if (metaUpdate) {
      const base = this.meta ?? createDefaultReplicaMeta();
      this.meta = { ...base, ...metaUpdate, key: "primary" };
    }

    return Promise.resolve({ appliedCount, skippedStaleCount });
  }

  private deleteHighlightAndCommentsSync(highlightId: string): number {
    let deleted = 0;
    const hlKey = entityStoreKey("document_highlight", highlightId);
    if (this.entities.delete(hlKey)) {
      deleted += 1;
    }
    for (const [key, entity] of this.entities) {
      if (
        entity.entityType === "highlight_comment" &&
        isPlainRecord(entity.data) &&
        entity.data.highlightId === highlightId
      ) {
        this.entities.delete(key);
        deleted += 1;
      }
    }
    return deleted;
  }

  private deleteByRootSync(entityType: "space" | "document", entityId: string): number {
    let deleted = 0;
    if (entityType === "document") {
      for (const [key, entity] of this.entities) {
        const isTargetDoc = entity.entityType === "document" && entity.entityId === entityId;
        const isChild = entity.documentId === entityId;
        if (isTargetDoc || isChild) {
          this.entities.delete(key);
          deleted += 1;
        }
      }
      return deleted;
    }

    const docIdsInSpace = new Set<string>();
    for (const entity of this.entities.values()) {
      if (entity.entityType === "document" && entity.spaceId === entityId) {
        docIdsInSpace.add(entity.entityId);
      }
    }

    for (const [key, entity] of this.entities) {
      const isTargetSpace = entity.entityType === "space" && entity.entityId === entityId;
      const belongsToSpace = entity.spaceId === entityId;
      const belongsToSpaceDoc =
        entity.documentId !== null && docIdsInSpace.has(entity.documentId);
      if (isTargetSpace || belongsToSpace || belongsToSpaceDoc) {
        this.entities.delete(key);
        deleted += 1;
      }
    }
    return deleted;
  }

  deleteByRoot(entityType: "space" | "document", entityId: string): Promise<number> {
    return Promise.resolve(this.deleteByRootSync(entityType, entityId));
  }

  deleteEntity(entityType: SyncEntityType, entityId: string): Promise<void> {
    if (entityType === "document_highlight") {
      this.deleteHighlightAndCommentsSync(entityId);
    } else {
      this.entities.delete(entityStoreKey(entityType, entityId));
    }
    return Promise.resolve();
  }

  computeLocalBucketChecksums(
    entityTypes?: readonly SyncEntityType[],
  ): Promise<SyncChecksumBucket[]> {
    const typeFilter = entityTypes && entityTypes.length > 0 ? new Set(entityTypes) : null;
    const accum = new Map<
      string,
      {
        readonly entityType: SyncEntityType;
        readonly bucket: number;
        count: number;
        hashHiSum: number;
        hashLoSum: number;
      }
    >();

    for (const entity of this.entities.values()) {
      if (typeFilter && !typeFilter.has(entity.entityType)) {
        continue;
      }
      const { bucket, hashHi, hashLo } = computeSyncEntityChecksum(
        entity.entityId,
        entity.syncSeq,
      );
      const mapKey = `${entity.entityType}:${bucket}`;
      const prev = accum.get(mapKey);
      if (prev) {
        prev.count += 1;
        prev.hashHiSum += hashHi;
        prev.hashLoSum += hashLo;
      } else {
        accum.set(mapKey, {
          entityType: entity.entityType,
          bucket,
          count: 1,
          hashHiSum: hashHi,
          hashLoSum: hashLo,
        });
      }
    }

    const sorted = [...accum.values()].sort((a, b) => {
      if (a.entityType < b.entityType) return -1;
      if (a.entityType > b.entityType) return 1;
      return a.bucket - b.bucket;
    });
    return Promise.resolve(sorted);
  }

  saveSearchIndexChunks(
    generation: string,
    seq: number,
    chunks: readonly string[],
  ): Promise<void> {
    this.searchChunks = { generation, seq, chunks: [...chunks] };
    return Promise.resolve();
  }

  loadSearchIndexChunks(): Promise<{
    readonly generation: string;
    readonly seq: number;
    readonly chunks: readonly string[];
  } | null> {
    if (!this.searchChunks) return Promise.resolve(null);
    return Promise.resolve({
      generation: this.searchChunks.generation,
      seq: this.searchChunks.seq,
      chunks: [...this.searchChunks.chunks],
    });
  }

  clearSearchIndexChunks(): Promise<void> {
    this.searchChunks = null;
    return Promise.resolve();
  }

  clearAll(): Promise<void> {
    this.entities.clear();
    this.meta = null;
    this.searchChunks = null;
    return Promise.resolve();
  }

  selfHealReset(): Promise<void> {
    this.entities.clear();
    this.meta = null;
    this.searchChunks = null;
    return Promise.resolve();
  }

  close(): Promise<void> {
    return Promise.resolve();
  }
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
  private seqCounter = 0;
  private txTail: Promise<void> = Promise.resolve();

  constructor(namespace: string) {
    this.namespace = namespace;
  }

  enqueue(record: OutboxMutationRecord): Promise<void> {
    this.mutations.set(record.mutationId, { ...record });
    if (record.clientSeq > this.seqCounter) {
      this.seqCounter = record.clientSeq;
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
    const next = updater(prev);
    this.mutations.set(mutationId, next);
    return Promise.resolve(next);
  }

  runAtomicOutboxTx<T>(fn: (tx: OutboxTxContext) => Promise<T>): Promise<T> {
    const run = async (): Promise<T> => {
      const snapMutations = new Map(this.mutations);
      const snapDeadLetters = new Map(this.deadLetters);
      const snapMergeReviews = new Map(this.mergeReviews);
      const snapAliases = new Map(this.aliases);

      const tx: OutboxTxContext = {
        getAllMutations: () =>
          Promise.resolve([...this.mutations.values()].sort((a, b) => a.clientSeq - b.clientSeq)),
        putMutation: (record) => {
          this.mutations.set(record.mutationId, { ...record });
          if (record.clientSeq > this.seqCounter) {
            this.seqCounter = record.clientSeq;
          }
          return Promise.resolve();
        },
        deleteMutation: (mutationId) => {
          this.mutations.delete(mutationId);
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
          return Promise.resolve();
        },
      };

      try {
        return await fn(tx);
      } catch (err) {
        this.mutations = snapMutations;
        this.deadLetters = snapDeadLetters;
        this.mergeReviews = snapMergeReviews;
        this.aliases = snapAliases;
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
    return Promise.resolve();
  }

  listMergeReviews(): Promise<AutoMergeReviewRecord[]> {
    return Promise.resolve([...this.mergeReviews.values()]);
  }

  dismissMergeReview(reviewId: string): Promise<void> {
    const existing = this.mergeReviews.get(reviewId);
    if (existing) {
      this.mergeReviews.set(reviewId, { ...existing, dismissed: true });
    }
    return Promise.resolve();
  }

  putAlias(
    entityType: SyncEntityType,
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

  clearAll(): Promise<void> {
    this.mutations.clear();
    this.deadLetters.clear();
    this.pendingBlobs.clear();
    this.diagnostics = [];
    this.mergeReviews.clear();
    this.aliases.clear();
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
