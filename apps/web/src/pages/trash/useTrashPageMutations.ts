import {
  readPendingDocumentLifecycleIds,
  useDeleteDocumentMutation,
  useInkadeMutation,
  useLocalFirstTrashRestoreDocument,
  useOptionalSyncEngine,
  type usePendingDocumentLifecycle,
} from "@inkade/client-runtime";
import {
  SYNC_LIFECYCLE_TRANSITIONS,
  type DocumentId,
  type DocumentSummary,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeInvalidations, isInkadeApiError } from "@inkade/sdk";
import { useInkadeClient } from "@inkade/sdk/react";
import { type InfiniteData, useQueryClient } from "@tanstack/react-query";
import { useCallback, useRef, useState } from "react";
import { useAppNavigation } from "../../features/shell/navigation.ts";
import { inkadeNotifier } from "../../features/shell/notifier.ts";
import { invalidateQueryKey } from "../../lib/query-invalidation.ts";
import { usePendingConfirm } from "../../lib/use-pending-confirm.ts";
import {
  restoreTrashDocumentsInBatches,
  TrashBulkRestoreError,
} from "./trash-page-helpers.ts";
import {
  applyConfirmedTrashDeletesToPages,
  collectEmptyTrashSnapshot,
  shouldAbortTrashDeleteBatch,
  toTrashDeleteTarget,
  toTrashDeleteTargetKey,
  TRASH_QUERY_KEY,
  TrashBatchDeleteError,
  type TrashDeleteTarget,
  type TrashPageChunk,
} from "./trash-pagination.ts";

export interface TrashPartialFailureState {
  readonly deletedCount: number;
  readonly remainingCount: number;
  readonly sampleTitles: readonly string[];
}

const DELETE_BATCH_SIZE = 10;

async function runTrashDeleteBatches(params: {
  readonly targets: readonly TrashDeleteTarget[];
  readonly assertCanDelete: (batch: readonly TrashDeleteTarget[]) => Promise<void>;
  readonly deleteOne: (target: TrashDeleteTarget) => Promise<unknown>;
  readonly onBatchSucceeded: (succeeded: readonly TrashDeleteTarget[]) => void;
}): Promise<number> {
  const { targets, assertCanDelete, deleteOne, onBatchSucceeded } = params;
  if (targets.length === 0) return 0;
  let deletedCount = 0;
  const failedTargets: TrashDeleteTarget[] = [];
  let firstError: unknown = null;
  let unattemptedCount = 0;

  for (let i = 0; i < targets.length; i += DELETE_BATCH_SIZE) {
    const batch = targets.slice(i, i + DELETE_BATCH_SIZE);
    try {
      await assertCanDelete(batch);
    } catch (err) {
      if (firstError === null) firstError = err;
      unattemptedCount += targets.length - i;
      break;
    }
    const settled = await Promise.allSettled(batch.map((target) => deleteOne(target)));
    const succeeded: TrashDeleteTarget[] = [];
    let batchFailedCount = 0;
    let abortAfterBatch = false;
    settled.forEach((result, idx) => {
      const target = batch[idx];
      if (!target) return;
      if (result.status === "fulfilled") {
        succeeded.push(target);
      } else {
        batchFailedCount += 1;
        failedTargets.push(target);
        if (firstError === null) firstError = result.reason;
        if (shouldAbortTrashDeleteBatch(result.reason)) abortAfterBatch = true;
      }
    });
    if (succeeded.length > 0) {
      deletedCount += succeeded.length;
      onBatchSucceeded(succeeded);
    }
    if (abortAfterBatch || (succeeded.length === 0 && batchFailedCount === batch.length)) {
      unattemptedCount += targets.length - (i + batch.length);
      break;
    }
  }
  if (failedTargets.length > 0 || unattemptedCount > 0) {
    throw new TrashBatchDeleteError({
      deletedCount,
      failedTargets,
      unattemptedCount,
      remainingCount: failedTargets.length + unattemptedCount,
      firstError,
    });
  }
  return deletedCount;
}

function useTrashRestoreMutations(params: {
  readonly pendingLifecycle: ReturnType<typeof usePendingDocumentLifecycle>;
  readonly removeFromCache: (documentId: DocumentId) => void;
  readonly removeFromSelectionByIds: (documentIds: readonly DocumentId[]) => void;
}) {
  const { pendingLifecycle, removeFromCache, removeFromSelectionByIds } = params;
  const { t } = useInkadeTranslation();
  const navigation = useAppNavigation();

  const restoreMutation = useLocalFirstTrashRestoreDocument({
    onSuccess: (result, variables) => {
      const restoredDoc = result.document;
      const restoredId = restoredDoc?.id ?? variables.documentId;
      removeFromCache(restoredId);
      removeFromSelectionByIds([restoredId]);
      void pendingLifecycle.refresh();
      if (restoredDoc) {
        inkadeNotifier.withAction({
          title: t("trash.restoredToast"),
          description: restoredDoc.title || undefined,
          actionLabel: t("trash.openRestored"),
          onAction: () => navigation.openDocument(restoredDoc.id),
          type: "success",
        });
        return;
      }
      inkadeNotifier.success(t("trash.restoredToast"));
    },
    onError: (err) => inkadeNotifier.error(t("trash.restoreFailed"), err),
  });

  const bulkRestoreLocalFirst = useLocalFirstTrashRestoreDocument();
  const bulkRestoreSucceededIdsRef = useRef<DocumentId[]>([]);
  const bulkRestoreMutation = useInkadeMutation<number, readonly DocumentId[]>(
    {
      mutationFn: async (_sdkClient, documentIds) => {
        bulkRestoreSucceededIdsRef.current = [];
        return restoreTrashDocumentsInBatches({
          documentIds,
          restoreOne: (documentId) =>
            bulkRestoreLocalFirst.mutateAsync({
              documentId,
              action: SYNC_LIFECYCLE_TRANSITIONS.byKey.Restore,
            }),
          onRestored: (documentId) => {
            bulkRestoreSucceededIdsRef.current.push(documentId);
            removeFromCache(documentId);
            removeFromSelectionByIds([documentId]);
          },
        });
      },
      onSuccessInvalidate: ({ queryClient: qc }) => inkadeInvalidations.documentChanged(qc),
    },
    {
      networkMode: "always",
      onSuccess: (count) => inkadeNotifier.success(t("trash.bulkRestoredToast", { count })),
      onError: (err) => {
        if (err instanceof TrashBulkRestoreError) {
          inkadeNotifier.error(
            err.restoredCount > 0
              ? t("trash.bulkRestorePartialFailed", {
                  restored: err.restoredCount,
                  failed: err.failedDocumentIds.length,
                })
              : t("trash.restoreFailed"),
            err.firstError,
          );
          return;
        }
        inkadeNotifier.error(t("trash.restoreFailed"), err);
      },
      onSettled: () => {
        const succeededIds = bulkRestoreSucceededIdsRef.current;
        if (succeededIds.length === 0) return;
        for (const documentId of succeededIds) {
          removeFromCache(documentId);
          removeFromSelectionByIds([documentId]);
        }
        void pendingLifecycle.refresh();
      },
    },
  );

  return { restoreMutation, bulkRestoreMutation };
}

function useTrashDeleteMutations(params: {
  readonly canHardDelete: boolean;
  readonly hardDeleteReady: boolean;
  readonly visibleSelectedDocs: readonly DocumentSummary[];
  readonly pendingLifecycle: ReturnType<typeof usePendingDocumentLifecycle>;
  readonly removeFromCache: (documentId: DocumentId) => void;
  readonly removeFromSelectionByIds: (documentIds: readonly DocumentId[]) => void;
  readonly removeFromSelectionKeys: (keys: readonly string[]) => void;
}) {
  const {
    canHardDelete,
    hardDeleteReady,
    visibleSelectedDocs,
    pendingLifecycle,
    removeFromCache,
    removeFromSelectionByIds,
    removeFromSelectionKeys,
  } = params;
  const { t } = useInkadeTranslation();
  const queryClient = useQueryClient();
  const client = useInkadeClient();
  const syncCtx = useOptionalSyncEngine();
  const [emptySnapshotPending, setEmptySnapshotPending] = useState(false);
  const [partialFailure, setPartialFailure] = useState<TrashPartialFailureState | null>(null);

  const assertCanHardDeleteTargets = useCallback(
    async (targets: readonly TrashDeleteTarget[]) => {
      if (syncCtx?.engine) {
        if (!syncCtx.engine.getState().online) throw new Error(t("trash.offlineUnavailable"));
        if (!syncCtx.outboxStore) throw new Error(t("trash.hardDeleteFailed"));
      }
      if (!syncCtx?.outboxStore) return;
      const latest = await readPendingDocumentLifecycleIds(syncCtx.outboxStore);
      if (targets.some((target) => latest.pendingRestoreIds.has(target.id))) {
        throw new Error(t("trash.hardDeleteFailed"));
      }
    },
    [syncCtx?.engine, syncCtx?.outboxStore, t],
  );

  const executeTargetDeletes = useCallback(
    (sdkClient: typeof client, targets: readonly TrashDeleteTarget[]) =>
      runTrashDeleteBatches({
        targets,
        assertCanDelete: assertCanHardDeleteTargets,
        deleteOne: (target) =>
          sdkClient.documents.delete(target.id, {
            hard: true,
            expectedTrashGeneration: target.trashGeneration,
          }),
        onBatchSucceeded: (succeeded) => {
          queryClient.setQueryData<InfiniteData<TrashPageChunk, string | null>>(
            TRASH_QUERY_KEY,
            (old) =>
              applyConfirmedTrashDeletesToPages(
                old,
                succeeded.map((target) => target.id),
                succeeded.length,
              ),
          );
          removeFromSelectionKeys(
            succeeded.map((target) => toTrashDeleteTargetKey(target.id, target.trashGeneration)),
          );
        },
      }),
    [assertCanHardDeleteTargets, queryClient, removeFromSelectionKeys],
  );

  const handleBatchDeleteError = useCallback(
    (err: unknown, fallbackKey: "trash.hardDeleteFailed" | "trash.emptyTrashFailed") => {
      if (err instanceof TrashBatchDeleteError) {
        setPartialFailure({
          deletedCount: err.deletedCount,
          remainingCount: err.remainingCount,
          sampleTitles: err.failedTargets
            .map((target) => target.title.trim())
            .filter((title) => title.length > 0)
            .slice(0, 3),
        });
        const rootErr = err.firstError;
        if (isInkadeApiError(rootErr) && rootErr.status === 403) {
          inkadeNotifier.error(t("agentControl.hardDeleteBlockedError"), rootErr);
          return;
        }
        if (err.deletedCount > 0) {
          inkadeNotifier.error(
            t("trash.partialDeleteFailed", {
              deleted: err.deletedCount,
              remaining: err.remainingCount,
            }),
            rootErr,
          );
          return;
        }
        inkadeNotifier.error(t(fallbackKey), rootErr);
        return;
      }
      inkadeNotifier.error(
        isInkadeApiError(err) && err.status === 403
          ? t("agentControl.hardDeleteBlockedError")
          : t(fallbackKey),
        err,
      );
    },
    [t],
  );

  const bulkHardDeleteMutation = useInkadeMutation<number, readonly TrashDeleteTarget[]>(
    {
      mutationFn: (sdkClient, targets) => executeTargetDeletes(sdkClient, targets),
      onSuccessInvalidate: ({ queryClient: qc }) => inkadeInvalidations.documentChanged(qc),
    },
    {
      networkMode: "always",
      onSuccess: (count) => {
        setPartialFailure(null);
        inkadeNotifier.success(t("trash.bulkHardDeletedToast", { count }));
      },
      onError: (err) => handleBatchDeleteError(err, "trash.hardDeleteFailed"),
    },
  );

  const emptyTrashMutation = useInkadeMutation<number, readonly TrashDeleteTarget[]>(
    {
      mutationFn: (sdkClient, snapshot) => executeTargetDeletes(sdkClient, snapshot),
      onSuccessInvalidate: ({ queryClient: qc }) => inkadeInvalidations.documentChanged(qc),
    },
    {
      networkMode: "always",
      onSuccess: (count) => {
        setPartialFailure(null);
        void invalidateQueryKey(queryClient, TRASH_QUERY_KEY);
        inkadeNotifier.success(t("trash.emptyTrashToast", { count }));
      },
      onError: (err) => handleBatchDeleteError(err, "trash.emptyTrashFailed"),
    },
  );

  const deleteMutation = useDeleteDocumentMutation({
    onMutate: async (variables) => {
      if (variables.hard) {
        await assertCanHardDeleteTargets([
          { id: variables.documentId, trashGeneration: variables.expectedTrashGeneration, title: "" },
        ]);
      }
    },
    onSuccess: (_data, variables) => {
      removeFromCache(variables.documentId);
      if (variables.hard) {
        removeFromSelectionKeys([
          toTrashDeleteTargetKey(variables.documentId, variables.expectedTrashGeneration),
        ]);
      } else {
        removeFromSelectionByIds([variables.documentId]);
      }
      inkadeNotifier.success(t("trash.hardDeletedToast"));
    },
    onError: (err) => {
      inkadeNotifier.error(
        isInkadeApiError(err) && err.status === 403
          ? t("agentControl.hardDeleteBlockedError")
          : t("trash.hardDeleteFailed"),
        err,
      );
    },
  });

  const bulkDeleteConfirm = usePendingConfirm<readonly TrashDeleteTarget[]>(
    (targets) => bulkHardDeleteMutation.mutateAsync(targets),
    { externalPending: bulkHardDeleteMutation.isPending },
  );
  const emptyTrashConfirm = usePendingConfirm<readonly TrashDeleteTarget[]>(
    (snapshot) => emptyTrashMutation.mutateAsync(snapshot),
    { externalPending: emptyTrashMutation.isPending },
  );

  const handleRequestBulkHardDelete = useCallback(() => {
    if (!canHardDelete || !hardDeleteReady || visibleSelectedDocs.length === 0) return;
    const targets: TrashDeleteTarget[] = [];
    for (const doc of visibleSelectedDocs) {
      const target = toTrashDeleteTarget(doc);
      if (!target) {
        inkadeNotifier.error(t("trash.hardDeleteFailed"));
        return;
      }
      targets.push(target);
    }
    bulkDeleteConfirm.requestOpen(targets);
  }, [bulkDeleteConfirm, canHardDelete, hardDeleteReady, t, visibleSelectedDocs]);

  const handleRequestEmptyTrash = useCallback(async () => {
    if (!canHardDelete || !hardDeleteReady || emptySnapshotPending || emptyTrashMutation.isPending) {
      return;
    }
    setEmptySnapshotPending(true);
    try {
      if (syncCtx?.engine && !syncCtx.engine.getState().online) {
        inkadeNotifier.error(t("trash.offlineUnavailable"));
        return;
      }
      if (syncCtx?.engine && !syncCtx.outboxStore) {
        inkadeNotifier.error(t("trash.emptyTrashFailed"));
        return;
      }
      const freshPending = syncCtx?.outboxStore
        ? (await readPendingDocumentLifecycleIds(syncCtx.outboxStore)).pendingRestoreIds
        : pendingLifecycle.pendingRestoreIds;
      const snapshot = await collectEmptyTrashSnapshot({
        listPage: (input) => client.documents.listPage(input),
        pendingRestoreIds: freshPending,
      });
      if (snapshot.length === 0) {
        void invalidateQueryKey(queryClient, TRASH_QUERY_KEY);
        return;
      }
      emptyTrashConfirm.requestOpen(snapshot);
    } catch (err) {
      inkadeNotifier.error(t("trash.emptyTrashFailed"), err);
    } finally {
      setEmptySnapshotPending(false);
    }
  }, [
    canHardDelete,
    client,
    emptySnapshotPending,
    emptyTrashConfirm,
    emptyTrashMutation.isPending,
    hardDeleteReady,
    pendingLifecycle.pendingRestoreIds,
    queryClient,
    syncCtx?.engine,
    syncCtx?.outboxStore,
    t,
  ]);

  return {
    partialFailure,
    setPartialFailure,
    emptySnapshotPending,
    bulkHardDeleteMutation,
    emptyTrashMutation,
    deleteMutation,
    bulkDeleteConfirm,
    emptyTrashConfirm,
    handleRequestBulkHardDelete,
    handleRequestEmptyTrash,
  };
}

export function useTrashPageMutations(params: {
  readonly canHardDelete: boolean;
  readonly hardDeleteReady: boolean;
  readonly visibleSelectedDocs: readonly DocumentSummary[];
  readonly pendingLifecycle: ReturnType<typeof usePendingDocumentLifecycle>;
  readonly removeFromCache: (documentId: DocumentId) => void;
  readonly removeFromSelectionByIds: (documentIds: readonly DocumentId[]) => void;
  readonly removeFromSelectionKeys: (keys: readonly string[]) => void;
}) {
  const restore = useTrashRestoreMutations({
    pendingLifecycle: params.pendingLifecycle,
    removeFromCache: params.removeFromCache,
    removeFromSelectionByIds: params.removeFromSelectionByIds,
  });
  const deletes = useTrashDeleteMutations(params);
  return { ...restore, ...deletes };
}
