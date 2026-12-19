import type { DocumentId, SyncMutationOp } from "@inkade/core";
import type {
  AutoMergeReviewRecord,
  EnqueueGroupWithProjectionResult,
  EnqueueWithProjectionResult,
  OutboxEscapeBundle,
  OutboxMutationRecord,
  SyncDiagnosticEntry,
  SyncEngineState,
} from "../types/index.ts";
import { enqueueGroupWithCompaction } from "./compactor.ts";
import { verifyAndRepairReplica as runVerifyAndRepairReplica } from "./engine-checksum-phase.ts";
import {
  resolveConflictAcceptServer as runResolveConflictAcceptServer,
  resolveConflictDuplicateAsNew as runResolveConflictDuplicateAsNew,
  resolveConflictKeepLocal as runResolveConflictKeepLocal,
  resolveConflictManualMerge as runResolveConflictManualMerge,
} from "./engine-conflict-resolver.ts";
import { executeSingleSyncCycle } from "./engine-cycle.ts";
import {
  discardBlockedMutation as runDiscardBlockedMutation,
  discardDeadLetter as runDiscardDeadLetter,
  listBlockedMutations as runListBlockedMutations,
  retryBlockedMutation as runRetryBlockedMutation,
  retryDeadLetter as runRetryDeadLetter,
  rollbackMergeReview as runRollbackMergeReview,
} from "./engine-dead-letters.ts";
import {
  bufferLocalDraftContent,
  drainLocalDraftsToOutbox,
  enqueueMutationGroupWithProjectionForContext,
  enqueueSingleMutationForContext,
  enqueueSingleMutationWithProjectionForContext,
  stageOfflineAttachmentToOutbox,
} from "./engine-drafts.ts";
import {
  buildEngineStateSnapshot,
  extractErrorMessage,
  SyncEngineOperationError,
} from "./engine-helpers.ts";
import {
  applyOnlineTransition,
  confirmDiscardProtocolMismatchAndReset,
  createEngineContext,
  recheckEngineProtocolCompatibility,
  refreshEngineState,
  resumeEngineAfterRelogin,
  startEngineLifecycle,
} from "./engine-lifecycle.ts";
import {
  closePersistedNamespaceSources,
  type ProtocolMismatchReport,
  type UncommittedDraftCompatibilityInfo,
} from "./protocol-mismatch-guard.ts";
import { EngineTimerController } from "./engine-timers.ts";
import type {
  DiscardDeadLetterOptions,
  EnqueueDraftContentInput,
  EnqueueMutationGroupWithProjectionInput,
  EnqueueMutationWithProjectionInput,
  EngineRuntimeContext,
  PendingDraftEntry,
  ResolveConflictDuplicateInput,
  StageOfflineAttachmentInput,
  StageOfflineAttachmentResult,
  SyncEngineOptions,
  SyncReplicaDeltaEvent,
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
  readonly namespace: string;
  private readonly ctx: EngineRuntimeContext;
  private readonly timers = new EngineTimerController();
  private readonly listeners = new Set<(state: SyncEngineState) => void>();
  private readonly replicaDeltaListeners = new Set<(delta: SyncReplicaDeltaEvent) => void>();
  private readonly pendingLocalDrafts = new Map<DocumentId, PendingDraftEntry>();
  private readonly settledMutationVersions = new Map<string, number>();
  private readonly discardedMutationIds = new Set<string>();
  private activeSyncPromise: Promise<void> | null = null;
  private activeStartPromise: Promise<void> | null = null;
  private syncRequestedAgain = false;
  private outboxOpTail: Promise<void> = Promise.resolve();

  constructor(options: SyncEngineOptions) {
    this.namespace = options.namespace;
    this.ctx = createEngineContext(options, this.timers, {
      serializeOutboxOp: <T>(fn: () => Promise<T>) => this.serializeOutboxOp(fn),
      refreshState: () =>
        refreshEngineState(this.ctx, this.listeners, () => this.getState()),
      flushLocalDraftsNow: () => this.flushLocalDraftsNow(),
      enqueueMutation: (op, opts) => this.enqueueMutation(op, opts),
      syncNow: () => this.syncNow(),
      getLocalDraftCompatibilityInfos: () => this.listLocalDraftCompatibilityInfos(),
      discardLocalDrafts: () => {
        this.pendingLocalDrafts.clear();
        this.timers.clearDraftTimer();
      },
      onReplicaDelta: (delta) => this.notifyReplicaDeltaListeners(delta),
      onAppliedMutationVersion: (mutationId, version) => {
        if (this.settledMutationVersions.size >= 512) {
          const oldest = this.settledMutationVersions.keys().next().value;
          if (oldest !== undefined) this.settledMutationVersions.delete(oldest);
        }
        this.settledMutationVersions.set(mutationId, version);
      },
    });
  }

  /**
   * Returns the authoritative server version produced when `mutationId` settled as `applied`
   * in this engine instance, enabling `followUpMutationId` optimistic locks to detect any
   * subsequent external edits without silently adopting a later pulled replica version.
   */
  getSettledMutationVersion(mutationId: string): number | undefined {
    return this.settledMutationVersions.get(mutationId);
  }

  /**
   * Returns whether `mutationId` was discarded via AcceptServer after a conflict. A lingering
   * follow-up (e.g. Undo) must keep its original optimistic lock instead of adopting the
   * authoritative version that overwrote the failed mutation.
   */
  wasMutationDiscarded(mutationId: string): boolean {
    return this.discardedMutationIds.has(mutationId);
  }

  private recordDiscardedMutationId(mutationId: string): void {
    if (this.discardedMutationIds.size >= 512) {
      const oldest = this.discardedMutationIds.values().next().value;
      if (oldest !== undefined) this.discardedMutationIds.delete(oldest);
    }
    this.discardedMutationIds.add(mutationId);
  }

  /**
   * Starts leader election, recovers orphaned `in_flight` mutations from crashes,
   * loads initial metadata, and installs fallback timers on the leader tab.
   */
  async start(): Promise<void> {
    if (this.activeStartPromise !== null) {
      return this.activeStartPromise;
    }
    const startTask = startEngineLifecycle(
      this.ctx,
      this.timers,
      () => this.syncNow(),
      () => this.triggerPoke(),
      () => this.notifyListeners(),
    ).finally(() => {
      if (this.activeStartPromise === startTask) {
        this.activeStartPromise = null;
      }
    });
    this.activeStartPromise = startTask;
    await startTask;
  }

  /** Discards buffered unsent local drafts (used during irreversible storage purge/reset). */
  discardLocalDrafts(): void {
    this.pendingLocalDrafts.clear();
    this.timers.clearDraftTimer();
  }

  /**
   * Stops sync timers, flushes buffered local drafts to the durable outbox so no
   * keystrokes are lost (unless `discardLocalDrafts` is set for purge retries),
   * aborts in-flight requests, and releases leadership.
   */
  async stop(options?: {
    readonly discardLocalDrafts?: boolean | undefined;
    readonly skipStateRefresh?: boolean | undefined;
  }): Promise<void> {
    const { state } = this.ctx;
    state.started = false;
    this.timers.clearAllTimers();
    state.stopController.abort(new Error("SyncEngine stopped"));
    if (options?.discardLocalDrafts) {
      this.discardLocalDrafts();
    } else {
      await this.flushLocalDraftsNow();
    }
    if (this.activeSyncPromise) {
      try {
        await this.activeSyncPromise;
      } catch {
        // Active cycle already records its own abort diagnostic; stopping awaits settlement cleanly.
      }
    }
    await this.ctx.leaderElector.release();
    state.isLeader = this.ctx.leaderElector.isLeader;
    if (!options?.skipStateRefresh) {
      await this.ctx.refreshState();
    }
  }

  /**
   * Aborts any in-flight sync cycle for `pagehide` (bfcache) and waits up to `timeoutMs`
   * for it to settle before closing or suspending SQLite handles.
   */
  async abortInFlightSync(timeoutMs = 500): Promise<void> {
    this.timers.clearAllTimers();
    this.ctx.state.stopController.abort(new Error("SyncEngine suspended for pagehide"));
    const inFlight = this.activeSyncPromise;
    if (!inFlight) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
      await Promise.race([
        inFlight.catch(() => undefined),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, Math.max(0, timeoutMs));
        }),
      ]);
    } finally {
      if (timer !== null) clearTimeout(timer);
    }
  }

  /** Restores abort signal and leader timers when resuming from bfcache (`pageshow` persisted). */
  resumeAfterPageShow(): void {
    const { state } = this.ctx;
    if (!state.started) return;
    if (state.stopController.signal.aborted) {
      state.stopController = new AbortController();
    }
    if (state.isLeader && this.ctx.canHitNetwork()) {
      this.timers.startFallbackPullTimer(this.ctx, () => this.syncNow());
    }
  }

  /** Returns a referentially stable immutable snapshot of the current `SyncEngineState`. */
  getState(): SyncEngineState {
    return buildEngineStateSnapshot(this.ctx.namespace, this.ctx.clientId, this.ctx.state);
  }

  /** Records an external runtime startup failure without querying broken storage stores. */
  recordStartupFailure(error: unknown): void {
    this.ctx.state.started = false;
    this.ctx.state.lastError = extractErrorMessage(error);
    this.notifyListeners();
  }

  /** Subscribes a listener to state changes and returns an unsubscribe handle. */
  subscribe(listener: (state: SyncEngineState) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** Subscribes a listener to incremental replica store mutations/deletions/resets. */
  subscribeReplicaDelta(listener: (delta: SyncReplicaDeltaEvent) => void): () => void {
    this.replicaDeltaListeners.add(listener);
    return () => {
      this.replicaDeltaListeners.delete(listener);
    };
  }

  private notifyListeners(): void {
    const snapshot = this.getState();
    for (const listener of this.listeners) {
      listener(snapshot);
    }
  }

  /** Emits an already-committed replica delta (e.g. Leader Tab RPC commit) to all subscribers. */
  notifyReplicaDelta(delta: SyncReplicaDeltaEvent): void {
    this.notifyReplicaDeltaListeners(delta);
  }

  private notifyReplicaDeltaListeners(delta: SyncReplicaDeltaEvent): void {
    for (const listener of [...this.replicaDeltaListeners]) {
      try {
        listener(delta);
      } catch (err) {
        console.warn("[SyncEngine] replica delta listener threw; ignoring to protect sync cycle", err);
      }
    }
  }

  /**
   * Immediately writes a semantic mutation into the durable outbox with compaction
   * and schedules a background push on the leader.
   */
  async enqueueMutation(
    op: SyncMutationOp,
    options?: { readonly groupId?: string | undefined; readonly requestId?: string | undefined },
  ): Promise<OutboxMutationRecord> {
    if (this.activeStartPromise !== null) {
      await this.activeStartPromise.catch(() => undefined);
    }
    this.assertNotProtocolMismatchBlocked("enqueueMutation");
    const record = await this.serializeOutboxOp(() =>
      enqueueSingleMutationForContext(this.ctx, {
        op,
        groupId: options?.groupId,
        requestId: options?.requestId,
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
    options?: { readonly requestId?: string | undefined },
  ): Promise<readonly OutboxMutationRecord[]> {
    if (this.activeStartPromise !== null) {
      await this.activeStartPromise.catch(() => undefined);
    }
    this.assertNotProtocolMismatchBlocked("enqueueMutationGroup");
    const records = await this.serializeOutboxOp(() => {
      const nowIso = this.ctx.nowIso();
      const nowMs = this.ctx.now();
      if (!this.ctx.state.isLeader && this.ctx.tabRpcForwarder) {
        return this.ctx.tabRpcForwarder.enqueueMutationGroup({
          clientId: this.ctx.clientId,
          ops,
          groupId,
          nowIso,
          nowMs,
          requestId: options?.requestId,
        });
      }
      return enqueueGroupWithCompaction(this.ctx.outboxStore, {
        clientId: this.ctx.clientId,
        ops,
        groupId,
        nowIso,
        nowMs,
      });
    });
    await this.ctx.refreshState();
    this.ctx.schedulePushOrPoke();
    return records;
  }

  /**
   * Atomically writes a single semantic mutation and its optimistic replica projection inside
   * one exclusive transaction (or forwards via Tab RPC on Follower tabs), deferring
   * `onReplicaDelta` until strictly after commit.
   */
  async enqueueMutationWithProjection(
    input: EnqueueMutationWithProjectionInput,
  ): Promise<EnqueueWithProjectionResult> {
    if (this.activeStartPromise !== null) {
      await this.activeStartPromise.catch(() => undefined);
    }
    this.assertNotProtocolMismatchBlocked("enqueueMutationWithProjection");
    const result = await this.serializeOutboxOp(() =>
      enqueueSingleMutationWithProjectionForContext(this.ctx, input),
    );
    if (result.appliedEntities.length > 0 || result.deletedEntities.length > 0) {
      this.notifyReplicaDeltaListeners({
        upserts: result.appliedEntities,
        deletes: result.deletedEntities,
        reset: false,
        source: "apply",
      });
    }
    await this.ctx.refreshState();
    this.ctx.schedulePushOrPoke();
    return result;
  }

  /**
   * Atomically writes a coordinated group of mutations and their optimistic replica projection
   * inside one exclusive transaction (or forwards via Tab RPC on Follower tabs), deferring
   * `onReplicaDelta` until strictly after commit.
   */
  async enqueueMutationGroupWithProjection(
    input: EnqueueMutationGroupWithProjectionInput,
  ): Promise<EnqueueGroupWithProjectionResult> {
    if (this.activeStartPromise !== null) {
      await this.activeStartPromise.catch(() => undefined);
    }
    this.assertNotProtocolMismatchBlocked("enqueueMutationGroupWithProjection");
    const result = await this.serializeOutboxOp(() =>
      enqueueMutationGroupWithProjectionForContext(this.ctx, input),
    );
    if (result.appliedEntities.length > 0 || result.deletedEntities.length > 0) {
      this.notifyReplicaDeltaListeners({
        upserts: result.appliedEntities,
        deletes: result.deletedEntities,
        reset: false,
        source: "apply",
      });
    }
    await this.ctx.refreshState();
    this.ctx.schedulePushOrPoke();
    return result;
  }

  /** Buffers editor markdown edits locally and flushes to the outbox within `<= localDebounceMs`. */
  enqueueDraftContent(input: EnqueueDraftContentInput): void {
    this.assertNotProtocolMismatchBlocked("enqueueDraftContent");
    bufferLocalDraftContent(this.ctx, this.pendingLocalDrafts, this.timers, input);
  }

  /** Immediately drains all debounced local drafts and awaits in-flight outbox writes cleanly. */
  async flushLocalDraftsNow(): Promise<void> {
    if (this.ctx.state.protocolMismatchBlocked) {
      return;
    }
    await drainLocalDraftsToOutbox(this.ctx, this.pendingLocalDrafts, this.timers);
    await this.outboxOpTail;
  }

  /** Stages an offline attachment blob with deterministic `att_<ulid>` ID and SHA-256. */
  stageOfflineAttachment(
    input: StageOfflineAttachmentInput,
  ): Promise<StageOfflineAttachmentResult> {
    this.assertNotProtocolMismatchBlocked("stageOfflineAttachment");
    return stageOfflineAttachmentToOutbox(this.ctx, input);
  }

  /** Runs a full leader-only sync cycle (Bootstrap -> Push -> Attachments -> Pull/CVR -> Checksum -> GC). */
  async syncNow(): Promise<void> {
    this.assertNotProtocolMismatchBlocked("syncNow");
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
    applyOnlineTransition(this.ctx, this.timers, online, () => this.syncNow(), () => this.notifyListeners());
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
   * Resets only the SQLite Replica Zone (`local_replica_*`) and FTS index while strictly
   * preserving the Outbox Zone (`outbox_mutations`, `local_dead_letters`, `local_pending_blobs`),
   * refreshes engine metadata, and triggers re-sync if online.
   */
  async rebuildReplicaOnly(): Promise<void> {
    this.assertNotProtocolMismatchBlocked("rebuildReplicaOnly");
    if (this.activeSyncPromise !== null) {
      this.ctx.state.stopController.abort(new Error("SyncEngine rebuilding replica"));
      try {
        await this.activeSyncPromise;
      } catch {
        // Active cycle aborted cleanly before resetting disposable replica tables.
      }
      if (this.ctx.state.started) {
        this.ctx.state.stopController = new AbortController();
      }
    }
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
    this.assertNotProtocolMismatchBlocked("verifyAndRepairReplica");
    return runVerifyAndRepairReplica(this.ctx);
  }

  resolveConflictKeepLocal(mutationId: string): Promise<void> {
    this.assertNotProtocolMismatchBlocked("resolveConflictKeepLocal");
    return runResolveConflictKeepLocal(this.ctx, mutationId);
  }

  resolveConflictAcceptServer(mutationId: string): Promise<void> {
    this.assertNotProtocolMismatchBlocked("resolveConflictAcceptServer");
    return runResolveConflictAcceptServer(this.ctx, mutationId).then(() => {
      this.recordDiscardedMutationId(mutationId);
    });
  }

  resolveConflictManualMerge(mutationId: string, mergedMarkdown: string): Promise<void> {
    this.assertNotProtocolMismatchBlocked("resolveConflictManualMerge");
    return runResolveConflictManualMerge(this.ctx, mutationId, mergedMarkdown);
  }

  resolveConflictDuplicateAsNew(
    mutationId: string,
    input: ResolveConflictDuplicateInput,
  ): Promise<OutboxMutationRecord> {
    this.assertNotProtocolMismatchBlocked("resolveConflictDuplicateAsNew");
    return runResolveConflictDuplicateAsNew(this.ctx, mutationId, input);
  }

  retryDeadLetter(mutationId: string): Promise<void> {
    this.assertNotProtocolMismatchBlocked("retryDeadLetter");
    return runRetryDeadLetter(this.ctx, mutationId);
  }

  discardDeadLetter(mutationId: string, options?: DiscardDeadLetterOptions): Promise<void> {
    this.assertNotProtocolMismatchBlocked("discardDeadLetter");
    return runDiscardDeadLetter(this.ctx, mutationId, options);
  }

  listBlockedMutations(): Promise<OutboxMutationRecord[]> {
    return runListBlockedMutations(this.ctx);
  }

  retryBlockedMutation(mutationId: string): Promise<void> {
    this.assertNotProtocolMismatchBlocked("retryBlockedMutation");
    return runRetryBlockedMutation(this.ctx, mutationId);
  }

  discardBlockedMutation(mutationId: string): Promise<void> {
    this.assertNotProtocolMismatchBlocked("discardBlockedMutation");
    return runDiscardBlockedMutation(this.ctx, mutationId);
  }

  listMergeReviews(): Promise<AutoMergeReviewRecord[]> {
    return this.ctx.outboxStore.listMergeReviews();
  }

  async dismissMergeReview(reviewId: string): Promise<void> {
    await this.ctx.outboxStore.dismissMergeReview(reviewId);
    await this.ctx.refreshState();
  }

  rollbackMergeReview(reviewId: string): Promise<OutboxMutationRecord> {
    this.assertNotProtocolMismatchBlocked("rollbackMergeReview");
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

  /** Re-scans active and inactive persisted namespaces and activates V3 once incompatible work is drained. */
  recheckProtocolCompatibility(): Promise<ProtocolMismatchReport> {
    return recheckEngineProtocolCompatibility(this.ctx, this.timers, () => this.syncNow());
  }

  /** Discards incompatible legacy work ONLY after explicit confirmation, resets disposable replica, and resumes V3. */
  confirmDiscardProtocolMismatchAndResetReplica(input: {
    readonly confirmDiscard: true;
    readonly includeInactiveNamespaces?: boolean | undefined;
  }): Promise<ProtocolMismatchReport> {
    return confirmDiscardProtocolMismatchAndReset(
      this.ctx,
      this.timers,
      () => this.syncNow(),
      input,
    );
  }

  /** Exports escape bundles for the active namespace and any configured persisted namespaces. */
  async exportAllNamespaceEscapeBundles(): Promise<readonly OutboxEscapeBundle[]> {
    await this.flushLocalDraftsNow();
    const bundles: OutboxEscapeBundle[] = [await this.ctx.outboxStore.exportEscapeBundle()];
    const seen = new Set<string>([this.ctx.namespace]);
    const configured = this.ctx.persistedNamespaces;
    if (configured) {
      const list = typeof configured === "function" ? await configured() : configured;
      try {
        for (const entry of list) {
          if (!seen.has(entry.namespace)) {
            seen.add(entry.namespace);
            bundles.push(await entry.outboxStore.exportEscapeBundle());
          }
        }
      } finally {
        await closePersistedNamespaceSources(list);
      }
    }
    return bundles;
  }

  private assertNotProtocolMismatchBlocked(action: string): void {
    if (!this.ctx.state.protocolMismatchBlocked) {
      return;
    }
    throw new SyncEngineOperationError(
      "PROTOCOL_MISMATCH_BLOCKED",
      `Cannot execute ${action} while Sync V3 protocol mismatch guard is blocking recovery (${this.ctx.state.blockedReason ?? "unknown"})`,
    );
  }

  private listLocalDraftCompatibilityInfos(): readonly UncommittedDraftCompatibilityInfo[] {
    const infos: UncommittedDraftCompatibilityInfo[] = [];
    for (const entry of this.pendingLocalDrafts.values()) {
      infos.push({
        documentId: entry.documentId,
        baseVersion: entry.baseVersion,
        ...(entry.baseContentSha256 !== undefined
          ? { baseContentSha256: entry.baseContentSha256 }
          : {}),
      });
    }
    return infos;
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
