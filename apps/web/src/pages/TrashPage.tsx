import { canPerformHardDelete, type DocumentId, type DocumentKind, type DocumentSummary, type Space, type SpaceId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeInvalidations, isInkadeApiError } from "@inkade/sdk";
import {
  executeReplicaFirstQuery,
  readPendingDocumentLifecycleIds,
  readReplicaDocuments,
  useDeleteDocumentMutation,
  useInkadeClient,
  useInkadeMutation,
  useInkadeSpaces,
  useInkadeWhoami,
  useLocalFirstTrashRestoreDocument,
  useOptionalSyncEngine,
  usePendingDocumentLifecycle,
  useSyncEngineState,
} from "@inkade/sdk/react";
import { Badge, Button, Checkbox, cn, ConfirmActionDialog, InlineCallout, ScrollArea } from "@inkade/ui";
import { AlertTriangleIcon, LockIcon, TrashIcon } from "@inkade/ui/icons";
import { type InfiniteData, useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import type React from "react";
import { useCallback, useMemo, useState } from "react";
import { WorkspaceLayout } from "../components/shell/WorkspaceLayout.tsx";
import { ViewDisplayPopover } from "../features/shell/ViewDisplayPopover.tsx";
import { ViewHeaderBar } from "../features/shell/ViewHeaderBar.tsx";
import { getDocumentKindLabels } from "../features/shell/document-kind-ui-registry.ts";
import { useReadOnlyMode } from "../features/shell/embed-host-bridge.ts";
import { resolveWidthContainerClass } from "../features/shell/geometry.ts";
import { useAppNavigation } from "../features/shell/navigation.ts";
import { inkadeNotifier } from "../features/shell/notifier.ts";
import { useUserPreferences } from "../features/shell/preferences-store.ts";
import { usePendingConfirm } from "../lib/use-pending-confirm.ts";
import {
  TrashDocumentRow,
  TrashEmptyState,
  TrashErrorEmptyState,
  TrashLoadingList,
  TrashOfflineEmptyState,
} from "./trash/TrashListViews.tsx";
import {
  applyConfirmedTrashDeletesToPages,
  collectEmptyTrashSnapshot,
  dedupeTrashPages,
  fetchTrashPage,
  removeDocumentFromTrashPages,
  shouldAbortTrashDeleteBatch,
  toTrashDeleteTarget,
  toTrashDeleteTargetKey,
  TRASH_QUERY_KEY,
  TrashBatchDeleteError,
  type TrashDeleteTarget,
  type TrashPageChunk,
} from "./trash/trash-pagination.ts";

function useTrashDocumentsInfiniteQuery(emptyErrorMessage: string) {
  const client = useInkadeClient();
  const syncCtx = useOptionalSyncEngine();

  return useInfiniteQuery<
    TrashPageChunk,
    Error,
    InfiniteData<TrashPageChunk, string | null>,
    typeof TRASH_QUERY_KEY,
    string | null
  >({
    queryKey: TRASH_QUERY_KEY,
    initialPageParam: null,
    queryFn: ({ pageParam }) =>
      executeReplicaFirstQuery<TrashPageChunk>({
        syncCtx,
        forceRemote: true,
        fetchRemote: () =>
          fetchTrashPage({
            listPage: (input) => client.documents.listPage(input),
            cursor: pageParam,
          }),
        readReplica: async (replicaStore) => {
          const [meta, trashed] = await Promise.all([
            replicaStore.getMeta(),
            readReplicaDocuments(replicaStore, { trashedOnly: true }),
          ]);
          const hasBootstrap =
            meta?.bootstrapComplete === true ||
            meta?.bootstrapPhase === "hot" ||
            meta?.bootstrapPhase === "full";
          if (!hasBootstrap && trashed.length === 0) return null;
          return {
            documents: trashed,
            total: trashed.length,
            hasMore: false,
            nextCursor: null,
          };
        },
        emptyErrorMessage,
      }),
    getNextPageParam: (lastPage) =>
      lastPage.hasMore && lastPage.nextCursor ? lastPage.nextCursor : undefined,
  });
}

interface TrashPageBodyProps {
  readonly isPending: boolean;
  readonly isError: boolean;
  readonly isOffline: boolean;
  readonly trashedDocs: readonly DocumentSummary[];
  readonly totalTrashedCount: number;
  readonly canHardDelete: boolean;
  readonly hardDeleteReady: boolean;
  readonly isReadOnly: boolean;
  readonly kindLabels: Readonly<Record<DocumentKind, string>>;
  readonly spaceById: ReadonlyMap<SpaceId, Space>;
  readonly restoringId: DocumentId | null;
  readonly deletingId: DocumentId | null;
  readonly hasNextPage: boolean;
  readonly isFetchingNextPage: boolean;
  readonly selectedKeys: ReadonlySet<string>;
  readonly selectedCount: number;
  readonly onToggleSelected: (doc: DocumentSummary) => void;
  readonly onToggleAll: () => void;
  readonly allSelected: boolean;
  readonly onRestore: (documentId: DocumentId) => void;
  readonly onHardDelete: (target: TrashDeleteTarget) => Promise<unknown> | void;
  readonly onPreview: (doc: DocumentSummary) => void;
  readonly onFetchNextPage: () => void;
  readonly onRetry: () => void;
  readonly onBulkRestore: () => void;
  readonly onRequestBulkHardDelete: () => void;
  readonly bulkRestorePending: boolean;
  readonly bulkDeletePending: boolean;
}

function TrashSelectionBar({
  allSelected,
  canHardDelete,
  hardDeleteReady,
  hasNextPage,
  isReadOnly,
  loadedCount,
  onRequestBulkHardDelete,
  onBulkRestore,
  onToggleAll,
  bulkDeletePending,
  bulkRestorePending,
  selectedCount,
  totalTrashedCount,
}: {
  readonly allSelected: boolean;
  readonly canHardDelete: boolean;
  readonly hardDeleteReady: boolean;
  readonly hasNextPage: boolean;
  readonly isReadOnly: boolean;
  readonly loadedCount: number;
  readonly onRequestBulkHardDelete: () => void;
  readonly onBulkRestore: () => void;
  readonly onToggleAll: () => void;
  readonly bulkDeletePending: boolean;
  readonly bulkRestorePending: boolean;
  readonly selectedCount: number;
  readonly totalTrashedCount: number;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const selectAllLabel = hasNextPage
    ? t("trash.selectAllLoaded", { count: loadedCount })
    : t("trash.selectAll");
  const remainingCount = Math.max(0, totalTrashedCount - loadedCount);

  return (
    <div className="flex flex-col gap-1.5 rounded-lg border border-border/60 bg-muted/20 px-3 py-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Checkbox
            aria-label={selectAllLabel}
            checked={allSelected}
            disabled={isReadOnly}
            onCheckedChange={onToggleAll}
          />
          <span className="text-xs text-muted-foreground">
            {t("trash.selectedCount", { count: selectedCount })}
          </span>
        </div>
        {!isReadOnly && selectedCount > 0 ? (
          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              loading={bulkRestorePending}
              onClick={onBulkRestore}
              size="xs"
              type="button"
              variant="default"
            >
              <span>{t("trash.restoreSelected")}</span>
            </Button>
            {canHardDelete ? (
              <Button
                disabled={bulkDeletePending || !hardDeleteReady}
                onClick={onRequestBulkHardDelete}
                size="xs"
                type="button"
                variant="destructive-outline"
              >
                <TrashIcon className="size-3.5" />
                <span>{t("trash.hardDeleteSelected")}</span>
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>
      {hasNextPage && selectedCount > 0 ? (
        <p className="text-[11px] text-muted-foreground" data-testid="trash-loaded-only-hint">
          {t("trash.loadedOnlyHint", { loaded: loadedCount, remaining: remainingCount })}
        </p>
      ) : (
        <p className="text-[11px] text-muted-foreground">{t("trash.restorePrimaryHint")}</p>
      )}
    </div>
  );
}

function TrashPageBody({
  isPending,
  isError,
  isOffline,
  trashedDocs,
  totalTrashedCount,
  canHardDelete,
  hardDeleteReady,
  isReadOnly,
  kindLabels,
  spaceById,
  restoringId,
  deletingId,
  hasNextPage,
  isFetchingNextPage,
  selectedKeys,
  selectedCount,
  onToggleSelected,
  onToggleAll,
  allSelected,
  onRestore,
  onHardDelete,
  onPreview,
  onFetchNextPage,
  onRetry,
  onBulkRestore,
  onRequestBulkHardDelete,
  bulkRestorePending,
  bulkDeletePending,
}: TrashPageBodyProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  if (isPending) return <TrashLoadingList />;
  if (isOffline && trashedDocs.length === 0) return <TrashOfflineEmptyState onRetry={onRetry} />;
  if (isError && trashedDocs.length === 0) return <TrashErrorEmptyState onRetry={onRetry} />;
  if (trashedDocs.length === 0) return <TrashEmptyState />;

  return (
    <div className="flex flex-col gap-2">
      <TrashSelectionBar
        allSelected={allSelected}
        bulkDeletePending={bulkDeletePending}
        bulkRestorePending={bulkRestorePending}
        canHardDelete={canHardDelete}
        hardDeleteReady={hardDeleteReady}
        hasNextPage={hasNextPage}
        isReadOnly={isReadOnly}
        loadedCount={trashedDocs.length}
        onBulkRestore={onBulkRestore}
        onRequestBulkHardDelete={onRequestBulkHardDelete}
        onToggleAll={onToggleAll}
        selectedCount={selectedCount}
        totalTrashedCount={totalTrashedCount}
      />
      {trashedDocs.map((doc) => (
        <TrashDocumentRow
          canHardDelete={canHardDelete}
          doc={doc}
          hardDeleteReady={hardDeleteReady}
          isDeleting={deletingId === doc.id}
          isReadOnly={isReadOnly}
          isRestoring={restoringId === doc.id}
          key={doc.id}
          kindLabel={kindLabels[doc.kind]}
          onHardDelete={onHardDelete}
          onPreview={onPreview}
          onRestore={onRestore}
          onToggleSelected={onToggleSelected}
          selected={selectedKeys.has(toTrashDeleteTargetKey(doc.id, doc.trashGeneration))}
          space={spaceById.get(doc.spaceId)}
          spaceById={spaceById}
        />
      ))}
      {hasNextPage && (
        <div
          className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-border/60 px-1 pt-3 text-xs text-muted-foreground"
          data-testid="trash-pagination-footer"
        >
          <span className="tabular-nums">
            {t("trash.loadedCounter", { loaded: trashedDocs.length, total: totalTrashedCount })}
          </span>
          <Button loading={isFetchingNextPage} onClick={onFetchNextPage} size="xs" variant="outline">
            {isFetchingNextPage ? t("trash.loadingMore") : t("trash.loadMore")}
          </Button>
        </div>
      )}
    </div>
  );
}

function TrashHeaderBar({
  canHardDelete,
  hardDeleteReady,
  canvasWidth,
  totalTrashedCount,
  emptyPending,
  isReadOnly,
  onChangeCanvasWidth,
  onRequestEmptyTrash,
}: {
  readonly canHardDelete: boolean;
  readonly hardDeleteReady: boolean;
  readonly canvasWidth: ReturnType<typeof useUserPreferences>["preferences"]["layout"]["workspaceCanvasWidth"];
  readonly totalTrashedCount: number;
  readonly emptyPending: boolean;
  readonly isReadOnly: boolean;
  readonly onChangeCanvasWidth: (
    next: ReturnType<typeof useUserPreferences>["preferences"]["layout"]["workspaceCanvasWidth"],
  ) => void;
  readonly onRequestEmptyTrash: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <ViewHeaderBar
      actions={
        <div className="flex items-center gap-1.5">
          {!canHardDelete && (
            <Badge size="sm" variant="outline">
              <LockIcon className="size-3" />
              <span>{t("agentControl.hardDeleteBlockedPolicy")}</span>
            </Badge>
          )}
          {canHardDelete && !isReadOnly && totalTrashedCount > 0 ? (
            <Button
              disabled={emptyPending || !hardDeleteReady}
              loading={emptyPending}
              onClick={onRequestEmptyTrash}
              size="xs"
              type="button"
              variant="destructive-outline"
            >
              <TrashIcon className="size-3.5" />
              <span>{t("trash.emptyTrash")}</span>
            </Button>
          ) : null}
          <ViewDisplayPopover
            compact
            widthControl={{ kind: "canvas", value: canvasWidth, onChange: onChangeCanvasWidth }}
          />
        </div>
      }
      testId="trash-header"
      title={
        <div className="flex min-w-0 items-center gap-2">
          <h1 className="truncate text-sm font-semibold tracking-tight text-foreground">
            {t("trash.title")}
          </h1>
          <span className="shrink-0 font-mono text-[11px] text-muted-foreground tabular-nums">
            {totalTrashedCount}
          </span>
        </div>
      }
    />
  );
}

export function TrashPage(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const navigation = useAppNavigation();
  const queryClient = useQueryClient();
  const isReadOnly = useReadOnlyMode();
  const kindLabels = getDocumentKindLabels(t);

  const client = useInkadeClient();
  const syncCtx = useOptionalSyncEngine();
  const syncState = useSyncEngineState();
  const pendingLifecycle = usePendingDocumentLifecycle();
  const hasEngineWithoutOutbox = Boolean(syncCtx?.engine && !syncCtx.outboxStore);
  let engineOnline = true;
  if (syncCtx?.engine) {
    engineOnline = syncState ? syncState.online : syncCtx.engine.getState().online;
  }
  const pendingLifecycleReady =
    pendingLifecycle.isLoaded && pendingLifecycle.error === null && !hasEngineWithoutOutbox;
  const whoamiQuery = useInkadeWhoami();
  const spacesQuery = useInkadeSpaces({ includeArchived: true });
  const docsQuery = useTrashDocumentsInfiniteQuery(t("trash.offlineUnavailable"));
  const [selectedKeys, setSelectedKeys] = useState<ReadonlySet<string>>(() => new Set());
  const [emptySnapshotPending, setEmptySnapshotPending] = useState(false);
  const [partialFailure, setPartialFailure] = useState<{
    readonly deletedCount: number;
    readonly remainingCount: number;
    readonly sampleTitles: readonly string[];
  } | null>(null);

  const spaceById = useMemo(
    () => new Map((spacesQuery.data ?? []).map((s) => [s.id, s])),
    [spacesQuery.data],
  );
  const rawTrashedDocs = useMemo(
    () => dedupeTrashPages(docsQuery.data?.pages ?? []),
    [docsQuery.data],
  );
  const trashedDocs = useMemo(
    () => rawTrashedDocs.filter((doc) => !pendingLifecycle.pendingRestoreIds.has(doc.id)),
    [pendingLifecycle.pendingRestoreIds, rawTrashedDocs],
  );
  const filteredPendingRestoreCount = rawTrashedDocs.length - trashedDocs.length;
  const totalTrashedCount = useMemo(() => {
    const pages = docsQuery.data?.pages;
    if (!pages || pages.length === 0) return trashedDocs.length;
    const rawTotal = pages[pages.length - 1]?.total ?? rawTrashedDocs.length;
    return Math.max(trashedDocs.length, rawTotal - filteredPendingRestoreCount);
  }, [docsQuery.data, filteredPendingRestoreCount, rawTrashedDocs.length, trashedDocs.length]);
  const visibleSelectedDocs = useMemo(
    () => trashedDocs.filter((doc) => selectedKeys.has(toTrashDeleteTargetKey(doc.id, doc.trashGeneration))),
    [selectedKeys, trashedDocs],
  );
  const visibleSelectedIds = useMemo(
    () => visibleSelectedDocs.map((doc) => doc.id),
    [visibleSelectedDocs],
  );
  const allSelected = trashedDocs.length > 0 && visibleSelectedDocs.length === trashedDocs.length;

  const removeFromCache = useCallback(
    (documentId: DocumentId) => {
      queryClient.setQueryData<InfiniteData<TrashPageChunk, string | null>>(TRASH_QUERY_KEY, (old) =>
        removeDocumentFromTrashPages(old, documentId),
      );
    },
    [queryClient],
  );
  const removeFromSelectionByIds = useCallback((documentIds: readonly DocumentId[]) => {
    const removedPrefixes = documentIds.map((id) => `${id}\u0000`);
    setSelectedKeys((prev) => {
      let changed = false;
      const next = new Set<string>();
      for (const key of prev) {
        if (removedPrefixes.some((prefix) => key.startsWith(prefix))) {
          changed = true;
        } else {
          next.add(key);
        }
      }
      return changed ? next : prev;
    });
  }, []);
  const removeFromSelectionKeys = useCallback((keys: readonly string[]) => {
    const removed = new Set(keys);
    setSelectedKeys((prev) => {
      if (![...removed].some((key) => prev.has(key))) return prev;
      const next = new Set(prev);
      for (const key of removed) next.delete(key);
      return next;
    });
  }, []);

  const toggleSelected = useCallback((doc: DocumentSummary) => {
    const key = toTrashDeleteTargetKey(doc.id, doc.trashGeneration);
    setSelectedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);
  const toggleAll = useCallback(() => {
    setSelectedKeys((prev) => {
      if (trashedDocs.length === 0) return prev;
      const available = new Set(
        trashedDocs.map((doc) => toTrashDeleteTargetKey(doc.id, doc.trashGeneration)),
      );
      const allVisibleSelected = trashedDocs.every((doc) =>
        prev.has(toTrashDeleteTargetKey(doc.id, doc.trashGeneration)),
      );
      return allVisibleSelected
        ? new Set([...prev].filter((key) => !available.has(key)))
        : new Set([...prev, ...available]);
    });
  }, [trashedDocs]);

  const assertCanHardDeleteTargets = useCallback(
    async (targets: readonly TrashDeleteTarget[]) => {
      if (syncCtx?.engine) {
        if (!syncCtx.engine.getState().online) {
          throw new Error(t("trash.offlineUnavailable"));
        }
        if (!syncCtx.outboxStore) {
          throw new Error(t("trash.hardDeleteFailed"));
        }
      }
      if (!syncCtx?.outboxStore) return;
      const latest = await readPendingDocumentLifecycleIds(syncCtx.outboxStore);
      const blocked = targets.find((target) => latest.pendingRestoreIds.has(target.id));
      if (blocked) {
        throw new Error(t("trash.hardDeleteFailed"));
      }
    },
    [syncCtx?.engine, syncCtx?.outboxStore, t],
  );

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
  const bulkRestoreMutation = useInkadeMutation<number, readonly DocumentId[]>(
    {
      mutationFn: async (_sdkClient, documentIds) => {
        await Promise.all(
          documentIds.map((documentId) =>
            bulkRestoreLocalFirst.mutateAsync({ documentId, action: "restore" }),
          ),
        );
        return documentIds.length;
      },
      onSuccessInvalidate: ({ queryClient: qc }) => inkadeInvalidations.documentChanged(qc),
    },
    {
      networkMode: "always",
      onSuccess: (count, documentIds) => {
        for (const documentId of documentIds) removeFromCache(documentId);
        removeFromSelectionByIds(documentIds);
        void pendingLifecycle.refresh();
        inkadeNotifier.success(t("trash.bulkRestoredToast", { count }));
      },
      onError: (err) => inkadeNotifier.error(t("trash.restoreFailed"), err),
    },
  );
  const executeTargetDeletes = useCallback(
    async (
      sdkClient: typeof client,
      targets: readonly TrashDeleteTarget[],
    ): Promise<number> => {
      if (targets.length === 0) return 0;
      const DELETE_BATCH_SIZE = 10;
      let deletedCount = 0;
      const failedTargets: TrashDeleteTarget[] = [];
      let firstError: unknown = null;
      let unattemptedCount = 0;
      for (let i = 0; i < targets.length; i += DELETE_BATCH_SIZE) {
        const batch = targets.slice(i, i + DELETE_BATCH_SIZE);
        try {
          await assertCanHardDeleteTargets(batch);
        } catch (err) {
          if (firstError === null) firstError = err;
          unattemptedCount += targets.length - i;
          break;
        }
        const settled = await Promise.allSettled(
          batch.map((target) =>
            sdkClient.documents.delete(target.id, {
              hard: true,
              expectedTrashGeneration: target.trashGeneration,
            }),
          ),
        );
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
          queryClient.setQueryData<InfiniteData<TrashPageChunk, string | null>>(TRASH_QUERY_KEY, (old) =>
            applyConfirmedTrashDeletesToPages(
              old,
              succeeded.map((target) => target.id),
              succeeded.length,
            ),
          );
          removeFromSelectionKeys(
            succeeded.map((target) => toTrashDeleteTargetKey(target.id, target.trashGeneration)),
          );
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
    },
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
        void queryClient.invalidateQueries({ queryKey: TRASH_QUERY_KEY });
        inkadeNotifier.success(t("trash.emptyTrashToast", { count }));
      },
      onError: (err) => handleBatchDeleteError(err, "trash.emptyTrashFailed"),
    },
  );

  const deleteMutation = useDeleteDocumentMutation({
    onMutate: async (variables) => {
      if (variables.hard) {
        await assertCanHardDeleteTargets([
          {
            id: variables.documentId,
            trashGeneration: variables.expectedTrashGeneration,
            title: "",
          },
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

  const canHardDelete = canPerformHardDelete(whoamiQuery.data?.effectiveSummary, { isReadOnly });
  const hardDeleteReady = pendingLifecycleReady && engineOnline;
  const { preferences, updatePreferences } = useUserPreferences();
  const canvasWidth = preferences.layout.workspaceCanvasWidth;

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
        void queryClient.invalidateQueries({ queryKey: TRASH_QUERY_KEY });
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

  const header = (
    <TrashHeaderBar
      canHardDelete={canHardDelete}
      canvasWidth={canvasWidth}
      emptyPending={emptyTrashMutation.isPending || emptySnapshotPending}
      hardDeleteReady={hardDeleteReady}
      isReadOnly={isReadOnly}
      onChangeCanvasWidth={(next) => updatePreferences({ layout: { workspaceCanvasWidth: next } })}
      onRequestEmptyTrash={() => void handleRequestEmptyTrash()}
      totalTrashedCount={totalTrashedCount}
    />
  );

  return (
    <WorkspaceLayout header={header} paneManaged>
      <ScrollArea className="min-h-0 flex-1" lockAxis="x" scrollFade>
        <div
          className={cn(
            "flex w-full flex-col gap-3.5 px-4 py-3.5 lg:px-6",
            resolveWidthContainerClass({ kind: "single-column", canvasWidth }),
          )}
          data-testid="trash-body-container"
        >
          {!engineOnline ? (
            <div data-testid="trash-offline-banner">
              <InlineCallout
                icon={<AlertTriangleIcon />}
                role="status"
                title={t("trash.offlineBannerTitle")}
                tone="warning"
              >
                <span>{t("trash.offlineBannerDesc")}</span>
              </InlineCallout>
            </div>
          ) : null}
          {partialFailure ? (
            <div data-testid="trash-partial-failure-banner">
              <InlineCallout
                actions={
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Button
                      onClick={() => {
                        setPartialFailure(null);
                        void docsQuery.refetch();
                      }}
                      size="xs"
                      type="button"
                      variant="outline"
                    >
                      {t("trash.partialDeleteRefresh")}
                    </Button>
                    <Button
                      onClick={() => setPartialFailure(null)}
                      size="xs"
                      type="button"
                      variant="ghost"
                    >
                      {t("trash.partialDeleteDismiss")}
                    </Button>
                  </div>
                }
                icon={<AlertTriangleIcon />}
                role="alert"
                title={t("trash.partialDeleteTitle")}
                tone="warning"
              >
                <span>
                  {t("trash.partialDeleteFailed", {
                    deleted: partialFailure.deletedCount,
                    remaining: partialFailure.remainingCount,
                  })}
                </span>
                {partialFailure.sampleTitles.length > 0 ? (
                  <span className="mt-1 block text-xs text-muted-foreground">
                    {t("trash.partialDeleteSample", {
                      titles: partialFailure.sampleTitles.join(", "),
                    })}
                  </span>
                ) : null}
              </InlineCallout>
            </div>
          ) : null}
          <TrashPageBody
            allSelected={allSelected}
            bulkDeletePending={bulkHardDeleteMutation.isPending}
            bulkRestorePending={bulkRestoreMutation.isPending}
            canHardDelete={canHardDelete}
            deletingId={deleteMutation.isPending ? (deleteMutation.variables?.documentId ?? null) : null}
            hardDeleteReady={hardDeleteReady}
            hasNextPage={Boolean(docsQuery.hasNextPage)}
            isError={docsQuery.isError}
            isFetchingNextPage={docsQuery.isFetchingNextPage}
            isOffline={!engineOnline}
            isPending={docsQuery.isPending}
            isReadOnly={isReadOnly}
            kindLabels={kindLabels}
            onBulkRestore={() => bulkRestoreMutation.mutate([...visibleSelectedIds])}
            onFetchNextPage={() => void docsQuery.fetchNextPage()}
            onHardDelete={(target) =>
              deleteMutation.mutateAsync({
                documentId: target.id,
                hard: true,
                expectedTrashGeneration: target.trashGeneration,
              })
            }
            onPreview={(doc) => navigation.openSidePeek(doc.id)}
            onRequestBulkHardDelete={handleRequestBulkHardDelete}
            onRestore={(documentId) => restoreMutation.mutate({ documentId, action: "restore" })}
            onRetry={() => void docsQuery.refetch()}
            onToggleAll={toggleAll}
            onToggleSelected={toggleSelected}
            restoringId={restoreMutation.isPending ? (restoreMutation.variables?.documentId ?? null) : null}
            selectedCount={visibleSelectedDocs.length}
            selectedKeys={selectedKeys}
            spaceById={spaceById}
            totalTrashedCount={totalTrashedCount}
            trashedDocs={trashedDocs}
          />
        </div>
      </ScrollArea>
      <ConfirmActionDialog
        confirmLabel={t("trash.hardDelete")}
        description={t("trash.bulkHardDeleteConfirmDesc", {
          count: bulkDeleteConfirm.target?.length ?? 0,
        })}
        destructive
        onConfirm={bulkDeleteConfirm.confirm}
        onOpenChange={bulkDeleteConfirm.handleOpenChange}
        open={bulkDeleteConfirm.open}
        pending={bulkDeleteConfirm.pending}
        testId="trash-bulk-hard-delete-confirm"
        title={t("trash.bulkHardDeleteConfirmTitle", {
          count: bulkDeleteConfirm.target?.length ?? 0,
        })}
      />
      <ConfirmActionDialog
        confirmLabel={t("trash.emptyTrashAction")}
        description={t("trash.emptyTrashConfirmDesc", { count: emptyTrashConfirm.target?.length ?? 0 })}
        destructive
        onConfirm={emptyTrashConfirm.confirm}
        onOpenChange={emptyTrashConfirm.handleOpenChange}
        open={emptyTrashConfirm.open}
        pending={emptyTrashConfirm.pending}
        testId="trash-empty-confirm"
        title={t("trash.emptyTrashConfirmTitle")}
      />
    </WorkspaceLayout>
  );
}
