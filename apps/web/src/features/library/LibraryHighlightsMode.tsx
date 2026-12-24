import {
  asDocumentId,
  asProjectId,
  asTaskId,
  COMMENT_STATUS_FILTERS,
  CORE_ENTITY_TYPES,
  TOKEN_PERMISSIONS,
  type CommentColor,
  type CommentStatusFilter,
  type DocumentId,
  type EntityCommentId,
  type EntityCommentListItem,
  type OpenEntityType,
  type ProjectId,
  type Space,
  type SpaceId,
  type TaskId,
} from "@inkade/core";
import { formatCommentsReviewMarkdown, formatCommentsSourcedMarkdown } from "@inkade/editor/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { useInkadeWhoami } from "@inkade/client-runtime";
import {
  Button,
  Card,
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
  FloatingBulkActionBar,
  ScrollArea,
  Skeleton,
} from "@inkade/ui";
import { BookmarkIcon, ChatIcon, CopyIcon, SparklesIcon } from "@inkade/ui/icons";
import type React from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { computeAnchorRangeSelection, resolveSelectionAnchor } from "../../lib/selection-range.ts";
import {
  hasActiveOverlayInDom,
  isEditableEventTarget,
  isHotkeyRecorderActive,
  isImeEvent,
  isSuppressedBySequencePrefix,
} from "../../lib/shortcuts.ts";
import { canResetEmptyKind, resolveEmptyKind } from "../shell/empty-state-resolver.ts";
import { inkadeNotifier } from "../shell/notifier.ts";
import {
  buildCurrentRouteRestoreKey,
  recordWorkspaceListSnapshot,
  useWorkspaceListReturnRestore,
} from "../shell/useWorkspaceListReturnRestore.ts";
import { buildHighlightsContextPackExportRequest } from "../context-pack/context-pack-export-requests.ts";
import { useWorkspaceShellStore } from "../shell/workspace-shell-store.ts";
import { HighlightFeedCard } from "./components/HighlightFeedCard.tsx";
import { HighlightsInsertDialog } from "./components/HighlightsInsertDialog.tsx";
import { HighlightsToolbar } from "./components/HighlightsToolbar.tsx";
import { LibraryErrorState } from "./components/LibraryStatusWidgets.tsx";
import {
  useHighlightToTaskMutation,
  useQuoteCommentToDailyMutation,
} from "./hooks/useLibraryExtrasMutations.ts";
import { useLibraryHighlightInsert } from "./hooks/useLibraryHighlightInsert.ts";
import { useLibraryHighlightsFeed } from "./hooks/useLibraryHighlightsFeed.ts";
import type { LibraryHighlightsSummary, LibraryViewUrlState } from "./types.ts";

export interface LibraryHighlightsModeProps {
  readonly activeSpaceId?: SpaceId | undefined;
  readonly tagFilter?: string | null | undefined;
  readonly spaces: readonly Space[];
  readonly isReadOnly: boolean;
  readonly urlState?: LibraryViewUrlState | undefined;
  readonly onUrlStateChange?: ((patch: Partial<LibraryViewUrlState>) => void) | undefined;
  readonly onSummaryChange?: ((summary: LibraryHighlightsSummary | null) => void) | undefined;
  readonly onOpenDocument: (
    docId: DocumentId,
    options?: { readonly commentId?: EntityCommentId },
  ) => void;
  readonly onOpenProject?: ((projectId: ProjectId) => void) | undefined;
  readonly onOpenTasks?:
    | ((options?: { readonly taskId?: TaskId; readonly commentId?: EntityCommentId }) => void)
    | undefined;
}

function buildCommentsReviewMarkdown(
  selectedItems: readonly EntityCommentListItem[],
  untitledFallback: string,
): string {
  const byTarget = new Map<string, EntityCommentListItem[]>();
  for (const item of selectedItems) {
    const key = `${item.targetType}:${item.targetId}`;
    const list = byTarget.get(key) ?? [];
    list.push(item);
    byTarget.set(key, list);
  }
  return [...byTarget.values()]
    .map((groupItems) =>
      formatCommentsReviewMarkdown({
        docTitle: groupItems[0]?.targetTitle ?? untitledFallback,
        items: groupItems.map((comment) => ({ comment, replies: [] })),
      }),
    )
    .join("\n\n---\n\n");
}

function HighlightsFeedBody({
  items,
  isPending,
  isError,
  quotingId,
  convertingHighlightId,
  isReadOnly,
  selectedIds,
  spaceById,
  canResetFilters,
  onResetFilters,
  onRetry,
  onOpenTarget,
  onQuoteToDaily,
  onConvertToTask,
  onReopen,
  onResolve,
  onToggleSelect,
}: {
  readonly items: readonly EntityCommentListItem[];
  readonly isPending: boolean;
  readonly isError: boolean;
  readonly quotingId: EntityCommentId | null;
  readonly convertingHighlightId: EntityCommentId | null;
  readonly isReadOnly: boolean;
  readonly selectedIds: ReadonlySet<EntityCommentId>;
  readonly spaceById: ReadonlyMap<SpaceId, Space>;
  readonly canResetFilters: boolean;
  readonly onResetFilters: () => void;
  readonly onRetry: () => void;
  readonly onOpenTarget: (item: EntityCommentListItem) => void;
  readonly onQuoteToDaily: (item: EntityCommentListItem) => void;
  readonly onConvertToTask: (item: EntityCommentListItem) => void;
  readonly onReopen: (commentId: EntityCommentId, targetType: OpenEntityType, targetId: string) => void;
  readonly onResolve: (commentId: EntityCommentId, targetType: OpenEntityType, targetId: string) => void;
  readonly onToggleSelect: (id: EntityCommentId) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();

  if (isPending) {
    return (
      <div className="flex flex-col gap-3">
        {Array.from({ length: 4 }).map((_, idx) => (
          <Card className="gap-0 p-4" key={idx}>
            <Skeleton className="mb-2 h-4 w-3/4" />
            <Skeleton className="h-3 w-1/2" />
          </Card>
        ))}
      </div>
    );
  }
  if (isError && items.length === 0) return <LibraryErrorState onRetry={onRetry} />;
  if (items.length === 0) {
    return (
      <Empty className="py-14" data-testid="library-highlights-empty" surface="dashed">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <BookmarkIcon />
          </EmptyMedia>
          <EmptyTitle>
            {canResetFilters
              ? t("library.highlightsEmptyTitle")
              : t("library.highlightsEmptyWorkspaceTitle")}
          </EmptyTitle>
          <EmptyDescription>
            {canResetFilters
              ? t("library.highlightsFilterEmptyDesc")
              : t("library.highlightsEmptyDesc")}
          </EmptyDescription>
        </EmptyHeader>
        {canResetFilters ? (
          <EmptyContent>
            <Button
              data-testid="library-highlights-clear-filters"
              onClick={onResetFilters}
              size="sm"
              type="button"
              variant="outline"
            >
              {t("library.clearFilters")}
            </Button>
          </EmptyContent>
        ) : null}
      </Empty>
    );
  }

  return (
    <>
      {items.map((item) => (
        <HighlightFeedCard
          convertingToTask={convertingHighlightId === item.id}
          isQuoting={quotingId === item.id}
          isReadOnly={isReadOnly}
          isSelected={selectedIds.has(item.id)}
          item={item}
          key={item.id}
          onConvertToTask={onConvertToTask}
          onOpenTarget={onOpenTarget}
          onQuoteToDaily={onQuoteToDaily}
          onReopen={onReopen}
          onResolve={onResolve}
          onToggleSelect={onToggleSelect}
          space={spaceById.get(item.spaceId)}
        />
      ))}
    </>
  );
}

function HighlightsBulkBar({
  selectedCount,
  canInsert,
  onClear,
  onExportContextPack,
  onCopy,
  onCopySourced,
  onOpenInsert,
}: {
  readonly selectedCount: number;
  readonly canInsert: boolean;
  readonly onClear: () => void;
  readonly onExportContextPack: () => void;
  readonly onCopy: () => void;
  readonly onCopySourced: () => void;
  readonly onOpenInsert: () => void;
}): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  if (selectedCount === 0) return null;

  return (
    <FloatingBulkActionBar
      clearLabel={t("library.clearSelection")}
      onClear={onClear}
      selectedLabel={t("library.highlightsSelectedCount", { count: selectedCount })}
      testId="highlights-bulk-bar"
    >
      <div className="flex flex-wrap items-center gap-1.5">
        <Button
          data-testid="highlights-bulk-export-context-pack-btn"
          onClick={onExportContextPack}
          size="xs"
          type="button"
          variant="outline"
        >
          <SparklesIcon className="size-3.5 text-primary" />
          <span>{t("connect.packExportHighlightsLabel", { count: selectedCount })}</span>
        </Button>
        <Button
          data-testid="highlights-bulk-copy-btn"
          onClick={onCopy}
          size="xs"
          type="button"
          variant="ghost"
        >
          <CopyIcon className="size-3.5" />
          <span>{t("library.highlightsBulkCopy")}</span>
        </Button>
        <Button
          data-testid="highlights-bulk-copy-sourced-btn"
          onClick={onCopySourced}
          size="xs"
          type="button"
          variant="ghost"
        >
          <CopyIcon className="size-3.5" />
          <span>{t("library.highlightsBulkCopySourced")}</span>
        </Button>
        {canInsert ? (
          <Button
            data-testid="highlights-bulk-insert-article-btn"
            onClick={onOpenInsert}
            size="xs"
            type="button"
            variant="outline"
          >
            <ChatIcon className="size-3.5" />
            <span>{t("library.highlightsBulkInsertArticle")}</span>
          </Button>
        ) : null}
      </div>
    </FloatingBulkActionBar>
  );
}

function useCommentsFeedSelection({
  items,
  selectedIds,
  setSelectedIds,
  onBeforeOpenTarget,
  onOpenDocument,
  onOpenProject,
  onOpenTasks,
}: {
  readonly items: readonly EntityCommentListItem[];
  readonly selectedIds: ReadonlySet<EntityCommentId>;
  readonly setSelectedIds: React.Dispatch<React.SetStateAction<ReadonlySet<EntityCommentId>>>;
  readonly onBeforeOpenTarget?: ((item: EntityCommentListItem) => void) | undefined;
  readonly onOpenDocument: LibraryHighlightsModeProps["onOpenDocument"];
  readonly onOpenProject?: ((projectId: ProjectId) => void) | undefined;
  readonly onOpenTasks?: LibraryHighlightsModeProps["onOpenTasks"];
}) {
  const { t } = useInkadeTranslation();
  const openContextPackExport = useWorkspaceShellStore((s) => s.openContextPackExport);
  const selectedItems = useMemo(() => items.filter((item) => selectedIds.has(item.id)), [items, selectedIds]);
  const anchorIdRef = useRef<EntityCommentId | null>(null);
  const toggleSelect = useCallback(
    (id: EntityCommentId, shiftKey = false) => {
      const anchor = anchorIdRef.current;
      const anchorValid =
        shiftKey && anchor !== null && items.some((item) => item.id === anchor);
      const nextAnchor = resolveSelectionAnchor(anchor, id, shiftKey, items);
      anchorIdRef.current = nextAnchor;
      setSelectedIds((prev) =>
        computeAnchorRangeSelection(
          prev,
          id,
          anchorValid,
          anchorValid ? nextAnchor : null,
          items,
        ),
      );
    },
    [items, setSelectedIds],
  );
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (
        event.key !== "Escape" ||
        isImeEvent(event) ||
        isHotkeyRecorderActive() ||
        isSuppressedBySequencePrefix(event) ||
        hasActiveOverlayInDom() ||
        isEditableEventTarget(event.target)
      ) {
        return;
      }
      setSelectedIds(new Set());
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [setSelectedIds]);
  const handleOpenTarget = useCallback(
    (item: EntityCommentListItem) => {
      onBeforeOpenTarget?.(item);
      if (item.targetType === CORE_ENTITY_TYPES.byKey.Document) {
        onOpenDocument(asDocumentId(item.targetId), { commentId: item.id });
      } else if (item.targetType === CORE_ENTITY_TYPES.byKey.Project) {
        onOpenProject?.(asProjectId(item.targetId));
      } else if (item.targetType === CORE_ENTITY_TYPES.byKey.Task) {
        onOpenTasks?.({ taskId: asTaskId(item.targetId), commentId: item.id });
      }
    },
    [onBeforeOpenTarget, onOpenDocument, onOpenProject, onOpenTasks],
  );
  const handleCopySelectedMarkdown = useCallback(async () => {
    if (selectedItems.length === 0) return;
    const markdown = buildCommentsReviewMarkdown(selectedItems, t("common.untitled"));
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      try {
        await navigator.clipboard.writeText(markdown);
        inkadeNotifier.success(t("library.highlightsCopiedToast", { count: selectedItems.length }));
      } catch (err) {
        inkadeNotifier.error(t("controlUi.copyFailed"), err);
      }
    }
  }, [selectedItems, t]);
  const handleCopySourcedMarkdown = useCallback(async () => {
    if (selectedItems.length === 0) return;
    const markdown = formatCommentsSourcedMarkdown({
      items: selectedItems.map((item) => ({ comment: item, targetTitle: item.targetTitle })),
    });
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      try {
        await navigator.clipboard.writeText(markdown);
        inkadeNotifier.success(
          t("library.highlightsSourcedCopiedToast", { count: selectedItems.length }),
        );
      } catch (err) {
        inkadeNotifier.error(t("controlUi.copyFailed"), err);
      }
    }
  }, [selectedItems, t]);
  const handleExportSelected = useCallback(() => {
    if (selectedItems.length === 0) return;
    openContextPackExport(
      buildHighlightsContextPackExportRequest({
        t,
        commentIds: items.map((item) => item.id),
        selectedCommentIds: new Set(selectedItems.map((item) => item.id)),
      }),
    );
  }, [items, selectedItems, openContextPackExport, t]);
  return {
    selectedItems,
    toggleSelect,
    handleOpenTarget,
    handleCopySelectedMarkdown,
    handleCopySourcedMarkdown,
    handleExportSelected,
  };
}

export function LibraryHighlightsMode({
  activeSpaceId,
  tagFilter,
  spaces,
  isReadOnly,
  urlState,
  onUrlStateChange,
  onSummaryChange,
  onOpenDocument,
  onOpenProject,
  onOpenTasks,
}: LibraryHighlightsModeProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const whoamiQuery = useInkadeWhoami({ enabled: false });
  const scope = whoamiQuery.data?.scope;
  const permission = scope?.permission;
  const canWriteInsert = !isReadOnly && permission !== TOKEN_PERMISSIONS.byKey.Read && permission !== TOKEN_PERMISSIONS.byKey.Append;
  const writableSpaceIds = useMemo(() => {
    if (!scope || scope.spaceIds === "*") return null;
    const allowed = new Set<SpaceId>(scope.spaceIds);
    if (scope.includeDescendants) {
      let changed = true;
      while (changed) {
        changed = false;
        for (const space of spaces) {
          if (space.parentId && allowed.has(space.parentId) && !allowed.has(space.id)) {
            allowed.add(space.id);
            changed = true;
          }
        }
      }
    }
    return allowed;
  }, [scope, spaces]);
  const openContextPackExport = useWorkspaceShellStore((s) => s.openContextPackExport);
  const scrollViewportRef = useRef<HTMLDivElement | null>(null);
  const [searchText, setSearchTextState] = useState(() => urlState?.q ?? "");
  const [localStatusFilter, setLocalStatusFilter] = useState<CommentStatusFilter>(
    () => urlState?.hlStatus ?? "all",
  );
  const [localColorFilter, setLocalColorFilter] = useState<CommentColor | null>(
    () => urlState?.hlColor ?? null,
  );
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<EntityCommentId>>(() => new Set());

  const prevUrlQRef = useRef(urlState?.q);
  useEffect(() => {
    if (urlState?.q === prevUrlQRef.current) return;
    prevUrlQRef.current = urlState?.q;
    setSearchTextState(urlState?.q ?? "");
  }, [urlState?.q]);

  const statusFilter = urlState?.hlStatus ?? localStatusFilter;
  const colorFilter = urlState?.hlColor !== undefined ? urlState.hlColor : localColorFilter;

  const setSearchText = useCallback(
    (next: string) => {
      setSearchTextState(next);
      onUrlStateChange?.({ q: next.trim() ? next : undefined });
    },
    [onUrlStateChange],
  );
  const setStatusFilter = useCallback(
    (next: CommentStatusFilter) => {
      setLocalStatusFilter(next);
      onUrlStateChange?.({ hlStatus: next === COMMENT_STATUS_FILTERS.byKey.All ? undefined : next });
    },
    [onUrlStateChange],
  );
  const setColorFilter = useCallback(
    (next: CommentColor | null) => {
      setLocalColorFilter(next);
      onUrlStateChange?.({ hlColor: next ?? undefined });
    },
    [onUrlStateChange],
  );

  const spaceById = useMemo(() => new Map(spaces.map((s) => [s.id, s])), [spaces]);
  const { items, total, colorCounts, isPending, isError, refetch, resolveComment, reopenComment } =
    useLibraryHighlightsFeed({ activeSpaceId, tagFilter, colorFilter, statusFilter, searchText });
  const quoteToDailyMutation = useQuoteCommentToDailyMutation();
  const highlightToTask = useHighlightToTaskMutation(() => onOpenTasks?.());
  const canResetFilters = canResetEmptyKind(
    resolveEmptyKind({ hasData: items.length > 0, hasFilters: statusFilter !== COMMENT_STATUS_FILTERS.byKey.All || colorFilter !== null, hasQuery: searchText.trim().length > 0 }),
  );
  const restoreKey = buildCurrentRouteRestoreKey();
  useWorkspaceListReturnRestore({
    restoreKey,
    isReady: !isPending && items.length > 0,
    getScrollContainer: () => scrollViewportRef.current,
    getItemElement: (id) =>
      scrollViewportRef.current?.querySelector<HTMLElement>(`[data-testid="highlight-doc-link-${id}"]`) ??
      null,
  });
  const {
    selectedItems,
    toggleSelect,
    handleOpenTarget,
    handleCopySelectedMarkdown,
    handleCopySourcedMarkdown,
    handleExportSelected,
  } = useCommentsFeedSelection({
      items,
      selectedIds,
      setSelectedIds,
      onBeforeOpenTarget: (item) => {
        recordWorkspaceListSnapshot(restoreKey, {
          scrollTop: scrollViewportRef.current?.scrollTop ?? 0,
          anchorId: item.id,
        });
      },
      onOpenDocument,
      onOpenProject,
      onOpenTasks,
    });
  const handleExportFiltered = useCallback(() => {
    if (items.length === 0) return;
    openContextPackExport(
      buildHighlightsContextPackExportRequest({
        t,
        commentIds: items.map((item) => item.id),
        selectedCommentIds: new Set(),
      }),
    );
  }, [items, openContextPackExport, t]);
  const handleResetFilters = useCallback(() => {
    setSearchText("");
    setStatusFilter("all");
    setColorFilter(null);
  }, [setColorFilter, setSearchText, setStatusFilter]);
  const hasActiveFilters =
    statusFilter !== COMMENT_STATUS_FILTERS.byKey.All || colorFilter !== null || searchText.trim().length > 0;
  const onSummaryChangeRef = useRef(onSummaryChange);
  const handleResetFiltersRef = useRef(handleResetFilters);
  const handleExportFilteredRef = useRef(handleExportFiltered);
  useEffect(() => {
    onSummaryChangeRef.current = onSummaryChange;
    handleResetFiltersRef.current = handleResetFilters;
    handleExportFilteredRef.current = handleExportFiltered;
  });
  const stableResetFilters = useCallback(() => {
    handleResetFiltersRef.current();
  }, []);
  const stableExportContextPack = useCallback(() => {
    handleExportFilteredRef.current();
  }, []);
  useEffect(() => {
    onSummaryChangeRef.current?.({
      total,
      loadedCount: items.length,
      hasFilters: hasActiveFilters,
      onResetFilters: stableResetFilters,
      onExportContextPack: stableExportContextPack,
    });
  }, [hasActiveFilters, items.length, stableExportContextPack, stableResetFilters, total]);
  useEffect(
    () => () => {
      onSummaryChangeRef.current?.(null);
    },
    [],
  );
  const insertHighlight = useLibraryHighlightInsert({
    selectedItems,
    onInserted: () => setSelectedIds(new Set()),
    canWrite: canWriteInsert,
    writableSpaceIds,
  });
  const quotingId = quoteToDailyMutation.isPending ? (quoteToDailyMutation.variables?.id ?? null) : null;
  const convertingHighlightId = highlightToTask.isPending ? (highlightToTask.pendingId ?? null) : null;
  const handleConvertToTask = useCallback(
    (item: EntityCommentListItem) => {
      void highlightToTask.convert(item);
    },
    [highlightToTask],
  );

  return (
    <div className="flex h-full min-h-0 flex-col bg-background" data-testid="library-highlights-feed">
      <HighlightsToolbar
        actionsSlot={
          <Button
            data-testid="highlights-export-context-pack-btn"
            disabled={items.length === 0}
            onClick={handleExportFiltered}
            size="xs"
            type="button"
            variant="outline"
          >
            <SparklesIcon className="size-3.5 text-primary" />
            <span>{t("connect.packExportHighlightFilterLabel", { count: items.length })}</span>
          </Button>
        }
        colorCounts={colorCounts}
        colorFilter={colorFilter}
        onColorFilterChange={setColorFilter}
        onSearchTextChange={setSearchText}
        onStatusFilterChange={setStatusFilter}
        searchText={searchText}
        statusFilter={statusFilter}
        total={total}
      />
      <ScrollArea className="min-h-0 flex-1" lockAxis="x" scrollFade viewportRef={scrollViewportRef}>
        <div className="mx-auto flex w-full max-w-4xl flex-col gap-3 p-4 lg:p-6">
          <HighlightsFeedBody canResetFilters={canResetFilters} convertingHighlightId={convertingHighlightId} isError={isError} isPending={isPending} isReadOnly={isReadOnly} items={items} onConvertToTask={handleConvertToTask} onOpenTarget={handleOpenTarget} onQuoteToDaily={(target) => quoteToDailyMutation.mutate(target)} onReopen={reopenComment} onResetFilters={handleResetFilters} onResolve={resolveComment} onRetry={refetch} onToggleSelect={toggleSelect} quotingId={quotingId} selectedIds={selectedIds} spaceById={spaceById} />
        </div>
      </ScrollArea>
      <HighlightsBulkBar
        canInsert={canWriteInsert}
        onClear={() => setSelectedIds(new Set())}
        onCopy={() => void handleCopySelectedMarkdown()}
        onCopySourced={() => void handleCopySourcedMarkdown()}
        onExportContextPack={handleExportSelected}
        onOpenInsert={insertHighlight.openDialog}
        selectedCount={selectedItems.length}
      />
      <HighlightsInsertDialog
        inserting={insertHighlight.inserting}
        onConfirm={() => void insertHighlight.handleInsert()}
        onOpenChange={insertHighlight.handleOpenChange}
        onSearchTextChange={insertHighlight.setSearchText}
        onSelectTarget={(docId) => insertHighlight.setTargetDocId(docId)}
        open={insertHighlight.open}
        searchText={insertHighlight.searchText}
        selectedCount={selectedItems.length}
        selectedItems={selectedItems}
        targetDocId={insertHighlight.targetDocId}
        targetDocs={insertHighlight.targetDocs}
      />
    </div>
  );
}
