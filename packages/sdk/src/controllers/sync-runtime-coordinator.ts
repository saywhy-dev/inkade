import type { ObjectQueryAST, ObjectQueryScopeFilter, OpenEntityType } from "@inkade/core";
import type {
  AutoMergeReviewRecord,
  DeadLetterRecord,
  EntityDeleteRef,
  LocalOutboxStore,
  LocalPendingBlobRecord,
  LocalReplicaStore,
  OutboxMutationRecord,
  OutboxTxContext,
  ReplicaSyncMeta,
  StoredSyncEntity,
  SyncDiagnosticEntry,
  SyncEngine,
  SyncEngineState,
  SyncLocalProjectionEvent,
} from "@inkade/sync-engine";
import type { InvalidationSink } from "../query-invalidations.ts";
import { ObjectReplicaController } from "./object-replica.ts";

export interface SyncRuntimeCoordinatorOptions {
  readonly replicaStore: LocalReplicaStore;
  readonly outboxStore: LocalOutboxStore;
  /**
   * Optional active-session / generation guard. Returning `false` blocks fenced store
   * writes and drops stale state/refresh/projection updates for superseded runtimes.
   */
  readonly isWriteAllowed?: (() => boolean) | undefined;
  /**
   * Optional throwing write-fence assertion (e.g. `StaleSessionGenerationError`). When
   * omitted, `SyncRuntimeCoordinator` throws a generic fenced-writer error if
   * `isWriteAllowed()` returns `false`.
   */
  readonly assertWriteAllowed?: (() => void) | undefined;
  /**
   * Optional host predicate returning `true` while initial bootstrap or re-bootstrap
   * is in flight. Combined with `engine.getState().phase === "bootstrapping"`.
   */
  readonly isBootstrapping?: (() => boolean) | undefined;
  /**
   * Optional host predicate supplementing engine/outbox pending checks when mutating
   * intermediate state.
   */
  readonly hasPendingOutbox?: (() => boolean) | undefined;
  /**
   * Optional initial invalidation sink forwarded to the underlying `ObjectReplicaController`.
   */
  readonly invalidationSink?: InvalidationSink | null | undefined;
  /**
   * Optional callback invoked when `observedOutboxStore` performs a mutation.
   */
  readonly onOutboxMutated?: (() => void) | undefined;
  /**
   * Optional background error reporter for coalesced async store refreshes.
   */
  readonly onBackgroundError?: ((context: string, error: unknown) => void) | undefined;
}

interface RefreshCounterSnapshot {
  readonly lastSeq: number;
  readonly pendingCount: number;
  readonly inFlightCount: number;
  readonly conflictCount: number;
  readonly deadLetterCount: number;
}

function didRefreshCountersChange(
  prev: RefreshCounterSnapshot | null,
  next: SyncEngineState,
): boolean {
  if (prev === null) {
    return true;
  }
  return (
    prev.lastSeq !== next.lastSeq ||
    prev.pendingCount !== next.pendingCount ||
    prev.inFlightCount !== next.inFlightCount ||
    prev.conflictCount !== next.conflictCount ||
    prev.deadLetterCount !== next.deadLetterCount
  );
}

function toRefreshCounterSnapshot(state: SyncEngineState): RefreshCounterSnapshot {
  return {
    lastSeq: state.lastSeq,
    pendingCount: state.pendingCount,
    inFlightCount: state.inFlightCount,
    conflictCount: state.conflictCount,
    deadLetterCount: state.deadLetterCount,
  };
}

function attachStorePrototype<T extends object>(wrapper: T, raw: T): T {
  const proto: unknown = Object.getPrototypeOf(raw);
  if (proto !== null && typeof proto === "object") {
    Object.setPrototypeOf(wrapper, proto);
  }
  return wrapper;
}

/**
 * Headless, zero-DOM coordinator shared by Web and Mobile sync runtimes.
 *
 * Unifies:
 * - Single `ObjectReplicaController` instantiation with `suppressSyncEngineStateInvalidation: true`
 * - Observed & generation-fenced `LocalReplicaStore` / `LocalOutboxStore` wrappers (suppressing
 *   non-reset replica change invalidations during bootstrap/pending outbox while always letting
 *   `reset` penetrate)
 * - Coalesced single `engine.subscribe` listener refreshing store overlays & settling aliases
 *   only when `lastSeq`, `pendingCount`, `inFlightCount`, `conflictCount`, or `deadLetterCount`
 *   actually changes
 * - Session generation write fencing (`isWriteAllowed` / `assertWriteAllowed`)
 */
export class SyncRuntimeCoordinator {
  readonly replicaController: ObjectReplicaController;
  readonly observedReplicaStore: LocalReplicaStore;
  readonly observedOutboxStore: LocalOutboxStore;

  private readonly rawReplicaStore: LocalReplicaStore;
  private readonly rawOutboxStore: LocalOutboxStore;
  private readonly options: SyncRuntimeCoordinatorOptions;

  private engine: SyncEngine | null = null;
  private engineUnsubscribe: (() => void) | null = null;
  private lastEngineState: SyncEngineState | null = null;
  private lastRefreshCounters: RefreshCounterSnapshot | null = null;

  private disposed = false;
  private pendingOutboxCountKnown = 0;
  private outboxMutatedSinceEngineTick = false;
  private refreshInFlight: Promise<void> | null = null;
  private refreshQueued = false;

  constructor(options: SyncRuntimeCoordinatorOptions) {
    this.options = options;
    this.rawReplicaStore = options.replicaStore;
    this.rawOutboxStore = options.outboxStore;

    this.observedReplicaStore = this.createObservedReplicaStore(options.replicaStore);
    this.observedOutboxStore = this.createObservedOutboxStore(options.outboxStore);
    this.replicaController = new ObjectReplicaController({
      replicaStore: this.observedReplicaStore,
      outboxStore: this.observedOutboxStore,
      suppressSyncEngineStateInvalidation: true,
      ...(options.invalidationSink != null
        ? { invalidationSink: options.invalidationSink }
        : {}),
    });
  }

  isWriteAllowed(): boolean {
    if (this.disposed) {
      return false;
    }
    if (this.options.isWriteAllowed && !this.options.isWriteAllowed()) {
      return false;
    }
    return true;
  }

  assertWriteAllowed(): void {
    if (this.disposed) {
      throw new Error("SyncRuntimeCoordinator has been disposed");
    }
    if (this.options.assertWriteAllowed) {
      this.options.assertWriteAllowed();
      return;
    }
    if (this.options.isWriteAllowed && !this.options.isWriteAllowed()) {
      throw new Error("Stale sync runtime blocked by session generation fence");
    }
  }

  hasPendingOutbox(): boolean {
    if (this.options.hasPendingOutbox?.()) {
      return true;
    }
    const state = this.engine?.getState() ?? this.lastEngineState;
    if (state) {
      if (state.pendingCount > 0 || state.inFlightCount > 0) {
        return true;
      }
      if (this.outboxMutatedSinceEngineTick && this.pendingOutboxCountKnown > 0) {
        return true;
      }
      return false;
    }
    return this.pendingOutboxCountKnown > 0;
  }

  isBootstrapping(): boolean {
    if (this.options.isBootstrapping?.()) {
      return true;
    }
    const state = this.engine?.getState() ?? this.lastEngineState;
    return state?.phase === "bootstrapping";
  }

  attachEngine(
    engine: SyncEngine,
    onStateChange?: (nextState: SyncEngineState, prevState: SyncEngineState | null) => void,
  ): () => void {
    this.engineUnsubscribe?.();
    this.engine = engine;
    this.outboxMutatedSinceEngineTick = false;

    const initialState = engine.getState();
    this.lastEngineState = initialState;
    this.replicaController.handleSyncEngineState(initialState, null);
    this.lastRefreshCounters = toRefreshCounterSnapshot(initialState);
    if (this.isWriteAllowed()) {
      this.scheduleBackgroundRefresh("attach");
      onStateChange?.(initialState, null);
    }

    const unsubscribe = engine.subscribe((nextState) => {
      if (!this.isWriteAllowed()) {
        return;
      }
      const prevState = this.lastEngineState;
      this.lastEngineState = nextState;
      if (nextState.pendingCount === 0 && nextState.inFlightCount === 0) {
        this.outboxMutatedSinceEngineTick = false;
      }

      this.replicaController.handleSyncEngineState(nextState, prevState);

      if (didRefreshCountersChange(this.lastRefreshCounters, nextState)) {
        this.lastRefreshCounters = toRefreshCounterSnapshot(nextState);
        this.scheduleBackgroundRefresh("engine_state");
      }

      onStateChange?.(nextState, prevState);
    });

    this.engineUnsubscribe = () => {
      unsubscribe();
      if (this.engine === engine) {
        this.engine = null;
      }
      this.engineUnsubscribe = null;
    };

    return this.engineUnsubscribe;
  }

  handleLocalProjection(event: SyncLocalProjectionEvent): Promise<void> {
    if (!this.isWriteAllowed()) {
      return Promise.resolve();
    }
    return this.replicaController.handleLocalProjection(event).then(() => undefined);
  }

  async refreshFromStores(): Promise<void> {
    if (!this.isWriteAllowed()) {
      return;
    }
    if (this.refreshInFlight) {
      this.refreshQueued = true;
      return this.refreshInFlight;
    }

    const run = (async () => {
      do {
        this.refreshQueued = false;
        if (!this.isWriteAllowed()) {
          return;
        }
        await this.performRefreshAndSettle();
      } while (this.refreshQueued && this.isWriteAllowed());
    })();

    this.refreshInFlight = run;
    try {
      await run;
    } finally {
      if (this.refreshInFlight === run) {
        this.refreshInFlight = null;
      }
    }
  }

  async settleAliasesFromOutbox(): Promise<void> {
    if (!this.isWriteAllowed()) {
      return;
    }
    await this.performRefreshAndSettle();
  }

  dispose(): void {
    this.disposed = true;
    this.refreshQueued = false;
    this.engineUnsubscribe?.();
    this.engineUnsubscribe = null;
    this.engine = null;
    this.replicaController.attachInvalidationSink(null);
  }

  private scheduleBackgroundRefresh(source: string): void {
    void this.refreshFromStores().catch((error: unknown) => {
      this.options.onBackgroundError?.(`refreshFromStores(${source})`, error);
    });
  }

  private async performRefreshAndSettle(): Promise<void> {
    const preRefreshOptimisticIds = new Set(this.replicaController.getSnapshot().optimisticIds);
    await this.replicaController.refreshFromStores();
    if (!this.isWriteAllowed()) {
      return;
    }
    const pendingCount = await this.rawOutboxStore.getPendingCount();
    if (!this.isWriteAllowed()) {
      return;
    }
    this.pendingOutboxCountKnown = pendingCount;
    if (pendingCount === 0) {
      this.outboxMutatedSinceEngineTick = false;
    }
    await this.settleOptimisticAliases(preRefreshOptimisticIds);
  }

  private async settleOptimisticAliases(preRefreshOptimisticIds: Set<string>): Promise<void> {
    const snapshot = this.replicaController.getSnapshot();
    const optimisticSet = new Set([...preRefreshOptimisticIds, ...snapshot.optimisticIds]);
    if (optimisticSet.size === 0) {
      return;
    }
    const aliases = await this.rawOutboxStore.listAliases();
    if (!this.isWriteAllowed()) {
      return;
    }
    for (const alias of aliases) {
      if (alias.canonicalEntityId === alias.clientEntityId) {
        continue;
      }
      const compositeAliasKey = `${alias.entityType}:${alias.clientEntityId}`;
      if (!optimisticSet.has(compositeAliasKey) && !optimisticSet.has(alias.clientEntityId)) {
        continue;
      }
      const canonicalEntity = await this.rawReplicaStore.getEntity<Record<string, unknown>>(
        alias.entityType,
        alias.canonicalEntityId,
      );
      if (!this.isWriteAllowed()) {
        return;
      }
      await this.replicaController.settleCanonicalId({
        entityType: alias.entityType,
        clientEntityId: alias.clientEntityId,
        canonicalEntityId: alias.canonicalEntityId,
        ...(canonicalEntity ? { canonicalEntity } : {}),
      });
    }
  }

  private runFenced<T>(exec: () => Promise<T>): Promise<T> {
    try {
      this.assertWriteAllowed();
    } catch (error) {
      // intentional-fallback: Convert sync generation fence failure into rejected Promise cleanly.
      return Promise.reject(error instanceof Error ? error : new Error(String(error)));
    }
    return exec();
  }

  private createObservedReplicaStore(raw: LocalReplicaStore): LocalReplicaStore {
    const wrapper: LocalReplicaStore = {
      get namespace() {
        return raw.namespace;
      },
      getMeta: () => raw.getMeta(),
      putMeta: (meta: ReplicaSyncMeta) => this.runFenced(() => raw.putMeta(meta)),
      getEntity: <T = unknown>(entityType: OpenEntityType, entityId: string) =>
        raw.getEntity<T>(entityType, entityId),
      listEntities: <T = unknown>(
        entityType: OpenEntityType,
        filter?: Parameters<LocalReplicaStore["listEntities"]>[1],
      ) => raw.listEntities<T>(entityType, filter),
      listAllEntities: () => raw.listAllEntities(),
      applyEntriesMonotonic: (
        entries: readonly StoredSyncEntity[],
        deletes?: readonly EntityDeleteRef[],
        metaUpdate?: Partial<ReplicaSyncMeta>,
      ) =>
        this.runFenced(async () => {
          const res = await raw.applyEntriesMonotonic(entries, deletes, metaUpdate);
          const settledUpserts = entries.filter((entry) => entry.syncSeq > 0);
          const hasChanges =
            (res.appliedCount > 0 && settledUpserts.length > 0) || (deletes?.length ?? 0) > 0;
          if (
            hasChanges &&
            this.isWriteAllowed() &&
            !this.hasPendingOutbox() &&
            !this.isBootstrapping()
          ) {
            this.replicaController.handleReplicaChange({
              ...(settledUpserts.length > 0
                ? {
                    upserts: settledUpserts.map((entry) => ({
                      entityType: entry.entityType,
                      entityId: entry.entityId,
                      ...(entry.spaceId ? { spaceId: entry.spaceId } : {}),
                      ...(entry.scopeRootId ? { scopeRootId: entry.scopeRootId } : {}),
                    })),
                  }
                : {}),
              ...(deletes && deletes.length > 0
                ? {
                    deletes: deletes.map((del) => ({
                      entityType: del.entityType,
                      entityId: del.entityId,
                    })),
                  }
                : {}),
              reason: "replica_delta",
            });
          }
          return res;
        }),
      deleteByRoot: (entityType: OpenEntityType, entityId: string) =>
        this.runFenced(async () => {
          const count = await raw.deleteByRoot(entityType, entityId);
          if (
            count > 0 &&
            this.isWriteAllowed() &&
            !this.hasPendingOutbox() &&
            !this.isBootstrapping()
          ) {
            this.replicaController.handleReplicaChange({
              deletes: [{ entityType, entityId }],
              reason: "replica_delete",
            });
          }
          return count;
        }),
      deleteEntity: (entityType: OpenEntityType, entityId: string) =>
        this.runFenced(async () => {
          await raw.deleteEntity(entityType, entityId);
          if (
            this.isWriteAllowed() &&
            !this.hasPendingOutbox() &&
            !this.isBootstrapping()
          ) {
            this.replicaController.handleReplicaChange({
              deletes: [{ entityType, entityId }],
              reason: "replica_delete",
            });
          }
        }),
      computeLocalBucketChecksums: (entityTypes?: readonly OpenEntityType[]) =>
        raw.computeLocalBucketChecksums(entityTypes),
      saveSearchIndexChunks: (generation: string, seq: number, chunks: readonly string[]) =>
        this.runFenced(() => raw.saveSearchIndexChunks(generation, seq, chunks)),
      loadSearchIndexChunks: () => raw.loadSearchIndexChunks(),
      clearSearchIndexChunks: () => this.runFenced(() => raw.clearSearchIndexChunks()),
      // clearAll stays unfenced so session revocation / disposal cleanup can wipe replica storage
      // even after marking the writer generation disposed; reset ALWAYS penetrates guards.
      clearAll: async () => {
        await raw.clearAll();
        if (!this.disposed) {
          this.replicaController.handleReplicaChange({
            reset: true,
            reason: "replica_reset",
          });
        }
      },
      // selfHealReset is a fenced write whose reset notification ALWAYS penetrates pending outbox
      // and bootstrapping guards so caches cannot stay permanently stale after rebootstrap.
      selfHealReset: () =>
        this.runFenced(async () => {
          await raw.selfHealReset();
          if (!this.disposed) {
            this.replicaController.handleReplicaChange({
              reset: true,
              reason: "replica_reset",
            });
          }
        }),
      close: () => raw.close(),
      ...(raw.hasAnyEntities
        ? {
            hasAnyEntities: (entityTypes?: readonly OpenEntityType[]) =>
              raw.hasAnyEntities?.(entityTypes) ??
              Promise.reject(new Error("hasAnyEntities unavailable")),
          }
        : {}),
      ...(raw.queryEntitiesByAst
        ? {
            queryEntitiesByAst: (ast: ObjectQueryAST, scopeFilter: ObjectQueryScopeFilter) =>
              raw.queryEntitiesByAst?.(ast, scopeFilter) ??
              Promise.reject(new Error("queryEntitiesByAst unavailable")),
          }
        : {}),
      ...(raw.queryEntityIdsByAst
        ? {
            queryEntityIdsByAst: (ast: ObjectQueryAST, scopeFilter: ObjectQueryScopeFilter) =>
              raw.queryEntityIdsByAst?.(ast, scopeFilter) ??
              Promise.reject(new Error("queryEntityIdsByAst unavailable")),
          }
        : {}),
      ...(raw.getEntitiesByKeys
        ? {
            getEntitiesByKeys: (keys: readonly string[]) =>
              raw.getEntitiesByKeys?.(keys) ??
              Promise.reject(new Error("getEntitiesByKeys unavailable")),
          }
        : {}),
    };
    return attachStorePrototype(wrapper, raw);
  }

  private createObservedOutboxStore(raw: LocalOutboxStore): LocalOutboxStore {
    const runAndNotify = <T>(exec: () => Promise<T>): Promise<T> =>
      this.runFenced(async () => {
        const result = await exec();
        this.outboxMutatedSinceEngineTick = true;
        this.pendingOutboxCountKnown = await raw.getPendingCount();
        if (this.pendingOutboxCountKnown === 0) {
          this.outboxMutatedSinceEngineTick = false;
        }
        this.scheduleBackgroundRefresh("outbox_mutated");
        this.options.onOutboxMutated?.();
        return result;
      });

    const wrapper: LocalOutboxStore = {
      get namespace() {
        return raw.namespace;
      },
      enqueue: (record: OutboxMutationRecord) => runAndNotify(() => raw.enqueue(record)),
      listMutations: (filter?: Parameters<LocalOutboxStore["listMutations"]>[0]) =>
        raw.listMutations(filter),
      getMutation: (mutationId: string) => raw.getMutation(mutationId),
      updateMutation: (
        mutationId: string,
        updater: (prev: OutboxMutationRecord) => OutboxMutationRecord,
      ) => runAndNotify(() => raw.updateMutation(mutationId, updater)),
      runAtomicOutboxTx: <T>(fn: (tx: OutboxTxContext) => Promise<T>) =>
        runAndNotify(() => raw.runAtomicOutboxTx(fn)),
      listDeadLetters: () => raw.listDeadLetters(),
      putDeadLetter: (record: DeadLetterRecord) => this.runFenced(() => raw.putDeadLetter(record)),
      deleteDeadLetter: (mutationId: string) =>
        runAndNotify(() => raw.deleteDeadLetter(mutationId)),
      putPendingBlob: (blob: LocalPendingBlobRecord) =>
        this.runFenced(() => raw.putPendingBlob(blob)),
      getPendingBlob: (attachmentId) => raw.getPendingBlob(attachmentId),
      listPendingBlobs: () => raw.listPendingBlobs(),
      listPendingBlobSummaries: () => raw.listPendingBlobSummaries(),
      updatePendingBlob: (attachmentId, patch) =>
        this.runFenced(() => raw.updatePendingBlob(attachmentId, patch)),
      deletePendingBlob: (attachmentId) => this.runFenced(() => raw.deletePendingBlob(attachmentId)),
      appendDiagnostic: (entry: SyncDiagnosticEntry) => raw.appendDiagnostic(entry),
      listDiagnostics: () => raw.listDiagnostics(),
      putMergeReview: (review: AutoMergeReviewRecord) =>
        this.runFenced(() => raw.putMergeReview(review)),
      listMergeReviews: () => raw.listMergeReviews(),
      listMergeReviewSummaries: () => raw.listMergeReviewSummaries(),
      dismissMergeReview: (reviewId: string) =>
        runAndNotify(() => raw.dismissMergeReview(reviewId)),
      putAlias: (entityType: OpenEntityType, clientEntityId: string, canonicalEntityId: string) =>
        runAndNotify(() => raw.putAlias(entityType, clientEntityId, canonicalEntityId)),
      listAliases: () => raw.listAliases(),
      nextClientSeq: () => this.runFenced(() => raw.nextClientSeq()),
      getPendingCount: () => raw.getPendingCount(),
      exportEscapeBundle: () => raw.exportEscapeBundle(),
      clearAll: async () => {
        await raw.clearAll();
        this.pendingOutboxCountKnown = 0;
        this.outboxMutatedSinceEngineTick = false;
      },
      close: () => raw.close(),
    };
    return attachStorePrototype(wrapper, raw);
  }
}

export function createSyncRuntimeCoordinator(
  options: SyncRuntimeCoordinatorOptions,
): SyncRuntimeCoordinator {
  return new SyncRuntimeCoordinator(options);
}
