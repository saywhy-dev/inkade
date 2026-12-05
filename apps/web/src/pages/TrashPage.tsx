import type {
  DocumentId,
  DocumentKind,
  DocumentSummary,
  PaginatedDocumentListResponse,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  inkadeQueryKeys,
  isInkadeApiError,
  type ListDocumentsParams,
} from "@inkade/sdk";
import {
  useDeleteDocumentMutation,
  useInkadeClient,
  useInkadeSpaces,
  useInkadeWhoami,
  useRestoreDocumentMutation,
} from "@inkade/sdk/react";
import { type InfiniteData, useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { WorkspaceLayout } from "../components/shell/WorkspaceLayout.tsx";
import { resolveWidthContainerClass } from "../features/shell/geometry.ts";
import { useUserPreferences } from "../features/shell/preferences-store.ts";
import { ViewDisplayPopover } from "../features/shell/ViewDisplayPopover.tsx";
import { ViewHeaderBar } from "../features/shell/ViewHeaderBar.tsx";
import {
  Badge,
  Button,
  cn,
  DocumentKindIcon,
  Empty,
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
import { LockIcon } from "@solar-icons/react/linear/lock";
import { RotateAnticlockwiseIcon } from "@solar-icons/react/linear/rotate-anticlockwise";
import { TrashBinMinimalisticIcon } from "@solar-icons/react/linear/trash-bin-minimalistic";
import type React from "react";
import { useCallback, useMemo } from "react";
import { showErrorToast, showSuccessToast } from "../lib/undo.ts";

const TRASH_PAGE_SIZE = 50;
const MAX_REWIND_ATTEMPTS = 8;
const TRASH_QUERY_FILTER: ListDocumentsParams = { trashedOnly: true };
const TRASH_QUERY_KEY = [...inkadeQueryKeys.documents(TRASH_QUERY_FILTER), "infinite"] as const;

interface TrashPageChunk {
  readonly documents: readonly DocumentSummary[];
  readonly total: number;
  readonly hasMore: boolean;
  readonly nextOffset: number;
  readonly rewoundToZero: boolean;
}

/**
 * Fetches a trash page using 1-item overlap verification and shrink-rewind recovery so
 * local mutations or concurrent server deletions never skip boundary rows.
 */
async function fetchOverlapVerifiedTrashPage(params: {
  readonly listPage: (input: ListDocumentsParams) => Promise<PaginatedDocumentListResponse>;
  readonly pageParam: number;
  readonly cached: InfiniteData<TrashPageChunk, number> | undefined;
}): Promise<TrashPageChunk> {
  const { listPage, pageParam, cached } = params;
  if (pageParam <= 0) {
    const res = await listPage({
      trashedOnly: true,
      limit: TRASH_PAGE_SIZE,
      offset: 0,
    });
    return {
      documents: res.documents,
      total: res.total,
      hasMore: res.hasMore,
      nextOffset: res.documents.length,
      rewoundToZero: false,
    };
  }

  const existingIndex = cached?.pageParams.indexOf(pageParam) ?? -1;
  const priorPages =
    existingIndex >= 0
      ? (cached?.pages.slice(0, existingIndex) ?? [])
      : (cached?.pages ?? []);
  const expectedTotal = priorPages[priorPages.length - 1]?.total ?? 0;
  const seenIds = new Set<DocumentId>();
  for (const priorPage of priorPages) {
    for (const doc of priorPage.documents) {
      seenIds.add(doc.id);
    }
  }

  const initialProbeOffset = Math.max(0, pageParam - 1);
  let probeOffset = initialProbeOffset;
  const fetchedChunks: Array<{
    readonly offset: number;
    readonly page: PaginatedDocumentListResponse;
  }> = [];

  for (let attempt = 0; attempt < MAX_REWIND_ATTEMPTS; attempt += 1) {
    const page = await listPage({
      trashedOnly: true,
      limit: TRASH_PAGE_SIZE,
      offset: probeOffset,
    });
    fetchedChunks.push({ offset: probeOffset, page });

    const firstId = page.documents[0]?.id;
    const overlapsSeen = firstId !== undefined && seenIds.has(firstId);
    if (probeOffset === 0 || overlapsSeen) break;

    const drift = expectedTotal > page.total ? expectedTotal - page.total : 0;
    const fallbackStep = Math.max(1, Math.min(TRASH_PAGE_SIZE, page.documents.length || 1));
    const step = Math.max(1, drift || fallbackStep);
    const nextProbe = Math.max(0, probeOffset - step);
    if (nextProbe === probeOffset) break;
    probeOffset = nextProbe;
  }

  const sorted = [...fetchedChunks].sort((a, b) => a.offset - b.offset);
  const merged = new Map<DocumentId, DocumentSummary>();
  for (const chunk of sorted) {
    for (const doc of chunk.page.documents) {
      if (!merged.has(doc.id)) {
        merged.set(doc.id, doc);
      }
    }
  }
  const lastChunk = sorted[sorted.length - 1]!;
  return {
    documents: [...merged.values()],
    total: lastChunk.page.total,
    hasMore: lastChunk.page.hasMore,
    nextOffset: lastChunk.offset + lastChunk.page.documents.length,
    rewoundToZero: probeOffset === 0 && probeOffset < initialProbeOffset,
  };
}

export function TrashPage(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const client = useInkadeClient();
  const queryClient = useQueryClient();

  const kindLabels: Readonly<Record<DocumentKind, string>> = {
    outline: t("common.kindOutline"),
    article: t("common.kindArticle"),
    clip: t("common.kindClip"),
  };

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
      fetchOverlapVerifiedTrashPage({
        listPage: (input) => client.documents.listPage(input),
        pageParam,
        cached: queryClient.getQueryData<InfiniteData<TrashPageChunk, number>>(TRASH_QUERY_KEY),
      }),
    getNextPageParam: (lastPage) => {
      if (!lastPage.hasMore) return undefined;
      return lastPage.nextOffset;
    },
  });

  const spaceById = useMemo(
    () => new Map((spacesQuery.data ?? []).map((s) => [s.id, s])),
    [spacesQuery.data],
  );

  const trashedDocs = useMemo(() => {
    const pages = docsQuery.data?.pages ?? [];
    const deduped = new Map<DocumentId, DocumentSummary>();
    for (const page of pages) {
      if (page.rewoundToZero) {
        deduped.clear();
      }
      for (const doc of page.documents) {
        if (!deduped.has(doc.id)) {
          deduped.set(doc.id, doc);
        }
      }
    }
    return [...deduped.values()];
  }, [docsQuery.data]);

  const totalTrashedCount = useMemo(() => {
    const pages = docsQuery.data?.pages;
    if (!pages || pages.length === 0) return trashedDocs.length;
    return pages[pages.length - 1]?.total ?? trashedDocs.length;
  }, [docsQuery.data, trashedDocs.length]);

  const removeDocumentFromTrashCache = useCallback(
    (documentId: DocumentId) => {
      queryClient.setQueryData<InfiniteData<TrashPageChunk, number>>(
        TRASH_QUERY_KEY,
        (old) => {
          if (!old) return old;
          let removedCount = 0;
          const pagesWithRemoval = old.pages.map((page) => {
            const filtered = page.documents.filter((doc) => doc.id !== documentId);
            const removedInPage = page.documents.length - filtered.length;
            if (removedInPage > 0) removedCount += removedInPage;
            return { ...page, documents: filtered, removedInPage };
          });
          if (removedCount === 0) return old;

          let cumulativeRemoved = 0;
          const nextPages: TrashPageChunk[] = pagesWithRemoval.map((page, index) => {
            cumulativeRemoved += page.removedInPage;
            const nextTotal = Math.max(0, page.total - removedCount);
            const nextOffset = Math.max(0, page.nextOffset - cumulativeRemoved);
            const isLast = index === pagesWithRemoval.length - 1;
            const hasMore =
              isLast && nextTotal <= nextOffset ? false : page.hasMore;
            return {
              documents: page.documents,
              total: nextTotal,
              hasMore,
              nextOffset,
              rewoundToZero: page.rewoundToZero,
            };
          });
          return { ...old, pages: nextPages };
        },
      );
    },
    [queryClient],
  );

  const restoreMutation = useRestoreDocumentMutation({
    onSuccess: (restored) => {
      removeDocumentFromTrashCache(restored.id);
      showSuccessToast(t("trash.restoredToast"), restored.title);
    },
    onError: (err) => showErrorToast(t("trash.restoreFailed"), err),
  });

  const hardDeleteMutationBase = useDeleteDocumentMutation({
    onSuccess: (_data, variables) => {
      removeDocumentFromTrashCache(variables.documentId);
      showSuccessToast(t("trash.hardDeletedToast"));
    },
    onError: (err) => {
      if (isInkadeApiError(err) && err.status === 403) {
        showErrorToast(t("agentControl.hardDeleteBlockedError"), err);
        return;
      }
      showErrorToast(t("trash.hardDeleteFailed"), err);
    },
  });
  const hardDeleteMutation = {
    ...hardDeleteMutationBase,
    mutate: (documentId: DocumentId) =>
      hardDeleteMutationBase.mutate({ documentId, hard: true }),
  };

  const canHardDelete = !(whoamiQuery.data?.effectiveSummary.denyHardDelete ?? true);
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
              onChange: (next) =>
                updatePreferences({ layout: { workspaceCanvasWidth: next } }),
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

      {docsQuery.isPending ? (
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
      ) : trashedDocs.length === 0 ? (
        <Empty className="rounded-xl border border-dashed py-14">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <TrashBinMinimalisticIcon />
            </EmptyMedia>
            <EmptyTitle>{t("trash.emptyTitle")}</EmptyTitle>
            <EmptyDescription>{t("trash.emptyDesc")}</EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <div className="flex flex-col gap-2">
          {trashedDocs.map((doc) => {
            const space = spaceById.get(doc.spaceId);
            const isRestoringRow =
              restoreMutation.isPending && restoreMutation.variables === doc.id;
            const isDeletingRow =
              hardDeleteMutationBase.isPending &&
              hardDeleteMutationBase.variables?.documentId === doc.id;
            return (
              <div
                className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-card px-3.5 py-2.5 text-card-foreground transition-colors duration-[var(--duration-fast)] ease-[var(--ease-smooth-out)] hover:border-foreground/20"
                key={doc.id}
              >
                <div className="min-w-0 flex-1 space-y-1.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <DocumentKindIcon kind={doc.kind} />
                    <span className="truncate font-semibold">{doc.title}</span>
                    <Badge size="sm" variant="outline">
                      {kindLabels[doc.kind]}
                    </Badge>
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
                          time: doc.trashedAt.slice(0, 19).replace("T", " "),
                        })}
                      </span>
                    )}
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  <Button
                    className="active:scale-[0.985] transition-[transform,colors] duration-[var(--duration-micro)] ease-[var(--ease-smooth-out)]"
                    disabled={isDeletingRow}
                    loading={isRestoringRow}
                    onClick={() => restoreMutation.mutate(doc.id)}
                    size="xs"
                    variant="outline"
                  >
                    <RotateAnticlockwiseIcon />
                    {t("common.restore")}
                  </Button>
                  {canHardDelete ? (
                    <HoldConfirmButton
                      disabled={isDeletingRow || isRestoringRow}
                      holdDurationMs={1200}
                      holdingLabel={t("common.keepHolding")}
                      onConfirm={() => hardDeleteMutation.mutate(doc.id)}
                      size="sm"
                    >
                      <TrashBinMinimalisticIcon className="size-3.5" />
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
          })}
          {docsQuery.hasNextPage && (
            <div
              className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-border/60 px-1 pt-3 text-xs text-muted-foreground"
              data-testid="trash-pagination-footer"
            >
              <span className="tabular-nums">
                {t("trash.loadedCounter", {
                  loaded: trashedDocs.length,
                  total: totalTrashedCount,
                })}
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
      )}
        </div>
      </ScrollArea>
    </WorkspaceLayout>
  );
}
