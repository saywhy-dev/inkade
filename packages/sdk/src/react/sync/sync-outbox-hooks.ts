import type { DocumentId } from "@inkade/core";
import type {
  AutoMergeReviewRecord,
  DeadLetterRecord,
  LocalOutboxStore,
  OutboxMutationRecord,
  SyncDiagnosticEntry,
} from "@inkade/sync-engine";
import { useCallback, useContext, useEffect, useRef, useState } from "react";
import { SyncEngineContext } from "../sync-provider.tsx";
import { useEngineStateSubscription } from "./sync-engine-store.ts";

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
    isLoading: false,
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

export interface UseSyncDiagnosticsResult extends OutboxListHookState {
  readonly diagnostics: readonly SyncDiagnosticEntry[];
}

const MAX_REACTIVE_DIAGNOSTICS = 50;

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
