import type { DocumentId, DocumentKind, DocumentSummary } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeQueryKeys, isInkadeApiError, type ListDocumentsParams } from "@inkade/sdk";
import {
  useDeleteDocumentMutation,
  useInkadeClient,
  useInkadeSpaces,
  useInkadeWhoami,
  useRestoreDocumentMutation,
} from "@inkade/sdk/react";
import { useInfiniteQuery } from "@tanstack/react-query";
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
import { useMemo } from "react";
import { showErrorToast, showSuccessToast } from "../lib/undo.ts";

const TRASH_PAGE_SIZE = 50;
const TRASH_QUERY_FILTER: ListDocumentsParams = { trashedOnly: true };

export function TrashPage(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const client = useInkadeClient();

  const kindLabels: Readonly<Record<DocumentKind, string>> = {
    outline: t("common.kindOutline"),
    article: t("common.kindArticle"),
    clip: t("common.kindClip"),
  };

  const whoamiQuery = useInkadeWhoami();

  const spacesQuery = useInkadeSpaces({ includeArchived: true });

  const docsQuery = useInfiniteQuery({
    queryKey: [...inkadeQueryKeys.documents(TRASH_QUERY_FILTER), "infinite"] as const,
    initialPageParam: 0,
    queryFn: ({ pageParam }) =>
      client.documents.listPage({
        trashedOnly: true,
        limit: TRASH_PAGE_SIZE,
        offset: pageParam,
      }),
    getNextPageParam: (lastPage, allPages) => {
      if (!lastPage.hasMore) return undefined;
      return allPages.reduce((sum, page) => sum + page.documents.length, 0);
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

  const restoreMutation = useRestoreDocumentMutation({
    onSuccess: (restored) => {
      showSuccessToast(t("trash.restoredToast"), restored.title);
    },
    onError: (err) => showErrorToast(t("trash.restoreFailed"), err),
  });

  const hardDeleteMutationBase = useDeleteDocumentMutation({
    onSuccess: () => {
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
