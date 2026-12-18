import { canPerformHardDelete, type DocumentId, type DocumentKind, type DocumentSummary, type Space, type SpaceId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeInvalidations, isInkadeApiError } from "@inkade/sdk";
import {
  executeReplicaFirstQuery,
  readReplicaDocuments,
  useDeleteDocumentMutation,
  useInkadeClient,
  useInkadeMutation,
  useInkadeSpaces,
  useInkadeWhoami,
  useLocalFirstTrashRestoreDocument,
  useOptionalSyncEngine,
} from "@inkade/sdk/react";
import { Badge, Button, Checkbox, cn, ConfirmActionDialog, ScrollArea } from "@inkade/ui";
import { LockIcon, TrashIcon } from "@inkade/ui/icons";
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
} from "./trash/TrashListViews.tsx";
import {
  dedupeTrashPages,
  fetchOverlapVerifiedTrashPage,
  removeDocumentFromTrashPages,
  TRASH_QUERY_KEY,
  type TrashPageChunk,
} from "./trash/trash-pagination.ts";

function useTrashDocumentsInfiniteQuery(emptyErrorMessage: string) {
  const client = useInkadeClient();
  const syncCtx = useOptionalSyncEngine();
  const queryClient = useQueryClient();

  return useInfiniteQuery<
    TrashPageChunk,
    Error,
    InfiniteData<TrashPageChunk, number>,
    typeof TRASH_QUERY_KEY,
    number
  >({
    queryKey: TRASH_QUERY_KEY,
    initialPageParam: 0,
    queryFn: ({ pageParam }) =>
      executeReplicaFirstQuery<TrashPageChunk>({
        syncCtx,
        forceRemote: true,
        fetchRemote: () =>
          fetchOverlapVerifiedTrashPage({
            listPage: (input) => client.documents.listPage(input),
            pageParam,
            cached: queryClient.getQueryData<InfiniteData<TrashPageChunk, number>>(TRASH_QUERY_KEY),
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
            nextOffset: trashed.length,
            rewoundToZero: false,
          };
        },
        emptyErrorMessage,
      }),
    getNextPageParam: (lastPage) => (lastPage.hasMore ? lastPage.nextOffset : undefined),
  });
}

interface TrashPageBodyProps {
  readonly isPending: boolean;
  readonly isError: boolean;
  readonly trashedDocs: readonly DocumentSummary[];
  readonly totalTrashedCount: number;
  readonly canHardDelete: boolean;
  readonly isReadOnly: boolean;
  readonly kindLabels: Readonly<Record<DocumentKind, string>>;
  readonly spaceById: ReadonlyMap<SpaceId, Space>;
  readonly restoringId: DocumentId | null;
  readonly deletingId: DocumentId | null;
  readonly hasNextPage: boolean;
  readonly isFetchingNextPage: boolean;
  readonly selectedIds: ReadonlySet<DocumentId>;
  readonly onToggleSelected: (documentId: DocumentId) => void;
  readonly onToggleAll: () => void;
  readonly allSelected: boolean;
  readonly onRestore: (documentId: DocumentId) => void;
  readonly onHardDelete: (documentId: DocumentId) => Promise<unknown> | void;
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
  isReadOnly,
  onRequestBulkHardDelete,
  onBulkRestore,
  onToggleAll,
  bulkDeletePending,
  bulkRestorePending,
  selectedCount,
}: {
  readonly allSelected: boolean;
  readonly canHardDelete: boolean;
  readonly isReadOnly: boolean;
  readonly onRequestBulkHardDelete: () => void;
  readonly onBulkRestore: () => void;
  readonly onToggleAll: () => void;
  readonly bulkDeletePending: boolean;
  readonly bulkRestorePending: boolean;
  readonly selectedCount: number;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/60 bg-muted/20 px-3 py-2">
      <div className="flex items-center gap-2">
        <Checkbox
          aria-label={t("trash.selectAll")}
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
            variant="outline"
          >
            <span>{t("trash.restoreSelected")}</span>
          </Button>
          {canHardDelete ? (
            <Button
              disabled={bulkDeletePending}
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
  );
}

function TrashPageBody({
  isPending,
  isError,
  trashedDocs,
  totalTrashedCount,
  canHardDelete,
  isReadOnly,
  kindLabels,
  spaceById,
  restoringId,
  deletingId,
  hasNextPage,
  isFetchingNextPage,
  selectedIds,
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
  if (isError && trashedDocs.length === 0) return <TrashErrorEmptyState onRetry={onRetry} />;
  if (trashedDocs.length === 0) return <TrashEmptyState />;

  return (
    <div className="flex flex-col gap-2">
      <TrashSelectionBar
        allSelected={allSelected}
        bulkDeletePending={bulkDeletePending}
        bulkRestorePending={bulkRestorePending}
        canHardDelete={canHardDelete}
        isReadOnly={isReadOnly}
        onBulkRestore={onBulkRestore}
        onRequestBulkHardDelete={onRequestBulkHardDelete}
        onToggleAll={onToggleAll}
        selectedCount={selectedIds.size}
      />
      {trashedDocs.map((doc) => (
        <TrashDocumentRow
          canHardDelete={canHardDelete}
          doc={doc}
          isDeleting={deletingId === doc.id}
          isReadOnly={isReadOnly}
          isRestoring={restoringId === doc.id}
          key={doc.id}
          kindLabel={kindLabels[doc.kind]}
          onHardDelete={onHardDelete}
          onPreview={onPreview}
          onRestore={onRestore}
          onToggleSelected={onToggleSelected}
          selected={selectedIds.has(doc.id)}
          space={spaceById.get(doc.spaceId)}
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
  canvasWidth,
  totalTrashedCount,
  emptyPending,
  isReadOnly,
  onChangeCanvasWidth,
  onRequestEmptyTrash,
}: {
  readonly canHardDelete: boolean;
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
              disabled={emptyPending}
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

  const whoamiQuery = useInkadeWhoami();
  const spacesQuery = useInkadeSpaces({ includeArchived: true });
  const docsQuery = useTrashDocumentsInfiniteQuery(t("trash.offlineUnavailable"));
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<DocumentId>>(() => new Set());

  const spaceById = useMemo(
    () => new Map((spacesQuery.data ?? []).map((s) => [s.id, s])),
    [spacesQuery.data],
  );
  const trashedDocs = useMemo(
    () => dedupeTrashPages(docsQuery.data?.pages ?? []),
    [docsQuery.data],
  );
  const totalTrashedCount = useMemo(() => {
    const pages = docsQuery.data?.pages;
    if (!pages || pages.length === 0) return trashedDocs.length;
    return pages[pages.length - 1]?.total ?? trashedDocs.length;
  }, [docsQuery.data, trashedDocs.length]);
  const visibleSelectedIds = useMemo(() => {
    const available = new Set(trashedDocs.map((doc) => doc.id));
    return new Set([...selectedIds].filter((id) => available.has(id)));
  }, [selectedIds, trashedDocs]);
  const allSelected = trashedDocs.length > 0 && visibleSelectedIds.size === trashedDocs.length;

  const removeFromCache = useCallback(
    (documentId: DocumentId) => {
      queryClient.setQueryData<InfiniteData<TrashPageChunk, number>>(TRASH_QUERY_KEY, (old) =>
        removeDocumentFromTrashPages(old, documentId),
      );
    },
    [queryClient],
  );
  const removeFromSelection = useCallback((documentIds: readonly DocumentId[]) => {
    const removed = new Set(documentIds);
    setSelectedIds((prev) => {
      if (![...removed].some((id) => prev.has(id))) return prev;
      const next = new Set(prev);
      for (const id of removed) next.delete(id);
      return next;
    });
  }, []);

  const toggleSelected = useCallback((documentId: DocumentId) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(documentId)) next.delete(documentId);
      else next.add(documentId);
      return next;
    });
  }, []);
  const toggleAll = useCallback(() => {
    setSelectedIds((prev) => {
      if (trashedDocs.length === 0) return prev;
      const available = new Set(trashedDocs.map((doc) => doc.id));
      const allVisibleSelected = trashedDocs.every((doc) => prev.has(doc.id));
      return allVisibleSelected ? new Set([...prev].filter((id) => !available.has(id))) : new Set([...prev, ...available]);
    });
  }, [trashedDocs]);

  const restoreMutation = useLocalFirstTrashRestoreDocument({
    onSuccess: (result) => {
      const restoredDoc = result.document;
      if (restoredDoc) {
        removeFromCache(restoredDoc.id);
        removeFromSelection([restoredDoc.id]);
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
        removeFromSelection(documentIds);
        inkadeNotifier.success(t("trash.bulkRestoredToast", { count }));
      },
      onError: (err) => inkadeNotifier.error(t("trash.restoreFailed"), err),
    },
  );
  const bulkHardDeleteMutation = useInkadeMutation<number, readonly DocumentId[]>(
    {
      mutationFn: async (sdkClient, documentIds) => {
        await Promise.all(documentIds.map((documentId) => sdkClient.documents.delete(documentId, { hard: true })));
        return documentIds.length;
      },
      onSuccessInvalidate: ({ queryClient: qc }) => inkadeInvalidations.documentChanged(qc),
    },
    {
      networkMode: "always",
      onSuccess: (count, documentIds) => {
        for (const documentId of documentIds) removeFromCache(documentId);
        removeFromSelection(documentIds);
        inkadeNotifier.success(t("trash.bulkHardDeletedToast", { count }));
      },
      onError: (err) =>
        inkadeNotifier.error(
          isInkadeApiError(err) && err.status === 403
            ? t("agentControl.hardDeleteBlockedError")
            : t("trash.hardDeleteFailed"),
          err,
        ),
    },
  );
  const emptyTrashMutation = useInkadeMutation<number, undefined>(
    {
      mutationFn: async (sdkClient) => {
        const documentIds: DocumentId[] = [];
        let offset = 0;
        for (let pageIndex = 0; pageIndex < 50; pageIndex += 1) {
          const page = await sdkClient.documents.listPage({
            trashedOnly: true,
            limit: 100,
            offset,
          });
          documentIds.push(...page.documents.map((document) => document.id));
          if (!page.hasMore || page.documents.length === 0) break;
          offset += page.documents.length;
        }
        await Promise.all(documentIds.map((documentId) => sdkClient.documents.delete(documentId, { hard: true })));
        return documentIds.length;
      },
      onSuccessInvalidate: ({ queryClient: qc }) => inkadeInvalidations.documentChanged(qc),
    },
    {
      networkMode: "always",
      onSuccess: (count) => {
        setSelectedIds(new Set());
        void queryClient.invalidateQueries({ queryKey: TRASH_QUERY_KEY });
        inkadeNotifier.success(t("trash.emptyTrashToast", { count }));
      },
      onError: (err) =>
        inkadeNotifier.error(
          isInkadeApiError(err) && err.status === 403
            ? t("agentControl.hardDeleteBlockedError")
            : t("trash.emptyTrashFailed"),
          err,
        ),
    },
  );

  const deleteMutation = useDeleteDocumentMutation({
    onSuccess: (_data, variables) => {
      removeFromCache(variables.documentId);
      removeFromSelection([variables.documentId]);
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
  const bulkDeleteConfirm = usePendingConfirm<readonly DocumentId[]>(
    (documentIds) => bulkHardDeleteMutation.mutateAsync(documentIds),
    { externalPending: bulkHardDeleteMutation.isPending },
  );
  const emptyTrashConfirm = usePendingConfirm<boolean>(
    () => emptyTrashMutation.mutateAsync(undefined),
    { externalPending: emptyTrashMutation.isPending },
  );

  const canHardDelete = canPerformHardDelete(whoamiQuery.data?.effectiveSummary, { isReadOnly });
  const { preferences, updatePreferences } = useUserPreferences();
  const canvasWidth = preferences.layout.workspaceCanvasWidth;

  const header = (
    <TrashHeaderBar
      canHardDelete={canHardDelete}
      canvasWidth={canvasWidth}
      emptyPending={emptyTrashMutation.isPending}
      isReadOnly={isReadOnly}
      onChangeCanvasWidth={(next) => updatePreferences({ layout: { workspaceCanvasWidth: next } })}
      onRequestEmptyTrash={() => emptyTrashConfirm.requestOpen(true)}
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
          <TrashPageBody
            allSelected={allSelected}
            bulkDeletePending={bulkHardDeleteMutation.isPending}
            bulkRestorePending={bulkRestoreMutation.isPending}
            canHardDelete={canHardDelete}
            deletingId={deleteMutation.isPending ? (deleteMutation.variables?.documentId ?? null) : null}
            hasNextPage={Boolean(docsQuery.hasNextPage)}
            isError={docsQuery.isError}
            isFetchingNextPage={docsQuery.isFetchingNextPage}
            isPending={docsQuery.isPending}
            isReadOnly={isReadOnly}
            kindLabels={kindLabels}
            onBulkRestore={() => bulkRestoreMutation.mutate([...visibleSelectedIds])}
            onFetchNextPage={() => void docsQuery.fetchNextPage()}
            onHardDelete={(documentId) => deleteMutation.mutateAsync({ documentId, hard: true })}
            onPreview={(doc) => navigation.openSidePeek(doc.id)}
            onRequestBulkHardDelete={() => bulkDeleteConfirm.requestOpen([...visibleSelectedIds])}
            onRestore={(documentId) => restoreMutation.mutate({ documentId, action: "restore" })}
            onRetry={() => void docsQuery.refetch()}
            onToggleAll={toggleAll}
            onToggleSelected={toggleSelected}
            restoringId={restoreMutation.isPending ? (restoreMutation.variables?.documentId ?? null) : null}
            selectedIds={visibleSelectedIds}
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
        description={t("trash.emptyTrashConfirmDesc", { count: totalTrashedCount })}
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
