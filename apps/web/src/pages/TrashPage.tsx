import type { DocumentId, DocumentSummary, Space } from "@inkade/core";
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
import { type InfiniteData, useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import {
  Badge,
  Button,
  cn,
  DocumentKindIcon,
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
  HoldConfirmButton,
  ScrollArea,
  Skeleton,
  SpaceIcon,
  TagPill,
} from "@inkade/ui";
import { AlertTriangleIcon, LockIcon, RotateCcwIcon, TrashIcon } from "@inkade/ui/icons";
import type React from "react";
import { useCallback, useMemo } from "react";
import { WorkspaceLayout } from "../components/shell/WorkspaceLayout.tsx";
import { ViewDisplayPopover } from "../features/shell/ViewDisplayPopover.tsx";
import { ViewHeaderBar } from "../features/shell/ViewHeaderBar.tsx";
import { formatTimestamp } from "../features/shell/dates.ts";
import { getDocumentKindLabels } from "../features/shell/document-kind-ui-registry.ts";
import { useReadOnlyMode } from "../features/shell/embed-host-bridge.ts";
import { resolveWidthContainerClass } from "../features/shell/geometry.ts";
import { inkadeNotifier } from "../features/shell/notifier.ts";
import { useUserPreferences } from "../features/shell/preferences-store.ts";
import {
  dedupeTrashPages,
  fetchOverlapVerifiedTrashPage,
  removeDocumentFromTrashPages,
  TRASH_QUERY_KEY,
  type TrashPageChunk,
} from "./trash/trash-pagination.ts";

function TrashLoadingList(): React.ReactElement {
  return (
    <div aria-busy="true" className="flex flex-col gap-3">
      {["w-52", "w-44", "w-60"].map((titleW, idx) => (
        <div
          className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-card p-3.5"
          key={idx}
        >
          <div className="min-w-0 flex-1 space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <Skeleton className="size-4 shrink-0 rounded-sm" />
              <Skeleton className={`h-4.5 max-w-full ${titleW}`} />
              <Skeleton className="h-5 w-12 rounded-full" />
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <Skeleton className="h-5 w-20 rounded-md" />
              <Skeleton className="h-4 w-14 rounded-full" />
              <Skeleton className="h-3.5 w-32" />
            </div>
          </div>
          <div className="flex items-center gap-2">
            <Skeleton className="h-7 w-16 rounded-md" />
            <Skeleton className="h-7 w-20 rounded-md" />
          </div>
        </div>
      ))}
    </div>
  );
}

function TrashDocumentRow({
  doc,
  space,
  kindLabel,
  isReadOnly,
  canHardDelete,
  isRestoring,
  isDeleting,
  onRestore,
  onHardDelete,
}: {
  readonly doc: DocumentSummary;
  readonly space: Space | undefined;
  readonly kindLabel: string;
  readonly isReadOnly: boolean;
  readonly canHardDelete: boolean;
  readonly isRestoring: boolean;
  readonly isDeleting: boolean;
  readonly onRestore: (docId: DocumentId) => void;
  readonly onHardDelete: (docId: DocumentId) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();

  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-card px-3.5 py-2.5 text-card-foreground transition-colors duration-[var(--duration-fast)] ease-[var(--ease-smooth-out)] hover:border-foreground/20">
      <div className="min-w-0 flex-1 space-y-1.5">
        <div className="flex flex-wrap items-center gap-2">
          <DocumentKindIcon kind={doc.kind} />
          <span className="truncate font-semibold">{doc.title}</span>
          <Badge size="sm" variant="outline">{kindLabel}</Badge>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {space && (
            <span className="inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-xs text-muted-foreground">
              <SpaceIcon color={space.color} icon={space.icon} size="xs" />
              <span>{space.name}</span>
            </span>
          )}
          {doc.tags.slice(0, 3).map((tag) => (
            <TagPill key={tag} size="sm" tag={tag} />
          ))}
          {doc.trashedAt && (
            <span className="font-mono text-xs tabular-nums text-muted-foreground">
              {t("trash.trashedAt", {
                time: formatTimestamp(doc.trashedAt, { variant: "iso-seconds" }),
              })}
            </span>
          )}
        </div>
      </div>

      <div className="flex items-center gap-2">
        {!isReadOnly ? (
          <Button
            className="active:scale-[0.985] transition-[transform,colors] duration-[var(--duration-micro)] ease-[var(--ease-smooth-out)]"
            disabled={isDeleting}
            loading={isRestoring}
            onClick={() => onRestore(doc.id)}
            size="xs"
            variant="outline"
          >
            <RotateCcwIcon />
            {t("common.restore")}
          </Button>
        ) : null}
        {!isReadOnly && canHardDelete ? (
          <HoldConfirmButton
            disabled={isDeleting || isRestoring}
            holdDurationMs={1200}
            holdingLabel={t("common.keepHolding")}
            onConfirm={() => onHardDelete(doc.id)}
            size="sm"
          >
            <TrashIcon className="size-3.5" />
            <span>{t("trash.hardDelete")}</span>
          </HoldConfirmButton>
        ) : (
          <Badge size="sm" variant="outline">
            <LockIcon className="size-3" />
            <span>{t("agentControl.scopeNoHardDelete")}</span>
          </Badge>
        )}
      </div>
    </div>
  );
}

export function TrashPage(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const client = useInkadeClient();
  const syncCtx = useOptionalSyncEngine();
  const queryClient = useQueryClient();
  const isReadOnly = useReadOnlyMode();
  const kindLabels = getDocumentKindLabels(t);

  const whoamiQuery = useInkadeWhoami();
  const spacesQuery = useInkadeSpaces({ includeArchived: true });
  const docsQuery = useInfiniteQuery<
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

  const canHardDelete = !isReadOnly && !(whoamiQuery.data?.effectiveSummary.denyHardDelete ?? true);
  const { preferences, updatePreferences } = useUserPreferences();
  const canvasWidth = preferences.layout.workspaceCanvasWidth;

  const header = (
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
            widthControl={{
              kind: "canvas",
              value: canvasWidth,
              onChange: (next) => updatePreferences({ layout: { workspaceCanvasWidth: next } }),
            }}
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

  const renderBody = (): React.ReactElement => {
    if (docsQuery.isPending) return <TrashLoadingList />;
    if (docsQuery.isError && trashedDocs.length === 0) {
      return (
        <Empty
          className="rounded-xl border border-destructive/30 py-14"
          data-testid="trash-error-state"
          role="alert"
        >
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <AlertTriangleIcon className="text-destructive-text" />
            </EmptyMedia>
            <EmptyTitle>{t("document.loadFailedTitle")}</EmptyTitle>
            <EmptyDescription>{t("document.loadFailedDesc")}</EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <Button onClick={() => void docsQuery.refetch()} size="sm" variant="outline">
              {t("common.retry")}
            </Button>
          </EmptyContent>
        </Empty>
      );
    }
    if (trashedDocs.length === 0) {
      return (
        <Empty className="rounded-xl border border-dashed py-14">
          <EmptyHeader>
            <EmptyMedia variant="icon"><TrashIcon /></EmptyMedia>
            <EmptyTitle>{t("trash.emptyTitle")}</EmptyTitle>
            <EmptyDescription>{t("trash.emptyDesc")}</EmptyDescription>
          </EmptyHeader>
        </Empty>
      );
    }
    return (
      <div className="flex flex-col gap-2">
        {trashedDocs.map((doc) => (
          <TrashDocumentRow
            canHardDelete={canHardDelete}
            doc={doc}
            isDeleting={deleteMutation.isPending && deleteMutation.variables?.documentId === doc.id}
            isReadOnly={isReadOnly}
            isRestoring={restoreMutation.isPending && restoreMutation.variables === doc.id}
            key={doc.id}
            kindLabel={kindLabels[doc.kind]}
            onHardDelete={(documentId) => deleteMutation.mutate({ documentId, hard: true })}
            onRestore={(documentId) => restoreMutation.mutate(documentId)}
            space={spaceById.get(doc.spaceId)}
          />
        ))}
        {docsQuery.hasNextPage && (
          <div
            className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-border/60 px-1 pt-3 text-xs text-muted-foreground"
            data-testid="trash-pagination-footer"
          >
            <span className="tabular-nums">
              {t("trash.loadedCounter", { loaded: trashedDocs.length, total: totalTrashedCount })}
            </span>
            <Button
              loading={docsQuery.isFetchingNextPage}
              onClick={() => void docsQuery.fetchNextPage()}
              size="xs"
              variant="outline"
            >
              {docsQuery.isFetchingNextPage ? t("trash.loadingMore") : t("trash.loadMore")}
            </Button>
          </div>
        )}
      </div>
    );
  };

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
          {renderBody()}
        </div>
      </ScrollArea>
    </WorkspaceLayout>
  );
}
