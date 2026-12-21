import type { DocumentId } from "@inkade/core";
import type {
  AutoMergeReviewRecord,
  BlockedMutationDetail,
  DeadLetterExportPayload,
  DeadLetterRecord,
  DiscardBlockedMutationOptions,
  DiscardDeadLetterOptions,
  DiscardMutationPreview,
  LocalOutboxStore,
  OutboxMutationRecord,
  SyncDiagnosticEntry,
} from "@inkade/sync-engine";
import { useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { SyncEngineContext } from "../sync-provider.tsx";
import { isDocumentScopedDeadLetter, isDocumentScopedMutation } from "./document-sync-status.ts";
import { useEngineStateSubscription } from "./sync-engine-store.ts";
import { CORE_ENTITY_TYPES, SYNC_LIFECYCLE_TRANSITIONS, SYNC_OP_NAMES } from "@inkade/core/pure";

export interface OutboxListHookState {
  readonly isLoading: boolean;
  readonly error: Error | null;
  readonly refresh: () => Promise<void>;
}

interface OutboxListViewState<T> {
  readonly items: readonly T[];
  readonly isLoading: boolean;
  readonly error: Error | null;
}

function useReactiveOutboxList<T>(
  outboxStore: LocalOutboxStore | null,
  loader: (store: LocalOutboxStore) => Promise<readonly T[]>,
  triggerKey: string,
): {
  readonly items: readonly T[];
  readonly isLoading: boolean;
  readonly error: Error | null;
  readonly refresh: () => Promise<void>;
} {
  const [state, setState] = useState<OutboxListViewState<T>>({
    items: [],
    isLoading: outboxStore !== null,
    error: null,
  });
  const loaderRef = useRef(loader);
  const mountedRef = useRef(true);
  const requestIdRef = useRef(0);

  useEffect(() => {
    loaderRef.current = loader;
  }, [loader]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const refresh = useCallback(async (): Promise<void> => {
    const reqId = requestIdRef.current + 1;
    requestIdRef.current = reqId;
    if (!outboxStore) {
      if (mountedRef.current) {
        setState({ items: [], isLoading: false, error: null });
      }
      return;
    }

    if (mountedRef.current) {
      setState((prev) => ({ ...prev, isLoading: true }));
    }
    try {
      const next = await loaderRef.current(outboxStore);
      if (!mountedRef.current || requestIdRef.current !== reqId) return;
      setState({ items: next, isLoading: false, error: null });
    } catch (err) {
      if (!mountedRef.current || requestIdRef.current !== reqId) return;
      setState((prev) => ({
        ...prev,
        isLoading: false,
        error: err instanceof Error ? err : new Error(String(err)),
      }));
    }
  }, [outboxStore]);

  useEffect(() => {
    void refresh().catch(() => {
      /* Error state is captured in hook state by refresh(). */
    });
  }, [refresh, triggerKey]);

  return { items: state.items, isLoading: state.isLoading, error: state.error, refresh };
}

export interface UseSyncConflictsResult extends OutboxListHookState {
  readonly conflicts: readonly OutboxMutationRecord[];
}

/** Reactively loads `status === "conflict"` outbox mutations on conflict or sync transitions. */
export function useSyncConflicts(): UseSyncConflictsResult {
  const ctx = useContext(SyncEngineContext);
  const syncState = useEngineStateSubscription(ctx?.engine ?? null);
  const outboxStore = ctx?.outboxStore ?? null;
  const triggerKey = `${syncState?.conflictCount ?? 0}:${syncState?.lastSyncAt ?? ""}`;

  const { items, isLoading, error, refresh } = useReactiveOutboxList(
    outboxStore,
    (store) => store.listMutations({ status: "conflict" }),
    triggerKey,
  );

  return { conflicts: items, isLoading, error, refresh };
}

export interface UseSyncMergeReviewsResult extends OutboxListHookState {
  readonly mergeReviews: readonly AutoMergeReviewRecord[];
}

export interface UseDocumentOutboxStateResult extends OutboxListHookState {
  readonly mutations: readonly OutboxMutationRecord[];
  readonly deadLetters: readonly DeadLetterRecord[];
}

/**
 * Reactively loads only the outbox/dead-letter records scoped to one document so the header can
 * derive its own status without relying on any global pending/conflict counters.
 */
export function useDocumentOutboxState(documentId?: DocumentId | null): UseDocumentOutboxStateResult {
  const ctx = useContext(SyncEngineContext);
  const syncState = useEngineStateSubscription(ctx?.engine ?? null);
  const outboxStore = ctx?.outboxStore ?? null;
  const triggerKey = `${documentId ?? ""}:${syncState?.phase ?? ""}:${syncState?.pendingCount ?? 0}:${syncState?.inFlightCount ?? 0}:${syncState?.conflictCount ?? 0}:${syncState?.deadLetterCount ?? 0}:${syncState?.lastSyncAt ?? ""}:${syncState?.lastError ?? ""}`;

  const loadMutations = useCallback(
    async (store: LocalOutboxStore): Promise<readonly OutboxMutationRecord[]> => {
      if (!documentId) return [];
      const records = await store.listMutations();
      return records.filter((record) => isDocumentScopedMutation(documentId, record));
    },
    [documentId],
  );
  const loadDeadLetters = useCallback(
    async (store: LocalOutboxStore): Promise<readonly DeadLetterRecord[]> => {
      if (!documentId) return [];
      const records = await store.listDeadLetters();
      return records.filter((record) => isDocumentScopedDeadLetter(documentId, record));
    },
    [documentId],
  );

  const mutationsState = useReactiveOutboxList(outboxStore, loadMutations, triggerKey);
  const deadLettersState = useReactiveOutboxList(outboxStore, loadDeadLetters, triggerKey);
  const refreshMutations = mutationsState.refresh;
  const refreshDeadLetters = deadLettersState.refresh;
  const refresh = useCallback(async (): Promise<void> => {
    await Promise.all([refreshMutations(), refreshDeadLetters()]);
  }, [refreshDeadLetters, refreshMutations]);

  return useMemo(
    () => ({
      mutations: mutationsState.items,
      deadLetters: deadLettersState.items,
      isLoading: mutationsState.isLoading || deadLettersState.isLoading,
      error: mutationsState.error ?? deadLettersState.error,
      refresh,
    }),
    [
      deadLettersState.error,
      deadLettersState.isLoading,
      deadLettersState.items,
      mutationsState.error,
      mutationsState.isLoading,
      mutationsState.items,
      refresh,
    ],
  );
}

/** Reactively loads undismissed `AutoMergeReviewRecord[]` from `outboxStore`. */
export function useSyncMergeReviews(documentId?: DocumentId): UseSyncMergeReviewsResult {
  const ctx = useContext(SyncEngineContext);
  const syncState = useEngineStateSubscription(ctx?.engine ?? null);
  const outboxStore = ctx?.outboxStore ?? null;
  const triggerKey = `${documentId ?? ""}:${syncState?.mergeReviewCount ?? 0}:${syncState?.lastSyncAt ?? ""}`;

  const loader = useCallback(
    async (store: LocalOutboxStore): Promise<readonly AutoMergeReviewRecord[]> => {
      const reviews = await store.listMergeReviews();
      return reviews.filter(
        (review) => !review.dismissed && (documentId === undefined || review.documentId === documentId),
      );
    },
    [documentId],
  );

  const { items, isLoading, error, refresh } = useReactiveOutboxList(
    outboxStore,
    loader,
    triggerKey,
  );

  return { mergeReviews: items, isLoading, error, refresh };
}

export interface UseSyncDeadLettersResult extends OutboxListHookState {
  readonly deadLetters: readonly DeadLetterRecord[];
}

/** Reactively loads `DeadLetterRecord[]` from `outboxStore` whenever `deadLetterCount` changes. */
export function useSyncDeadLetters(): UseSyncDeadLettersResult {
  const ctx = useContext(SyncEngineContext);
  const syncState = useEngineStateSubscription(ctx?.engine ?? null);
  const outboxStore = ctx?.outboxStore ?? null;
  const triggerKey = String(syncState?.deadLetterCount ?? 0);

  const { items, isLoading, error, refresh } = useReactiveOutboxList(
    outboxStore,
    (store) => store.listDeadLetters(),
    triggerKey,
  );

  return { deadLetters: items, isLoading, error, refresh };
}

export interface UseSyncBlockedMutationsResult extends OutboxListHookState {
  readonly blockedMutations: readonly BlockedMutationDetail[];
}

/** Reactively loads blocked outbox mutations along with upstream blockers and allowed actions. */
export function useSyncBlockedMutations(): UseSyncBlockedMutationsResult {
  const ctx = useContext(SyncEngineContext);
  const engine = ctx?.engine ?? null;
  const syncState = useEngineStateSubscription(engine);
  const outboxStore = ctx?.outboxStore ?? null;
  const triggerKey = `${syncState?.blockedCount ?? 0}:${syncState?.deadLetterCount ?? 0}:${syncState?.conflictCount ?? 0}:${syncState?.lastSyncAt ?? ""}`;

  const loader = useCallback(
    async (): Promise<readonly BlockedMutationDetail[]> =>
      engine ? engine.listBlockedMutationDetails() : [],
    [engine],
  );

  const { items, isLoading, error, refresh } = useReactiveOutboxList(
    engine ? outboxStore : null,
    loader,
    triggerKey,
  );

  return { blockedMutations: items, isLoading, error, refresh };
}

export interface UseSyncDeadLetterRecoveryResult {
  readonly available: boolean;
  readonly previewDiscardDeadLetter: (mutationId: string) => Promise<DiscardMutationPreview>;
  readonly discardDeadLetter: (
    mutationId: string,
    options?: DiscardDeadLetterOptions,
  ) => Promise<void>;
  readonly retryDeadLetter: (mutationId: string) => Promise<void>;
  readonly exportDeadLetterPayload: (mutationId: string) => Promise<DeadLetterExportPayload>;
  readonly previewDiscardBlockedMutation: (mutationId: string) => Promise<DiscardMutationPreview>;
  readonly discardBlockedMutation: (
    mutationId: string,
    options?: DiscardBlockedMutationOptions,
  ) => Promise<void>;
  readonly retryBlockedMutation: (mutationId: string) => Promise<void>;
}

/** Provides preview-verified dead-letter and blocked-mutation recovery actions bound to the active SyncEngine. */
export function useSyncDeadLetterRecovery(): UseSyncDeadLetterRecoveryResult {
  const ctx = useContext(SyncEngineContext);
  const engine = ctx?.engine ?? null;

  const requireEngine = useCallback(() => {
    if (!engine) {
      throw new Error("SyncEngine is unavailable for dead-letter recovery");
    }
    return engine;
  }, [engine]);

  return useMemo<UseSyncDeadLetterRecoveryResult>(
    () => ({
      available: engine !== null,
      previewDiscardDeadLetter: (mutationId) => requireEngine().previewDiscardDeadLetter(mutationId),
      discardDeadLetter: (mutationId, options) =>
        requireEngine().discardDeadLetter(mutationId, options),
      retryDeadLetter: (mutationId) => requireEngine().retryDeadLetter(mutationId),
      exportDeadLetterPayload: (mutationId) => requireEngine().exportDeadLetterPayload(mutationId),
      previewDiscardBlockedMutation: (mutationId) =>
        requireEngine().previewDiscardBlockedMutation(mutationId),
      discardBlockedMutation: (mutationId, options) =>
        requireEngine().discardBlockedMutation(mutationId, options),
      retryBlockedMutation: (mutationId) => requireEngine().retryBlockedMutation(mutationId),
    }),
    [engine, requireEngine],
  );
}

export interface UseSyncDiagnosticsResult extends OutboxListHookState {
  readonly diagnostics: readonly SyncDiagnosticEntry[];
}

const MAX_REACTIVE_DIAGNOSTICS = 50;

const PENDING_OUTBOX_STATUSES = ["pending", "in_flight", "blocked_by_dependency"] as const;

export interface PendingDocumentLifecycleSets {
  readonly pendingRestoreIds: ReadonlySet<DocumentId>;
}

/**
 * Reads all unsettled document restore transitions from the outbox without per-row scans or
 * permanent masking after settlement. Any unsettled restore keeps the document blocked even if a
 * later trash transition is also queued against the same document ID.
 */
export async function readPendingDocumentLifecycleIds(
  outboxStore: LocalOutboxStore,
): Promise<PendingDocumentLifecycleSets> {
  const pending = await outboxStore.listMutations({ status: PENDING_OUTBOX_STATUSES });
  const pendingRestoreIds = new Set<DocumentId>();
  for (const record of pending) {
    const op = record.op;
    if (
      op.op === SYNC_OP_NAMES.byKey.ObjectLifecycle &&
      op.entityType === CORE_ENTITY_TYPES.byKey.Document &&
      op.transition === SYNC_LIFECYCLE_TRANSITIONS.byKey.Restore
    ) {
      pendingRestoreIds.add(op.entityId);
    }
  }
  return { pendingRestoreIds };
}

export interface UsePendingDocumentLifecycleResult extends OutboxListHookState {
  readonly pendingRestoreIds: ReadonlySet<DocumentId>;
  readonly isLoaded: boolean;
}

const EMPTY_DOCUMENT_LIFECYCLE_SETS: PendingDocumentLifecycleSets = {
  pendingRestoreIds: new Set<DocumentId>(),
};

function buildPendingLifecycleTriggerKey(
  syncState: ReturnType<typeof useEngineStateSubscription>,
): string {
  if (!syncState) return "none";
  return [
    syncState.phase,
    syncState.pendingCount,
    syncState.inFlightCount,
    syncState.conflictCount,
    syncState.deadLetterCount,
    syncState.lastSyncAt,
    syncState.lastError,
  ].join(":");
}

/** Reactively tracks pending document restore transitions using one scoped outbox read. */
export function usePendingDocumentLifecycle(): UsePendingDocumentLifecycleResult {
  const ctx = useContext(SyncEngineContext);
  const syncState = useEngineStateSubscription(ctx?.engine ?? null);
  const outboxStore = ctx?.outboxStore ?? null;
  const triggerKey = buildPendingLifecycleTriggerKey(syncState);
  const loader = useCallback(
    async (
      store: LocalOutboxStore,
    ): Promise<readonly [{ readonly store: LocalOutboxStore; readonly sets: PendingDocumentLifecycleSets }]> => [
      { store, sets: await readPendingDocumentLifecycleIds(store) },
    ],
    [],
  );

  const { items, isLoading, error, refresh } = useReactiveOutboxList(
    outboxStore,
    loader,
    triggerKey,
  );
  const matched = outboxStore !== null && items[0]?.store === outboxStore ? items[0].sets : null;
  const sets = matched !== null ? matched : EMPTY_DOCUMENT_LIFECYCLE_SETS;
  const isLoaded = outboxStore === null || matched !== null;

  return useMemo(
    () => ({
      pendingRestoreIds: sets.pendingRestoreIds,
      isLoaded,
      isLoading,
      error,
      refresh,
    }),
    [error, isLoaded, isLoading, refresh, sets.pendingRestoreIds],
  );
}

/** Reactively loads the most recent 50 `SyncDiagnosticEntry[]` from `outboxStore`. */
export function useSyncDiagnostics(): UseSyncDiagnosticsResult {
  const ctx = useContext(SyncEngineContext);
  const syncState = useEngineStateSubscription(ctx?.engine ?? null);
  const outboxStore = ctx?.outboxStore ?? null;
  const triggerKey = `${syncState?.phase ?? ""}:${syncState?.lastSyncAt ?? ""}:${syncState?.lastError ?? ""}`;

  const { items, isLoading, error, refresh } = useReactiveOutboxList(
    outboxStore,
    async (store) => {
      const entries = await store.listDiagnostics();
      return entries.slice(-MAX_REACTIVE_DIAGNOSTICS);
    },
    triggerKey,
  );

  return { diagnostics: items, isLoading, error, refresh };
}
