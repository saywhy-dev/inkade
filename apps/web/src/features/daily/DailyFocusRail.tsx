import { Badge, Button, ScrollArea } from "@inkade/ui";
import { EyeIcon } from "@inkade/ui/icons";
import type React from "react";
import { DailyCreatedTodaySection } from "./DailyCreatedTodaySection.tsx";
import { DailyFocusTasksSection } from "./DailyFocusTasksSection.tsx";
import { DailyReviewCard } from "./DailyReviewCard.tsx";
import { DailyYesterdayRolloverSection } from "./DailyYesterdayRolloverSection.tsx";
import type { DailyWorkspaceState } from "./useDailyWorkspace.ts";

export function DailyFocusRail({
  state,
}: {
  readonly state: DailyWorkspaceState;
}): React.ReactElement | null {
  const {
    t,
    navigation,
    isReadOnly,
    todayStr,
    focusRailOpen,
    allDocsQuery,
    unreadAgentDocsCount,
    serendipityPicks,
    serendipitySectionRef,
    quotingDocId,
    handleQuoteToToday,
    openTaskDetail,
    yesterdayRolloverTasks,
    scheduleTaskForTodayMutation,
    toggleFocusTaskMutation,
  } = state;

  if (!focusRailOpen) return null;

  const safeRolloverTasks = Array.isArray(yesterdayRolloverTasks) ? yesterdayRolloverTasks : [];
  const schedulingTaskId = scheduleTaskForTodayMutation?.isPending
    ? (scheduleTaskForTodayMutation.variables?.taskId ?? null)
    : null;

  return (
    <aside
      aria-label={t("daily.focusRailTitle")}
      className="flex h-full w-full flex-col overflow-hidden"
      data-testid="daily-focus-rail"
    >
      <ScrollArea className="min-h-0 flex-1" lockAxis="x" scrollFade>
        <div className="flex flex-col divide-y divide-border/60 p-3.5">
          <DailyFocusTasksSection state={state} />
          <DailyYesterdayRolloverSection
            isReadOnly={isReadOnly}
            items={safeRolloverTasks}
            onOpenTask={(taskId) =>
              openTaskDetail ? openTaskDetail(taskId) : navigation.openTasks({ taskId })
            }
            onScheduleToday={(task) =>
              scheduleTaskForTodayMutation.mutate({ task, todayDate: todayStr })
            }
            onToggleComplete={(task, nextCompleted) =>
              toggleFocusTaskMutation.mutate({ task, nextCompleted })
            }
            schedulingTaskId={schedulingTaskId}
          />
          {unreadAgentDocsCount > 0 && (
            <section className="flex flex-col gap-2 py-3.5">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-xs font-semibold text-foreground">
                  {t("agentControl.reviewSummaryCardTitle")}
                </h2>
                <Badge className="tabular-nums" size="sm" variant="outline">
                  {unreadAgentDocsCount}
                </Badge>
              </div>
              <p className="text-[11px] leading-relaxed text-muted-foreground">
                {t("agentControl.reviewSummaryCardDesc", { count: unreadAgentDocsCount })}
              </p>
              <Button
                className="self-start"
                onClick={() => navigation.openInbox?.()}
                size="xs"
                type="button"
                variant="outline"
              >
                <EyeIcon className="size-3.5" />
                <span>{t("agentControl.reviewSummaryCardCta")}</span>
              </Button>
            </section>
          )}

          <DailyCreatedTodaySection state={state} />

          <div className="pt-3.5" ref={serendipitySectionRef}>
            <DailyReviewCard
              className="border-0 bg-transparent p-0"
              items={serendipityPicks}
              loading={allDocsQuery.isPending}
              onOpenDoc={(docId) => navigation.openSidePeek(docId)}
              onQuoteToToday={!isReadOnly ? (doc) => void handleQuoteToToday(doc) : undefined}
              quotingDocId={quotingDocId}
            />
          </div>
        </div>
      </ScrollArea>
    </aside>
  );
}
