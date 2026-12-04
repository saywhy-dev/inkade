import { ADE_STATUS_META, formatAdeKindLabel } from "@inkade/editor";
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
  ScrollArea,
  SegmentedControl,
  SegmentedControlItem,
  Skeleton,
} from "@inkade/ui";
import { ConflictRadarBanner } from "../agents/ConflictRadarBanner.tsx";
import { deriveBindingAttention } from "../inbox/inbox-engine.ts";
import type { AdeThreadBinding, ThreadBindingId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { ChatSquareCodeIcon } from "@solar-icons/react/linear/chat-square-code";
import { MagnifierIcon } from "@solar-icons/react/linear/magnifier";
import { WorkspaceLayout } from "../../components/shell/WorkspaceLayout.tsx";
import { MasterListPane, MasterListRow } from "../shell/MasterListPane.tsx";
import { ViewHeaderBar } from "../shell/ViewHeaderBar.tsx";
import { ViewDisplayPopover } from "../shell/ViewDisplayPopover.tsx";
import type React from "react";
import { useMemo, useState } from "react";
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

const ASK_VIEWS: readonly ThreadsAskView[] = [
  "needs_me",
  "running",
  "stalled",
  "failed",
  "all",
];

function formatThreadTime(iso: string): string {
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return iso.slice(0, 10);
  return new Date(ts).toISOString().slice(5, 16).replace("T", " ");
}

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
          <Button onClick={() => setBriefingsOpen(true)} size="xs" variant="outline">
            {t("threads.briefingsButton")}
          </Button>
          <SegmentedControl size="sm">
            <SegmentedControlItem
              data-pressed={viewMode === "status" ? "" : undefined}
              onClick={() => {
                setFocusedConflictDocId(null);
                setViewMode("status");
              }}
            >
              {t("agentControl.threadsModeStatus")}
            </SegmentedControlItem>
            <SegmentedControlItem
              data-pressed={viewMode === "conflicts" ? "" : undefined}
              onClick={() => {
                setFocusedConflictDocId(null);
                setViewMode("conflicts");
              }}
            >
              <span>{t("agentControl.threadsModeConflicts")}</span>
              {conflicts.length > 0 && (
                <Badge className="ml-1 tabular-nums" size="sm" variant="warning">
                  {conflicts.length}
                </Badge>
              )}
            </SegmentedControlItem>
          </SegmentedControl>

          <ViewDisplayPopover
            canvasWidth={canvasWidth}
            compact
            layoutOptions={[
              { value: "status", label: t("agentControl.threadsModeStatus") },
              { value: "conflicts", label: t("agentControl.threadsModeConflicts") },
            ]}
            layoutValue={viewMode}
            onCanvasWidthChange={(next) =>
              updatePreferences({
                layout: {
                  workspaceCanvasWidth: next,
                },
              })
            }
            onLayoutChange={(next) => {
              setFocusedConflictDocId(null);
              setViewMode(next as "status" | "conflicts");
            }}
          />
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

  return (
    <WorkspaceLayout header={header} paneManaged>
      <div className="flex h-full min-h-0 w-full flex-col">

      {viewMode === "conflicts" ? (
        <div
          className={cn(
            "flex min-h-0 w-full flex-1 flex-col gap-3 overflow-y-auto px-4 py-3 lg:px-6",
            canvasWidth === "centered" && "mx-auto max-w-[960px]",
          )}
        >
          <ThreadsConflictList state={state} />
        </div>
      ) : (
        <div
          className={cn(
            "flex min-h-0 w-full flex-1 flex-col lg:flex-row",
            canvasWidth === "centered" && "mx-auto max-w-[1280px]",
          )}
          data-testid="threads-body-container"
        >
          <MasterListPane
            banners={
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
            }
            defaultWidth={340}
            desktopBreakpoint="lg"
            header={
              <div className="border-b border-border/50 px-2.5 py-2">
                <Input
                  onChange={(e) => setSearchText(e.target.value)}
                  placeholder={t("threads.searchPlaceholder")}
                  size="xs"
                  startAddon={<MagnifierIcon />}
                  value={searchText}
                />
              </div>
            }
            maxWidth={480}
            minWidth={272}
            mobileStacked
            pane="threadsList"
            secondaryFilters={
              <div className="flex flex-col gap-1.5 border-b border-border/50 px-2.5 py-1.5">
                <SegmentedControl className="w-full" size="sm">
                  {ASK_VIEWS.map((view) => (
                    <SegmentedControlItem
                      aria-pressed={askView === view}
                      className="min-w-0 flex-1 justify-center gap-1 px-1"
                      data-pressed={askView === view ? "" : undefined}
                      key={view}
                      onClick={() => setAskView(view)}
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
                {availableHostKinds.length > 1 ? (
                  <SegmentedControl className="w-full" size="sm">
                    <SegmentedControlItem
                      className="min-w-0 flex-1 justify-center px-1.5"
                      data-pressed={kindFilter === "all" ? "" : undefined}
                      onClick={() => setKindFilter("all")}
                    >
                      <span className="truncate">{t("common.all")}</span>
                    </SegmentedControlItem>
                    {availableHostKinds.map((kind) => (
                      <SegmentedControlItem
                        className="min-w-0 flex-1 justify-center px-1.5"
                        data-pressed={kindFilter === kind ? "" : undefined}
                        key={kind}
                        onClick={() => setKindFilter(kind)}
                      >
                        <span className="truncate">{formatAdeKindLabel(kind, t)}</span>
                      </SegmentedControlItem>
                    ))}
                  </SegmentedControl>
                ) : null}
              </div>
            }
            resizeAriaLabel={t("threads.resizeListAria")}
            testId="threads-list-pane"
          >
            {bindingsQuery.isPending ? (
              <div aria-busy="true" className="flex flex-col gap-2 p-3">
                {[0, 1, 2, 3, 4].map((idx) => (
                  <div className="flex flex-col gap-1.5" key={idx}>
                    <Skeleton className="h-3.5 w-3/4" />
                    <Skeleton className="h-3 w-2/5" />
                  </div>
                ))}
              </div>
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
              <ScrollArea className="min-h-0 flex-1" scrollFade>
                <div className="p-2">
                  {groups.map((group) => (
                    <section className="mb-1.5 flex flex-col last:mb-0" key={group.documentId}>
                      <div className="mb-0.5 flex items-center justify-between gap-2 border-b border-border/50 bg-transparent px-2.5 py-1.5">
                        <span className="min-w-0 truncate text-[11px] font-medium text-muted-foreground">
                          {group.title}
                        </span>
                        <span className="shrink-0 font-mono text-[10px] tabular-nums text-muted-foreground">
                          {group.items.length}
                        </span>
                      </div>
                      <div className="flex flex-col gap-0.5">
                        {group.items.map((binding) => {
                          const meta = ADE_STATUS_META[binding.status];
                          const isSelected = selectedBinding?.id === binding.id;
                          return (
                            <MasterListRow
                              className="gap-1 py-2"
                              data-testid="thread-list-row"
                              key={binding.id}
                              onClick={() => setSelectedId(binding.id)}
                              selected={isSelected}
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
                                  {formatThreadTime(binding.lastSyncedAt)}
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
                    </section>
                  ))}
                </div>
              </ScrollArea>
            )}
          </MasterListPane>

          <section className="flex min-h-0 flex-1 flex-col overflow-hidden">
            {selectedBinding ? (
              <ScrollArea className="min-h-0 flex-1" scrollFade>
                <div className="mx-auto flex w-full max-w-[72ch] flex-col gap-4 p-4 lg:p-6">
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
    [t("threads.propCreated"), formatThreadTime(binding.createdAt)],
    [t("threads.propSynced"), formatThreadTime(binding.lastSyncedAt)],
  ];
  return (
    <section
      className="border-t border-border/60 pt-4"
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
