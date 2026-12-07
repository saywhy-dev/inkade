import {
  asAttachmentId,
  asDocumentId,
  asSpaceId,
  asWorkspaceId,
  computeSyncEntityChecksum,
  createClientDeterministicId,
  extractExcerpt,
  ID_PREFIXES,
  isPlainRecord,
  markdownToPlainText,
  sha256Hex,
  slugifyTitle,
  SYNC_BLOB_CHUNK_MAX_BYTES,
  SYNC_ENTITY_TYPES,
  SYNC_MAX_PROTOCOL_VERSION,
  SYNC_MAX_PUSH_BATCH_SIZE,
  SYNC_MIN_PROTOCOL_VERSION,
  SYNC_OVERSIZE_ENTITY_BYTES,
  type AttachmentId,
  type DocumentId,
  type DocumentKind,
  type SpaceId,
  type SyncChecksumBucket,
  type SyncEntityType,
  type SyncMutationEnvelope,
  type SyncMutationOp,
  type SyncPullCvrRoots,
  type SyncPullEntityRecord,
  type SyncPullResponse,
  type SyncPushResponse,
} from "@inkade/core";
import type {
  ActiveEditorRebaseBridge,
  AutoMergeReviewRecord,
  EntityDeleteRef,
  LeaderElectionEvent,
  LeaderElector,
  LocalOutboxStore,
  LocalReplicaStore,
  OutboxEscapeBundle,
  OutboxMutationRecord,
  ReplicaSyncMeta,
  StoredSyncEntity,
  SyncAuthAction,
  SyncDiagnosticEntry,
  SyncDiagnosticLevel,
  SyncDiagnosticPhase,
  SyncEnginePhase,
  SyncEngineState,
  SyncSearchDocInput,
  SyncSearchIndex,
  SyncTransport,
} from "../types.ts";
import {
  AttachmentSyncManager,
  extractReferencedAttachmentIds,
} from "./attachment-gc.ts";
import { enqueueWithCompaction } from "./compactor.ts";
import { SingleTabLeaderElector } from "./memory-store.ts";
import {
  checkAccountSwitchGuard,
  type AccountSwitchGuardResult,
} from "./namespace.ts";
import {
  packPushBatch,
  toSyncMutationEnvelope,
  utf8ByteLength,
} from "./partitioner.ts";
import { buildAliasMap, settlePushResult } from "./rebase.ts";
import { utf8Encode } from "./utf8.ts";

const DEFAULT_LOCAL_DEBOUNCE_MS = 250;
const DEFAULT_REQUEST_TIMEOUT_MS = 8_000;
const DEFAULT_FALLBACK_PULL_INTERVAL_MS = 60_000;
const DEFAULT_CHECKSUM_COOLDOWN_MS = 15 * 60 * 1000;
const MAX_RETRY_BACKOFF_MS = 30_000;
const MAX_BOOTSTRAP_RESTARTS = 2;

const KNOWN_ENTITY_TYPES = new Set<string>(SYNC_ENTITY_TYPES);

export interface SyncEngineOptions {
  readonly clientId?: string | undefined;
  readonly namespace: string;
  readonly replicaStore: LocalReplicaStore;
  readonly outboxStore: LocalOutboxStore;
  readonly transport: SyncTransport;
  readonly leaderElector?: LeaderElector | undefined;
  readonly searchIndex?: SyncSearchIndex | undefined;
  readonly editorRebaseBridge?: ActiveEditorRebaseBridge | undefined;
  readonly onAuthAction?: ((action: SyncAuthAction) => void | Promise<void>) | undefined;
  readonly onRevokedCleanup?: (() => void | Promise<void>) | undefined;
  readonly onQuotaDegraded?:
    | ((level: 0 | 1 | 2 | 3, error: unknown) => void | Promise<void>)
    | undefined;
  readonly onAttachmentMetaReady?: ((attachmentId: AttachmentId) => void) | undefined;
  readonly now?: (() => number) | undefined;
  readonly localDebounceMs?: number | undefined;
  readonly requestTimeoutMs?: number | undefined;
  readonly fallbackPullIntervalMs?: number | undefined;
  readonly checksumCooldownMs?: number | undefined;
  readonly isAttachmentInUndoStack?: ((id: AttachmentId) => boolean) | undefined;
  readonly initialOnline?: boolean | undefined;
}

export interface EnqueueDraftContentInput {
  readonly documentId: DocumentId;
  readonly baseVersion: number;
  readonly contentMarkdown: string;
  readonly referencedAttachmentIds?: readonly AttachmentId[] | undefined;
}

export interface StageOfflineAttachmentInput {
  readonly documentId: DocumentId | null;
  readonly filename: string;
  readonly mimeType: string;
  readonly bytes: Uint8Array;
}

export interface StageOfflineAttachmentResult {
  readonly attachmentId: AttachmentId;
  readonly downloadUrl: string;
  readonly sha256: string;
}

export interface ResolveConflictDuplicateInput {
  readonly spaceId: SpaceId;
  readonly title: string;
  readonly kind: DocumentKind;
}

export interface DiscardDeadLetterOptions {
  readonly dependentAction?: "drop" | "unblock" | undefined;
}

export interface VerifyReplicaResult {
  readonly verifiedAt: string;
  readonly lastSeq: number;
  readonly syncEpoch: string;
  readonly driftedBuckets: number;
  readonly repaired: boolean;
}

export type SyncEngineOperationErrorCode =
  | "OFFLINE"
  | "REPLICA_NOT_BOOTSTRAPPED"
  | "NOT_LEADER"
  | "PENDING_MUTATIONS"
  | "REPLICA_STALE"
  | "RATE_LIMITED";

/** Typed failure for explicit engine operations that must not be silently swallowed. */
export class SyncEngineOperationError extends Error {
  readonly code: SyncEngineOperationErrorCode;

  constructor(code: SyncEngineOperationErrorCode, message: string) {
    super(message);
    this.name = "SyncEngineOperationError";
    this.code = code;
  }
}

interface PendingDraftEntry {
  readonly documentId: DocumentId;
  readonly baseVersion: number;
  readonly contentMarkdown: string;
  readonly referencedAttachmentIds: readonly AttachmentId[];
}

function createDiagnosticId(): string {
  return `diag_${createClientDeterministicId(ID_PREFIXES.event).slice(4)}`;
}

function createDefaultClientId(): string {
  return `cli_${createClientDeterministicId(ID_PREFIXES.event).slice(4)}`;
}

function createResolutionMutationId(): string {
  return `mut_${createClientDeterministicId(ID_PREFIXES.event).slice(4)}`;
}

const SINGLE_MUTATION_413_DLQ_MIN_BYTES = 16 * 1024;

function measureJsonUtf8Bytes(value: unknown): number {
  const serialized = JSON.stringify(value);
  if (typeof TextEncoder === "function") {
    return new TextEncoder().encode(serialized).byteLength;
  }
  return serialized.length;
}

function extractErrorStatus(err: unknown): number | null {
  if (!err || typeof err !== "object") return null;
  const rec = err as { readonly status?: unknown; readonly httpStatus?: unknown };
  if (typeof rec.status === "number" && Number.isFinite(rec.status)) return rec.status;
  if (typeof rec.httpStatus === "number" && Number.isFinite(rec.httpStatus)) return rec.httpStatus;
  return null;
}

function extractErrorCode(err: unknown): string | null {
  if (!err || typeof err !== "object") return null;
  const code = (err as { readonly code?: unknown }).code;
  return typeof code === "string" ? code : null;
}

function extractErrorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function isTokenRevokedError(err: unknown): boolean {
  return extractErrorCode(err) === "TOKEN_REVOKED";
}

function isSessionExpiredError(err: unknown): boolean {
  const code = extractErrorCode(err);
  if (code === "TOKEN_REVOKED") return false;
  return code === "SESSION_EXPIRED" || extractErrorStatus(err) === 401;
}

function isPayloadTooLargeError(err: unknown): boolean {
  return extractErrorStatus(err) === 413 || extractErrorCode(err) === "PAYLOAD_TOO_LARGE";
}

function isValidationBadRequestError(err: unknown): boolean {
  return extractErrorStatus(err) === 400 || extractErrorCode(err) === "VALIDATION_ERROR";
}

function isQuotaExceededError(err: unknown): boolean {
  if (err instanceof Error && err.name === "QuotaExceededError") return true;
  return extractErrorCode(err) === "QuotaExceededError";
}

function isTimeoutOrAbortError(err: unknown): boolean {
  if (err instanceof Error && (err.name === "AbortError" || err.name === "TimeoutError")) {
    return true;
  }
  const msg = extractErrorMessage(err);
  return /timed out|timeout|aborted/i.test(msg);
}

function computePushBackoffMs(retryCount: number): number {
  const exponent = Math.max(0, retryCount - 1);
  return Math.min(MAX_RETRY_BACKOFF_MS, 1_000 * 2 ** exponent);
}

function buildSearchDocInputFromRecord(data: Record<string, unknown>): SyncSearchDocInput | null {
  if (typeof data.id !== "string" || typeof data.spaceId !== "string") {
    return null;
  }
  if (data.visibility === "system_hidden" || data.visibility === "tasks_inbox") {
    return null;
  }
  if (typeof data.trashedAt === "string" && data.trashedAt.length > 0) {
    return null;
  }
  const title = typeof data.title === "string" ? data.title : "";
  const contentMarkdown = typeof data.contentMarkdown === "string" ? data.contentMarkdown : "";
  const contentText =
    typeof data.contentText === "string"
      ? data.contentText
      : markdownToPlainText(contentMarkdown);
  const tags = Array.isArray(data.tags)
    ? data.tags.filter((t): t is string => typeof t === "string")
    : [];
  const updatedAt =
    typeof data.updatedAt === "string" ? data.updatedAt : new Date().toISOString();

  return {
    id: asDocumentId(data.id),
    spaceId: asSpaceId(data.spaceId),
    title,
    contentText,
    tags,
    updatedAt,
  };
}

function extractBucketDrift(
  localBuckets: readonly SyncChecksumBucket[],
  serverBuckets: readonly SyncChecksumBucket[],
): Map<SyncEntityType, number[]> {
  const localMap = new Map<string, SyncChecksumBucket>();
  const serverMap = new Map<string, SyncChecksumBucket>();
  const allKeys = new Set<string>();

  for (const b of localBuckets) {
    const k = `${b.entityType}:${b.bucket}`;
    localMap.set(k, b);
    allKeys.add(k);
  }
  for (const b of serverBuckets) {
    const k = `${b.entityType}:${b.bucket}`;
    serverMap.set(k, b);
    allKeys.add(k);
  }

  const driftedByType = new Map<SyncEntityType, Set<number>>();
  for (const k of allKeys) {
    const l = localMap.get(k);
    const s = serverMap.get(k);
    const matches =
      l !== undefined &&
      s !== undefined &&
      l.count === s.count &&
      l.hashHiSum === s.hashHiSum &&
      l.hashLoSum === s.hashLoSum;
    if (matches) continue;

    const sample = s ?? l;
    if (!sample) continue;
    const set = driftedByType.get(sample.entityType) ?? new Set<number>();
    set.add(sample.bucket);
    driftedByType.set(sample.entityType, set);
  }

  const out = new Map<SyncEntityType, number[]>();
  for (const [entityType, buckets] of driftedByType) {
    out.set(
      entityType,
      [...buckets].sort((a, b) => a - b),
    );
  }
  return out;
}

function createInitialMeta(): ReplicaSyncMeta {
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

function resolveInitialOnline(explicitOnline: boolean | undefined): boolean {
  if (explicitOnline !== undefined) return explicitOnline;
  if (typeof navigator !== "undefined") {
    const maybeOnline = (navigator as { readonly onLine?: unknown }).onLine;
    if (typeof maybeOnline === "boolean") {
      return maybeOnline;
    }
  }
  return true;
}

/**
 * Pure platform-neutral Inkade client sync engine orchestrating Two-Stage Bootstrap,
 * compacted Outbox push with >400KB chunking and 413 halving, 8s Lie-Fi circuit breaking,
 * `A->B->C` continuous rebase, Mode B delta + Mode C root CVR, bucket checksum drift repair,
 * 24h orphan attachment GC, and strict 401 layering.
 */
export class SyncEngine {
  private readonly clientId: string;
  private readonly namespace: string;
  private readonly replicaStore: LocalReplicaStore;
  private readonly outboxStore: LocalOutboxStore;
  private readonly transport: SyncTransport;
  private readonly leaderElector: LeaderElector;
  private readonly searchIndex: SyncSearchIndex | undefined;
  private readonly editorRebaseBridge: ActiveEditorRebaseBridge | undefined;
  private readonly onAuthAction:
    | ((action: SyncAuthAction) => void | Promise<void>)
    | undefined;
  private readonly onRevokedCleanup: (() => void | Promise<void>) | undefined;
  private readonly onQuotaDegraded:
    | ((level: 0 | 1 | 2 | 3, error: unknown) => void | Promise<void>)
    | undefined;
  private readonly onAttachmentMetaReady: ((attachmentId: AttachmentId) => void) | undefined;
  private readonly now: () => number;
  private readonly localDebounceMs: number;
  private readonly requestTimeoutMs: number;
  private readonly fallbackPullIntervalMs: number;
  private readonly checksumCooldownMs: number;
  private readonly isAttachmentInUndoStack:
    | ((id: AttachmentId) => boolean)
    | undefined;
  private readonly attachmentManager: AttachmentSyncManager;

  private readonly listeners = new Set<(state: SyncEngineState) => void>();
  private readonly pendingLocalDrafts = new Map<DocumentId, PendingDraftEntry>();

  private started = false;
  private online: boolean;
  private phase: SyncEnginePhase;
  private isLeader: boolean;
  private currentPushBatchSize: number = SYNC_MAX_PUSH_BATCH_SIZE;
  private lastSyncAt: string | null = null;
  private lastError: string | null = null;
  private quotaDegradedLevel: 0 | 1 | 2 | 3 = 0;

  private cachedMeta: ReplicaSyncMeta | null = null;
  private cachedStateSnapshot: SyncEngineState | null = null;
  private cachedCounts = {
    pendingCount: 0,
    inFlightCount: 0,
    conflictCount: 0,
    deadLetterCount: 0,
    pendingBlobCount: 0,
    mergeReviewCount: 0,
  };

  private stopController = new AbortController();
  private onlineController = new AbortController();
  private draftDebounceTimer: ReturnType<typeof setTimeout> | null = null;
  private pushScheduleTimer: ReturnType<typeof setTimeout> | null = null;
  private retryBackoffTimer: ReturnType<typeof setTimeout> | null = null;
  private fallbackPullTimer: ReturnType<typeof setInterval> | null = null;

  private activeSyncPromise: Promise<void> | null = null;
  private syncRequestedAgain = false;
  private outboxOpTail: Promise<void> = Promise.resolve();

  constructor(options: SyncEngineOptions) {
    this.clientId = options.clientId ?? createDefaultClientId();
    this.namespace = options.namespace;
    this.replicaStore = options.replicaStore;
    this.outboxStore = options.outboxStore;
    this.transport = options.transport;
    this.leaderElector = options.leaderElector ?? new SingleTabLeaderElector();
    this.searchIndex = options.searchIndex;
    this.editorRebaseBridge = options.editorRebaseBridge;
    this.onAuthAction = options.onAuthAction;
    this.onRevokedCleanup = options.onRevokedCleanup;
    this.onQuotaDegraded = options.onQuotaDegraded;
    this.onAttachmentMetaReady = options.onAttachmentMetaReady;
    this.now = options.now ?? (() => Date.now());
    this.localDebounceMs = options.localDebounceMs ?? DEFAULT_LOCAL_DEBOUNCE_MS;
    this.requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
    this.fallbackPullIntervalMs =
      options.fallbackPullIntervalMs ?? DEFAULT_FALLBACK_PULL_INTERVAL_MS;
    this.checksumCooldownMs = options.checksumCooldownMs ?? DEFAULT_CHECKSUM_COOLDOWN_MS;
    this.isAttachmentInUndoStack = options.isAttachmentInUndoStack;

    this.online = resolveInitialOnline(options.initialOnline);
    this.phase = this.online ? "idle" : "offline";
    if (!this.online) {
      this.onlineController.abort(new Error("SyncEngine started offline"));
    }
    this.isLeader = this.leaderElector.isLeader;

    this.attachmentManager = new AttachmentSyncManager({
      outboxStore: this.outboxStore,
      replicaStore: this.replicaStore,
      transport: this.transport,
    });
  }

  /**
   * Starts leader election, recovers orphaned `in_flight` mutations from crashes,
   * loads initial metadata, and installs fallback timers on the leader tab.
   */
  async start(): Promise<void> {
    if (this.started) return;
    this.started = true;
    if (this.stopController.signal.aborted) {
      this.stopController = new AbortController();
    }
    if (this.online && this.onlineController.signal.aborted) {
      this.onlineController = new AbortController();
    } else if (!this.online && !this.onlineController.signal.aborted) {
      this.onlineController.abort(new Error("SyncEngine started offline"));
    }

    await this.recoverOrphanedInFlightMutations();
    this.cachedMeta = await this.replicaStore.getMeta();

    await this.leaderElector.start(
      (nextLeader) => {
        const changed = this.isLeader !== nextLeader;
        this.isLeader = nextLeader;
        if (nextLeader) {
          this.startFallbackPullTimer();
          if (changed && this.started && this.online && this.canHitNetwork()) {
            void this.syncNow().catch((err) => {
              void this.recordDiagnostic(
                "warn",
                "leader",
                `Leader promotion sync failed: ${extractErrorMessage(err)}`,
              );
            });
          }
        } else {
          this.stopFallbackPullTimer();
        }
        if (changed) {
          void this.recordDiagnostic(
            "info",
            "leader",
            nextLeader ? "Acquired sync leader lock" : "Released sync leader lock",
          );
          void this.refreshState();
        }
      },
      (event: LeaderElectionEvent) => {
        if (event.type === "sync_poke" && this.isLeader && this.started) {
          this.triggerPoke();
        } else if (event.type === "state_updated" && !this.isLeader) {
          void this.refreshState();
        }
      },
    );

    this.isLeader = this.leaderElector.isLeader;
    if (this.isLeader && this.canHitNetwork()) {
      this.startFallbackPullTimer();
    }
    await this.refreshState();
  }

  /**
   * Stops sync timers, flushes buffered local drafts to the durable outbox so no
   * keystrokes are lost, aborts in-flight requests, and releases leadership.
   */
  async stop(): Promise<void> {
    this.started = false;
    this.clearTimers();
    this.stopController.abort(new Error("SyncEngine stopped"));
    await this.flushLocalDraftsNow();
    if (this.activeSyncPromise) {
      try {
        await this.activeSyncPromise;
      } catch {
        // Active cycle already records its own abort diagnostic; stopping awaits settlement cleanly.
      }
    }
    await this.leaderElector.release();
    this.isLeader = this.leaderElector.isLeader;
    await this.refreshState();
  }

  /**
   * Returns a referentially stable immutable snapshot of the current `SyncEngineState`.
   */
  getState(): SyncEngineState {
    const serverInstanceId = this.cachedMeta?.serverInstanceId ?? null;
    const syncEpoch = this.cachedMeta?.syncEpoch ?? null;
    const lastSeq = this.cachedMeta?.lastSeq ?? 0;
    const bootstrapComplete = this.cachedMeta?.bootstrapComplete ?? false;
    const prev = this.cachedStateSnapshot;
    if (
      prev !== null &&
      prev.phase === this.phase &&
      prev.online === this.online &&
      prev.isLeader === this.isLeader &&
      prev.namespace === this.namespace &&
      prev.clientId === this.clientId &&
      prev.serverInstanceId === serverInstanceId &&
      prev.syncEpoch === syncEpoch &&
      prev.lastSeq === lastSeq &&
      prev.bootstrapComplete === bootstrapComplete &&
      prev.pendingCount === this.cachedCounts.pendingCount &&
      prev.inFlightCount === this.cachedCounts.inFlightCount &&
      prev.conflictCount === this.cachedCounts.conflictCount &&
      prev.deadLetterCount === this.cachedCounts.deadLetterCount &&
      prev.pendingBlobCount === this.cachedCounts.pendingBlobCount &&
      prev.mergeReviewCount === this.cachedCounts.mergeReviewCount &&
      prev.lastSyncAt === this.lastSyncAt &&
      prev.lastError === this.lastError &&
      prev.quotaDegradedLevel === this.quotaDegradedLevel
    ) {
      return prev;
    }
    const next: SyncEngineState = {
      phase: this.phase,
      online: this.online,
      isLeader: this.isLeader,
      namespace: this.namespace,
      clientId: this.clientId,
      serverInstanceId,
      syncEpoch,
      lastSeq,
      bootstrapComplete,
      pendingCount: this.cachedCounts.pendingCount,
      inFlightCount: this.cachedCounts.inFlightCount,
      conflictCount: this.cachedCounts.conflictCount,
      deadLetterCount: this.cachedCounts.deadLetterCount,
      pendingBlobCount: this.cachedCounts.pendingBlobCount,
      mergeReviewCount: this.cachedCounts.mergeReviewCount,
      lastSyncAt: this.lastSyncAt,
      lastError: this.lastError,
      quotaDegradedLevel: this.quotaDegradedLevel,
    };
    this.cachedStateSnapshot = next;
    return next;
  }

  /**
   * Subscribes a listener to state changes and returns an unsubscribe handle.
   */
  subscribe(listener: (state: SyncEngineState) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /**
   * Immediately writes a semantic mutation into the durable outbox with compaction
   * and schedules a background push on the leader.
   */
  async enqueueMutation(op: SyncMutationOp): Promise<OutboxMutationRecord> {
    const record = await this.serializeOutboxOp(() =>
      enqueueWithCompaction(this.outboxStore, {
        clientId: this.clientId,
        op,
        nowIso: this.nowIso(),
        nowMs: this.now(),
      }),
    );
    await this.refreshState();
    this.schedulePushOrPoke();
    return record;
  }

  /**
   * Buffers editor markdown edits locally and flushes to the outbox within `<= localDebounceMs` (250ms).
   */
  enqueueDraftContent(input: EnqueueDraftContentInput): void {
    const prev = this.pendingLocalDrafts.get(input.documentId);
    const extracted = extractReferencedAttachmentIds(input.contentMarkdown);
    const mergedRefs = [
      ...new Set([
        ...(prev?.referencedAttachmentIds ?? []),
        ...(input.referencedAttachmentIds ?? []),
        ...extracted,
      ]),
    ];
    this.pendingLocalDrafts.set(input.documentId, {
      documentId: input.documentId,
      baseVersion: prev ? prev.baseVersion : input.baseVersion,
      contentMarkdown: input.contentMarkdown,
      referencedAttachmentIds: mergedRefs,
    });

    if (this.draftDebounceTimer !== null) {
      clearTimeout(this.draftDebounceTimer);
      this.draftDebounceTimer = null;
    }

    if (this.localDebounceMs <= 0) {
      void this.flushLocalDraftsNow().catch((err) => {
        void this.recordDiagnostic(
          "error",
          "storage",
          `Draft flush failed: ${extractErrorMessage(err)}`,
        );
      });
      return;
    }

    this.draftDebounceTimer = setTimeout(() => {
      this.draftDebounceTimer = null;
      void this.flushLocalDraftsNow().catch((err) => {
        void this.recordDiagnostic(
          "error",
          "storage",
          `Debounced draft flush failed: ${extractErrorMessage(err)}`,
        );
      });
    }, this.localDebounceMs);
  }

  /**
   * Immediately drains all debounced local drafts into the strict outbox store.
   * Should be invoked on `visibilitychange`, `pagehide`, and before PWA updates.
   */
  async flushLocalDraftsNow(): Promise<void> {
    if (this.draftDebounceTimer !== null) {
      clearTimeout(this.draftDebounceTimer);
      this.draftDebounceTimer = null;
    }
    if (this.pendingLocalDrafts.size === 0) {
      return;
    }
    const entries = [...this.pendingLocalDrafts.values()];
    this.pendingLocalDrafts.clear();

    await this.serializeOutboxOp(async () => {
      for (const draft of entries) {
        await enqueueWithCompaction(this.outboxStore, {
          clientId: this.clientId,
          op: {
            kind: "document.update_content",
            entityId: draft.documentId,
            baseVersion: draft.baseVersion,
            contentMarkdown: draft.contentMarkdown,
            contentSha256: sha256Hex(draft.contentMarkdown),
            ...(draft.referencedAttachmentIds.length > 0
              ? { referencedAttachmentIds: draft.referencedAttachmentIds }
              : {}),
          },
          nowIso: this.nowIso(),
          nowMs: this.now(),
        });
      }
    });

    await this.refreshState();
    this.schedulePushOrPoke();
  }

  /**
   * Stages an offline attachment blob with deterministic `att_<ulid>` ID and SHA-256.
   */
  async stageOfflineAttachment(
    input: StageOfflineAttachmentInput,
  ): Promise<StageOfflineAttachmentResult> {
    const attachmentId = createClientDeterministicId(ID_PREFIXES.attachment);
    const sha256 = sha256Hex(input.bytes);
    const aliases = buildAliasMap(await this.outboxStore.listAliases());
    const resolvedDocId =
      input.documentId !== null
        ? asDocumentId(aliases.get(input.documentId) ?? input.documentId)
        : null;
    const copy = new Uint8Array(input.bytes.byteLength);
    copy.set(input.bytes);

    await this.outboxStore.putPendingBlob({
      attachmentId,
      documentId: resolvedDocId,
      filename: input.filename,
      mimeType: input.mimeType,
      byteSize: copy.byteLength,
      sha256,
      bytes: copy,
      status: "pending_upload",
      createdAt: this.nowIso(),
      orphanedAt: null,
    });
    await this.refreshState();
    this.schedulePushOrPoke();

    return {
      attachmentId,
      downloadUrl: `/api/v1/attachments/${attachmentId}/download`,
      sha256,
    };
  }

  /**
   * Runs a full leader-only sync cycle (Bootstrap -> Push -> Attachments -> Pull/CVR -> Checksum -> GC).
   */
  async syncNow(): Promise<void> {
    await this.flushLocalDraftsNow();

    if (!this.isLeader || !this.online || !this.canHitNetwork()) {
      await this.refreshState();
      return;
    }

    if (this.activeSyncPromise !== null) {
      this.syncRequestedAgain = true;
      await this.activeSyncPromise;
      return;
    }

    const cycle = this.runSyncLoop();
    this.activeSyncPromise = cycle;
    try {
      await cycle;
    } finally {
      this.activeSyncPromise = null;
    }
  }

  /**
   * Requests a prompt sync cycle (e.g. from SSE `sync.poke` or peer BroadcastChannel).
   */
  triggerPoke(): void {
    if (!this.isLeader) {
      this.leaderElector.broadcast({
        type: "sync_poke",
        sourceClientId: this.clientId,
      });
      return;
    }
    if (!this.online || !this.canHitNetwork()) return;
    void this.syncNow().catch((err) => {
      void this.recordDiagnostic(
        "warn",
        "pull",
        `Poke sync failed: ${extractErrorMessage(err)}`,
      );
    });
  }

  /**
   * Updates network connectivity state; triggers immediate sync when coming back online.
   */
  setOnline(online: boolean): void {
    const wasOnline = this.online;
    this.online = online;
    if (!online) {
      if (this.pushScheduleTimer !== null) {
        clearTimeout(this.pushScheduleTimer);
        this.pushScheduleTimer = null;
      }
      if (this.retryBackoffTimer !== null) {
        clearTimeout(this.retryBackoffTimer);
        this.retryBackoffTimer = null;
      }
      if (!this.onlineController.signal.aborted) {
        this.onlineController.abort(new Error("SyncEngine went offline"));
      }
      if (this.phase !== "paused_session_expired" && this.phase !== "revoked") {
        this.phase = "offline";
      }
      void this.refreshState();
      return;
    }

    if (this.onlineController.signal.aborted) {
      this.onlineController = new AbortController();
    }
    if (this.phase === "offline") {
      this.phase = "idle";
    }
    void this.refreshState();

    if (!wasOnline && this.started) {
      void this.clearPendingRetryBackoff()
        .then(() => {
          if (!this.started || !this.online || !this.isLeader || !this.canHitNetwork()) {
            return;
          }
          return this.syncNow();
        })
        .catch((err) => {
          void this.recordDiagnostic(
            "warn",
            "push",
            `Reconnect sync failed: ${extractErrorMessage(err)}`,
          );
        });
    }
  }

  /**
   * Invoked when the tab/app becomes visible to catch up missed pokes.
   */
  onVisibilityVisible(): void {
    if (!this.started || !this.online || !this.isLeader || !this.canHitNetwork()) {
      return;
    }
    void this.syncNow().catch((err) => {
      void this.recordDiagnostic(
        "warn",
        "pull",
        `Visibility catch-up sync failed: ${extractErrorMessage(err)}`,
      );
    });
  }

  /**
   * Resumes synchronization seamlessly after the user re-authenticates from `paused_session_expired`.
   */
  async resumeAfterRelogin(): Promise<void> {
    if (this.phase === "revoked") {
      return;
    }
    if (this.phase === "paused_session_expired") {
      this.phase = this.online ? "idle" : "offline";
    }
    this.lastError = null;
    await this.serializeOutboxOp(async () => {
      await this.outboxStore.runAtomicOutboxTx(async (tx) => {
        const all = await tx.getAllMutations();
        for (const m of all) {
          if (m.status === "pending" && m.nextRetryAt > 0) {
            await tx.putMutation({
              ...m,
              nextRetryAt: 0,
              updatedAt: this.nowIso(),
            });
          }
        }
      });
    });
    if (this.started && this.isLeader && this.canHitNetwork()) {
      this.startFallbackPullTimer();
    }
    await this.refreshState();
    if (this.online && this.isLeader && this.canHitNetwork()) {
      await this.syncNow();
    }
  }

  /**
   * Resets only the read-only local replica (`inkade_replica_*`) and search index while
   * strictly preserving `inkade_outbox_*`, refreshes engine metadata, and triggers re-sync if online.
   */
  async rebuildReplicaOnly(): Promise<void> {
    await this.replicaStore.selfHealReset();
    if (this.searchIndex) {
      await this.searchIndex.clear();
    }
    await this.refreshState();
    if (this.started && this.online && this.isLeader && this.canHitNetwork()) {
      await this.syncNow();
    }
  }

  /**
   * Explicitly verifies the local replica against the server checksum buckets and repairs drift.
   * Unlike the implicit post-cycle check this ignores the local cooldown, and it surfaces failures
   * (including the server's `/sync/checksums` 15-minute `429` cooldown) as a typed error so the
   * Settings UI can report an honest result instead of a fake success.
   */
  async verifyAndRepairReplica(): Promise<VerifyReplicaResult> {
    if (!this.online || !this.canHitNetwork()) {
      throw new SyncEngineOperationError(
        "OFFLINE",
        "Cannot verify the replica while offline",
      );
    }
    if (!this.isLeader) {
      throw new SyncEngineOperationError(
        "NOT_LEADER",
        "Only the active leader tab can verify and repair the replica",
      );
    }
    await this.flushLocalDraftsNow();
    const initialMeta = await this.replicaStore.getMeta();
    if (!initialMeta || !initialMeta.bootstrapComplete) {
      throw new SyncEngineOperationError(
        "REPLICA_NOT_BOOTSTRAPPED",
        "Cannot verify the replica before the initial bootstrap completes",
      );
    }
    if (initialMeta.syncEpoch === null) {
      throw new SyncEngineOperationError(
        "REPLICA_NOT_BOOTSTRAPPED",
        "Replica has no sync epoch; run Sync Now first",
      );
    }

    const activeMutations = await this.outboxStore.listMutations();
    if (activeMutations.length > 0) {
      await this.runPushPhase();
      await this.runAttachmentUploadPhase();
      await this.runPullPhase();
      const remaining = await this.outboxStore.listMutations();
      if (remaining.length > 0) {
        throw new SyncEngineOperationError(
          "PENDING_MUTATIONS",
          "Sync or resolve pending local mutations and conflicts before verifying the replica",
        );
      }
    }

    try {
      const outcome = await this.runChecksumRepairPhase({ force: true, allowPullRetry: true });
      const verifiedMeta = (await this.replicaStore.getMeta()) ?? initialMeta;
      this.lastError = null;
      await this.refreshState();
      return {
        verifiedAt: this.nowIso(),
        lastSeq: verifiedMeta.lastSeq,
        syncEpoch: verifiedMeta.syncEpoch ?? initialMeta.syncEpoch,
        driftedBuckets: outcome.driftedBuckets,
        repaired: outcome.driftedBuckets > 0,
      };
    } catch (err) {
      await this.handleAuthError(err);
      if (extractErrorStatus(err) === 429 || extractErrorCode(err) === "RATE_LIMITED") {
        const latest = (await this.replicaStore.getMeta()) ?? initialMeta;
        await this.replicaStore.putMeta({ ...latest, lastChecksumAt: this.now() });
        await this.recordDiagnostic(
          "warn",
          "checksum",
          `Manual replica verification rate limited (429); cooldown restarted`,
        );
        await this.refreshState();
        throw new SyncEngineOperationError(
          "RATE_LIMITED",
          extractErrorMessage(err),
        );
      }
      await this.refreshState();
      throw err;
    }
  }

  /**
   * Swallows a checksum-phase failure so an unavailable/throttled checksum endpoint never
   * breaks the normal push/pull loop; a `429` cooldown is honoured by backing off locally.
   */
  private async handleChecksumPhaseError(err: unknown): Promise<void> {
    if (await this.handleAuthError(err)) return;
    const message = extractErrorMessage(err);
    if (extractErrorStatus(err) === 429 || extractErrorCode(err) === "RATE_LIMITED") {
      // Restart the local cooldown so we do not hammer a rate-limited endpoint.
      const latest = (await this.replicaStore.getMeta()) ?? createInitialMeta();
      await this.replicaStore.putMeta({ ...latest, lastChecksumAt: this.now() });
      await this.recordDiagnostic(
        "warn",
        "checksum",
        `Checksum verification rate limited; backing off for ${Math.round(this.checksumCooldownMs / 60_000)} min`,
      );
      return;
    }
    await this.recordDiagnostic("warn", "checksum", `Checksum phase skipped: ${message}`);
  }

  async resolveConflictKeepLocal(mutationId: string): Promise<void> {
    await this.serializeOutboxOp(async () => {
      const nowIso = this.nowIso();
      await this.outboxStore.runAtomicOutboxTx(async (tx) => {
        const all = await tx.getAllMutations();
        const target = all.find((m) => m.mutationId === mutationId);
        if (!target || target.status !== "conflict" || !target.conflictDetail) {
          throw new Error(`Conflict mutation ${mutationId} not found`);
        }
        const detail = target.conflictDetail;
        const followup = all.find(
          (m) =>
            m.mutationId !== target.mutationId &&
            m.status === "pending" &&
            m.op.kind === "document.update_content" &&
            m.op.entityId === detail.entityId,
        );
        const localMarkdown =
          followup && followup.op.kind === "document.update_content"
            ? (followup.op.contentMarkdown ?? detail.localContentMarkdown)
            : detail.localContentMarkdown;

        if (followup) {
          await tx.deleteMutation(followup.mutationId);
        }

        let nextOp = target.op;
        if (nextOp.kind === "document.update_content") {
          const mergedRefs =
            followup && followup.op.kind === "document.update_content"
              ? [
                  ...new Set([
                    ...(nextOp.referencedAttachmentIds ?? []),
                    ...(followup.op.referencedAttachmentIds ?? []),
                  ]),
                ]
              : nextOp.referencedAttachmentIds;
          nextOp = {
            kind: "document.update_content",
            entityId: nextOp.entityId,
            baseVersion: detail.serverVersion,
            contentMarkdown: localMarkdown,
            contentSha256: sha256Hex(localMarkdown),
            ...(mergedRefs && mergedRefs.length > 0 ? { referencedAttachmentIds: mergedRefs } : {}),
          };
        }

        const freshMutationId = createResolutionMutationId();
        await tx.deleteMutation(target.mutationId);
        await tx.putMutation({
          ...target,
          mutationId: freshMutationId,
          status: "pending",
          op: nextOp,
          retryCount: 0,
          nextRetryAt: 0,
          derivedFromMutationId: target.mutationId,
          conflictDetail: null,
          lastErrorCode: null,
          lastErrorMessage: null,
          updatedAt: nowIso,
        });
        for (const other of all) {
          if (
            other.mutationId === target.mutationId ||
            other.mutationId === followup?.mutationId ||
            !other.dependsOn.includes(target.mutationId)
          ) {
            continue;
          }
          await tx.putMutation({
            ...other,
            dependsOn: other.dependsOn.map((dep) =>
              dep === target.mutationId ? freshMutationId : dep,
            ),
            updatedAt: nowIso,
          });
        }
      });
    });
    await this.refreshState();
    this.schedulePushOrPoke();
  }

  async resolveConflictAcceptServer(mutationId: string): Promise<void> {
    const appliedDoc = await this.serializeOutboxOp(async () => {
      const nowIso = this.nowIso();
      const detail = await this.outboxStore.runAtomicOutboxTx(async (tx) => {
        const all = await tx.getAllMutations();
        const target = all.find((m) => m.mutationId === mutationId);
        if (!target || target.status !== "conflict" || !target.conflictDetail) {
          throw new Error(`Conflict mutation ${mutationId} not found`);
        }
        const detailSnapshot = target.conflictDetail;
        await tx.deleteMutation(mutationId);
        const followup = all.find(
          (m) =>
            m.mutationId !== mutationId &&
            m.status === "pending" &&
            m.op.kind === "document.update_content" &&
            m.op.entityId === detailSnapshot.entityId,
        );
        if (followup) {
          await tx.deleteMutation(followup.mutationId);
        }
        return detailSnapshot;
      });
      return { detail, nowIso };
    });

    if (appliedDoc.detail) {
      const detail = appliedDoc.detail;
      const existing = await this.replicaStore.getEntity<Record<string, unknown>>(
        "document",
        detail.entityId,
      );
      const baseData = isPlainRecord(existing?.data)
        ? existing.data
        : { id: detail.entityId, kind: "article", title: "", tags: [] };
      const nextData: Record<string, unknown> = {
        ...baseData,
        contentMarkdown: detail.serverContentMarkdown,
        contentText: markdownToPlainText(detail.serverContentMarkdown),
        version: detail.serverVersion,
        updatedAt: appliedDoc.nowIso,
      };
      await this.replicaStore.applyEntriesMonotonic([
        {
          key: `document:${detail.entityId}`,
          entityType: "document",
          entityId: detail.entityId,
          spaceId: existing?.spaceId ?? null,
          documentId: detail.entityId,
          syncSeq: existing?.syncSeq ?? 0,
          version: detail.serverVersion,
          updatedAt: appliedDoc.nowIso,
          data: nextData,
        },
      ]);
      const searchDoc = buildSearchDocInputFromRecord(nextData);
      if (searchDoc && this.searchIndex) {
        await this.searchIndex.upsertDocuments([searchDoc]);
      }
    }

    await this.refreshState();
  }

  async resolveConflictManualMerge(mutationId: string, mergedMarkdown: string): Promise<void> {
    const resolved = await this.serializeOutboxOp(async () => {
      const nowIso = this.nowIso();
      const detail = await this.outboxStore.runAtomicOutboxTx(async (tx) => {
        const all = await tx.getAllMutations();
        const target = all.find((m) => m.mutationId === mutationId);
        if (!target || target.status !== "conflict" || !target.conflictDetail) {
          throw new Error(`Conflict mutation ${mutationId} not found`);
        }
        const conflictDetail = target.conflictDetail;
        const followup = all.find(
          (m) =>
            m.mutationId !== target.mutationId &&
            m.status === "pending" &&
            m.op.kind === "document.update_content" &&
            m.op.entityId === conflictDetail.entityId,
        );
        if (followup) {
          await tx.deleteMutation(followup.mutationId);
        }

        const refs = extractReferencedAttachmentIds(mergedMarkdown);
        const nextOp: SyncMutationOp =
          target.op.kind === "document.update_content"
            ? {
                kind: "document.update_content",
                entityId: target.op.entityId,
                baseVersion: conflictDetail.serverVersion,
                contentMarkdown: mergedMarkdown,
                contentSha256: sha256Hex(mergedMarkdown),
                ...(refs.length > 0 ? { referencedAttachmentIds: refs } : {}),
              }
            : target.op;

        const freshMutationId = createResolutionMutationId();
        await tx.deleteMutation(target.mutationId);
        await tx.putMutation({
          ...target,
          mutationId: freshMutationId,
          status: "pending",
          op: nextOp,
          retryCount: 0,
          nextRetryAt: 0,
          derivedFromMutationId: target.mutationId,
          conflictDetail: null,
          lastErrorCode: null,
          lastErrorMessage: null,
          updatedAt: nowIso,
        });
        for (const other of all) {
          if (
            other.mutationId === target.mutationId ||
            other.mutationId === followup?.mutationId ||
            !other.dependsOn.includes(target.mutationId)
          ) {
            continue;
          }
          await tx.putMutation({
            ...other,
            dependsOn: other.dependsOn.map((dep) =>
              dep === target.mutationId ? freshMutationId : dep,
            ),
            updatedAt: nowIso,
          });
        }
        return conflictDetail;
      });
      return { detail, nowIso };
    });

    if (resolved.detail) {
      const detail = resolved.detail;
      const existing = await this.replicaStore.getEntity<Record<string, unknown>>(
        "document",
        detail.entityId,
      );
      const baseData = isPlainRecord(existing?.data)
        ? existing.data
        : { id: detail.entityId, kind: "article", title: "", tags: [] };
      const nextData: Record<string, unknown> = {
        ...baseData,
        contentMarkdown: mergedMarkdown,
        contentText: markdownToPlainText(mergedMarkdown),
        excerpt: extractExcerpt(mergedMarkdown),
        version: detail.serverVersion,
        updatedAt: resolved.nowIso,
      };
      await this.replicaStore.applyEntriesMonotonic([
        {
          key: `document:${detail.entityId}`,
          entityType: "document",
          entityId: detail.entityId,
          spaceId: existing?.spaceId ?? null,
          documentId: detail.entityId,
          syncSeq: existing?.syncSeq ?? 0,
          version: detail.serverVersion,
          updatedAt: resolved.nowIso,
          data: nextData,
        },
      ]);
      const searchDoc = buildSearchDocInputFromRecord(nextData);
      if (searchDoc && this.searchIndex) {
        await this.searchIndex.upsertDocuments([searchDoc]);
      }
    }

    await this.refreshState();
    this.schedulePushOrPoke();
  }

  async resolveConflictDuplicateAsNew(
    mutationId: string,
    input: ResolveConflictDuplicateInput,
  ): Promise<OutboxMutationRecord> {
    const conflict = await this.outboxStore.getMutation(mutationId);
    if (!conflict || conflict.status !== "conflict" || !conflict.conflictDetail) {
      throw new Error(`Conflict mutation ${mutationId} not found`);
    }

    const originalId = conflict.conflictDetail.entityId;
    const allBefore = await this.outboxStore.listMutations();
    const followup = allBefore.find(
      (m) =>
        m.mutationId !== mutationId &&
        m.status === "pending" &&
        m.op.kind === "document.update_content" &&
        m.op.entityId === originalId,
    );
    const localContent =
      followup && followup.op.kind === "document.update_content"
        ? (followup.op.contentMarkdown ?? conflict.conflictDetail.localContentMarkdown)
        : conflict.conflictDetail.localContentMarkdown;

    const existingOriginal = await this.replicaStore.getEntity<Record<string, unknown>>(
      "document",
      originalId,
    );
    const originalData = isPlainRecord(existingOriginal?.data) ? existingOriginal.data : null;
    const workspaceId =
      originalData && typeof originalData.workspaceId === "string"
        ? asWorkspaceId(originalData.workspaceId)
        : asWorkspaceId("ws_local");

    await this.resolveConflictAcceptServer(mutationId);

    const newDocId = createClientDeterministicId(ID_PREFIXES.document);
    const referencedAttachmentIds = extractReferencedAttachmentIds(localContent);
    const nowIso = this.nowIso();
    const record = await this.enqueueMutation({
      kind: "document.create",
      entityId: newDocId,
      ...(referencedAttachmentIds.length > 0 ? { referencedAttachmentIds } : {}),
      input: {
        spaceId: input.spaceId,
        kind: input.kind,
        title: input.title,
        contentMarkdown: localContent,
        sourceMeta: {
          duplicateOf: originalId,
        },
      },
    });

    const optimisticDoc: Record<string, unknown> = {
      id: newDocId,
      workspaceId,
      spaceId: input.spaceId,
      kind: input.kind,
      title: input.title,
      slug: slugifyTitle(input.title) || newDocId,
      dailyDate: null,
      contentMarkdown: localContent,
      contentText: markdownToPlainText(localContent),
      excerpt: extractExcerpt(localContent),
      tags: [],
      sourceMeta: {
        duplicateOf: originalId,
      },
      properties: null,
      version: 1,
      pinned: false,
      unreadAgentUpdate: false,
      lastEditedByType: "human",
      trashedAt: null,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    await this.replicaStore.applyEntriesMonotonic([
      {
        key: `document:${newDocId}`,
        entityType: "document",
        entityId: newDocId,
        spaceId: input.spaceId,
        documentId: newDocId,
        syncSeq: 0,
        version: 1,
        updatedAt: nowIso,
        data: optimisticDoc,
      },
    ]);
    const searchDoc = buildSearchDocInputFromRecord(optimisticDoc);
    if (searchDoc && this.searchIndex) {
      await this.searchIndex.upsertDocuments([searchDoc]);
    }
    return record;
  }

  async retryDeadLetter(mutationId: string): Promise<void> {
    await this.serializeOutboxOp(async () => {
      const deadLetters = await this.outboxStore.listDeadLetters();
      const target = deadLetters.find((d) => d.mutationId === mutationId);
      if (!target) {
        throw new Error(`Dead letter ${mutationId} not found`);
      }
      const remainingDeadIds = new Set(
        deadLetters.filter((d) => d.mutationId !== mutationId).map((d) => d.mutationId),
      );
      const nowIso = this.nowIso();

      await this.outboxStore.runAtomicOutboxTx(async (tx) => {
        await tx.deleteDeadLetter(mutationId);
        const retriedRecord: OutboxMutationRecord = {
          mutationId: target.mutationId,
          clientId: target.clientId,
          clientSeq: target.clientSeq,
          partitionKey: target.partitionKey,
          dependsOn: target.dependsOn,
          op: target.op,
          status: "pending",
          retryCount: 0,
          nextRetryAt: 0,
          createdAt: target.failedAt,
          updatedAt: nowIso,
          lastErrorCode: null,
          lastErrorMessage: null,
        };
        await tx.putMutation(retriedRecord);

        const all = await tx.getAllMutations();
        const blockedSet = new Set<string>();
        for (const m of all) {
          if (m.status === "blocked_by_dependency") {
            blockedSet.add(m.mutationId);
          }
        }
        // Unblock dependents iteratively if none of their dependencies remain dead/blocked.
        let changed = true;
        while (changed) {
          changed = false;
          for (const m of all) {
            if (!blockedSet.has(m.mutationId)) continue;
            const stillBlocked = m.dependsOn.some(
              (depId) => remainingDeadIds.has(depId) || blockedSet.has(depId),
            );
            if (!stillBlocked) {
              blockedSet.delete(m.mutationId);
              await tx.putMutation({
                ...m,
                status: "pending",
                lastErrorCode: null,
                lastErrorMessage: null,
                updatedAt: nowIso,
              });
              changed = true;
            }
          }
        }
      });
    });
    await this.refreshState();
    this.schedulePushOrPoke();
  }

  async discardDeadLetter(
    mutationId: string,
    options?: DiscardDeadLetterOptions,
  ): Promise<void> {
    const dependentAction = options?.dependentAction ?? "drop";
    const discardedTarget = await this.serializeOutboxOp(async () => {
      const deadLetters = await this.outboxStore.listDeadLetters();
      const target = deadLetters.find((d) => d.mutationId === mutationId);
      if (!target) {
        return null;
      }
      const nowIso = this.nowIso();

      await this.outboxStore.runAtomicOutboxTx(async (tx) => {
        await tx.deleteDeadLetter(mutationId);
        const all = await tx.getAllMutations();
        const affectedIds = new Set<string>([mutationId]);
        let expanded = true;
        while (expanded) {
          expanded = false;
          for (const m of all) {
            if (affectedIds.has(m.mutationId)) continue;
            if (m.dependsOn.some((dep) => affectedIds.has(dep))) {
              affectedIds.add(m.mutationId);
              expanded = true;
            }
          }
        }
        affectedIds.delete(mutationId);

        for (const m of all) {
          if (!affectedIds.has(m.mutationId)) continue;
          if (m.status !== "blocked_by_dependency") continue;
          if (dependentAction === "drop") {
            await tx.deleteMutation(m.mutationId);
          } else {
            const nextDeps = m.dependsOn.filter((dep) => dep !== mutationId);
            await tx.putMutation({
              ...m,
              dependsOn: nextDeps,
              status: "pending",
              lastErrorCode: null,
              lastErrorMessage: null,
              updatedAt: nowIso,
            });
          }
        }
      });
      return target;
    });

    if (discardedTarget) {
      await this.pruneDiscardedOptimisticEntity(discardedTarget.op);
    }
    await this.refreshState();
  }

  listMergeReviews(): Promise<AutoMergeReviewRecord[]> {
    return this.outboxStore.listMergeReviews();
  }

  async dismissMergeReview(reviewId: string): Promise<void> {
    await this.outboxStore.dismissMergeReview(reviewId);
    await this.refreshState();
  }

  async rollbackMergeReview(reviewId: string): Promise<OutboxMutationRecord> {
    const reviews = await this.outboxStore.listMergeReviews();
    const review = reviews.find((r) => r.id === reviewId);
    if (!review) {
      throw new Error(`Merge review ${reviewId} not found`);
    }
    const replicaDoc = await this.replicaStore.getEntity<Record<string, unknown>>(
      "document",
      review.documentId,
    );
    const replicaVersion =
      replicaDoc?.version ??
      (isPlainRecord(replicaDoc?.data) && typeof replicaDoc.data.version === "number"
        ? replicaDoc.data.version
        : undefined);
    const currentVersion = replicaVersion ?? review.mergedVersion;
    const refs = extractReferencedAttachmentIds(review.baseContentMarkdown);

    const mutation = await this.enqueueMutation({
      kind: "document.update_content",
      entityId: review.documentId,
      baseVersion: currentVersion,
      contentMarkdown: review.baseContentMarkdown,
      contentSha256: sha256Hex(review.baseContentMarkdown),
      ...(refs.length > 0 ? { referencedAttachmentIds: refs } : {}),
    });
    await this.outboxStore.dismissMergeReview(reviewId);
    await this.refreshState();
    return mutation;
  }

  async exportEscapeBundle(): Promise<OutboxEscapeBundle> {
    await this.flushLocalDraftsNow();
    return this.outboxStore.exportEscapeBundle();
  }

  listDiagnostics(): Promise<SyncDiagnosticEntry[]> {
    return this.outboxStore.listDiagnostics();
  }

  checkAccountSwitchGuard(): Promise<AccountSwitchGuardResult> {
    return checkAccountSwitchGuard(this.outboxStore);
  }

  private canHitNetwork(): boolean {
    return this.phase !== "paused_session_expired" && this.phase !== "revoked";
  }

  private nowIso(): string {
    return new Date(this.now()).toISOString();
  }

  private serializeOutboxOp<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.outboxOpTail.then(fn, fn);
    this.outboxOpTail = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  private async pruneDiscardedOptimisticEntity(op: SyncMutationOp): Promise<void> {
    if (op.kind === "document.create") {
      const existing = await this.replicaStore.getEntity("document", op.entityId);
      if (existing && existing.syncSeq === 0) {
        await this.replicaStore.deleteByRoot("document", op.entityId);
        if (this.searchIndex) {
          await this.searchIndex.removeDocuments([op.entityId]);
        }
      }
      return;
    }
    if (op.kind === "space.upsert") {
      const existing = await this.replicaStore.getEntity("space", op.entityId);
      if (existing && existing.syncSeq === 0) {
        await this.replicaStore.deleteByRoot("space", op.entityId);
      }
      return;
    }
    if (op.kind === "highlight.create") {
      const existing = await this.replicaStore.getEntity("document_highlight", op.entityId);
      if (existing && existing.syncSeq === 0) {
        await this.replicaStore.deleteEntity("document_highlight", op.entityId);
      }
      return;
    }
    if (op.kind === "highlight_comment.create") {
      const existing = await this.replicaStore.getEntity("highlight_comment", op.entityId);
      if (existing && existing.syncSeq === 0) {
        await this.replicaStore.deleteEntity("highlight_comment", op.entityId);
      }
      return;
    }
    if (op.kind === "daily.append") {
      const existing = await this.replicaStore.getEntity("outline_node", op.nodeId);
      if (existing && existing.syncSeq === 0) {
        await this.replicaStore.deleteEntity("outline_node", op.nodeId);
      }
    }
  }

  private async clearPendingRetryBackoff(): Promise<void> {
    if (this.retryBackoffTimer !== null) {
      clearTimeout(this.retryBackoffTimer);
      this.retryBackoffTimer = null;
    }
    await this.serializeOutboxOp(async () => {
      await this.outboxStore.runAtomicOutboxTx(async (tx) => {
        const all = await tx.getAllMutations();
        const nowIso = this.nowIso();
        for (const m of all) {
          if (m.status === "pending" && m.nextRetryAt > 0) {
            await tx.putMutation({
              ...m,
              nextRetryAt: 0,
              updatedAt: nowIso,
            });
          }
        }
      });
    });
  }

  private async scheduleRetryBackoffTimerIfNeeded(): Promise<void> {
    if (this.retryBackoffTimer !== null) {
      clearTimeout(this.retryBackoffTimer);
      this.retryBackoffTimer = null;
    }
    if (!this.started || !this.online || !this.isLeader || !this.canHitNetwork()) {
      return;
    }
    const all = await this.outboxStore.listMutations({ status: "pending" });
    const nowMs = this.now();
    let earliestRetryAt: number | null = null;
    for (const m of all) {
      if (m.nextRetryAt > nowMs) {
        if (earliestRetryAt === null || m.nextRetryAt < earliestRetryAt) {
          earliestRetryAt = m.nextRetryAt;
        }
      }
    }
    if (earliestRetryAt === null) {
      return;
    }
    const delayMs = Math.max(50, earliestRetryAt - nowMs);
    this.retryBackoffTimer = setTimeout(() => {
      this.retryBackoffTimer = null;
      if (!this.started || !this.online || !this.isLeader || !this.canHitNetwork()) {
        return;
      }
      void this.syncNow().catch((err) => {
        void this.recordDiagnostic(
          "warn",
          "push",
          `Deferred backoff retry sync failed: ${extractErrorMessage(err)}`,
        );
      });
    }, delayMs);
  }

  private clearTimers(): void {
    if (this.draftDebounceTimer !== null) {
      clearTimeout(this.draftDebounceTimer);
      this.draftDebounceTimer = null;
    }
    if (this.pushScheduleTimer !== null) {
      clearTimeout(this.pushScheduleTimer);
      this.pushScheduleTimer = null;
    }
    if (this.retryBackoffTimer !== null) {
      clearTimeout(this.retryBackoffTimer);
      this.retryBackoffTimer = null;
    }
    this.stopFallbackPullTimer();
  }

  private startFallbackPullTimer(): void {
    if (this.fallbackPullTimer !== null || this.fallbackPullIntervalMs <= 0) {
      return;
    }
    this.fallbackPullTimer = setInterval(() => {
      if (!this.started || !this.online || !this.isLeader || !this.canHitNetwork()) {
        return;
      }
      void this.syncNow().catch((err) => {
        void this.recordDiagnostic(
          "warn",
          "pull",
          `Fallback pull failed: ${extractErrorMessage(err)}`,
        );
      });
    }, this.fallbackPullIntervalMs);
  }

  private stopFallbackPullTimer(): void {
    if (this.fallbackPullTimer !== null) {
      clearInterval(this.fallbackPullTimer);
      this.fallbackPullTimer = null;
    }
  }

  private schedulePushOrPoke(): void {
    if (!this.started) return;
    if (!this.isLeader) {
      this.leaderElector.broadcast({
        type: "sync_poke",
        sourceClientId: this.clientId,
      });
      return;
    }
    if (!this.online || !this.canHitNetwork()) return;
    if (this.pushScheduleTimer !== null) return;

    this.pushScheduleTimer = setTimeout(() => {
      this.pushScheduleTimer = null;
      if (!this.started || !this.online || !this.isLeader || !this.canHitNetwork()) {
        return;
      }
      void this.syncNow().catch((err) => {
        void this.recordDiagnostic(
          "warn",
          "push",
          `Scheduled push failed: ${extractErrorMessage(err)}`,
        );
      });
    }, 0);
  }

  private async recoverOrphanedInFlightMutations(): Promise<void> {
    await this.serializeOutboxOp(async () => {
      const nowIso = this.nowIso();
      await this.outboxStore.runAtomicOutboxTx(async (tx) => {
        const all = await tx.getAllMutations();
        for (const m of all) {
          if (m.status === "in_flight") {
            await tx.putMutation({
              ...m,
              status: "pending",
              updatedAt: nowIso,
            });
          }
        }
      });
    });
  }

  private async recordDiagnostic(
    level: SyncDiagnosticLevel,
    phase: SyncDiagnosticPhase,
    message: string,
    detail?: Readonly<Record<string, unknown>>,
  ): Promise<void> {
    await this.outboxStore.appendDiagnostic({
      id: createDiagnosticId(),
      timestamp: this.nowIso(),
      level,
      phase,
      message,
      ...(detail !== undefined ? { detail } : {}),
    });
  }

  private async refreshState(): Promise<void> {
    const [meta, mutations, deadLetters, blobs, reviews] = await Promise.all([
      this.replicaStore.getMeta(),
      this.outboxStore.listMutations(),
      this.outboxStore.listDeadLetters(),
      this.outboxStore.listPendingBlobs(),
      this.outboxStore.listMergeReviews(),
    ]);

    this.cachedMeta = meta;
    let pendingCount = 0;
    let inFlightCount = 0;
    let conflictCount = 0;
    for (const m of mutations) {
      if (m.status === "pending") pendingCount += 1;
      else if (m.status === "in_flight") inFlightCount += 1;
      else if (m.status === "conflict") conflictCount += 1;
    }

    const pendingBlobCount = blobs.filter(
      (b) => b.status === "pending_upload" || b.status === "uploading",
    ).length;
    const mergeReviewCount = reviews.filter((r) => !r.dismissed).length;

    this.cachedCounts = {
      pendingCount,
      inFlightCount,
      conflictCount,
      deadLetterCount: deadLetters.length,
      pendingBlobCount,
      mergeReviewCount,
    };

    const snapshot = this.getState();
    for (const listener of this.listeners) {
      listener(snapshot);
    }
    if (this.isLeader) {
      this.leaderElector.broadcast({
        type: "state_updated",
        state: snapshot,
      });
    }
  }

  private async callWithTimeout<T>(fn: (signal: AbortSignal) => Promise<T>): Promise<T> {
    if (this.stopController.signal.aborted) {
      throw this.stopController.signal.reason instanceof Error
        ? this.stopController.signal.reason
        : new Error("SyncEngine stopped");
    }
    const onlineSignal = this.onlineController.signal;
    if (onlineSignal.aborted) {
      throw onlineSignal.reason instanceof Error
        ? onlineSignal.reason
        : new Error("SyncEngine went offline");
    }

    const timeoutController = new AbortController();
    let timer: ReturnType<typeof setTimeout> | null = null;
    let signal: AbortSignal = timeoutController.signal;
    let onStopAbort: (() => void) | undefined;
    let onOfflineAbort: (() => void) | undefined;

    const nativeTimeout =
      typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function"
        ? AbortSignal.timeout(this.requestTimeoutMs)
        : null;

    if (nativeTimeout && typeof AbortSignal.any === "function") {
      signal = AbortSignal.any([nativeTimeout, this.stopController.signal, onlineSignal]);
    } else {
      onStopAbort = () => timeoutController.abort(this.stopController.signal.reason);
      onOfflineAbort = () => timeoutController.abort(onlineSignal.reason);
      this.stopController.signal.addEventListener("abort", onStopAbort, { once: true });
      onlineSignal.addEventListener("abort", onOfflineAbort, { once: true });
      timer = setTimeout(() => {
        timeoutController.abort(
          new Error(`Sync request timed out after ${this.requestTimeoutMs}ms`),
        );
      }, this.requestTimeoutMs);
    }

    let onRaceAbort: (() => void) | undefined;
    const abortRace = new Promise<never>((_, reject) => {
      onRaceAbort = () => {
        if (signal.reason instanceof Error) {
          reject(signal.reason);
          return;
        }
        reject(
          new Error(`Sync request aborted or timed out after ${this.requestTimeoutMs}ms`),
        );
      };
      if (signal.aborted) {
        onRaceAbort();
      } else {
        signal.addEventListener("abort", onRaceAbort, { once: true });
      }
    });

    try {
      return await Promise.race([fn(signal), abortRace]);
    } finally {
      if (timer !== null) {
        clearTimeout(timer);
      }
      if (onStopAbort) {
        this.stopController.signal.removeEventListener("abort", onStopAbort);
      }
      if (onOfflineAbort) {
        onlineSignal.removeEventListener("abort", onOfflineAbort);
      }
      if (onRaceAbort) {
        signal.removeEventListener("abort", onRaceAbort);
      }
    }
  }

  private async handleAuthError(err: unknown): Promise<boolean> {
    const message = extractErrorMessage(err);
    if (isTokenRevokedError(err)) {
      this.phase = "revoked";
      this.lastError = message;
      this.clearTimers();
      await this.replicaStore.clearAll();
      if (this.searchIndex) {
        await this.searchIndex.clear();
      }
      await this.onRevokedCleanup?.();
      await this.recordDiagnostic("error", "auth", `Token revoked: ${message}`);
      await this.onAuthAction?.({ kind: "token_revoked", message });
      await this.refreshState();
      return true;
    }

    if (isSessionExpiredError(err)) {
      this.phase = "paused_session_expired";
      this.lastError = message;
      this.stopFallbackPullTimer();
      await this.recordDiagnostic("warn", "auth", `Session expired: ${message}`);
      await this.onAuthAction?.({ kind: "session_expired", message });
      await this.refreshState();
      return true;
    }

    return false;
  }

  private async applyWithQuotaDegradation(fn: () => Promise<void>): Promise<void> {
    try {
      await fn();
      return;
    } catch (err1) {
      if (!isQuotaExceededError(err1)) throw err1;
      this.quotaDegradedLevel = 1;
      await this.replicaStore.clearSearchIndexChunks();
      if (this.searchIndex) {
        await this.searchIndex.clear();
      }
      await this.onQuotaDegraded?.(1, err1);
      await this.recordDiagnostic("warn", "storage", "Quota exceeded at level 1: cleared search index");

      try {
        await fn();
        return;
      } catch (err2) {
        if (!isQuotaExceededError(err2)) throw err2;
        this.quotaDegradedLevel = 2;
        await this.onQuotaDegraded?.(2, err2);
        await this.recordDiagnostic("warn", "storage", "Quota exceeded at level 2: triggered attachment eviction");

        try {
          await fn();
          return;
        } catch (err3) {
          if (!isQuotaExceededError(err3)) throw err3;
          this.quotaDegradedLevel = 3;
          this.phase = "degraded_quota";
          this.lastError = extractErrorMessage(err3);
          await this.onQuotaDegraded?.(3, err3);
          await this.recordDiagnostic("error", "storage", "Quota exceeded at level 3: entered degraded_quota mode");
          throw err3;
        }
      }
    }
  }

  private async runSyncLoop(): Promise<void> {
    do {
      this.syncRequestedAgain = false;
      if (!this.isLeader || !this.online || !this.canHitNetwork()) {
        break;
      }
      await this.executeSingleSyncCycle();
    } while (
      this.syncRequestedAgain &&
      this.started &&
      this.isLeader &&
      this.online &&
      this.canHitNetwork()
    );
  }

  private async executeSingleSyncCycle(): Promise<void> {
    let bootstrappedInCycle = false;
    try {
      await this.flushLocalDraftsNow();
      const meta = await this.replicaStore.getMeta();
      if (!meta || !meta.bootstrapComplete) {
        this.phase = "bootstrapping";
        await this.refreshState();
        const bootstrapped = await this.runTwoStageBootstrap(0);
        if (!bootstrapped || !this.canHitNetwork() || this.stopController.signal.aborted) {
          return;
        }
        bootstrappedInCycle = true;
      }

      this.phase = "syncing";
      await this.refreshState();

      await this.runPushPhase();
      if (!this.canHitNetwork() || this.stopController.signal.aborted) return;

      await this.runAttachmentUploadPhase();
      if (!this.canHitNetwork() || this.stopController.signal.aborted) return;

      await this.runPullPhase();
      if (!this.canHitNetwork() || this.stopController.signal.aborted) return;

      // A cycle that just completed a full bootstrap already holds a byte-exact replica,
      // so the checksum verification would only add latency (and trip the server-side
      // 15-minute `/sync/checksums` cooldown right after a replica rebuild).
      if (!bootstrappedInCycle) {
        try {
          await this.runChecksumRepairPhase();
        } catch (err) {
          await this.handleChecksumPhaseError(err);
        }
      }
      await this.attachmentManager.runOrphanBlobGc({
        nowMs: this.now(),
        isInUndoStack: this.isAttachmentInUndoStack,
      });

      if (this.phase === "syncing" || this.phase === "bootstrapping") {
        this.phase = this.online ? "idle" : "offline";
      }
      this.lastSyncAt = this.nowIso();
      this.lastError = null;
    } catch (err) {
      if (await this.handleAuthError(err)) {
        return;
      }
      if (isQuotaExceededError(err)) {
        await this.refreshState();
        return;
      }
      const message = extractErrorMessage(err);
      this.lastError = message;
      if (this.phase === "syncing" || this.phase === "bootstrapping") {
        this.phase = this.online ? "idle" : "offline";
      }
      await this.recordDiagnostic(
        isTimeoutOrAbortError(err) ? "warn" : "error",
        "pull",
        `Sync cycle interrupted: ${message}`,
      );
    }
    await this.scheduleRetryBackoffTimerIfNeeded();
    await this.refreshState();
  }

  private async hydratePullEntries(
    entries: readonly SyncPullEntityRecord[],
  ): Promise<{
    readonly puts: StoredSyncEntity[];
    readonly deletes: EntityDeleteRef[];
    readonly searchUpserts: SyncSearchDocInput[];
    readonly searchDeletes: DocumentId[];
  }> {
    const puts: StoredSyncEntity[] = [];
    const deletes: EntityDeleteRef[] = [];
    const searchUpserts: SyncSearchDocInput[] = [];
    const searchDeletes: DocumentId[] = [];
    const nowIso = this.nowIso();

    for (const entry of entries) {
      if (!KNOWN_ENTITY_TYPES.has(entry.entityType)) {
        // Forward-compatible silent skip of unknown future entity types.
        continue;
      }

      if (entry.op === "del") {
        const existing = await this.replicaStore.getEntity(entry.entityType, entry.entityId);
        if (
          existing &&
          entry.syncSeq > 0 &&
          existing.syncSeq > 0 &&
          entry.syncSeq < existing.syncSeq
        ) {
          continue;
        }
        deletes.push({ entityType: entry.entityType, entityId: entry.entityId });
        if (entry.entityType === "document") {
          searchDeletes.push(asDocumentId(entry.entityId));
        } else if (entry.entityType === "space") {
          const docsInSpace = await this.replicaStore.listEntities("document", {
            spaceId: asSpaceId(entry.entityId),
          });
          for (const d of docsInSpace) {
            searchDeletes.push(asDocumentId(d.entityId));
          }
        }
        continue;
      }

      let resolvedData: unknown;
      let oversizeFlag: boolean | undefined;
      let contentSha256: string | undefined;
      let byteSize: number | undefined;

      if (entry.oversize === true) {
        const oversizePayload = await this.callWithTimeout((signal) =>
          this.transport.getOversizeEntity(entry.entityType, entry.entityId, { signal }),
        );
        const serialized = JSON.stringify(oversizePayload.data) ?? "null";
        const computedSha = sha256Hex(serialized).toLowerCase();
        const expectedSha = entry.contentSha256.toLowerCase();
        if (
          computedSha !== expectedSha ||
          oversizePayload.contentSha256.toLowerCase() !== expectedSha
        ) {
          throw new Error(
            `Oversize entity SHA-256 mismatch for ${entry.entityType}:${entry.entityId}`,
          );
        }
        resolvedData = oversizePayload.data;
        oversizeFlag = true;
        contentSha256 = entry.contentSha256;
        byteSize = entry.byteSize;
      } else {
        resolvedData = entry.data;
      }

      const dataRec = isPlainRecord(resolvedData) ? resolvedData : null;
      const version =
        dataRec && typeof dataRec.version === "number" ? dataRec.version : null;
      const updatedAt =
        dataRec && typeof dataRec.updatedAt === "string" ? dataRec.updatedAt : nowIso;
      const spaceId =
        entry.spaceId ??
        (dataRec && typeof dataRec.spaceId === "string" ? asSpaceId(dataRec.spaceId) : null);
      let documentId = entry.documentId ?? null;
      if (documentId === null) {
        if (entry.entityType === "document") {
          documentId = asDocumentId(entry.entityId);
        } else if (dataRec && typeof dataRec.documentId === "string") {
          documentId = asDocumentId(dataRec.documentId);
        }
      }

      puts.push({
        key: `${entry.entityType}:${entry.entityId}`,
        entityType: entry.entityType,
        entityId: entry.entityId,
        spaceId,
        documentId,
        syncSeq: entry.syncSeq,
        version,
        updatedAt,
        data: resolvedData,
        ...(oversizeFlag !== undefined ? { oversize: oversizeFlag } : {}),
        ...(contentSha256 !== undefined ? { contentSha256 } : {}),
        ...(byteSize !== undefined ? { byteSize } : {}),
      });

      if (entry.entityType === "document" && dataRec) {
        const docInput = buildSearchDocInputFromRecord(dataRec);
        if (docInput) {
          searchUpserts.push(docInput);
        }
      }
    }

    return { puts, deletes, searchUpserts, searchDeletes };
  }

  private async applyHydratedPullBatch(
    hydrated: Awaited<ReturnType<SyncEngine["hydratePullEntries"]>>,
    metaUpdate?: Partial<ReplicaSyncMeta>,
  ): Promise<void> {
    await this.applyWithQuotaDegradation(async () => {
      await this.replicaStore.applyEntriesMonotonic(
        hydrated.puts,
        hydrated.deletes,
        metaUpdate,
      );
    });
    if (this.searchIndex) {
      if (hydrated.searchDeletes.length > 0) {
        await this.searchIndex.removeDocuments(hydrated.searchDeletes);
      }
      if (hydrated.searchUpserts.length > 0) {
        await this.searchIndex.upsertDocuments(hydrated.searchUpserts);
      }
    }
    if (this.onAttachmentMetaReady) {
      for (const put of hydrated.puts) {
        if (put.entityType === "attachment_meta") {
          this.onAttachmentMetaReady(asAttachmentId(put.entityId));
        }
      }
    }
  }

  private async runTwoStageBootstrap(attempt: number): Promise<boolean> {
    if (attempt > MAX_BOOTSTRAP_RESTARTS) {
      throw new Error("Exceeded maximum bootstrap restart attempts");
    }
    const existingMeta = (await this.replicaStore.getMeta()) ?? createInitialMeta();

    // Stage 1: bootstrap_hot (unless already in stage 2 resume).
    if (existingMeta.bootstrapPhase !== "full") {
      let hotCursor: string | null =
        existingMeta.bootstrapPhase === "hot" ? existingMeta.bootstrapCursor : null;
      let lockedHotSeq = existingMeta.bootstrapStartSeq;

      while (true) {
        const res: SyncPullResponse = await this.callWithTimeout((signal) =>
          this.transport.pull(
            {
              clientId: this.clientId,
              minProtocolVersion: SYNC_MIN_PROTOCOL_VERSION,
              maxProtocolVersion: SYNC_MAX_PROTOCOL_VERSION,
              mode: "bootstrap_hot",
              lastSyncSeq: 0,
              ...(hotCursor !== null ? { cursor: hotCursor } : {}),
            },
            { signal },
          ),
        );

        if (res.rebootstrapRequired) {
          await this.recordDiagnostic(
            "warn",
            "bootstrap",
            `Hot bootstrap interrupted (${res.rebootstrapReason ?? "reset"}); resetting replica`,
          );
          await this.replicaStore.selfHealReset();
          await this.searchIndex?.clear();
          return this.runTwoStageBootstrap(attempt + 1);
        }

        if (lockedHotSeq === null) {
          lockedHotSeq = res.bootstrapStartSeq ?? res.serverCurrentSeq;
        }
        const hydrated = await this.hydratePullEntries(res.entries);
        await this.applyHydratedPullBatch(hydrated, {
          syncEpoch: res.syncEpoch,
          scopeHash: res.scopeHash,
          serverInstanceId: res.serverInstanceId,
          bootstrapComplete: false,
          bootstrapPhase: res.hasMore ? "hot" : "full",
          bootstrapStartSeq: lockedHotSeq,
          bootstrapCursor: res.hasMore ? res.nextCursor : null,
        });
        await this.refreshState();

        if (!res.hasMore || res.nextCursor === null) {
          break;
        }
        hotCursor = res.nextCursor;
      }
    }

    // Stage 2: bootstrap_full with cursor checkpointing & locked bootstrapStartSeq.
    const metaBeforeFull = (await this.replicaStore.getMeta()) ?? createInitialMeta();
    let fullCursor: string | null =
      metaBeforeFull.bootstrapPhase === "full" ? metaBeforeFull.bootstrapCursor : null;
    let lockedStartSeq: number | null =
      fullCursor !== null ? metaBeforeFull.bootstrapStartSeq : null;

    while (true) {
      const res: SyncPullResponse = await this.callWithTimeout((signal) =>
        this.transport.pull(
          {
            clientId: this.clientId,
            minProtocolVersion: SYNC_MIN_PROTOCOL_VERSION,
            maxProtocolVersion: SYNC_MAX_PROTOCOL_VERSION,
            mode: "bootstrap_full",
            lastSyncSeq: 0,
            ...(fullCursor !== null ? { cursor: fullCursor } : {}),
          },
          { signal },
        ),
      );

      if (res.rebootstrapRequired) {
        await this.recordDiagnostic(
          "warn",
          "bootstrap",
          `Full bootstrap interrupted (${res.rebootstrapReason ?? "reset"}); resetting replica`,
        );
        await this.replicaStore.selfHealReset();
        await this.searchIndex?.clear();
        return this.runTwoStageBootstrap(attempt + 1);
      }

      if (lockedStartSeq === null) {
        lockedStartSeq = res.bootstrapStartSeq ?? res.serverCurrentSeq;
      }

      const hydrated = await this.hydratePullEntries(res.entries);
      const isFinalPage = !res.hasMore || res.nextCursor === null;
      await this.applyHydratedPullBatch(hydrated, {
        syncEpoch: res.syncEpoch,
        scopeHash: res.scopeHash,
        serverInstanceId: res.serverInstanceId,
        bootstrapStartSeq: lockedStartSeq,
        bootstrapCursor: isFinalPage ? null : res.nextCursor,
        bootstrapPhase: isFinalPage ? "ready" : "full",
        bootstrapComplete: isFinalPage,
        ...(isFinalPage
          ? { lastSeq: lockedStartSeq, lastPullAt: this.now(), lastChecksumAt: this.now() }
          : {}),
      });
      await this.refreshState();

      if (isFinalPage) {
        break;
      }
      fullCursor = res.nextCursor!;
    }

    await this.recordDiagnostic(
      "info",
      "bootstrap",
      `Two-stage bootstrap completed at bootstrapStartSeq=${lockedStartSeq ?? 0}`,
    );
    return true;
  }

  private async prepareWireEnvelopes(
    batch: readonly OutboxMutationRecord[],
    uploadedBlobShas?: Set<string>,
  ): Promise<SyncMutationEnvelope[]> {
    const envelopes: SyncMutationEnvelope[] = [];
    for (const record of batch) {
      const op = record.op;
      if (op.kind === "document.update_content" && op.contentMarkdown !== undefined) {
        const rawBytes = utf8Encode(op.contentMarkdown);
        if (rawBytes.byteLength > SYNC_OVERSIZE_ENTITY_BYTES) {
          const sha256 = op.contentSha256;
          if (!uploadedBlobShas?.has(sha256)) {
            await this.uploadContentChunks(sha256, rawBytes);
            uploadedBlobShas?.add(sha256);
          }
          envelopes.push({
            ...toSyncMutationEnvelope(record),
            op: {
              kind: "document.update_content",
              entityId: op.entityId,
              baseVersion: op.baseVersion,
              contentBlobSha256: sha256,
              contentSha256: sha256,
              ...(op.referencedAttachmentIds !== undefined
                ? { referencedAttachmentIds: op.referencedAttachmentIds }
                : {}),
            },
          });
          continue;
        }
      } else if (
        op.kind === "document.create" &&
        utf8ByteLength(op.input.contentMarkdown ?? "") > SYNC_OVERSIZE_ENTITY_BYTES
      ) {
        const rawBytes = utf8Encode(op.input.contentMarkdown ?? "");
        const sha256 = sha256Hex(rawBytes);
        if (!uploadedBlobShas?.has(sha256)) {
          await this.uploadContentChunks(sha256, rawBytes);
          uploadedBlobShas?.add(sha256);
        }
        envelopes.push({
          ...toSyncMutationEnvelope(record),
          op: {
            ...op,
            contentBlobSha256: sha256,
            input: {
              ...op.input,
              contentMarkdown: "",
            },
          },
        });
        continue;
      }
      envelopes.push(toSyncMutationEnvelope(record));
    }
    return envelopes;
  }

  private async uploadContentChunks(sha256: string, rawBytes: Uint8Array): Promise<void> {
    const totalChunks = Math.max(1, Math.ceil(rawBytes.byteLength / SYNC_BLOB_CHUNK_MAX_BYTES));
    for (let index = 0; index < totalChunks; index += 1) {
      const start = index * SYNC_BLOB_CHUNK_MAX_BYTES;
      const end = Math.min(rawBytes.byteLength, start + SYNC_BLOB_CHUNK_MAX_BYTES);
      const chunk = rawBytes.subarray(start, end);
      await this.callWithTimeout((signal) =>
        this.transport.uploadBlobChunk(sha256, index, totalChunks, chunk, { signal }),
      );
    }
  }

  private async markBatchInFlight(
    batch: readonly OutboxMutationRecord[],
  ): Promise<OutboxMutationRecord[]> {
    const frozen: OutboxMutationRecord[] = [];
    const nowIso = this.nowIso();
    const targetIds = new Set(batch.map((m) => m.mutationId));

    await this.serializeOutboxOp(async () => {
      await this.outboxStore.runAtomicOutboxTx(async (tx) => {
        const all = await tx.getAllMutations();
        const byId = new Map(all.map((m) => [m.mutationId, m]));
        for (const orig of batch) {
          if (!targetIds.has(orig.mutationId)) continue;
          const m = byId.get(orig.mutationId) ?? orig;
          let sentContentSnapshot = m.sentContentSnapshot ?? null;
          if (m.op.kind === "document.update_content") {
            sentContentSnapshot = m.op.contentMarkdown ?? m.sentContentSnapshot ?? "";
          } else if (m.op.kind === "document.create") {
            sentContentSnapshot = m.op.input.contentMarkdown ?? m.sentContentSnapshot ?? "";
          }
          const updated: OutboxMutationRecord = {
            ...m,
            status: "in_flight",
            sentContentSnapshot,
            updatedAt: nowIso,
          };
          await tx.putMutation(updated);
          frozen.push(updated);
        }
      });
    });

    await this.refreshState();
    return frozen;
  }

  private async revertInFlightBatch(
    batch: readonly OutboxMutationRecord[],
    options: { readonly incrementRetry: boolean; readonly error?: unknown },
  ): Promise<void> {
    const nowMs = this.now();
    const nowIso = new Date(nowMs).toISOString();
    const errorCode = options.error ? extractErrorCode(options.error) : null;
    const errorMessage = options.error ? extractErrorMessage(options.error) : null;

    await this.serializeOutboxOp(async () => {
      await this.outboxStore.runAtomicOutboxTx(async (tx) => {
        const all = await tx.getAllMutations();
        const byId = new Map(all.map((m) => [m.mutationId, m]));
        for (const item of batch) {
          const current = byId.get(item.mutationId);
          if (!current || current.status !== "in_flight") continue;
          const nextRetryCount = options.incrementRetry
            ? current.retryCount + 1
            : current.retryCount;
          const nextRetryAt = options.incrementRetry
            ? nowMs + computePushBackoffMs(nextRetryCount)
            : current.nextRetryAt;
          await tx.putMutation({
            ...current,
            status: "pending",
            retryCount: nextRetryCount,
            nextRetryAt,
            ...(errorCode !== null ? { lastErrorCode: errorCode } : {}),
            ...(errorMessage !== null ? { lastErrorMessage: errorMessage } : {}),
            updatedAt: nowIso,
          });
        }
      });
    });
    await this.refreshState();
  }

  private async reassignRedirectedBlobs(
    oldDocId: string,
    canonicalDocId: string,
  ): Promise<void> {
    const blobs = await this.outboxStore.listPendingBlobs();
    for (const blob of blobs) {
      if (blob.documentId === oldDocId) {
        await this.outboxStore.updatePendingBlob(blob.attachmentId, {
          documentId: asDocumentId(canonicalDocId),
        });
      }
    }
  }

  private async runPushPhase(): Promise<void> {
    const uploadedBlobShas = new Set<string>();
    while (this.canHitNetwork() && !this.stopController.signal.aborted) {
      const allMutations = await this.outboxStore.listMutations();
      const batch = packPushBatch(allMutations, {
        now: this.now(),
        maxItems: this.currentPushBatchSize,
      });
      if (batch.length === 0) {
        break;
      }

      const frozenBatch = await this.markBatchInFlight(batch);
      const cycleOnlineSignal = this.onlineController.signal;
      let pushRes: SyncPushResponse;
      let preparedPayloadBytes = 0;
      try {
        const envelopes = await this.prepareWireEnvelopes(frozenBatch, uploadedBlobShas);
        const pushReq = {
          clientId: this.clientId,
          protocolVersion: SYNC_MIN_PROTOCOL_VERSION,
          mutations: envelopes,
        };
        preparedPayloadBytes = measureJsonUtf8Bytes(pushReq);
        pushRes = await this.callWithTimeout((signal) =>
          this.transport.push(pushReq, { signal }),
        );
      } catch (err) {
        if (isTokenRevokedError(err) || isSessionExpiredError(err)) {
          await this.revertInFlightBatch(frozenBatch, { incrementRetry: false });
          throw err;
        }
        if (cycleOnlineSignal.aborted || !this.online || this.stopController.signal.aborted) {
          await this.revertInFlightBatch(frozenBatch, { incrementRetry: false });
          throw err;
        }
        if (isPayloadTooLargeError(err)) {
          const effectiveBatchSize = Math.min(this.currentPushBatchSize, frozenBatch.length);
          if (effectiveBatchSize > 1) {
            await this.revertInFlightBatch(frozenBatch, { incrementRetry: false });
            this.currentPushBatchSize = Math.max(1, Math.floor(effectiveBatchSize / 2));
            await this.recordDiagnostic(
              "warn",
              "push",
              `HTTP 413 Payload Too Large: reduced push batch size to ${this.currentPushBatchSize}`,
            );
            continue;
          }
          if (preparedPayloadBytes < SINGLE_MUTATION_413_DLQ_MIN_BYTES) {
            await this.revertInFlightBatch(frozenBatch, { incrementRetry: true, error: err });
            await this.recordDiagnostic(
              "warn",
              "push",
              `HTTP 413 on tiny ${preparedPayloadBytes}B single-mutation request (likely edge/proxy limit); retained in outbox for retry`,
            );
            throw err;
          }
          const nowIso = this.nowIso();
          const errorMessage = extractErrorMessage(err);
          for (const oversized of frozenBatch) {
            await this.serializeOutboxOp(() =>
              settlePushResult({
                replicaStore: this.replicaStore,
                outboxStore: this.outboxStore,
                mutation: oversized,
                result: {
                  mutationId: oversized.mutationId,
                  status: "rejected",
                  errorCode: "PAYLOAD_TOO_LARGE",
                  errorMessage,
                },
                nowIso,
              }),
            );
          }
          this.lastError = errorMessage;
          await this.recordDiagnostic(
            "error",
            "push",
            `HTTP 413 Payload Too Large at batch size 1; moved ${frozenBatch.length} mutation(s) to dead-letter queue: ${errorMessage}`,
          );
          await this.refreshState();
          continue;
        }
        if (isValidationBadRequestError(err)) {
          const effectiveBatchSize = Math.min(this.currentPushBatchSize, frozenBatch.length);
          if (effectiveBatchSize > 1) {
            await this.revertInFlightBatch(frozenBatch, { incrementRetry: false });
            this.currentPushBatchSize = Math.max(1, Math.floor(effectiveBatchSize / 2));
            await this.recordDiagnostic(
              "warn",
              "push",
              `HTTP 400 Validation Error: reduced push batch size to ${this.currentPushBatchSize} to isolate offending mutation`,
            );
            continue;
          }
          const nowIso = this.nowIso();
          const errorMessage = extractErrorMessage(err);
          for (const invalidMutation of frozenBatch) {
            await this.serializeOutboxOp(() =>
              settlePushResult({
                replicaStore: this.replicaStore,
                outboxStore: this.outboxStore,
                mutation: invalidMutation,
                result: {
                  mutationId: invalidMutation.mutationId,
                  status: "rejected",
                  errorCode: "VALIDATION_ERROR",
                  errorMessage,
                },
                nowIso,
              }),
            );
          }
          this.lastError = errorMessage;
          await this.recordDiagnostic(
            "error",
            "push",
            `HTTP 400 Validation Error at batch size 1; moved ${frozenBatch.length} mutation(s) to dead-letter queue: ${errorMessage}`,
          );
          await this.refreshState();
          continue;
        }

        await this.revertInFlightBatch(frozenBatch, { incrementRetry: true, error: err });
        await this.recordDiagnostic(
          "warn",
          "push",
          `Push failed (retry backoff applied): ${extractErrorMessage(err)}`,
        );
        throw err;
      }

      const resultById = new Map(pushRes.results.map((r) => [r.mutationId, r]));
      const unsettled: OutboxMutationRecord[] = [];
      const cascadeBlockedInBatch = new Set<string>();
      const nowIso = this.nowIso();

      for (const mutation of frozenBatch) {
        const res = resultById.get(mutation.mutationId);
        if (!res) {
          unsettled.push(mutation);
          continue;
        }
        if (cascadeBlockedInBatch.has(mutation.mutationId) && res.status === "rejected") {
          // Upstream dependency in this same batch already dead-lettered; pause as blocked instead of dead-lettering.
          await this.serializeOutboxOp(async () => {
            await this.outboxStore.updateMutation(mutation.mutationId, (prev) => ({
              ...prev,
              status: "blocked_by_dependency",
              lastErrorCode: "DEPENDENCY_DEAD_LETTERED",
              lastErrorMessage: "Blocked by dead-lettered upstream dependency",
              updatedAt: nowIso,
            }));
          });
          continue;
        }

        const outcome = await this.serializeOutboxOp(() =>
          settlePushResult({
            replicaStore: this.replicaStore,
            outboxStore: this.outboxStore,
            mutation,
            result: res,
            nowIso,
          }),
        );
        for (const blockedId of outcome.blockedMutationIds ?? []) {
          cascadeBlockedInBatch.add(blockedId);
        }

        if (outcome.redirectAlias && outcome.redirectAlias.entityType === "document") {
          await this.reassignRedirectedBlobs(
            outcome.redirectAlias.oldId,
            outcome.redirectAlias.canonicalId,
          );
        }

        if (this.searchIndex) {
          if (outcome.searchDeleteDocId) {
            await this.searchIndex.removeDocuments([outcome.searchDeleteDocId]);
          }
          if (outcome.searchUpsertDoc) {
            const searchInput = buildSearchDocInputFromRecord(outcome.searchUpsertDoc);
            if (searchInput) {
              await this.searchIndex.upsertDocuments([searchInput]);
            }
          }
        }

        if (outcome.status === "conflict") {
          await this.recordDiagnostic(
            "warn",
            "push",
            `Conflict detected on ${mutation.op.kind} (${mutation.op.entityId})`,
          );
        } else if (outcome.status === "rejected") {
          await this.recordDiagnostic(
            "error",
            "push",
            `Mutation ${mutation.mutationId} rejected -> dead letter (${res.errorCode ?? "UNKNOWN"})`,
            {
              errorCode: res.errorCode,
              blockedMutationIds: outcome.blockedMutationIds ?? [],
            },
          );
        } else if (outcome.status === "merged") {
          await this.recordDiagnostic(
            "info",
            "rebase",
            `Auto-merged ${mutation.op.entityId} to v${res.newVersion ?? "?"}`,
          );
        }

        if (outcome.editorRebase && this.editorRebaseBridge) {
          try {
            await this.editorRebaseBridge.applyNonDestructiveRebase(outcome.editorRebase);
          } catch (bridgeErr) {
            await this.recordDiagnostic(
              "warn",
              "rebase",
              `Active editor rebase bridge rejected/failed: ${extractErrorMessage(bridgeErr)}`,
            );
          }
        }
      }

      if (unsettled.length > 0) {
        await this.revertInFlightBatch(unsettled, { incrementRetry: true });
      }

      const meta = (await this.replicaStore.getMeta()) ?? createInitialMeta();
      await this.replicaStore.putMeta({
        ...meta,
        syncEpoch: pushRes.syncEpoch,
        lastPushAt: this.now(),
      });
      await this.refreshState();
    }

    if (this.currentPushBatchSize < SYNC_MAX_PUSH_BATCH_SIZE) {
      this.currentPushBatchSize = Math.min(
        SYNC_MAX_PUSH_BATCH_SIZE,
        this.currentPushBatchSize * 2,
      );
    }
  }

  private async runAttachmentUploadPhase(): Promise<void> {
    try {
      await this.callWithTimeout((signal) =>
        this.attachmentManager.flushPendingBlobs({
          nowMs: this.now(),
          signal,
          onUploaded: async (_attachmentId, attachment) => {
            await this.replicaStore.applyEntriesMonotonic([
              {
                key: `attachment_meta:${attachment.id}`,
                entityType: "attachment_meta",
                entityId: attachment.id,
                spaceId: null,
                documentId: attachment.documentId,
                syncSeq: 0,
                version: null,
                updatedAt: attachment.createdAt,
                data: attachment,
              },
            ]);
            this.onAttachmentMetaReady?.(attachment.id);
          },
        }),
      );
    } catch (err) {
      if (isTokenRevokedError(err) || isSessionExpiredError(err)) {
        throw err;
      }
      await this.recordDiagnostic(
        "warn",
        "blob",
        `Attachment upload failed: ${extractErrorMessage(err)}`,
      );
    }
  }

  private async runCvrReconcile(currentMeta: ReplicaSyncMeta): Promise<SyncPullResponse | null> {
    const [spaces, docs] = await Promise.all([
      this.replicaStore.listEntities("space"),
      this.replicaStore.listEntities("document"),
    ]);
    const cvrRoots: SyncPullCvrRoots = {
      spaceIds: spaces.map((s) => asSpaceId(s.entityId)),
      documentIds: docs.map((d) => asDocumentId(d.entityId)),
    };

    let cursor: string | null = null;
    let lastPage: SyncPullResponse | null = null;

    while (true) {
      const res: SyncPullResponse = await this.callWithTimeout((signal) =>
        this.transport.pull(
          {
            clientId: this.clientId,
            minProtocolVersion: SYNC_MIN_PROTOCOL_VERSION,
            maxProtocolVersion: SYNC_MAX_PROTOCOL_VERSION,
            mode: "cvr_reconcile",
            lastSyncSeq: currentMeta.lastSeq,
            ...(currentMeta.syncEpoch ? { lastSyncEpoch: currentMeta.syncEpoch } : {}),
            cvrRoots,
            ...(cursor !== null ? { cursor } : {}),
          },
          { signal },
        ),
      );
      lastPage = res;

      if (res.rebootstrapRequired) {
        await this.recordDiagnostic(
          "warn",
          "pull",
          `CVR reconcile requested rebootstrap (${res.rebootstrapReason ?? "unknown"})`,
        );
        await this.replicaStore.selfHealReset();
        await this.searchIndex?.clear();
        await this.runTwoStageBootstrap(0);
        return null;
      }

      const hydrated = await this.hydratePullEntries(res.entries);
      await this.applyHydratedPullBatch(hydrated, {
        syncEpoch: res.syncEpoch,
        scopeHash: res.scopeHash,
        serverInstanceId: res.serverInstanceId,
        lastPullAt: this.now(),
      });

      if (!res.hasMore || res.nextCursor === null) {
        break;
      }
      cursor = res.nextCursor;
    }

    await this.recordDiagnostic(
      "info",
      "pull",
      "Completed Mode C root-container CVR reconciliation after scope change",
    );
    return lastPage;
  }

  private async runPullPhase(): Promise<void> {
    let cursor: string | null = null;
    let cvrTriggeredThisCycle = false;

    while (this.canHitNetwork() && !this.stopController.signal.aborted) {
      const meta = (await this.replicaStore.getMeta()) ?? createInitialMeta();
      const prevScopeHash = meta.scopeHash;
      const res: SyncPullResponse = await this.callWithTimeout((signal) =>
        this.transport.pull(
          {
            clientId: this.clientId,
            minProtocolVersion: SYNC_MIN_PROTOCOL_VERSION,
            maxProtocolVersion: SYNC_MAX_PROTOCOL_VERSION,
            mode: "delta",
            lastSyncSeq: meta.lastSeq,
            ...(meta.syncEpoch ? { lastSyncEpoch: meta.syncEpoch } : {}),
            ...(prevScopeHash ? { lastScopeHash: prevScopeHash } : {}),
            ...(cursor !== null ? { cursor } : {}),
          },
          { signal },
        ),
      );

      if (res.rebootstrapRequired) {
        await this.recordDiagnostic(
          "warn",
          "pull",
          `Delta pull requested rebootstrap (${res.rebootstrapReason ?? "unknown"})`,
        );
        await this.replicaStore.selfHealReset();
        await this.searchIndex?.clear();
        await this.runTwoStageBootstrap(0);
        return;
      }

      if (!cvrTriggeredThisCycle && prevScopeHash !== null && res.scopeHash !== prevScopeHash) {
        cvrTriggeredThisCycle = true;
        const cvrResult = await this.runCvrReconcile(meta);
        if (cvrResult === null) {
          // Rebootstrap ran inside CVR.
          return;
        }
      }

      const hydrated = await this.hydratePullEntries(res.entries);
      const isFinalPage = !res.hasMore || res.nextCursor === null;
      await this.applyHydratedPullBatch(hydrated, {
        syncEpoch: res.syncEpoch,
        scopeHash: res.scopeHash,
        serverInstanceId: res.serverInstanceId,
        lastPullAt: this.now(),
        ...(isFinalPage ? { lastSeq: Math.max(meta.lastSeq, res.appliedSeq) } : {}),
      });
      await this.refreshState();

      if (isFinalPage) {
        break;
      }
      cursor = res.nextCursor!;
    }
  }

  private async runChecksumRepairPhase(phaseOptions?: {
    readonly force?: boolean;
    readonly allowPullRetry?: boolean;
  }): Promise<{ readonly driftedBuckets: number }> {
    const force = phaseOptions?.force === true;
    const meta = await this.replicaStore.getMeta();
    if (!meta || !meta.bootstrapComplete || meta.syncEpoch === null) {
      if (force) {
        throw new SyncEngineOperationError(
          "REPLICA_NOT_BOOTSTRAPPED",
          "Cannot verify the replica before the initial bootstrap completes",
        );
      }
      return { driftedBuckets: 0 };
    }

    const activeMutations = await this.outboxStore.listMutations();
    if (activeMutations.length > 0) {
      if (force) {
        throw new SyncEngineOperationError(
          "PENDING_MUTATIONS",
          "Sync or resolve pending local mutations and conflicts before verifying the replica",
        );
      }
      return { driftedBuckets: 0 };
    }

    const currentNow = this.now();
    if (
      !force &&
      meta.lastChecksumAt !== null &&
      currentNow - meta.lastChecksumAt < this.checksumCooldownMs
    ) {
      return { driftedBuckets: 0 };
    }

    const checksumEpoch = meta.syncEpoch;
    const checksumRes = await this.callWithTimeout((signal) =>
      this.transport.checksums(
        {
          clientId: this.clientId,
          clientSyncSeq: meta.lastSeq,
          syncEpoch: checksumEpoch,
        },
        { signal },
      ),
    );

    if (checksumRes.stale) {
      if (force) {
        if (phaseOptions?.allowPullRetry) {
          await this.runPullPhase();
          return this.runChecksumRepairPhase({ force: true, allowPullRetry: false });
        }
        throw new SyncEngineOperationError(
          "REPLICA_STALE",
          "Local replica is still behind the server after pulling updates",
        );
      }
      return { driftedBuckets: 0 };
    }

    const localBuckets = await this.replicaStore.computeLocalBucketChecksums();
    const driftedByType = extractBucketDrift(localBuckets, checksumRes.buckets);
    let totalDriftedBuckets = 0;

    if (driftedByType.size > 0) {
      for (const [entityType, buckets] of driftedByType) {
        totalDriftedBuckets += buckets.length;
        const bucketSet = new Set(buckets);
        const serverSeenIds = new Set<string>();
        let cursor: string | null = null;

        while (true) {
          const pullRes: SyncPullResponse = await this.callWithTimeout((signal) =>
            this.transport.pull(
              {
                clientId: this.clientId,
                minProtocolVersion: SYNC_MIN_PROTOCOL_VERSION,
                maxProtocolVersion: SYNC_MAX_PROTOCOL_VERSION,
                mode: "delta",
                lastSyncSeq: meta.lastSeq,
                lastSyncEpoch: checksumEpoch,
                bucketFilter: { entityType, buckets },
                ...(cursor !== null ? { cursor } : {}),
              },
              { signal },
            ),
          );

          for (const entry of pullRes.entries) {
            if (entry.op === "put") {
              serverSeenIds.add(entry.entityId);
            }
          }

          const hydrated = await this.hydratePullEntries(pullRes.entries);
          await this.applyHydratedPullBatch(hydrated);

          if (!pullRes.hasMore || pullRes.nextCursor === null) {
            break;
          }
          cursor = pullRes.nextCursor;
        }

        // Remove phantom local entities belonging to the drifted buckets that no longer exist on server.
        const localEntities = await this.replicaStore.listEntities(entityType);
        const phantomDeletes: EntityDeleteRef[] = [];
        const phantomDocIds: DocumentId[] = [];
        for (const entity of localEntities) {
          const { bucket } = computeSyncEntityChecksum(entity.entityId, entity.syncSeq);
          if (bucketSet.has(bucket) && !serverSeenIds.has(entity.entityId)) {
            phantomDeletes.push({ entityType, entityId: entity.entityId });
            if (entityType === "document") {
              phantomDocIds.push(asDocumentId(entity.entityId));
            }
          }
        }
        if (phantomDeletes.length > 0) {
          await this.replicaStore.applyEntriesMonotonic([], phantomDeletes);
          if (this.searchIndex && phantomDocIds.length > 0) {
            await this.searchIndex.removeDocuments(phantomDocIds);
          }
        }

        await this.recordDiagnostic(
          "warn",
          "checksum",
          `Repaired drifted ${entityType} buckets [${buckets.join(", ")}]`,
        );
      }
    }

    const latestMeta = (await this.replicaStore.getMeta()) ?? meta;
    await this.replicaStore.putMeta({
      ...latestMeta,
      lastChecksumAt: currentNow,
    });
    return { driftedBuckets: totalDriftedBuckets };
  }
}
