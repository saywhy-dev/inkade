import {
  asHighlightId,
  formatHighlightsReviewMarkdown,
  HIGHLIGHT_COLORS,
  todayLocalDateString,
  type DocumentId,
  type HighlightColor,
  type HighlightId,
  type Space,
  type SpaceId,
  type WorkspaceHighlightItem,
} from "@inkade/core";
import { InkadeRichText } from "@inkade/editor/render";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeQueryKeys } from "@inkade/sdk";
import {
  useInkadeClient,
  useReopenHighlightMutation,
  useResolveHighlightMutation,
} from "@inkade/sdk/react";
import {
  Badge,
  Button,
  Checkbox,
  cn,
  DocumentKindIcon,
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
  FloatingBulkActionBar,
  Input,
  ScrollArea,
  SegmentedControl,
  SegmentedControlItem,
  Skeleton,
  SpaceIcon,
} from "@inkade/ui";
import { BookmarkIcon } from "@solar-icons/react/linear/bookmark";
import { CheckCircleIcon } from "@solar-icons/react/linear/check-circle";
import { CopyIcon } from "@solar-icons/react/linear/copy";
import { MagnifierIcon } from "@solar-icons/react/linear/magnifier";
import { QuoteIcon } from "@solar-icons/react/linear/quote";
import { RotateAnticlockwiseIcon } from "@solar-icons/react/linear/rotate-anticlockwise";
import { SparklesIcon } from "@solar-icons/react/linear/sparkles";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type React from "react";
import { useCallback, useMemo, useState } from "react";
import { inkadeNotifier } from "../shell/notifier.ts";
import { useWorkspaceShellStore } from "../shell/workspace-shell-store.ts";

const COLOR_DOT_CLASSES: Readonly<Record<HighlightColor, string>> = {
  amber: "bg-amber-400 border-amber-500",
  emerald: "bg-emerald-400 border-emerald-500",
  blue: "bg-sky-400 border-sky-500",
  rose: "bg-rose-400 border-rose-500",
};

export interface LibraryHighlightsModeProps {
  readonly activeSpaceId?: SpaceId | undefined;
  readonly tagFilter?: string | null | undefined;
  readonly spaces: readonly Space[];
  readonly isReadOnly: boolean;
  readonly onOpenDocument: (docId: DocumentId, options?: { readonly highlightId?: HighlightId }) => void;
}

export function LibraryHighlightsMode({
  activeSpaceId,
  tagFilter,
  spaces,
  isReadOnly,
  onOpenDocument,
}: LibraryHighlightsModeProps): React.ReactElement {
  const { t, i18n } = useInkadeTranslation();
  const client = useInkadeClient();
  const queryClient = useQueryClient();
  const [searchText, setSearchText] = useState("");
  const [statusFilter, setStatusFilter] = useState<"all" | "open" | "resolved">("all");
  const [colorFilter, setColorFilter] = useState<HighlightColor | null>(null);
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<HighlightId>>(() => new Set());
  const [quotingId, setQuotingId] = useState<HighlightId | null>(null);

  const spaceById = useMemo(() => new Map(spaces.map((s) => [s.id, s])), [spaces]);
  const queryParams = useMemo(
    () => ({
      ...(activeSpaceId ? { spaceId: activeSpaceId } : {}),
      ...(tagFilter ? { tag: tagFilter } : {}),
      ...(colorFilter ? { color: colorFilter } : {}),
      ...(statusFilter !== "all" ? { status: statusFilter } : {}),
      ...(searchText.trim() ? { query: searchText.trim() } : {}),
      limit: 100,
    }),
    [activeSpaceId, colorFilter, searchText, statusFilter, tagFilter],
  );

  const highlightsQuery = useQuery({
    queryKey: [...inkadeQueryKeys.all, "workspace-highlights", queryParams],
    queryFn: () => client.highlights.listAll(queryParams),
  });

  const resolveMutation = useResolveHighlightMutation({
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: [...inkadeQueryKeys.all, "workspace-highlights"] });
      inkadeNotifier.success(t("document.threadResolved"));
    },
    onError: (err) => inkadeNotifier.error(t("document.highlightFailed"), err),
  });

  const reopenMutation = useReopenHighlightMutation({
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: [...inkadeQueryKeys.all, "workspace-highlights"] });
      inkadeNotifier.success(t("document.threadReopened"));
    },
    onError: (err) => inkadeNotifier.error(t("document.highlightFailed"), err),
  });

  const items = useMemo(() => highlightsQuery.data?.highlights ?? [], [highlightsQuery.data?.highlights]);
  const total = highlightsQuery.data?.total ?? 0;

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

  const handleQuoteToDaily = useCallback(
    async (item: WorkspaceHighlightItem) => {
      setQuotingId(item.id);
      try {
        const today = todayLocalDateString();
        const daily = await client.documents.getDaily(today);
        const md = `> ${item.quote.trim()}\n— [[${item.documentTitle}]]${item.noteMarkdown.trim() ? `\n\n${item.noteMarkdown.trim()}` : ""}`;
        await client.outlineNodes.create({
          documentId: daily.document.id,
          parentNodeId: null,
          contentMarkdown: md,
        });
        void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.dailyOutline(today) });
        inkadeNotifier.success(t("document.excerptedToDaily"), today);
      } catch (err) {
        inkadeNotifier.error(t("document.excerptFailed"), err);
      } finally {
        setQuotingId(null);
      }
    },
    [client.documents, client.outlineNodes, queryClient, t],
  );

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
      } catch {
        // Ignore clipboard permission denials in restricted browser contexts.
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

  return (
    <div className="flex h-full min-h-0 flex-col bg-background" data-testid="library-highlights-feed">
      <div className="flex flex-wrap items-center gap-2 border-b border-[var(--inkade-divider)] px-4 py-2.5 lg:px-6">
        <Input
          className="min-w-44 flex-1 sm:max-w-72"
          data-testid="highlights-feed-search"
          onChange={(e) => setSearchText(e.target.value)}
          placeholder={t("library.highlightsSearchPlaceholder")}
          size="sm"
          startAddon={<MagnifierIcon />}
          value={searchText}
        />

        <SegmentedControl size="sm">
          {(["all", "open", "resolved"] as const).map((st) => (
            <SegmentedControlItem
              key={st}
              onClick={() => setStatusFilter(st)}
              pressed={statusFilter === st}
            >
              {st === "all"
                ? t("reader.commentFilterAll")
                : st === "open"
                  ? t("reader.commentFilterOpen")
                  : t("reader.commentFilterResolved")}
            </SegmentedControlItem>
          ))}
        </SegmentedControl>

        <div className="flex items-center gap-1.5">
          {HIGHLIGHT_COLORS.map((color) => {
            const active = colorFilter === color;
            return (
              <button
                aria-label={color}
                aria-pressed={active}
                className={cn(
                  "size-4 cursor-pointer rounded-full border transition-transform",
                  COLOR_DOT_CLASSES[color],
                  active ? "scale-110 ring-2 ring-foreground/60 ring-offset-1" : "opacity-65 hover:opacity-100",
                )}
                data-testid={`highlights-color-${color}`}
                key={color}
                onClick={() => setColorFilter(active ? null : color)}
                type="button"
              />
            );
          })}
        </div>

        <span className="ml-auto font-mono text-xs text-muted-foreground tabular-nums">
          {t("library.highlightsCountLabel", { count: total })}
        </span>
      </div>

      <ScrollArea className="min-h-0 flex-1">
        <div className="mx-auto flex w-full max-w-4xl flex-col gap-3 px-4 py-4 pb-20 lg:px-6">
          {highlightsQuery.isPending ? (
            <div className="flex flex-col gap-3">
              {[0, 1, 2].map((idx) => (
                <div className="rounded-xl border border-border bg-card p-4" key={idx}>
                  <Skeleton className="mb-2 h-4 w-3/4" />
                  <Skeleton className="h-3 w-1/2" />
                </div>
              ))}
            </div>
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
            items.map((item) => {
              const space = spaceById.get(item.spaceId);
              const isSelected = selectedIds.has(item.id);
              const isResolved = item.status === "resolved";
              return (
                <article
                  className={cn(
                    "flex flex-col gap-2.5 rounded-xl border border-border bg-card p-3.5 transition-colors",
                    isSelected && "ring-2 ring-primary/40",
                    isResolved && "opacity-75",
                  )}
                  data-testid={`highlight-feed-card-${item.id}`}
                  key={item.id}
                >
                  <div className="flex items-start gap-2.5">
                    <Checkbox
                      aria-label={t("library.highlightsSelectAria")}
                      checked={isSelected}
                      className="mt-0.5"
                      onCheckedChange={() => toggleSelect(item.id)}
                    />
                    <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                      <blockquote className="flex items-start gap-2 text-sm leading-relaxed text-foreground">
                        <span
                          aria-hidden="true"
                          className={cn(
                            "mt-2 size-2 shrink-0 rounded-full border",
                            COLOR_DOT_CLASSES[item.color],
                          )}
                        />
                        <span className="min-w-0 flex-1">{item.quote}</span>
                      </blockquote>
                      {item.noteMarkdown.trim() ? (
                        <div className="rounded-md bg-muted/40 px-2.5 py-1.5 text-xs text-foreground/90">
                          <InkadeRichText compact markdown={item.noteMarkdown} />
                        </div>
                      ) : null}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/50 pt-2 text-xs">
                    <div className="flex min-w-0 flex-wrap items-center gap-2">
                      <button
                        className="inline-flex min-w-0 cursor-pointer items-center gap-1.5 font-medium text-foreground/85 transition-colors hover:text-primary"
                        onClick={() => onOpenDocument(item.documentId, { highlightId: item.id })}
                        type="button"
                      >
                        <DocumentKindIcon kind={item.documentKind} size="xs" />
                        <span className="max-w-64 truncate">{item.documentTitle}</span>
                      </button>
                      {space ? (
                        <span className="inline-flex items-center gap-1 text-[11px] text-muted-foreground">
                          <SpaceIcon color={space.color} icon={space.icon} size="xs" />
                          <span className="max-w-28 truncate">{space.name}</span>
                        </span>
                      ) : null}
                      {isResolved ? (
                        <Badge size="sm" variant="secondary">
                          {t("reader.commentResolvedBadge")}
                        </Badge>
                      ) : null}
                    </div>

                    <div className="flex shrink-0 items-center gap-1">
                      {!isReadOnly && (
                        <Button
                          disabled={quotingId === item.id}
                          onClick={() => void handleQuoteToDaily(item)}
                          size="xs"
                          type="button"
                          variant="ghost"
                        >
                          <QuoteIcon className="size-3" />
                          <span>{t("daily.serendipityQuoteToToday")}</span>
                        </Button>
                      )}
                      {!isReadOnly && !isResolved && (
                        <Button
                          aria-label={t("reader.resolveThread")}
                          onClick={() =>
                            resolveMutation.mutate({
                              highlightId: item.id,
                              documentId: item.documentId,
                            })
                          }
                          size="icon-xs"
                          title={t("reader.resolveThread")}
                          type="button"
                          variant="ghost"
                        >
                          <CheckCircleIcon className="size-3.5" />
                        </Button>
                      )}
                      {!isReadOnly && isResolved && (
                        <Button
                          aria-label={t("reader.reopenThread")}
                          onClick={() =>
                            reopenMutation.mutate({
                              highlightId: item.id,
                              documentId: item.documentId,
                            })
                          }
                          size="icon-xs"
                          title={t("reader.reopenThread")}
                          type="button"
                          variant="ghost"
                        >
                          <RotateAnticlockwiseIcon className="size-3.5" />
                        </Button>
                      )}
                    </div>
                  </div>
                </article>
              );
            })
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
