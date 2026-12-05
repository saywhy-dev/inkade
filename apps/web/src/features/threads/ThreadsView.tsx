import { ADE_STATUS_META, formatAdeKindLabel } from "@inkade/editor/core";
import {
  Badge,
  Button,
  cn,
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
  HostBrandIcon,
  Input,
  Popover,
  PopoverPopup,
  PopoverTrigger,
  ScrollArea,
  SegmentedControl,
  SegmentedControlItem,
  Skeleton,
} from "@inkade/ui";
import { ConflictRadarBanner } from "../agents/ConflictRadarBanner.tsx";
import { deriveBindingAttention } from "../inbox/inbox-engine.ts";
import type { AdeThreadBinding, ThreadBindingId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { ArrowLeftIcon } from "@solar-icons/react/linear/arrow-left";
import { ChatSquareCodeIcon } from "@solar-icons/react/linear/chat-square-code";
import { FilterIcon } from "@solar-icons/react/linear/filter";
import { MagnifierIcon } from "@solar-icons/react/linear/magnifier";
import { WorkspaceLayout } from "../../components/shell/WorkspaceLayout.tsx";
import { formatTimestamp } from "../shell/dates.ts";
import { resolveWidthContainerClass } from "../shell/geometry.ts";
import {
  MasterListBody,
  MasterListGroupHeader,
  MasterListPane,
  MasterListRow,
} from "../shell/MasterListPane.tsx";
import { useListVirtualizer } from "../shell/use-list-virtualizer.ts";
import { ViewHeaderBar } from "../shell/ViewHeaderBar.tsx";
import { ViewDisplayPopover } from "../shell/ViewDisplayPopover.tsx";
import type React from "react";
import { useMemo, useRef, useState } from "react";
import { ThreadBindingCard } from "./ThreadBindingCard.tsx";
import { ThreadsConflictList } from "./ThreadsConflictList.tsx";
import type {
  ThreadsViewMode,
  ThreadsViewProps,
  ThreadsViewUrlState,
} from "./types.ts";
import { useThreadsWorkspace } from "./useThreadsWorkspace.ts";
import { BriefingsPanel } from "../inbox/BriefingsPanel.tsx";

export type { ThreadsViewMode, ThreadsViewProps, ThreadsViewUrlState };

type ThreadsAskView = "all" | "needs_me" | "running" | "stalled" | "failed";

type VirtualThreadRow =
  | {
      readonly kind: "group";
      readonly key: string;
      readonly title: string;
      readonly count: number;
      readonly isFirst: boolean;
    }
  | {
      readonly kind: "binding";
      readonly key: string;
      readonly binding: AdeThreadBinding;
    };

const PRIMARY_ASK_VIEWS: readonly ThreadsAskView[] = [
  "needs_me",
  "running",
  "all",
];

const SECONDARY_ASK_VIEWS: readonly ThreadsAskView[] = [
  "stalled",
  "failed",
];

function hasLiveAsk(binding: AdeThreadBinding): boolean {
  return Boolean(binding.pendingApproval && binding.pendingApproval.decision == null);
}

function matchesAskView(
  binding: AdeThreadBinding,
  view: ThreadsAskView,
  stalledIds: ReadonlySet<string>,
): boolean {
  if (view === "needs_me") return hasLiveAsk(binding);
  if (view === "running") return binding.status === "running";
  if (view === "stalled") return stalledIds.has(binding.id);
  if (view === "failed") return binding.status === "failed";
  return true;
}

export function ThreadsView(props: ThreadsViewProps = {}): React.ReactElement {
  const state = useThreadsWorkspace(props);
  const {
    t,
    updatePreferences,
    canvasWidth,
    viewMode,
    setViewMode,
    kindFilter,
    setKindFilter,
    searchText,
    setSearchText,
    setFocusedConflictDocId,
    bindingsQuery,
    availableHostKinds,
    docTitlesRecord,
    conflicts,
    filteredBindings,
  } = state;
  const [askView, setAskView] = useState<ThreadsAskView>("all");
  const [selectedId, setSelectedId] = useState<ThreadBindingId | null>(null);
  const [briefingsOpen, setBriefingsOpen] = useState(false);
  const listViewportRef = useRef<HTMLDivElement | null>(null);

  const stalledIds = useMemo(
    () =>
      new Set(
        deriveBindingAttention(filteredBindings)
          .filter((item) => item.reason === "stalled" || item.reason === "stuck")
          .map((item) => item.binding.id),
      ),
    [filteredBindings],
  );

  const askCounts = useMemo(() => {
    const counts: Record<ThreadsAskView, number> = {
      all: filteredBindings.length,
      needs_me: 0,
      running: 0,
      stalled: 0,
      failed: 0,
    };
    for (const binding of filteredBindings) {
      if (hasLiveAsk(binding)) counts.needs_me += 1;
      if (binding.status === "running") counts.running += 1;
      if (binding.status === "failed") counts.failed += 1;
      if (stalledIds.has(binding.id)) counts.stalled += 1;
    }
    return counts;
  }, [filteredBindings, stalledIds]);

  const visibleBindings = useMemo(
    () => filteredBindings.filter((binding) => matchesAskView(binding, askView, stalledIds)),
    [askView, filteredBindings, stalledIds],
  );

  const groups = useMemo(() => {
    const byDoc = new Map<string, AdeThreadBinding[]>();
    for (const binding of visibleBindings) {
      const items = byDoc.get(binding.documentId) ?? [];
      items.push(binding);
      byDoc.set(binding.documentId, items);
    }
    return [...byDoc.entries()]
      .map(([documentId, items]) => {
        const latest = items.reduce(
          (max, binding) => (binding.lastSyncedAt > max ? binding.lastSyncedAt : max),
          "",
        );
        return {
          documentId,
          title: docTitlesRecord[documentId] ?? t("threads.groupUnbound"),
          latest,
          // Asks first, then running work, then the rest; newest first inside each band.
          items: [...items].sort((a, b) => {
            const rank = (binding: AdeThreadBinding): number =>
              hasLiveAsk(binding) ? 0 : binding.status === "running" ? 1 : 2;
            const byRank = rank(a) - rank(b);
            if (byRank !== 0) return byRank;
            return a.lastSyncedAt < b.lastSyncedAt ? 1 : -1;
          }),
        };
      })
      .sort((a, b) => (a.latest < b.latest ? 1 : -1));
  }, [docTitlesRecord, t, visibleBindings]);

  const flatRows = useMemo<readonly VirtualThreadRow[]>(() => {
    const rows: VirtualThreadRow[] = [];
    groups.forEach((group, groupIndex) => {
      rows.push({
        kind: "group",
        key: `group:${group.documentId}`,
        title: group.title,
        count: group.items.length,
        isFirst: groupIndex === 0,
      });
      for (const binding of group.items) {
        rows.push({
          kind: "binding",
          key: binding.id,
          binding,
        });
      }
    });
    return rows;
  }, [groups]);

  const virtualizer = useListVirtualizer({
    count: flatRows.length,
    getScrollElement: () => listViewportRef.current,
    estimateSize: (index) => (flatRows[index]?.kind === "group" ? 28 : 54),
    overscan: 8,
    gap: 2,
    getItemKey: (index) => flatRows[index]?.key ?? index,
  });

  const selectedBinding =
    visibleBindings.find((binding) => binding.id === selectedId) ??
    [...visibleBindings].sort((a, b) => (a.lastSyncedAt < b.lastSyncedAt ? 1 : -1))[0] ??
    null;

  const askViewLabel: Readonly<Record<ThreadsAskView, string>> = {
    all: t("threads.askViewAll"),
    needs_me: t("threads.askViewNeedsMe"),
    running: t("threads.askViewRunning"),
    stalled: t("threads.askViewStalled"),
    failed: t("threads.askViewFailed"),
  };

  const header = (
    <ViewHeaderBar
      actions={
        <div className="flex items-center gap-1.5">
          <Button onClick={() => setBriefingsOpen(true)} size="sm" variant="outline">
            {t("threads.briefingsButton")}
          </Button>
          <SegmentedControl size="sm">
            <SegmentedControlItem
              onClick={() => {
                setFocusedConflictDocId(null);
                setViewMode("status");
              }}
              pressed={viewMode === "status"}
            >
              {t("agentControl.threadsModeStatus")}
            </SegmentedControlItem>
            <SegmentedControlItem
              onClick={() => {
                setFocusedConflictDocId(null);
                setViewMode("conflicts");
              }}
              pressed={viewMode === "conflicts"}
            >
              <span>{t("agentControl.threadsModeConflicts")}</span>
              {conflicts.length > 0 && (
                <Badge className="ml-1 tabular-nums" size="sm" variant="warning">
                  {conflicts.length}
                </Badge>
              )}
            </SegmentedControlItem>
          </SegmentedControl>

          {viewMode === "conflicts" ? (
            <ViewDisplayPopover
              compact
              widthControl={{
                kind: "canvas",
                value: canvasWidth,
                onChange: (next) =>
                  updatePreferences({
                    layout: {
                      workspaceCanvasWidth: next,
                    },
                  }),
              }}
            />
          ) : null}
        </div>
      }
      testId="threads-header"
      title={
        <div className="flex items-center gap-2">
          <h1 className="text-sm font-semibold tracking-tight text-foreground">
            {t("threads.title")}
          </h1>
          <Badge className="tabular-nums" size="sm" variant="secondary">
            {filteredBindings.length}
          </Badge>
        </div>
      }
    />
  );

  const virtualItems = virtualizer.getVirtualItems();

  return (
    <WorkspaceLayout header={header} paneManaged>
      <div className="flex h-full min-h-0 w-full flex-col">
        {viewMode === "conflicts" ? (
          <div
            className={cn(
              "flex min-h-0 w-full flex-1 flex-col gap-3 overflow-y-auto px-4 py-3 lg:px-6",
              resolveWidthContainerClass({ kind: "single-column", canvasWidth }),
            )}
          >
            <ThreadsConflictList state={state} />
          </div>
        ) : (
          <div
            className="flex min-h-0 w-full flex-1 flex-col md:flex-row"
            data-testid="threads-body-container"
          >
            <MasterListPane
              banners={
                conflicts.length > 0 ? (
                  <ConflictRadarBanner
                    conflicts={conflicts}
                    documentTitlesById={docTitlesRecord}
                    onCompare={(conflict) => {
                      setFocusedConflictDocId(conflict.documentId);
                      setViewMode("conflicts");
                    }}
                    onSelectBinding={(bindingId) => {
                      setSearchText("");
                      setSelectedId(bindingId as ThreadBindingId);
                    }}
                  />
                ) : undefined
              }
              defaultWidth={340}
              desktopBreakpoint="md"
              header={
                <div className="flex min-w-0 flex-1 items-center gap-1.5">
                  <Input
                    className="min-w-0 flex-1"
                    onChange={(e) => setSearchText(e.target.value)}
                    placeholder={t("threads.searchPlaceholder")}
                    size="xs"
                    startAddon={<MagnifierIcon />}
                    value={searchText}
                  />
                  {(() => {
                    const activePopoverFilters =
                      (kindFilter !== "all" ? 1 : 0) +
                      (askView === "stalled" || askView === "failed" ? 1 : 0);
                    return (
                      <Popover>
                        <PopoverTrigger
                          render={
                            <Button
                              aria-label={t("threads.filterPopoverAria")}
                              className="shrink-0"
                              data-testid="threads-filter-trigger"
                              size="icon-xs"
                              title={t("threads.filterPopoverAria")}
                              variant={activePopoverFilters > 0 ? "secondary" : "ghost"}
                            />
                          }
                        >
                          <FilterIcon className="size-3.5" />
                          {activePopoverFilters > 0 ? (
                            <span className="ml-0.5 font-mono text-[10px] tabular-nums">
                              {activePopoverFilters}
                            </span>
                          ) : null}
                        </PopoverTrigger>
                        <PopoverPopup align="end" className="w-60" viewportClassName="p-3">
                          <div
                            className="flex flex-col gap-3"
                            data-testid="threads-filter-popover"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-xs font-semibold text-foreground">
                                {t("threads.filterPopoverTitle")}
                              </span>
                              {activePopoverFilters > 0 ? (
                                <button
                                  className="cursor-pointer text-[11px] font-medium text-muted-foreground hover:text-foreground"
                                  onClick={() => {
                                    setKindFilter("all");
                                    if (askView === "stalled" || askView === "failed") {
                                      setAskView("all");
                                    }
                                  }}
                                  type="button"
                                >
                                  {t("common.clear")}
                                </button>
                              ) : null}
                            </div>

                            <div className="flex flex-col gap-1.5">
                              <span className="text-[11px] font-medium text-muted-foreground">
                                {t("threads.filterAlertStatusLabel")}
                              </span>
                              <div className="flex flex-wrap gap-1">
                                {SECONDARY_ASK_VIEWS.map((view) => (
                                  <Button
                                    key={view}
                                    onClick={() =>
                                      setAskView((prev) => (prev === view ? "all" : view))
                                    }
                                    size="xs"
                                    type="button"
                                    variant={askView === view ? "secondary" : "outline"}
                                  >
                                    <span>{askViewLabel[view]}</span>
                                    {askCounts[view] > 0 ? (
                                      <span className="ml-1 font-mono text-[10px] tabular-nums opacity-70">
                                        {askCounts[view]}
                                      </span>
                                    ) : null}
                                  </Button>
                                ))}
                              </div>
                            </div>

                            {availableHostKinds.length > 0 ? (
                              <div className="flex flex-col gap-1.5">
                                <span className="text-[11px] font-medium text-muted-foreground">
                                  {t("threads.filterHostLabel")}
                                </span>
                                <div className="flex flex-wrap gap-1">
                                  <Button
                                    onClick={() => setKindFilter("all")}
                                    size="xs"
                                    type="button"
                                    variant={kindFilter === "all" ? "secondary" : "outline"}
                                  >
                                    {t("common.all")}
                                  </Button>
                                  {availableHostKinds.map((kind) => (
                                    <Button
                                      key={kind}
                                      onClick={() => setKindFilter(kind)}
                                      size="xs"
                                      type="button"
                                      variant={kindFilter === kind ? "secondary" : "outline"}
                                    >
                                      {formatAdeKindLabel(kind, t)}
                                    </Button>
                                  ))}
                                </div>
                              </div>
                            ) : null}
                          </div>
                        </PopoverPopup>
                      </Popover>
                    );
                  })()}
                </div>
              }
              hideOnMobileWhenSelected={Boolean(selectedId)}
              maxWidth={480}
              minWidth={272}
              pane="threadsList"
              resizeAriaLabel={t("threads.resizeListAria")}
              secondaryFilters={
                <SegmentedControl className="w-full" size="sm">
                  {PRIMARY_ASK_VIEWS.map((view) => (
                    <SegmentedControlItem
                      className="min-w-0 flex-1 justify-center gap-1 px-1.5"
                      key={view}
                      onClick={() => setAskView(view)}
                      pressed={askView === view}
                      title={askViewLabel[view]}
                    >
                      <span className="truncate">{askViewLabel[view]}</span>
                      {askCounts[view] > 0 ? (
                        <span className="shrink-0 font-mono text-[10px] tabular-nums opacity-65">
                          {askCounts[view]}
                        </span>
                      ) : null}
                    </SegmentedControlItem>
                  ))}
                </SegmentedControl>
              }
              testId="threads-list-pane"
            >
              {bindingsQuery.isPending ? (
                <MasterListBody>
                  <div aria-busy="true" className="flex flex-col gap-1">
                    {[0, 1, 2, 3, 4].map((idx) => (
                      <div
                        className="flex flex-col gap-1.5 rounded-md bg-muted/35 px-2.5 py-2"
                        key={idx}
                      >
                        <Skeleton className="h-3.5 w-3/4" />
                        <Skeleton className="h-3 w-2/5" />
                      </div>
                    ))}
                  </div>
                </MasterListBody>
              ) : visibleBindings.length === 0 ? (
                <Empty className="mx-3 my-4 py-6" density="compact">
                  <EmptyHeader>
                    <EmptyMedia variant="icon">
                      <ChatSquareCodeIcon />
                    </EmptyMedia>
                    <EmptyTitle>{t("threads.emptyTitle")}</EmptyTitle>
                    <EmptyDescription>{t("threads.emptyGuideHint")}</EmptyDescription>
                  </EmptyHeader>
                </Empty>
              ) : (
                <ScrollArea className="min-h-0 flex-1" scrollFade viewportRef={listViewportRef}>
                  <MasterListBody>
                    <div
                      className="relative w-full"
                      style={{ height: `${virtualizer.getTotalSize()}px` }}
                    >
                      {virtualItems.map((virtualRow) => {
                        const row = flatRows[virtualRow.index];
                        if (!row) return null;

                        if (row.kind === "group") {
                          return (
                            <div
                              className="absolute top-0 left-0 w-full"
                              data-index={virtualRow.index}
                              key={row.key}
                              ref={virtualizer.measureElement}
                              style={{ transform: `translateY(${virtualRow.start}px)` }}
                            >
                              <MasterListGroupHeader
                                className={row.isFirst ? "pt-1" : "pt-2.5"}
                                count={row.count}
                                title={row.title}
                              />
                            </div>
                          );
                        }

                        const binding = row.binding;
                        const meta = ADE_STATUS_META[binding.status];
                        const isSelected = selectedBinding?.id === binding.id;
                        return (
                          <MasterListRow
                            className="absolute top-0 left-0"
                            data-index={virtualRow.index}
                            data-testid="thread-list-row"
                            density="default"
                            elementRef={virtualizer.measureElement}
                            key={row.key}
                            onClick={() => setSelectedId(binding.id)}
                            selected={isSelected}
                            style={{ transform: `translateY(${virtualRow.start}px)` }}
                          >
                            <span className="flex min-w-0 items-center gap-1.5">
                              <span
                                aria-hidden="true"
                                className={cn("size-1.5 shrink-0 rounded-full", meta.dotClassName)}
                              />
                              <span className="truncate text-xs font-medium text-foreground">
                                {binding.title || binding.externalThreadId}
                              </span>
                              {hasLiveAsk(binding) && (
                                <Badge className="shrink-0" size="sm" variant="warning">
                                  {t("threads.rowAskBadge")}
                                </Badge>
                              )}
                            </span>
                            <span className="flex min-w-0 items-center gap-1.5 pl-3 text-[11px] text-muted-foreground">
                              <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap uppercase">
                                <HostBrandIcon
                                  className="size-3 shrink-0"
                                  kind={binding.adeKind}
                                  variant="color"
                                />
                                <span>{formatAdeKindLabel(binding.adeKind, t)}</span>
                              </span>
                              <span aria-hidden="true">·</span>
                              <span className="shrink-0 whitespace-nowrap tabular-nums">
                                {formatTimestamp(binding.lastSyncedAt, { variant: "iso-short" })}
                              </span>
                              {binding.lastSummary ? (
                                <>
                                  <span aria-hidden="true">·</span>
                                  <span className="truncate">{binding.lastSummary}</span>
                                </>
                              ) : null}
                            </span>
                          </MasterListRow>
                        );
                      })}
                    </div>
                  </MasterListBody>
                </ScrollArea>
              )}
            </MasterListPane>

            <section
              className={cn(
                "min-h-0 min-w-0 flex-1 overflow-hidden",
                selectedId ? "flex flex-col" : "hidden md:flex md:flex-col",
              )}
            >
              {selectedId ? (
                <div className="flex h-[var(--inkade-subheader-h)] shrink-0 items-center border-b border-[var(--inkade-divider)] px-3 md:hidden">
                  <Button
                    onClick={() => setSelectedId(null)}
                    size="xs"
                    variant="ghost"
                  >
                    <ArrowLeftIcon />
                    {t("threads.backToList")}
                  </Button>
                </div>
              ) : null}
              {selectedBinding ? (
                <ScrollArea className="min-h-0 flex-1" scrollFade>
                  <div className="mx-auto flex w-full max-w-[var(--inkade-measure-default)] flex-col gap-4 p-4 lg:p-6">
                    <ThreadBindingCard
                      binding={selectedBinding}
                      key={selectedBinding.id}
                      state={state}
                      variant="detail"
                    />
                    <BindingProperties binding={selectedBinding} />
                  </div>
                </ScrollArea>
              ) : (
                <div className="flex flex-1 items-center justify-center p-6">
                  <p className="max-w-xs text-center text-xs text-muted-foreground">
                    {t("threads.detailEmpty")}
                  </p>
                </div>
              )}
            </section>
          </div>
        )}

        <Dialog onOpenChange={setBriefingsOpen} open={briefingsOpen}>
          <DialogPopup className="max-w-3xl">
            <DialogHeader>
              <DialogTitle>{t("threads.briefingsButton")}</DialogTitle>
              <DialogDescription>{t("threads.briefingsDialogDesc")}</DialogDescription>
            </DialogHeader>
            <DialogPanel className="max-h-[70vh] overflow-y-auto">
              <BriefingsPanel />
            </DialogPanel>
          </DialogPopup>
        </Dialog>
      </div>
    </WorkspaceLayout>
  );
}

function BindingProperties({ binding }: { readonly binding: AdeThreadBinding }): React.ReactElement {
  const { t } = useInkadeTranslation();
  const rows: readonly (readonly [string, string])[] = [
    [t("threads.propHost"), formatAdeKindLabel(binding.adeKind, t)],
    [t("threads.propExternalId"), binding.externalThreadId],
    [t("threads.propNode"), binding.nodeId ?? "—"],
    [t("threads.propCreated"), formatTimestamp(binding.createdAt, { variant: "iso-short" })],
    [t("threads.propSynced"), formatTimestamp(binding.lastSyncedAt, { variant: "iso-short" })],
  ];
  return (
    <section
      className="border-t border-[var(--inkade-divider)] pt-4"
      data-slot="thread-binding-properties"
    >
      <h2 className="mb-2 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
        {t("threads.propertiesTitle")}
      </h2>
      <dl className="flex flex-col gap-1.5">
        {rows.map(([label, value]) => (
          <div className="flex items-baseline gap-3 text-xs" key={label}>
            <dt className="w-28 shrink-0 text-muted-foreground">{label}</dt>
            <dd className="min-w-0 truncate font-mono text-[11px] text-foreground/90">{value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
