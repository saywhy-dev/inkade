import {
  formatMinutesAsHm,
  type ProjectedYesterdayRolloverItem,
  type TaskId,
  type TaskRecord,
} from "@inkade/core";
import { InkadeInlineMarkdown } from "@inkade/editor/render";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Badge,
  Button,
  Checkbox,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@inkade/ui";
import { CalendarIcon, ChevronDownIcon, ClockIcon } from "@inkade/ui/icons";
import type React from "react";

export interface DailyYesterdayRolloverSectionProps {
  readonly items: readonly ProjectedYesterdayRolloverItem<TaskRecord>[];
  readonly isReadOnly: boolean;
  readonly schedulingTaskId?: TaskId | null | undefined;
  readonly onScheduleToday: (task: TaskRecord) => void;
  readonly onToggleComplete: (task: TaskRecord, nextCompleted: boolean) => void;
  readonly onOpenTask: (taskId: TaskId) => void;
}

function formatDueHint(
  sourceDate: string,
  originalDueDate: string | null,
  originalDueTimeMin: number | null,
): string | null {
  if (!originalDueDate) return null;
  if (originalDueDate === sourceDate) {
    return originalDueTimeMin !== null ? formatMinutesAsHm(originalDueTimeMin) : null;
  }
  if (originalDueTimeMin === null) return originalDueDate;
  return `${originalDueDate} ${formatMinutesAsHm(originalDueTimeMin)}`;
}

/**
 * Renders original unfinished tasks and recurring instances carried over from yesterday or
 * earlier overdue dates without cloning records or implicitly mutating `scheduledDate`/`dueDate`.
 */
export function DailyYesterdayRolloverSection({
  items,
  isReadOnly,
  schedulingTaskId = null,
  onScheduleToday,
  onToggleComplete,
  onOpenTask,
}: DailyYesterdayRolloverSectionProps): React.ReactElement | null {
  const { t } = useInkadeTranslation();

  if (items.length === 0) return null;

  return (
    <Collapsible
      className="flex flex-col gap-2 py-3.5"
      data-testid="daily-yesterday-rollover-section"
      defaultOpen
    >
      <CollapsibleTrigger className="group flex w-full cursor-pointer items-center justify-between gap-2 text-xs font-medium text-foreground">
        <span className="inline-flex items-center gap-1">
          <ChevronDownIcon className="size-3.5 -rotate-90 text-muted-foreground transition-transform duration-[var(--duration-quick)] ease-[var(--ease-out-strong)] group-data-[panel-open]:rotate-0" />
          <ClockIcon className="size-3.5 text-muted-foreground" />
          <span>{t("daily.yesterdayRolloverTasksTitle")}</span>
        </span>
        <Badge className="tabular-nums" size="sm" variant="secondary">
          {t("daily.yesterdayRolloverTasksCount", { count: items.length })}
        </Badge>
      </CollapsibleTrigger>
      <CollapsibleContent className="flex flex-col gap-1.5">
        {items.map((item) => {
          const { task } = item;
          const taskTitle = task.title || t("common.untitled");
          const originLabel =
            item.origin === "yesterday"
              ? t("daily.yesterdayRolloverOriginYesterday", { date: item.sourceDate })
              : t("daily.yesterdayRolloverOriginOverdue", { date: item.sourceDate });
          const dueHint = formatDueHint(item.sourceDate, item.originalDueDate, item.originalDueTimeMin);
          const isScheduling = schedulingTaskId === task.id;

          return (
            <div
              className="flex flex-col gap-1.5 rounded-lg px-2 py-1.5 transition-colors hover:bg-accent/60"
              data-testid={`daily-yesterday-rollover-item-${task.id}`}
              key={item.instanceKey}
            >
              <div className="flex items-start gap-2">
                <div className="flex h-5 shrink-0 items-center">
                  <Checkbox
                    aria-label={t("daily.completeTaskAria", { title: taskTitle })}
                    checked={false}
                    disabled={isReadOnly}
                    onCheckedChange={(checked) => onToggleComplete(task, Boolean(checked))}
                  />
                </div>
                <button
                  className="min-w-0 flex-1 cursor-pointer text-left text-xs leading-snug text-foreground/90 hover:text-primary"
                  data-testid={`daily-yesterday-rollover-open-${task.id}`}
                  onClick={() => onOpenTask(task.id)}
                  title={t("daily.openTaskDetailAria")}
                  type="button"
                >
                  <span className="line-clamp-2">
                    <InkadeInlineMarkdown interactive={false} text={taskTitle} />
                  </span>
                </button>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-1.5 pl-6">
                <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
                  <span className="inline-flex items-center gap-1 tabular-nums" data-testid={`daily-yesterday-rollover-origin-${task.id}`}>
                    <CalendarIcon className="size-2.5" />
                    <span>{originLabel}</span>
                  </span>
                  {dueHint ? (
                    <Badge
                      className="tabular-nums"
                      data-testid={`daily-yesterday-rollover-due-${task.id}`}
                      size="sm"
                      variant="outline"
                    >
                      {t("daily.yesterdayRolloverOriginalDue", { date: dueHint })}
                    </Badge>
                  ) : null}
                </div>
                {!isReadOnly ? (
                  <Button
                    data-testid={`daily-yesterday-rollover-schedule-${task.id}`}
                    disabled={isScheduling}
                    onClick={() => onScheduleToday(task)}
                    size="xs"
                    type="button"
                    variant="outline"
                  >
                    {t("daily.yesterdayRolloverScheduleToday")}
                  </Button>
                ) : null}
              </div>
            </div>
          );
        })}
      </CollapsibleContent>
    </Collapsible>
  );
}
