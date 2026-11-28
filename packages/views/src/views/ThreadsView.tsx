import {
  ADE_STATUS_META,
  Badge,
  Button,
  cn,
  ConflictRadarBanner,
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
  formatAdeKindLabel,
  Input,
  ScrollArea,
  SegmentedControl,
  SegmentedControlItem,
  Skeleton,
} from "@inkade/ui";
import { deriveBindingAttention, type AdeThreadBinding, type ThreadBindingId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Maximize2Icon,
  MessageSquareCodeIcon,
  Minimize2Icon,
  SearchIcon,
} from "lucide-react";
import type React from "react";
import { useMemo, useState } from "react";
import { ThreadBindingCard } from "./threads/ThreadBindingCard.tsx";
import { ThreadsConflictList } from "./threads/ThreadsConflictList.tsx";
import type {
  ThreadsViewMode,
  ThreadsViewProps,
  ThreadsViewUrlState,
} from "./threads/types.ts";
import { useThreadsWorkspace } from "./threads/useThreadsWorkspace.ts";
import { BriefingsPanel } from "../components/BriefingsPanel.tsx";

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

  return (
    <div className="flex h-full min-h-0 w-full flex-col">
      <header
        className="flex w-full flex-wrap items-center justify-between gap-2 border-b border-border/60 bg-background px-4 py-2.5 lg:px-6"
        data-testid="threads-header"
      >
        <div className="flex items-center gap-2">
          <h1 className="text-base font-semibold tracking-tight">{t("threads.title")}</h1>
          <Badge className="tabular-nums" size="sm" variant="secondary">
            {filteredBindings.length}
          </Badge>
        </div>

        <div className="flex items-center gap-2">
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

          <Button
            aria-label={t("common.toggleCanvasWidthTitle")}
            aria-pressed={canvasWidth === "centered"}
            className="hidden sm:inline-flex"
            data-testid="workspace-width-toggle"
            onClick={() =>
              updatePreferences({
                layout: {
                  workspaceCanvasWidth: canvasWidth === "fluid" ? "centered" : "fluid",
                },
              })
            }
            size="icon-xs"
            title={
              canvasWidth === "fluid"
                ? `${t("common.toggleCanvasWidthTitle")} (${t("common.canvasWidthFluid")})`
                : `${t("common.toggleCanvasWidthTitle")} (${t("common.canvasWidthCentered")})`
            }
            variant={canvasWidth === "centered" ? "secondary" : "ghost"}
          >
            {canvasWidth === "fluid" ? (
              <Minimize2Icon className="size-3.5" />
            ) : (
              <Maximize2Icon className="size-3.5" />
            )}
          </Button>
        </div>
      </header>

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
          <section className="flex min-h-0 max-h-[55vh] flex-col border-b border-border/60 lg:max-h-none lg:w-[380px] lg:shrink-0 lg:border-b-0 lg:border-r">
            <div className="flex flex-col gap-2 border-b border-border/60 px-3 py-2.5">
              <Input
                onChange={(e) => setSearchText(e.target.value)}
                placeholder={t("threads.searchPlaceholder")}
                size="sm"
                startAddon={<SearchIcon />}
                value={searchText}
              />
              <div className="flex flex-wrap items-center gap-1">
                {ASK_VIEWS.map((view) => (
                  <Button
                    aria-pressed={askView === view}
                    key={view}
                    onClick={() => setAskView(view)}
                    size="xs"
                    type="button"
                    variant={askView === view ? "secondary" : "ghost"}
                  >
                    {askViewLabel[view]}
                    <span className="font-mono text-[10px] tabular-nums opacity-60">
                      {askCounts[view]}
                    </span>
                  </Button>
                ))}
              </div>
              {availableHostKinds.length > 1 ? (
                <SegmentedControl size="sm">
                  <SegmentedControlItem
                    data-pressed={kindFilter === "all" ? "" : undefined}
                    onClick={() => setKindFilter("all")}
                  >
                    {t("common.all")}
                  </SegmentedControlItem>
                  {availableHostKinds.map((kind) => (
                    <SegmentedControlItem
                      data-pressed={kindFilter === kind ? "" : undefined}
                      key={kind}
                      onClick={() => setKindFilter(kind)}
                    >
                      {formatAdeKindLabel(kind, t)}
                    </SegmentedControlItem>
                  ))}
                </SegmentedControl>
              ) : null}
            </div>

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
              <Empty className="m-3 rounded-lg border border-dashed py-12">
                <EmptyHeader>
                  <EmptyMedia variant="icon">
                    <MessageSquareCodeIcon />
                  </EmptyMedia>
                  <EmptyTitle>{t("threads.emptyTitle")}</EmptyTitle>
                  <EmptyDescription>
                    {t("threads.emptyDescPrefix")} <code className="font-mono">/dispatch</code>{" "}
                    {t("threads.emptyDescSuffix")}
                  </EmptyDescription>
                </EmptyHeader>
              </Empty>
            ) : (
              <ScrollArea className="min-h-0 flex-1" scrollFade>
                {groups.map((group) => (
                  <section className="flex flex-col" key={group.documentId}>
                    <div className="flex items-center justify-between gap-2 bg-muted/35 px-3 py-1.5">
                      <span className="truncate text-[11px] font-medium text-muted-foreground">
                        {group.title}
                      </span>
                      <span className="shrink-0 font-mono text-[10px] tabular-nums text-muted-foreground/70">
                        {group.items.length}
                      </span>
                    </div>
                    {group.items.map((binding) => {
                      const meta = ADE_STATUS_META[binding.status];
                      const isSelected = selectedBinding?.id === binding.id;
                      return (
                        <button
                          className={cn(
                            "flex w-full flex-col gap-1 border-b border-border/40 px-3 py-2 text-left transition-colors",
                            isSelected ? "bg-muted/70" : "hover:bg-muted/40",
                          )}
                          data-selected={isSelected ? "true" : undefined}
                          key={binding.id}
                          onClick={() => setSelectedId(binding.id)}
                          type="button"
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
                            <span className="shrink-0 whitespace-nowrap uppercase">
                              {formatAdeKindLabel(binding.adeKind, t)}
                            </span>
                            <span aria-hidden="true">·</span>
                            <span className="tabular-nums">
                              {formatThreadTime(binding.lastSyncedAt)}
                            </span>
                            {binding.lastSummary ? (
                              <>
                                <span aria-hidden="true">·</span>
                                <span className="truncate">{binding.lastSummary}</span>
                              </>
                            ) : null}
                          </span>
                        </button>
                      );
                    })}
                  </section>
                ))}
              </ScrollArea>
            )}
          </section>

          <section className="flex min-h-0 flex-1 flex-col overflow-hidden">
            {selectedBinding ? (
              <ScrollArea className="min-h-0 flex-1" scrollFade>
                <div className="flex flex-col gap-4 p-4 lg:p-6">
                  <ThreadBindingCard
                    binding={selectedBinding}
                    key={selectedBinding.id}
                    state={state}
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
      className="rounded-lg border border-border/70 bg-muted/20 px-4 py-3"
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
