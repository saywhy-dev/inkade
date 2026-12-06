import {
  Button,
  cn,
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@inkade/ui";
import { CalendarIcon } from "@solar-icons/react/linear/calendar";
import type React from "react";
import { WorkspaceLayout } from "../../components/shell/WorkspaceLayout.tsx";
import { useKatexStylesheet } from "../../lib/katex-css.ts";
import { DispatchAdeDialog } from "../shell/DispatchAdeDialog.tsx";
import { resolveWidthContainerClass } from "../shell/geometry.ts";
import { ViewHeaderVariantProvider } from "../shell/ViewHeaderBar.tsx";
import { LibraryBoardSkeleton, OutlineTreeSkeleton } from "../shell/ViewSkeletons.tsx";
import { DailyFocusRail } from "./DailyFocusRail.tsx";
import { DailyHeaderBar } from "./DailyHeaderBar.tsx";
import { DailyInlineWeekStrip } from "./DailyInlineWeekStrip.tsx";
import { DailyMainCanvas } from "./DailyMainCanvas.tsx";
import {
  DailyQuietTriageStrip,
  DailyTemplateOfferBanner,
  DailyTodayTodosStrip,
} from "./DailyWorkspaceStrips.tsx";
import type {
  DailyOutlineViewProps,
  DailyViewMode,
  DailyViewUrlState,
} from "./types.ts";
import { useDailyWorkspace } from "./useDailyWorkspace.ts";

export type { DailyOutlineViewProps, DailyViewMode, DailyViewUrlState };

export function DailyOutlineView(props: DailyOutlineViewProps = {}): React.ReactElement {
  useKatexStylesheet();
  const embedded = Boolean(props.embedded);
  const hideHeader = Boolean(props.hideHeader);
  const state = useDailyWorkspace(props);
  const {
    t,
    isCompact,
    activeDate,
    todayStr,
    readerMeasure,
    viewMode,
    highlightedNodeId,
    dispatchTarget,
    setDispatchTarget,
    dailyQuery,
    dailyDoc,
    goDate,
  } = state;

  const body = (
    <div className="flex h-full min-h-0 w-full flex-col overflow-hidden">
      {embedded && !hideHeader && (
        <ViewHeaderVariantProvider value="inline">
          <DailyHeaderBar state={state} />
        </ViewHeaderVariantProvider>
      )}

      <div
        className={cn(
          "flex min-h-0 w-full flex-1 flex-col overflow-hidden",
          isCompact ? "gap-2.5 px-3 pt-2.5 pb-0" : "gap-3 px-4 pt-3 pb-0 lg:px-6",
          resolveWidthContainerClass(
            viewMode === "kanban"
              ? { kind: "board-or-agenda" }
              : { kind: "reader", measure: readerMeasure },
          ),
        )}
        data-testid="daily-body-container"
      >
        <DailyInlineWeekStrip
          activeDate={activeDate}
          onSelectDate={goDate}
          onToggleReviewed={
            dailyDoc ? () => state.toggleReviewedMutation.mutate(!state.reviewedAt) : undefined
          }
          reviewedAt={state.reviewedAt}
          reviewedPending={state.toggleReviewedMutation.isPending}
          todayStr={todayStr}
        />
        <DailyTemplateOfferBanner state={state} />

        <div className="flex min-h-0 flex-1 flex-col items-stretch gap-6 overflow-hidden lg:flex-row">
          <div className="flex min-h-0 min-w-0 w-full flex-1 flex-col gap-3.5 overflow-hidden">
            <DailyQuietTriageStrip state={state} />
            <DailyTodayTodosStrip state={state} />

            {dailyQuery.isPending ? (
              <div className="min-h-0 flex-1 overflow-y-auto pb-4">
                {viewMode === "kanban" ? (
                  <LibraryBoardSkeleton />
                ) : (
                  <OutlineTreeSkeleton rows={7} showToolbar={viewMode !== "tasks"} />
                )}
              </div>
            ) : dailyQuery.isError || !dailyDoc ? (
              <div className="min-h-0 flex-1 overflow-y-auto pb-4">
                <Empty className="rounded-lg border border-dashed py-12">
                  <EmptyHeader>
                    <EmptyMedia variant="icon">
                      <CalendarIcon />
                    </EmptyMedia>
                    <EmptyTitle>{t("daily.loadFailedTitle", { date: activeDate })}</EmptyTitle>
                    <EmptyDescription>
                      {dailyQuery.error instanceof Error
                        ? dailyQuery.error.message
                        : t("daily.loadFailedFallback")}
                    </EmptyDescription>
                  </EmptyHeader>
                  <Button onClick={() => void dailyQuery.refetch()} size="sm" variant="outline">
                    {t("common.retry")}
                  </Button>
                </Empty>
              </div>
            ) : (
              <DailyMainCanvas embedded={embedded} state={state} />
            )}
          </div>
        </div>
      </div>

      <DispatchAdeDialog onClose={() => setDispatchTarget(null)} target={dispatchTarget} />
    </div>
  );

  if (embedded) return body;

  return (
    <WorkspaceLayout
      header={<DailyHeaderBar state={state} />}
      paneManaged
      rightRail={{
        focus: <DailyFocusRail state={state} />,
        inspectorDocument: dailyDoc,
        inspectorNodeId: highlightedNodeId,
      }}
    >
      {body}
    </WorkspaceLayout>
  );
}
