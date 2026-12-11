import {
  asHighlightId,
  formatHighlightsReviewMarkdown,
  type DocumentId,
  type HighlightColor,
  type HighlightId,
  type Space,
  type SpaceId,
  type WorkspaceHighlightItem,
} from "@inkade/core";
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
import { useQuoteHighlightToDailyMutation } from "./hooks/useLibraryExtrasMutations.ts";
import { useLibraryHighlightsFeed } from "./hooks/useLibraryHighlightsFeed.ts";

export interface LibraryHighlightsModeProps {
  readonly activeSpaceId?: SpaceId | undefined;
  readonly tagFilter?: string | null | undefined;
  readonly spaces: readonly Space[];
  readonly isReadOnly: boolean;
  readonly onOpenDocument: (
    docId: DocumentId,
    options?: { readonly highlightId?: HighlightId },
  ) => void;
}

function buildHighlightsReviewMarkdown(
  selectedItems: readonly WorkspaceHighlightItem[],
  locale: "zh-CN" | "en-US",
  untitledFallback: string,
): string {
  const byDoc = new Map<string, WorkspaceHighlightItem[]>();
  for (const item of selectedItems) {
    const list = byDoc.get(item.documentId) ?? [];
    list.push(item);
    byDoc.set(item.documentId, list);
  }
  return [...byDoc.values()]
    .map((docItems) =>
      formatHighlightsReviewMarkdown({
        docTitle: docItems[0]?.documentTitle ?? untitledFallback,
        items: docItems.map((highlight) => ({ highlight })),
        locale,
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
  onOpenDocument,
  onQuoteToDaily,
  onReopen,
  onResolve,
  onToggleSelect,
}: {
  readonly items: readonly WorkspaceHighlightItem[];
  readonly isPending: boolean;
  readonly isError: boolean;
  readonly quotingId: HighlightId | null;
  readonly isReadOnly: boolean;
  readonly selectedIds: ReadonlySet<HighlightId>;
  readonly spaceById: ReadonlyMap<SpaceId, Space>;
  readonly canResetFilters: boolean;
  readonly onResetFilters: () => void;
  readonly onRetry: () => void;
  readonly onOpenDocument: LibraryHighlightsModeProps["onOpenDocument"];
  readonly onQuoteToDaily: (item: WorkspaceHighlightItem) => void;
  readonly onReopen: (highlightId: HighlightId, documentId: DocumentId) => void;
  readonly onResolve: (highlightId: HighlightId, documentId: DocumentId) => void;
  readonly onToggleSelect: (id: HighlightId) => void;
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
          onOpenDocument={onOpenDocument}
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

export function LibraryHighlightsMode({
  activeSpaceId,
  tagFilter,
  spaces,
  isReadOnly,
  onOpenDocument,
}: LibraryHighlightsModeProps): React.ReactElement {
  const { t, i18n } = useInkadeTranslation();
  const [searchText, setSearchText] = useState("");
  const [statusFilter, setStatusFilter] = useState<"all" | "open" | "resolved">("all");
  const [colorFilter, setColorFilter] = useState<HighlightColor | null>(null);
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<HighlightId>>(() => new Set());

  const spaceById = useMemo(() => new Map(spaces.map((s) => [s.id, s])), [spaces]);
  const { items, total, colorCounts, isPending, isError, refetch, resolveHighlight, reopenHighlight } =
    useLibraryHighlightsFeed({ activeSpaceId, tagFilter, colorFilter, statusFilter, searchText });
  const quoteToDailyMutation = useQuoteHighlightToDailyMutation();
  const emptyKind = resolveEmptyKind({
    hasData: items.length > 0,
    hasFilters: statusFilter !== "all" || colorFilter !== null,
    hasQuery: searchText.trim().length > 0,
  });
  const canResetFilters = canResetEmptyKind(emptyKind);
  const handleResetFilters = useCallback(() => {
    setSearchText("");
    setStatusFilter("all");
    setColorFilter(null);
  }, []);

  const selectedItems = useMemo(
    () => items.filter((item) => selectedIds.has(item.id)),
    [items, selectedIds],
  );
  const toggleSelect = useCallback((id: HighlightId) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const handleCopySelectedMarkdown = useCallback(async () => {
    if (selectedItems.length === 0) return;
    const locale: "zh-CN" | "en-US" = i18n.language.startsWith("en") ? "en-US" : "zh-CN";
    const markdown = buildHighlightsReviewMarkdown(selectedItems, locale, t("common.untitled"));
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      try {
        await navigator.clipboard.writeText(markdown);
        inkadeNotifier.success(t("library.highlightsCopiedToast", { count: selectedItems.length }));
      } catch (err) {
        inkadeNotifier.error(t("controlUi.copyFailed"), err);
      }
    }
  }, [i18n.language, selectedItems, t]);

  const handleSynthesizeSelected = useCallback(() => {
    if (selectedItems.length === 0) return;
    useWorkspaceShellStore.getState().openAskWithScope({
      contextMode: "documents",
      selectedDocIds: [...new Set(selectedItems.map((item) => item.documentId))],
      highlightIds: selectedItems.map((item) => asHighlightId(item.id)),
      strictGrounded: true,
    });
  }, [selectedItems]);

  const quotingId = quoteToDailyMutation.isPending ? (quoteToDailyMutation.variables?.id ?? null) : null;

  return (
    <div
      className="flex h-full min-h-0 flex-col bg-background"
      data-testid="library-highlights-feed"
    >
      <HighlightsToolbar
        colorCounts={colorCounts}
        colorFilter={colorFilter}
        onColorFilterChange={setColorFilter}
        onSearchTextChange={setSearchText}
        onStatusFilterChange={setStatusFilter}
        searchText={searchText}
        statusFilter={statusFilter}
        total={total}
      />

      <ScrollArea className="min-h-0 flex-1">
        <div className="mx-auto flex w-full max-w-4xl flex-col gap-3 p-4 lg:p-6">
          <HighlightsFeedBody
            canResetFilters={canResetFilters}
            isError={isError}
            isPending={isPending}
            isReadOnly={isReadOnly}
            items={items}
            onOpenDocument={onOpenDocument}
            onQuoteToDaily={(target) => quoteToDailyMutation.mutate(target)}
            onReopen={(highlightId, documentId) => reopenHighlight({ highlightId, documentId })}
            onResetFilters={handleResetFilters}
            onResolve={(highlightId, documentId) => resolveHighlight({ highlightId, documentId })}
            onRetry={refetch}
            onToggleSelect={toggleSelect}
            quotingId={quotingId}
            selectedIds={selectedIds}
            spaceById={spaceById}
          />
        </div>
      </ScrollArea>

      <HighlightsBulkBar
        onClear={() => setSelectedIds(new Set())}
        onCopy={() => void handleCopySelectedMarkdown()}
        onSynthesize={handleSynthesizeSelected}
        selectedCount={selectedItems.length}
      />
    </div>
  );
}
