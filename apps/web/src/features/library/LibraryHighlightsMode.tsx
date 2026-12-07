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
  const { items, total, isPending, isError, refetch, resolveHighlight, reopenHighlight } =
    useLibraryHighlightsFeed({
      activeSpaceId,
      tagFilter,
      colorFilter,
      statusFilter,
      searchText,
    });
  const quoteToDailyMutation = useQuoteHighlightToDailyMutation();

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
    const byDoc = new Map<string, WorkspaceHighlightItem[]>();
    for (const item of selectedItems) {
      const list = byDoc.get(item.documentId) ?? [];
      list.push(item);
      byDoc.set(item.documentId, list);
    }
    const sections = [...byDoc.values()].map((docItems) =>
      formatHighlightsReviewMarkdown({
        docTitle: docItems[0]?.documentTitle ?? t("common.untitled"),
        items: docItems.map((highlight) => ({ highlight })),
        locale,
      }),
    );
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      try {
        await navigator.clipboard.writeText(sections.join("\n\n---\n\n"));
        inkadeNotifier.success(t("library.highlightsCopiedToast", { count: selectedItems.length }));
      } catch (err) {
        inkadeNotifier.error(t("controlUi.copyFailed"), err);
      }
    }
  }, [i18n.language, selectedItems, t]);

  const handleSynthesizeSelected = useCallback(() => {
    if (selectedItems.length === 0) return;
    const docIds = [...new Set(selectedItems.map((item) => item.documentId))];
    useWorkspaceShellStore.getState().openAskWithScope({
      contextMode: "documents",
      selectedDocIds: docIds,
      highlightIds: selectedItems.map((item) => asHighlightId(item.id)),
      strictGrounded: true,
    });
  }, [selectedItems]);

  const quotingId = quoteToDailyMutation.isPending ? quoteToDailyMutation.variables?.id : null;

  return (
    <div
      className="flex h-full min-h-0 flex-col bg-background"
      data-testid="library-highlights-feed"
    >
      <HighlightsToolbar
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
          {isPending ? (
            <div className="flex flex-col gap-3">
              {Array.from({ length: 4 }).map((_, idx) => (
                <div className="rounded-xl border border-border bg-card p-4" key={idx}>
                  <Skeleton className="mb-2 h-4 w-3/4" />
                  <Skeleton className="h-3 w-1/2" />
                </div>
              ))}
            </div>
          ) : isError && items.length === 0 ? (
            <LibraryErrorState onRetry={refetch} />
          ) : items.length === 0 ? (
            <Empty className="rounded-xl border border-dashed py-14">
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <BookmarkIcon />
                </EmptyMedia>
                <EmptyTitle>{t("library.highlightsEmptyTitle")}</EmptyTitle>
                <EmptyDescription>{t("library.highlightsEmptyDesc")}</EmptyDescription>
              </EmptyHeader>
            </Empty>
          ) : (
            items.map((item) => (
              <HighlightFeedCard
                isQuoting={quotingId === item.id}
                isReadOnly={isReadOnly}
                isSelected={selectedIds.has(item.id)}
                item={item}
                key={item.id}
                onOpenDocument={onOpenDocument}
                onQuoteToDaily={(target) => quoteToDailyMutation.mutate(target)}
                onReopen={(highlightId, documentId) =>
                  reopenHighlight({ highlightId, documentId })
                }
                onResolve={(highlightId, documentId) =>
                  resolveHighlight({ highlightId, documentId })
                }
                onToggleSelect={toggleSelect}
                space={spaceById.get(item.spaceId)}
              />
            ))
          )}
        </div>
      </ScrollArea>

      {selectedItems.length > 0 && (
        <FloatingBulkActionBar
          clearLabel={t("library.clearSelection")}
          onClear={() => setSelectedIds(new Set())}
          selectedLabel={t("library.highlightsSelectedCount", { count: selectedItems.length })}
          testId="highlights-bulk-bar"
        >
          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              data-testid="highlights-bulk-ask-btn"
              onClick={handleSynthesizeSelected}
              size="xs"
              type="button"
              variant="outline"
            >
              <SparklesIcon className="size-3.5 text-primary" />
              <span>{t("library.highlightsBulkAsk", { count: selectedItems.length })}</span>
            </Button>
            <Button
              data-testid="highlights-bulk-copy-btn"
              onClick={() => void handleCopySelectedMarkdown()}
              size="xs"
              type="button"
              variant="ghost"
            >
              <CopyIcon className="size-3.5" />
              <span>{t("library.highlightsBulkCopy")}</span>
            </Button>
          </div>
        </FloatingBulkActionBar>
      )}
    </div>
  );
}
