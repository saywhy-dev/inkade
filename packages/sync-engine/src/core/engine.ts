import type { DocumentId, SyncMutationOp } from "@inkade/core";
import type {
  AutoMergeReviewRecord,
  OutboxEscapeBundle,
  OutboxMutationRecord,
  SyncDiagnosticEntry,
  SyncEngineState,
} from "../types/index.ts";
import { enqueueGroupWithCompaction, enqueueWithCompaction } from "./compactor.ts";
import { verifyAndRepairReplica as runVerifyAndRepairReplica } from "./engine-checksum-phase.ts";
import {
  resolveConflictAcceptServer as runResolveConflictAcceptServer,
  resolveConflictDuplicateAsNew as runResolveConflictDuplicateAsNew,
  resolveConflictKeepLocal as runResolveConflictKeepLocal,
  resolveConflictManualMerge as runResolveConflictManualMerge,
} from "./engine-conflict-resolver.ts";
import { executeSingleSyncCycle } from "./engine-cycle.ts";
import {
  discardDeadLetter as runDiscardDeadLetter,
  retryDeadLetter as runRetryDeadLetter,
  rollbackMergeReview as runRollbackMergeReview,
} from "./engine-dead-letters.ts";
import {
  bufferLocalDraftContent,
  drainLocalDraftsToOutbox,
  stageOfflineAttachmentToOutbox,
} from "./engine-drafts.ts";
import { buildEngineStateSnapshot, extractErrorMessage } from "./engine-helpers.ts";
import {
  applyOnlineTransition,
  createEngineContext,
  refreshEngineState,
  resumeEngineAfterRelogin,
  startEngineLifecycle,
} from "./engine-lifecycle.ts";
import { EngineTimerController } from "./engine-timers.ts";
import type {
  DiscardDeadLetterOptions,
  EnqueueDraftContentInput,
  EngineRuntimeContext,
  PendingDraftEntry,
  ResolveConflictDuplicateInput,
  StageOfflineAttachmentInput,
  StageOfflineAttachmentResult,
  SyncEngineOptions,
  VerifyReplicaResult,
} from "./engine-types.ts";
import {
  checkAccountSwitchGuard,
  type AccountSwitchGuardResult,
} from "./namespace.ts";

/**
 * Pure platform-neutral Inkade client sync engine orchestrating Two-Stage Bootstrap,
 * compacted Outbox push with >400KB chunking and 413 halving, 8s Lie-Fi circuit breaking,
 * `A->B->C` continuous rebase, Mode B delta + Mode C root CVR, bucket checksum drift repair,
 * 24h orphan attachment GC, and strict 401 layering.
 */
export class SyncEngine {
  private readonly ctx: EngineRuntimeContext;
  private readonly timers = new EngineTimerController();
  private readonly listeners = new Set<(state: SyncEngineState) => void>();
  private readonly pendingLocalDrafts = new Map<DocumentId, PendingDraftEntry>();
  private activeSyncPromise: Promise<void> | null = null;
  private syncRequestedAgain = false;
  private outboxOpTail: Promise<void> = Promise.resolve();

  constructor(options: SyncEngineOptions) {
    this.ctx = createEngineContext(options, this.timers, {
      serializeOutboxOp: <T>(fn: () => Promise<T>) => this.serializeOutboxOp(fn),
      refreshState: () =>
        refreshEngineState(this.ctx, this.listeners, () => this.getState()),
      flushLocalDraftsNow: () => this.flushLocalDraftsNow(),
      enqueueMutation: (op, opts) => this.enqueueMutation(op, opts),
      syncNow: () => this.syncNow(),
    });
  }

  /**
   * Starts leader election, recovers orphaned `in_flight` mutations from crashes,
   * loads initial metadata, and installs fallback timers on the leader tab.
   */
  async start(): Promise<void> {
    await startEngineLifecycle(
      this.ctx,
      this.timers,
      () => this.syncNow(),
      () => this.triggerPoke(),
    );
  }

  /**
   * Stops sync timers, flushes buffered local drafts to the durable outbox so no
   * keystrokes are lost, aborts in-flight requests, and releases leadership.
   */
  async stop(): Promise<void> {
    const { state } = this.ctx;
    state.started = false;
    this.timers.clearAllTimers();
    state.stopController.abort(new Error("SyncEngine stopped"));
    await this.flushLocalDraftsNow();
    if (this.activeSyncPromise) {
      try {
        await this.activeSyncPromise;
      } catch {
        // Active cycle already records its own abort diagnostic; stopping awaits settlement cleanly.
      }
    }
    await this.ctx.leaderElector.release();
    state.isLeader = this.ctx.leaderElector.isLeader;
    await this.ctx.refreshState();
  }

  /** Returns a referentially stable immutable snapshot of the current `SyncEngineState`. */
  getState(): SyncEngineState {
    return buildEngineStateSnapshot(this.ctx.namespace, this.ctx.clientId, this.ctx.state);
  }

  /** Subscribes a listener to state changes and returns an unsubscribe handle. */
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
  async enqueueMutation(
    op: SyncMutationOp,
    options?: { readonly groupId?: string | undefined },
  ): Promise<OutboxMutationRecord> {
    const record = await this.serializeOutboxOp(() =>
      enqueueWithCompaction(this.ctx.outboxStore, {
        clientId: this.ctx.clientId,
        op,
        nowIso: this.ctx.nowIso(),
        nowMs: this.ctx.now(),
        groupId: options?.groupId,
      }),
    );
    await this.ctx.refreshState();
    this.ctx.schedulePushOrPoke();
    return record;
  }

  /**
   * Atomically writes a group of related mutations sharing one `groupId` into the durable outbox
   * so they ship together in causal order and block together if any member fails.
   */
  async enqueueMutationGroup(
    ops: readonly SyncMutationOp[],
    groupId?: string,
  ): Promise<readonly OutboxMutationRecord[]> {
    const records = await this.serializeOutboxOp(() =>
      enqueueGroupWithCompaction(this.ctx.outboxStore, {
        clientId: this.ctx.clientId,
        ops,
        groupId,
        nowIso: this.ctx.nowIso(),
        nowMs: this.ctx.now(),
      }),
    );
    await this.ctx.refreshState();
    this.ctx.schedulePushOrPoke();
    return records;
  }

  /** Buffers editor markdown edits locally and flushes to the outbox within `<= localDebounceMs`. */
  enqueueDraftContent(input: EnqueueDraftContentInput): void {
    bufferLocalDraftContent(this.ctx, this.pendingLocalDrafts, this.timers, input);
  }

  /** Immediately drains all debounced local drafts and awaits in-flight outbox writes cleanly. */
  async flushLocalDraftsNow(): Promise<void> {
    await drainLocalDraftsToOutbox(this.ctx, this.pendingLocalDrafts, this.timers);
    await this.outboxOpTail;
  }

  /** Stages an offline attachment blob with deterministic `att_<ulid>` ID and SHA-256. */
  stageOfflineAttachment(
    input: StageOfflineAttachmentInput,
  ): Promise<StageOfflineAttachmentResult> {
    return stageOfflineAttachmentToOutbox(this.ctx, input);
  }

  /** Runs a full leader-only sync cycle (Bootstrap -> Push -> Attachments -> Pull/CVR -> Checksum -> GC). */
  async syncNow(): Promise<void> {
    await this.flushLocalDraftsNow();

    if (!this.ctx.state.isLeader || !this.ctx.state.online || !this.ctx.canHitNetwork()) {
      await this.ctx.refreshState();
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

  /** Requests a prompt sync cycle (e.g. from SSE `sync.poke` or peer BroadcastChannel). */
  triggerPoke(): void {
    if (!this.ctx.state.isLeader) {
      this.ctx.leaderElector.broadcast({
        type: "sync_poke",
        sourceClientId: this.ctx.clientId,
      });
      return;
    }
    if (!this.ctx.state.online || !this.ctx.canHitNetwork()) return;
    void this.syncNow().catch((err) => {
      void this.ctx.recordDiagnostic(
        "warn",
        "pull",
        `Poke sync failed: ${extractErrorMessage(err)}`,
      );
    });
  }

  /** Updates network connectivity state; triggers immediate sync when coming back online. */
  setOnline(online: boolean): void {
    applyOnlineTransition(this.ctx, this.timers, online, () => this.syncNow());
  }

  /** Invoked when the tab/app becomes visible to catch up missed pokes. */
  onVisibilityVisible(): void {
    const { state } = this.ctx;
    if (!state.started || !state.online || !state.isLeader || !this.ctx.canHitNetwork()) {
      return;
    }
    void this.syncNow().catch((err) => {
      void this.ctx.recordDiagnostic(
        "warn",
        "pull",
        `Visibility catch-up sync failed: ${extractErrorMessage(err)}`,
      );
    });
  }

  /** Resumes synchronization seamlessly after the user re-authenticates from `paused_session_expired`. */
  resumeAfterRelogin(): Promise<void> {
    return resumeEngineAfterRelogin(this.ctx, this.timers, () => this.syncNow());
  }

  /**
   * Resets only the read-only local replica (`inkade_replica_*`) and search index while
   * strictly preserving `inkade_outbox_*`, refreshes engine metadata, and triggers re-sync if online.
   */
  async rebuildReplicaOnly(): Promise<void> {
    await this.ctx.replicaStore.selfHealReset();
    if (this.ctx.searchIndex) {
      await this.ctx.searchIndex.clear();
    }
    await this.ctx.refreshState();
    const { state } = this.ctx;
    if (state.started && state.online && state.isLeader && this.ctx.canHitNetwork()) {
      await this.syncNow();
    }
  }

  verifyAndRepairReplica(): Promise<VerifyReplicaResult> {
    return runVerifyAndRepairReplica(this.ctx);
  }

  resolveConflictKeepLocal(mutationId: string): Promise<void> {
    return runResolveConflictKeepLocal(this.ctx, mutationId);
  }

  resolveConflictAcceptServer(mutationId: string): Promise<void> {
    return runResolveConflictAcceptServer(this.ctx, mutationId);
  }

  resolveConflictManualMerge(mutationId: string, mergedMarkdown: string): Promise<void> {
    return runResolveConflictManualMerge(this.ctx, mutationId, mergedMarkdown);
  }

  resolveConflictDuplicateAsNew(
    mutationId: string,
    input: ResolveConflictDuplicateInput,
  ): Promise<OutboxMutationRecord> {
    return runResolveConflictDuplicateAsNew(this.ctx, mutationId, input);
  }

  retryDeadLetter(mutationId: string): Promise<void> {
    return runRetryDeadLetter(this.ctx, mutationId);
  }

  discardDeadLetter(mutationId: string, options?: DiscardDeadLetterOptions): Promise<void> {
    return runDiscardDeadLetter(this.ctx, mutationId, options);
  }

  listMergeReviews(): Promise<AutoMergeReviewRecord[]> {
    return this.ctx.outboxStore.listMergeReviews();
  }

  async dismissMergeReview(reviewId: string): Promise<void> {
    await this.ctx.outboxStore.dismissMergeReview(reviewId);
    await this.ctx.refreshState();
  }

  rollbackMergeReview(reviewId: string): Promise<OutboxMutationRecord> {
    return runRollbackMergeReview(this.ctx, reviewId);
  }

  async exportEscapeBundle(): Promise<OutboxEscapeBundle> {
    await this.flushLocalDraftsNow();
    return this.ctx.outboxStore.exportEscapeBundle();
  }

  listDiagnostics(): Promise<SyncDiagnosticEntry[]> {
    return this.ctx.outboxStore.listDiagnostics();
  }

  checkAccountSwitchGuard(): Promise<AccountSwitchGuardResult> {
    return checkAccountSwitchGuard(this.ctx.outboxStore);
  }

  private serializeOutboxOp<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.outboxOpTail.then(fn, fn);
    this.outboxOpTail = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  private async runSyncLoop(): Promise<void> {
    const { state } = this.ctx;
    do {
      this.syncRequestedAgain = false;
      if (!state.isLeader || !state.online || !this.ctx.canHitNetwork()) {
        break;
      }
      await executeSingleSyncCycle(this.ctx, () =>
        this.timers.scheduleRetryBackoffTimerIfNeeded(this.ctx, () => this.syncNow()),
      );
    } while (
      this.syncRequestedAgain &&
      state.started &&
      state.isLeader &&
      state.online &&
      this.ctx.canHitNetwork()
    );
  }
}
