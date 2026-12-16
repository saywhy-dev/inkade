import { canPerformHardDelete, type DocumentId, type DocumentKind, type DocumentSummary, type Space, type SpaceId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { isInkadeApiError } from "@inkade/sdk";
import {
  executeQueryWithReplicaFallback,
  readReplicaDocuments,
  useDeleteDocumentMutation,
  useInkadeClient,
  useInkadeSpaces,
  useInkadeWhoami,
  useOptionalSyncEngine,
  useRestoreDocumentMutation,
} from "@inkade/sdk/react";
import { Badge, Button, cn, ScrollArea } from "@inkade/ui";
import { LockIcon } from "@inkade/ui/icons";
import { type InfiniteData, useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import type React from "react";
import { useCallback, useMemo } from "react";
import { WorkspaceLayout } from "../components/shell/WorkspaceLayout.tsx";
import { ViewDisplayPopover } from "../features/shell/ViewDisplayPopover.tsx";
import { ViewHeaderBar } from "../features/shell/ViewHeaderBar.tsx";
import { getDocumentKindLabels } from "../features/shell/document-kind-ui-registry.ts";
import { useReadOnlyMode } from "../features/shell/embed-host-bridge.ts";
import { resolveWidthContainerClass } from "../features/shell/geometry.ts";
import { inkadeNotifier } from "../features/shell/notifier.ts";
import { useUserPreferences } from "../features/shell/preferences-store.ts";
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

function useTrashDocumentsInfiniteQuery() {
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
      executeQueryWithReplicaFallback<TrashPageChunk>({
        syncCtx,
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
        emptyErrorMessage: "Trash is not available offline yet",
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
  readonly onRetry: () => void;
  readonly onRestore: (documentId: DocumentId) => void;
  readonly onHardDelete: (documentId: DocumentId) => Promise<unknown> | void;
  readonly onFetchNextPage: () => void;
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
  onRetry,
  onRestore,
  onHardDelete,
  onFetchNextPage,
}: TrashPageBodyProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  if (isPending) return <TrashLoadingList />;
  if (isError && trashedDocs.length === 0) return <TrashErrorEmptyState onRetry={onRetry} />;
  if (trashedDocs.length === 0) return <TrashEmptyState />;

  return (
    <div className="flex flex-col gap-2">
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
          onRestore={onRestore}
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
  onChangeCanvasWidth,
}: {
  readonly canHardDelete: boolean;
  readonly canvasWidth: ReturnType<typeof useUserPreferences>["preferences"]["layout"]["workspaceCanvasWidth"];
  readonly totalTrashedCount: number;
  readonly onChangeCanvasWidth: (
    next: ReturnType<typeof useUserPreferences>["preferences"]["layout"]["workspaceCanvasWidth"],
  ) => void;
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
  const queryClient = useQueryClient();
  const isReadOnly = useReadOnlyMode();
  const kindLabels = getDocumentKindLabels(t);

  const whoamiQuery = useInkadeWhoami();
  const spacesQuery = useInkadeSpaces({ includeArchived: true });
  const docsQuery = useTrashDocumentsInfiniteQuery();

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

  const removeFromCache = useCallback(
    (documentId: DocumentId) => {
      queryClient.setQueryData<InfiniteData<TrashPageChunk, number>>(TRASH_QUERY_KEY, (old) =>
        removeDocumentFromTrashPages(old, documentId),
      );
    },
    [queryClient],
  );

  const restoreMutation = useRestoreDocumentMutation({
    onSuccess: (restored) => {
      removeFromCache(restored.id);
      inkadeNotifier.success(t("trash.restoredToast"), restored.title);
    },
    onError: (err) => inkadeNotifier.error(t("trash.restoreFailed"), err),
  });

  const deleteMutation = useDeleteDocumentMutation({
    onSuccess: (_data, variables) => {
      removeFromCache(variables.documentId);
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

  const canHardDelete = canPerformHardDelete(whoamiQuery.data?.effectiveSummary, { isReadOnly });
  const { preferences, updatePreferences } = useUserPreferences();
  const canvasWidth = preferences.layout.workspaceCanvasWidth;

  const header = (
    <TrashHeaderBar
      canHardDelete={canHardDelete}
      canvasWidth={canvasWidth}
      onChangeCanvasWidth={(next) => updatePreferences({ layout: { workspaceCanvasWidth: next } })}
      totalTrashedCount={totalTrashedCount}
    />
  );

  return (
    <WorkspaceLayout header={header} paneManaged>
      <ScrollArea className="min-h-0 flex-1" scrollFade>
        <div
          className={cn(
            "flex w-full flex-col gap-3.5 px-4 py-3.5 lg:px-6",
            resolveWidthContainerClass({ kind: "single-column", canvasWidth }),
          )}
          data-testid="trash-body-container"
        >
          <TrashPageBody
            canHardDelete={canHardDelete}
            deletingId={deleteMutation.isPending ? (deleteMutation.variables?.documentId ?? null) : null}
            hasNextPage={Boolean(docsQuery.hasNextPage)}
            isError={docsQuery.isError}
            isFetchingNextPage={docsQuery.isFetchingNextPage}
            isPending={docsQuery.isPending}
            isReadOnly={isReadOnly}
            kindLabels={kindLabels}
            onFetchNextPage={() => void docsQuery.fetchNextPage()}
            onHardDelete={(documentId) => deleteMutation.mutateAsync({ documentId, hard: true })}
            onRestore={(documentId) => restoreMutation.mutate(documentId)}
            onRetry={() => void docsQuery.refetch()}
            restoringId={restoreMutation.isPending ? (restoreMutation.variables ?? null) : null}
            spaceById={spaceById}
            totalTrashedCount={totalTrashedCount}
            trashedDocs={trashedDocs}
          />
        </div>
      </ScrollArea>
    </WorkspaceLayout>
  );
}
