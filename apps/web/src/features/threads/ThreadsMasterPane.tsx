import type { AdeThreadBinding, ThreadBindingId } from "@inkade/core";
import { ADE_STATUS_META, formatAdeKindLabel } from "@inkade/editor/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Badge,
  Button,
  cn,
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
  HostBrandIcon,
  Input,
  ScrollArea,
  SegmentedControl,
  SegmentedControlItem,
  Skeleton,
} from "@inkade/ui";
import { CalendarIcon, ChatCodeIcon, ExternalLinkIcon, PlugIcon, SearchIcon } from "@inkade/ui/icons";
import type React from "react";
import { useRef } from "react";
import { ConflictRadarBanner } from "../agents/ConflictRadarBanner.tsx";
import { formatTimestamp } from "../shell/dates.ts";
import { EntityContextMenu, type EntityContextMenuEntry } from "../shell/EntityContextMenu.tsx";
import {
  MasterListBody,
  MasterListGroupHeader,
  MasterListPane,
  MasterListRow,
} from "../shell/MasterListPane.tsx";
import { useListVirtualizer } from "../shell/use-list-virtualizer.ts";
import { ThreadsFilterPopover } from "./ThreadsFilterPopover.tsx";
import {
  hasLiveAsk,
  PRIMARY_ASK_VIEWS,
  type ThreadsAskView,
} from "./thread-projections.ts";
import type { ThreadsWorkspaceState } from "./useThreadsWorkspace.ts";

function buildThreadRowMenuItems(
  binding: AdeThreadBinding,
  actions: {
    readonly onOpenDocument: () => void;
    readonly onCopyThreadId: () => void;
    readonly onMarkHandled: () => void;
    readonly onOpenDetails: () => void;
  },
  t: ReturnType<typeof useInkadeTranslation>["t"],
): readonly EntityContextMenuEntry[] {
  return [
    { kind: "item", id: "open-doc", label: t("threadsContext.openDoc"), icon: <ExternalLinkIcon className="size-3.5" />, onSelect: actions.onOpenDocument },
    { kind: "item", id: "open-details", label: t("common.contextOpenDetails"), icon: <ChatCodeIcon className="size-3.5" />, shortcut: "⏎", onSelect: actions.onOpenDetails },
    { kind: "separator", id: "sep-thread" },
    { kind: "item", id: "copy-id", label: t("threadsContext.copyId"), onSelect: actions.onCopyThreadId },
    {
      kind: "item",
      id: "mark-handled",
      label: binding.unreadResult ? t("threadsContext.markHandled") : t("threadsContext.markUnread"),
      onSelect: actions.onMarkHandled,
    },
  ];
}

function ThreadsMasterListRow({
  binding,
  index,
  selected,
  start,
  measureElement,
  onSelect,
  contextMenuItems,
}: {
  readonly binding: AdeThreadBinding;
  readonly index: number;
  readonly selected: boolean;
  readonly start: number;
  readonly measureElement: (el: HTMLElement | null) => void;
  readonly onSelect: (id: ThreadBindingId) => void;
  readonly contextMenuItems: readonly EntityContextMenuEntry[];
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const meta = ADE_STATUS_META[binding.status];
  const isCompletedCalm =
    (binding.status === "completed" || binding.status === "archived") && !binding.unreadResult;
  const isAttention =
    binding.status === "waiting_input" || binding.status === "running" || binding.unreadResult;
  let titleToneClass = "font-medium text-foreground";
  if (isCompletedCalm) titleToneClass = "font-normal text-foreground/70";
  else if (isAttention) titleToneClass = "font-semibold text-foreground";

  return (
    <EntityContextMenu items={contextMenuItems}>
    <MasterListRow
      className="absolute top-0 left-0"
      data-index={index}
      data-testid="thread-list-row"
      data-thread-status={binding.status}
      density="default"
      elementRef={measureElement}
      onClick={() => onSelect(binding.id)}
      selected={selected}
      style={{ transform: `translateY(${start}px)` }}
    >
      <span className="flex min-w-0 items-center gap-1.5">
        <span aria-hidden="true" className={cn("size-1.5 shrink-0 rounded-full", meta.dotClassName)} />
        <span className={cn("truncate text-xs", titleToneClass)}>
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
          <HostBrandIcon className="size-3 shrink-0" kind={binding.adeKind} variant="color" />
          <span>{formatAdeKindLabel(binding.adeKind, t)}</span>
        </span>
        <span aria-hidden="true">·</span>
        <span className="shrink-0 whitespace-nowrap tabular-nums">
          {formatTimestamp(binding.lastSyncedAt, { variant: "local-short" })}
        </span>
        {binding.lastSummary ? (
          <>
            <span aria-hidden="true">·</span>
            <span className="truncate">{binding.lastSummary}</span>
          </>
        ) : null}
      </span>
    </MasterListRow>
    </EntityContextMenu>
  );
}

function ThreadsMasterEmptyState({ state }: { readonly state: ThreadsWorkspaceState }): React.ReactElement {
  const { t } = state;
  const isFiltered =
    state.kindFilter !== "all" || state.searchText.trim().length > 0 || state.askView !== "all";
  if (isFiltered) {
    return (
      <Empty className="mx-3 my-4 py-6" density="compact">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <ChatCodeIcon />
          </EmptyMedia>
          <EmptyTitle>{t("threadsContext.filteredEmptyTitle")}</EmptyTitle>
          <EmptyDescription>{t("threadsContext.filteredEmptyDesc")}</EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <Button
            onClick={() => {
              state.setKindFilter("all");
              state.setSearchText("");
              state.setAskView("all");
            }}
            size="xs"
            variant="outline"
          >
            {t("threadsContext.resetFiltersCta")}
          </Button>
        </EmptyContent>
      </Empty>
    );
  }
  return (
    <Empty className="mx-3 my-4 py-6" density="compact">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <ChatCodeIcon />
        </EmptyMedia>
        <EmptyTitle>{t("threads.emptyTitle")}</EmptyTitle>
        <EmptyDescription>{t("threads.emptyGuideHint")}</EmptyDescription>
      </EmptyHeader>
      <EmptyContent className="flex-row flex-wrap justify-center gap-1.5">
        <Button onClick={() => state.navigation.openDaily()} size="xs" variant="outline">
          <CalendarIcon />
          {t("threadsContext.startFromDailyCta")}
        </Button>
        <Button onClick={() => state.navigation.openConnect()} size="xs" variant="ghost">
          <PlugIcon />
          {t("threadsContext.connectAiGuideCta")}
        </Button>
      </EmptyContent>
    </Empty>
  );
}

function ThreadsMasterListBody({
  state,
  listViewportRef,
}: {
  readonly state: ThreadsWorkspaceState;
  readonly listViewportRef: React.RefObject<HTMLDivElement | null>;
}): React.ReactElement {
  const { t, bindingsQuery, visibleBindings, flatRows, selectedBinding, setSelectedId } = state;
  const virtualizer = useListVirtualizer({
    count: flatRows.length,
    getScrollElement: () => listViewportRef.current,
    estimateSize: (index) => (flatRows[index]?.kind === "group" ? 28 : 54),
    overscan: 8,
    gap: 2,
    getItemKey: (index) => flatRows[index]?.key ?? index,
  });

  if (bindingsQuery.isPending) {
    return (
      <MasterListBody>
        <div aria-busy="true" className="flex flex-col gap-1">
          {[0, 1, 2, 3, 4].map((idx) => (
            <div className="flex flex-col gap-1.5 rounded-md bg-muted/35 px-2.5 py-2" key={idx}>
              <Skeleton className="h-3.5 w-3/4" />
              <Skeleton className="h-3 w-2/5" />
            </div>
          ))}
        </div>
      </MasterListBody>
    );
  }
  if (visibleBindings.length === 0) {
    return <ThreadsMasterEmptyState state={state} />;
  }

  return (
    <ScrollArea className="min-h-0 flex-1" scrollFade viewportRef={listViewportRef}>
      <MasterListBody>
        <div className="relative w-full" style={{ height: `${virtualizer.getTotalSize()}px` }}>
          {virtualizer.getVirtualItems().map((virtualRow) => {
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
            return (
              <ThreadsMasterListRow
                binding={row.binding}
                contextMenuItems={buildThreadRowMenuItems(
                  row.binding,
                  {
                    onOpenDocument: () => state.navigation.openDocument(row.binding.documentId),
                    onCopyThreadId: () => {
                      void navigator.clipboard?.writeText(row.binding.id);
                    },
                    onMarkHandled: () =>
                      state.updateBindingMutation.mutate({
                        id: row.binding.id,
                        patch: { unreadResult: !row.binding.unreadResult },
                      }),
                    onOpenDetails: () => setSelectedId(row.binding.id),
                  },
                  t,
                )}
                index={virtualRow.index}
                key={row.key}
                measureElement={virtualizer.measureElement}
                onSelect={setSelectedId}
                selected={selectedBinding?.id === row.binding.id}
                start={virtualRow.start}
              />
            );
          })}
        </div>
      </MasterListBody>
    </ScrollArea>
  );
}

export function ThreadsMasterPane({
  state,
}: {
  readonly state: ThreadsWorkspaceState;
}): React.ReactElement {
  const {
    t,
    kindFilter,
    setKindFilter,
    searchText,
    setSearchText,
    askView,
    setAskView,
    selectedId,
    setSelectedId,
    setFocusedConflictDocId,
    setViewMode,
    availableHostKinds,
    docTitlesById,
    conflicts,
    askCounts,
  } = state;
  const listViewportRef = useRef<HTMLDivElement | null>(null);

  const askViewLabel: Readonly<Record<ThreadsAskView, string>> = {
    all: t("threads.askViewAll"),
    needs_me: t("threads.askViewNeedsMe"),
    running: t("threads.askViewRunning"),
    stalled: t("threads.askViewStalled"),
    failed: t("threads.askViewFailed"),
  };

  return (
    <MasterListPane
      banners={
        conflicts.length > 0 ? (
          <ConflictRadarBanner
            conflicts={conflicts}
            documentTitlesById={docTitlesById}
            onCompare={(conflict) => {
              setFocusedConflictDocId(conflict.documentId);
              setViewMode("conflicts");
            }}
            onSelectBinding={(bindingId) => {
              setSearchText("");
              setSelectedId(bindingId);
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
            startAddon={<SearchIcon />}
            value={searchText}
          />
          <ThreadsFilterPopover
            askCounts={askCounts}
            askView={askView}
            askViewLabel={askViewLabel}
            availableHostKinds={availableHostKinds}
            kindFilter={kindFilter}
            onClearAll={() => {
              setKindFilter("all");
              if (askView === "stalled" || askView === "failed") setAskView("all");
            }}
            onSelectKind={setKindFilter}
            onToggleAskView={(view) => setAskView((prev) => (prev === view ? "all" : view))}
          />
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
      <ThreadsMasterListBody listViewportRef={listViewportRef} state={state} />
    </MasterListPane>
  );
}
