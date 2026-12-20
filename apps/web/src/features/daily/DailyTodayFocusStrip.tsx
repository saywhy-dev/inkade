import { InkadeInlineMarkdown } from "@inkade/editor/render";
import { Button, Checkbox, StatusDot } from "@inkade/ui";
import { ChevronDownIcon, ClockIcon } from "@inkade/ui/icons";
import type React from "react";
import { useState } from "react";
import { formatTaskDurationLabel } from "../shared/formatters.ts";
import { getTaskPriorityStyle } from "../shared/task-presenters.ts";
import { flattenScheduleEntries } from "./selectors.ts";
import type { DailyWorkspaceState } from "./useDailyWorkspace.ts";
import { TASK_PRIORITIES } from "@inkade/core";

/** A quiet "today page" never opens with a 40-row backlog: show 5, expand on demand. */
const DEFAULT_TODAY_FOCUS_LIMIT = 5;

export function DailyTodayFocusStrip({
  state,
}: {
  readonly state: DailyWorkspaceState;
}): React.ReactElement | null {
  const {
    t,
    navigation,
    isReadOnly,
    scheduleBuckets,
    toggleFocusTaskMutation,
    openTaskDetail,
  } = state;
  const [expanded, setExpanded] = useState(false);
  const hasScheduledBlocks =
    scheduleBuckets.morning.length > 0 ||
    scheduleBuckets.afternoon.length > 0 ||
    scheduleBuckets.evening.length > 0;
  const entries = flattenScheduleEntries(scheduleBuckets, hasScheduledBlocks);

  if (entries.length === 0) return null;

  const visibleEntries = expanded ? entries : entries.slice(0, DEFAULT_TODAY_FOCUS_LIMIT);
  const hiddenCount = entries.length - visibleEntries.length;

  return (
    <section
      className="flex w-full shrink-0 flex-col gap-1 border-b border-[var(--inkade-divider)] px-1 pb-3"
      data-testid="daily-today-focus"
    >
      <div className="flex items-center justify-between gap-2 px-1">
        <h2 className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
          {t("daily.todayFocusTitle")}
        </h2>
        <span className="text-[11px] text-muted-foreground tabular-nums">
          {t("daily.todayFocusCount", { count: entries.length })}
        </span>
      </div>
      <ul className="flex flex-col">
        {visibleEntries.map(({ task }) => {
          const priorityStyle = getTaskPriorityStyle(task.priority);
          return (
            <li className="group flex items-center gap-2 rounded-md px-1.5 py-1.5 transition-colors hover:bg-accent/60" key={task.id}>
              <Checkbox
                aria-label={t("daily.completeTaskAria", { title: task.title || t("common.untitled") })}
                checked={false}
                className="shrink-0"
                disabled={isReadOnly}
                onCheckedChange={(checked) =>
                  toggleFocusTaskMutation.mutate({ task, nextCompleted: Boolean(checked) })
                }
              />
              <button
                className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-left text-xs leading-snug text-foreground/90 hover:text-primary"
                data-testid={`daily-focus-strip-task-${task.id}`}
                onClick={() =>
                  openTaskDetail ? openTaskDetail(task.id) : navigation.openTasks({ taskId: task.id })
                }
                type="button"
              >
                {task.priority !== TASK_PRIORITIES.byKey.None && (
                  <StatusDot className={priorityStyle.dotClass} size="xs" />
                )}
                <span className="min-w-0 flex-1 truncate">
                  <InkadeInlineMarkdown interactive={false} text={task.title} />
                </span>
              </button>
              {task.durationMin !== null && task.durationMin > 0 && (
                <span className="inline-flex shrink-0 items-center gap-0.5 self-center text-[11px] text-muted-foreground tabular-nums">
                  <ClockIcon className="size-2.5" />
                  {formatTaskDurationLabel(task.durationMin, t)}
                </span>
              )}
            </li>
          );
        })}
      </ul>
      {hiddenCount > 0 && (
        <Button
          className="self-start"
          onClick={() => setExpanded(true)}
          size="xs"
          type="button"
          variant="ghost"
        >
          <ChevronDownIcon className="size-3" />
          <span>{t("daily.todayFocusShowAll", { count: hiddenCount })}</span>
        </Button>
      )}
      {expanded && entries.length > DEFAULT_TODAY_FOCUS_LIMIT && (
        <Button
          className="self-start"
          onClick={() => setExpanded(false)}
          size="xs"
          type="button"
          variant="ghost"
        >
          <ChevronDownIcon className="size-3 rotate-180" />
          <span>{t("daily.todayFocusCollapse")}</span>
        </Button>
      )}
    </section>
  );
}
