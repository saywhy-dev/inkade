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
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
  Menu,
  MenuItem,
  MenuPopup,
  MenuTrigger,
  ScrollArea,
  SegmentedControl,
  SegmentedControlItem,
} from "@inkade/ui";
import {
  ArrowLeftIcon,
  CalendarIcon,
  ChatCodeIcon,
  MoreHorizontalIcon,
  PlugIcon,
  RefreshIcon,
  SparklesIcon,
} from "@inkade/ui/icons";
import type React from "react";
import { useState } from "react";
import { WorkspaceLayout } from "../../components/shell/WorkspaceLayout.tsx";
import { BriefingsPanel } from "../inbox/BriefingsPanel.tsx";
import { resolveWidthContainerClass } from "../shell/geometry.ts";
import { ViewDisplayPopover } from "../shell/ViewDisplayPopover.tsx";
import { ViewHeaderBar } from "../shell/ViewHeaderBar.tsx";
import { ThreadBindingCard } from "./ThreadBindingCard.tsx";
import { ThreadBindingProperties } from "./ThreadBindingProperties.tsx";
import { ThreadsConflictList } from "./ThreadsConflictList.tsx";
import { ThreadsMasterPane } from "./ThreadsMasterPane.tsx";
import type { ThreadsViewMode, ThreadsViewProps, ThreadsViewUrlState } from "./types.ts";
import { type ThreadsWorkspaceState, useThreadsWorkspace } from "./useThreadsWorkspace.ts";

export type { ThreadsViewMode, ThreadsViewProps, ThreadsViewUrlState };

function ThreadsViewHeader({
  state,
  onOpenBriefings,
}: {
  readonly state: ThreadsWorkspaceState;
  readonly onOpenBriefings: () => void;
}): React.ReactElement {
  const { t, updatePreferences, canvasWidth, viewMode, setViewMode, setFocusedConflictDocId, conflicts, filteredBindings } = state;
  return (
    <ViewHeaderBar
      actions={
        <div className="flex items-center gap-1.5">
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
                onChange: (next) => updatePreferences({ layout: { workspaceCanvasWidth: next } }),
              }}
            />
          ) : null}
          <Button
            data-testid="threads-briefings-btn"
            onClick={onOpenBriefings}
            size="xs"
            variant="ghost"
          >
            <SparklesIcon className="size-3.5" />
            <span>{t("threads.briefingsButton")}</span>
          </Button>
          <Menu>
            <MenuTrigger
              render={
                <Button aria-label={t("common.moreActions")} size="icon-sm" title={t("common.moreActions")} variant="ghost" />
              }
            >
              <MoreHorizontalIcon />
            </MenuTrigger>
            <MenuPopup align="end">
              <MenuItem onClick={onOpenBriefings}>
                <SparklesIcon />
                <span>{t("threads.briefingsButton")}</span>
              </MenuItem>
              <MenuItem onClick={() => void state.bindingsQuery.refetch()}>
                <RefreshIcon />
                <span>{t("threadsContext.refreshThreads")}</span>
              </MenuItem>
              <MenuItem onClick={() => state.navigation.openConnect()}>
                <PlugIcon />
                <span>{t("threadsContext.connectAiSettings")}</span>
              </MenuItem>
            </MenuPopup>
          </Menu>
        </div>
      }
      testId="threads-header"
      title={
        <div className="flex items-center gap-2">
          <h1 className="text-sm font-semibold tracking-tight text-foreground">{t("threads.title")}</h1>
          <Badge className="tabular-nums" size="sm" variant="secondary">
            {filteredBindings.length}
          </Badge>
        </div>
      }
    />
  );
}

function ThreadsDetailPane({
  state,
  onOpenBriefings,
}: {
  readonly state: ThreadsWorkspaceState;
  readonly onOpenBriefings: () => void;
}): React.ReactElement {
  const { t, selectedId, setSelectedId, selectedBinding, visibleBindings, bindingsQuery, navigation } = state;
  const isZeroBindings = !bindingsQuery.isPending && visibleBindings.length === 0;
  return (
    <section
      className={cn(
        "min-h-0 min-w-0 flex-1 overflow-hidden",
        selectedId ? "flex flex-col" : "hidden md:flex md:flex-col",
      )}
    >
      {selectedId ? (
        <div className="flex h-[var(--inkade-subheader-h)] shrink-0 items-center border-b border-[var(--inkade-divider)] px-3 md:hidden">
          <Button onClick={() => setSelectedId(null)} size="xs" variant="ghost">
            <ArrowLeftIcon />
            {t("threads.backToList")}
          </Button>
        </div>
      ) : null}
      {selectedBinding ? (
        <ScrollArea className="min-h-0 flex-1" scrollFade>
          <div className="mx-auto flex w-full max-w-[var(--inkade-measure-default)] flex-col gap-4 p-4 lg:p-6">
            <ThreadBindingCard binding={selectedBinding} key={selectedBinding.id} state={state} variant="detail" />
            <ThreadBindingProperties binding={selectedBinding} />
          </div>
        </ScrollArea>
      ) : isZeroBindings ? (
        <div className="flex flex-1 items-center justify-center p-6">
          <Empty className="max-w-md py-10" density="compact">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <ChatCodeIcon />
              </EmptyMedia>
              <EmptyTitle>{t("threadsContext.emptyCleanTitle")}</EmptyTitle>
              <EmptyDescription>{t("threadsContext.emptyCleanDesc")}</EmptyDescription>
            </EmptyHeader>
            <EmptyContent className="flex-row flex-wrap justify-center gap-2">
              <Button onClick={() => navigation.openDaily()} size="sm" variant="default">
                <CalendarIcon />
                {t("threadsContext.startFromDailyCta")}
              </Button>
              <Button onClick={() => navigation.openConnect()} size="sm" variant="outline">
                <PlugIcon />
                {t("threadsContext.connectAiGuideCta")}
              </Button>
              <Button onClick={onOpenBriefings} size="sm" variant="ghost">
                <SparklesIcon />
                {t("threads.briefingsButton")}
              </Button>
            </EmptyContent>
          </Empty>
        </div>
      ) : (
        <div className="flex flex-1 items-center justify-center p-6">
          <p className="max-w-xs text-center text-xs text-muted-foreground">
            {t("threads.detailEmpty")}
          </p>
        </div>
      )}
    </section>
  );
}

export function ThreadsView(props: ThreadsViewProps = {}): React.ReactElement {
  const state = useThreadsWorkspace(props);
  const [briefingsOpen, setBriefingsOpen] = useState(false);

  return (
    <WorkspaceLayout header={<ThreadsViewHeader onOpenBriefings={() => setBriefingsOpen(true)} state={state} />} paneManaged>
      <div className="flex h-full min-h-0 w-full flex-col">
        {state.viewMode === "conflicts" ? (
          <div
            className={cn(
              "flex min-h-0 w-full flex-1 flex-col gap-3 overflow-y-auto px-4 py-3 lg:px-6",
              resolveWidthContainerClass({ kind: "single-column", canvasWidth: state.canvasWidth }),
            )}
          >
            <ThreadsConflictList state={state} />
          </div>
        ) : (
          <div className="flex min-h-0 w-full flex-1 flex-col md:flex-row" data-testid="threads-body-container">
            <ThreadsMasterPane state={state} />
            <ThreadsDetailPane onOpenBriefings={() => setBriefingsOpen(true)} state={state} />
          </div>
        )}

        <Dialog onOpenChange={setBriefingsOpen} open={briefingsOpen}>
          <DialogPopup className="max-w-3xl">
            <DialogHeader>
              <DialogTitle>{state.t("threads.briefingsButton")}</DialogTitle>
              <DialogDescription>{state.t("threads.briefingsDialogDesc")}</DialogDescription>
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
