import {
  asDocumentId,
  asProjectId,
  type CommentColor,
  type DocumentId,
  type EntityCommentId,
  type EntityCommentListItem,
  type EntityType,
  type ProjectId,
  type Space,
  type SpaceId,
} from "@inkade/core";
import { formatCommentsReviewMarkdown } from "@inkade/editor/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Button,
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
import { BookmarkIcon, CopyIcon, SparklesIcon } from "@inkade/ui/icons";
import type React from "react";
import { useCallback, useMemo, useState } from "react";
import { canResetEmptyKind, resolveEmptyKind } from "../shell/empty-state-resolver.ts";
import { inkadeNotifier } from "../shell/notifier.ts";
import { useWorkspaceShellStore } from "../shell/workspace-shell-store.ts";
import { HighlightFeedCard } from "./components/HighlightFeedCard.tsx";
import { HighlightsToolbar } from "./components/HighlightsToolbar.tsx";
import { LibraryErrorState } from "./components/LibraryStatusWidgets.tsx";
import { useQuoteCommentToDailyMutation } from "./hooks/useLibraryExtrasMutations.ts";
import { useLibraryHighlightsFeed } from "./hooks/useLibraryHighlightsFeed.ts";

export interface LibraryHighlightsModeProps {
  readonly activeSpaceId?: SpaceId | undefined;
  readonly tagFilter?: string | null | undefined;
  readonly spaces: readonly Space[];
  readonly isReadOnly: boolean;
  readonly onOpenDocument: (
    docId: DocumentId,
    options?: { readonly commentId?: EntityCommentId },
  ) => void;
  readonly onOpenProject?: ((projectId: ProjectId) => void) | undefined;
  readonly onOpenTasks?: (() => void) | undefined;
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
  isReadOnly,
  selectedIds,
  spaceById,
  canResetFilters,
  onResetFilters,
  onRetry,
  onOpenTarget,
  onQuoteToDaily,
  onReopen,
  onResolve,
  onToggleSelect,
}: {
  readonly items: readonly EntityCommentListItem[];
  readonly isPending: boolean;
  readonly isError: boolean;
  readonly quotingId: EntityCommentId | null;
  readonly isReadOnly: boolean;
  readonly selectedIds: ReadonlySet<EntityCommentId>;
  readonly spaceById: ReadonlyMap<SpaceId, Space>;
  readonly canResetFilters: boolean;
  readonly onResetFilters: () => void;
  readonly onRetry: () => void;
  readonly onOpenTarget: (item: EntityCommentListItem) => void;
  readonly onQuoteToDaily: (item: EntityCommentListItem) => void;
  readonly onReopen: (commentId: EntityCommentId, targetType: EntityType, targetId: string) => void;
  readonly onResolve: (commentId: EntityCommentId, targetType: EntityType, targetId: string) => void;
  readonly onToggleSelect: (id: EntityCommentId) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();

  if (isPending) {
    return (
      <div className="flex flex-col gap-3">
        {Array.from({ length: 4 }).map((_, idx) => (
          <div className="rounded-xl border border-border bg-card p-4" key={idx}>
            <Skeleton className="mb-2 h-4 w-3/4" />
            <Skeleton className="h-3 w-1/2" />
          </div>
        ))}
      </div>
    );
  }
  if (isError && items.length === 0) return <LibraryErrorState onRetry={onRetry} />;
  if (items.length === 0) {
    return (
      <Empty className="rounded-xl border border-dashed py-14">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <BookmarkIcon />
          </EmptyMedia>
          <EmptyTitle>{t("library.highlightsEmptyTitle")}</EmptyTitle>
          <EmptyDescription>{t("library.highlightsEmptyDesc")}</EmptyDescription>
        </EmptyHeader>
        {canResetFilters ? (
          <EmptyContent>
            <Button onClick={onResetFilters} size="sm" type="button" variant="outline">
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
          isQuoting={quotingId === item.id}
          isReadOnly={isReadOnly}
          isSelected={selectedIds.has(item.id)}
          item={item}
          key={item.id}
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
  onClear,
  onSynthesize,
  onCopy,
}: {
  readonly selectedCount: number;
  readonly onClear: () => void;
  readonly onSynthesize: () => void;
  readonly onCopy: () => void;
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
          data-testid="highlights-bulk-ask-btn"
          onClick={onSynthesize}
          size="xs"
          type="button"
          variant="outline"
        >
          <SparklesIcon className="size-3.5 text-primary" />
          <span>{t("library.highlightsBulkAsk", { count: selectedCount })}</span>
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
      </div>
    </FloatingBulkActionBar>
  );
}

function useCommentsFeedSelection({
  items,
  selectedIds,
  setSelectedIds,
  onOpenDocument,
  onOpenProject,
  onOpenTasks,
}: {
  readonly items: readonly EntityCommentListItem[];
  readonly selectedIds: ReadonlySet<EntityCommentId>;
  readonly setSelectedIds: React.Dispatch<React.SetStateAction<ReadonlySet<EntityCommentId>>>;
  readonly onOpenDocument: LibraryHighlightsModeProps["onOpenDocument"];
  readonly onOpenProject?: ((projectId: ProjectId) => void) | undefined;
  readonly onOpenTasks?: (() => void) | undefined;
}) {
  const { t } = useInkadeTranslation();
  const selectedItems = useMemo(() => items.filter((item) => selectedIds.has(item.id)), [items, selectedIds]);
  const toggleSelect = useCallback((id: EntityCommentId) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, [setSelectedIds]);
  const handleOpenTarget = useCallback((item: EntityCommentListItem) => {
    if (item.targetType === "document") onOpenDocument(asDocumentId(item.targetId), { commentId: item.id });
    else if (item.targetType === "project") onOpenProject?.(asProjectId(item.targetId));
    else if (item.targetType === "task") onOpenTasks?.();
  }, [onOpenDocument, onOpenProject, onOpenTasks]);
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
  const handleSynthesizeSelected = useCallback(() => {
    if (selectedItems.length === 0) return;
    const selectedDocIds = [...new Set(selectedItems.filter((item) => item.targetType === "document").map((item) => asDocumentId(item.targetId)))];
    useWorkspaceShellStore.getState().openAskWithScope({
      contextMode: "entities",
      selectedDocIds,
      commentIds: selectedItems.map((item) => item.id),
      strictGrounded: true,
    });
  }, [selectedItems]);
  return { selectedItems, toggleSelect, handleOpenTarget, handleCopySelectedMarkdown, handleSynthesizeSelected };
}

export function LibraryHighlightsMode({
  activeSpaceId,
  tagFilter,
  spaces,
  isReadOnly,
  onOpenDocument,
  onOpenProject,
  onOpenTasks,
}: LibraryHighlightsModeProps): React.ReactElement {
  const [searchText, setSearchText] = useState("");
  const [statusFilter, setStatusFilter] = useState<"all" | "open" | "resolved">("all");
  const [colorFilter, setColorFilter] = useState<CommentColor | null>(null);
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<EntityCommentId>>(() => new Set());

  const spaceById = useMemo(() => new Map(spaces.map((s) => [s.id, s])), [spaces]);
  const { items, total, colorCounts, isPending, isError, refetch, resolveComment, reopenComment } =
    useLibraryHighlightsFeed({ activeSpaceId, tagFilter, colorFilter, statusFilter, searchText });
  const quoteToDailyMutation = useQuoteCommentToDailyMutation();
  const canResetFilters = canResetEmptyKind(
    resolveEmptyKind({ hasData: items.length > 0, hasFilters: statusFilter !== "all" || colorFilter !== null, hasQuery: searchText.trim().length > 0 }),
  );
  const { selectedItems, toggleSelect, handleOpenTarget, handleCopySelectedMarkdown, handleSynthesizeSelected } =
    useCommentsFeedSelection({ items, selectedIds, setSelectedIds, onOpenDocument, onOpenProject, onOpenTasks });
  const quotingId = quoteToDailyMutation.isPending ? (quoteToDailyMutation.variables?.id ?? null) : null;

  return (
    <div className="flex h-full min-h-0 flex-col bg-background" data-testid="library-highlights-feed">
      <HighlightsToolbar colorCounts={colorCounts} colorFilter={colorFilter} onColorFilterChange={setColorFilter} onSearchTextChange={setSearchText} onStatusFilterChange={setStatusFilter} searchText={searchText} statusFilter={statusFilter} total={total} />
      <ScrollArea className="min-h-0 flex-1">
        <div className="mx-auto flex w-full max-w-4xl flex-col gap-3 p-4 lg:p-6">
          <HighlightsFeedBody canResetFilters={canResetFilters} isError={isError} isPending={isPending} isReadOnly={isReadOnly} items={items} onOpenTarget={handleOpenTarget} onQuoteToDaily={(target) => quoteToDailyMutation.mutate(target)} onReopen={reopenComment} onResetFilters={() => { setSearchText(""); setStatusFilter("all"); setColorFilter(null); }} onResolve={resolveComment} onRetry={refetch} onToggleSelect={toggleSelect} quotingId={quotingId} selectedIds={selectedIds} spaceById={spaceById} />
        </div>
      </ScrollArea>
      <HighlightsBulkBar onClear={() => setSelectedIds(new Set())} onCopy={() => void handleCopySelectedMarkdown()} onSynthesize={handleSynthesizeSelected} selectedCount={selectedItems.length} />
    </div>
  );
}
