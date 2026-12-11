import {
  analyzeTaskTiming,
  formatScheduledStartMin,
  type AdeThreadBinding,
  type ProjectRecord,
  type Space,
  type TaskRecord,
  type WorkflowStateRecord,
  type WorkspaceMember,
} from "@inkade/core";
import { AdeThreadChip } from "@inkade/editor/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Badge, cn, SpaceIcon, TagList } from "@inkade/ui";
import {
  CalendarIcon,
  ChevronDownIcon,
  CircleDashedIcon,
  ClockIcon,
  FolderKanbanIcon,
  ListCheckIcon,
  RepeatIcon,
  UserIcon,
} from "@inkade/ui/icons";
import type React from "react";
import { formatTaskDurationLabel } from "../../shared/formatters.ts";
import {
  getTaskPriorityLabelKey,
  getTaskPriorityStyle,
  getTaskRecurrenceLabelKey,
  getTaskSlotLabelKey,
  getWorkflowStateCategoryStyle,
} from "../../shared/task-presenters.ts";
import { TaskSlotIcon } from "../../shared/TaskSlotIcon.tsx";

type TaskTimingSummary = ReturnType<typeof analyzeTaskTiming>;

const DEADLINE_TEXT_CLASS: Readonly<Record<TaskTimingSummary["deadlineStatus"], string>> = {
  overdue: "font-medium text-destructive-text",
  due_today: "font-medium text-warning-text",
  due_soon: "text-info-text",
  upcoming: "text-muted-foreground",
  none: "text-muted-foreground",
};

const DEADLINE_BADGE_VARIANT: Readonly<
  Record<Exclude<TaskTimingSummary["deadlineStatus"], "none">, "destructive" | "warning" | "outline">
> = {
  overdue: "destructive",
  due_today: "warning",
  due_soon: "outline",
  upcoming: "outline",
};

function formatTaskDeadlineText(
  timing: TaskTimingSummary,
  dueDate: string,
  t: ReturnType<typeof useInkadeTranslation>["t"],
): string {
  if (timing.deadlineStatus === "overdue" && timing.daysUntilDue !== null) {
    return t("tasks.dueOverdueDays", { days: Math.abs(timing.daysUntilDue) });
  }
  if (timing.deadlineStatus === "due_today") return t("tasks.dueTodayBadge");
  if (timing.deadlineStatus === "due_soon" && timing.daysUntilDue !== null) {
    return t("tasks.dueInDays", { days: timing.daysUntilDue });
  }
  return t("tasks.dueBadge", { date: dueDate });
}

export function TaskDeadlineBadge({
  timing,
  dueDate,
}: {
  readonly timing: TaskTimingSummary;
  readonly dueDate: string;
}): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  if (!dueDate || timing.deadlineStatus === "none") return null;
  let label = formatTaskDeadlineText(timing, dueDate, t);
  if (timing.deadlineStatus === "upcoming") {
    label = timing.daysUntilDue !== null ? t("tasks.dueInDays", { days: timing.daysUntilDue }) : dueDate;
  }
  return <Badge size="sm" variant={DEADLINE_BADGE_VARIANT[timing.deadlineStatus]}>{label}</Badge>;
}

export interface TaskMetaBadgesProps {
  readonly task: TaskRecord;
  readonly space?: Space | undefined;
  readonly project?: ProjectRecord | undefined;
  readonly workflowState?: WorkflowStateRecord | undefined;
  readonly assignee?: WorkspaceMember | undefined;
  readonly bindings?: readonly AdeThreadBinding[] | undefined;
  readonly compact?: boolean | undefined;
  readonly showDetails?: boolean | undefined;
  readonly singleLine?: boolean | undefined;
  readonly isOverdue: boolean;
  readonly isToday: boolean;
  readonly isTomorrow: boolean;
  readonly timing: TaskTimingSummary;
  readonly mergedTags: readonly string[];
  readonly activeTagFilter?: string | undefined;
  readonly subtasksCount: number;
  readonly subtasksDone: number;
  readonly subtasksExpanded: boolean;
  readonly onToggleSubtasks: () => void;
  readonly onJumpToContext?: ((task: TaskRecord) => void) | undefined;
  readonly onClickTag?: ((tag: string) => void) | undefined;
  readonly onOpenBinding?: ((binding: AdeThreadBinding) => void) | undefined;
  readonly onMarkBindingRead?: ((binding: AdeThreadBinding) => void) | undefined;
}

function TaskTimingBadgesGroup({
  task,
  workflowState,
  singleLine = false,
  isOverdue,
  isToday,
  isTomorrow,
  timing,
}: Pick<TaskMetaBadgesProps, "task" | "workflowState" | "singleLine" | "isOverdue" | "isToday" | "isTomorrow" | "timing">): React.ReactElement {
  const { t } = useInkadeTranslation();
  const effectivePriority = task.priority;
  const effectiveScheduledDate = task.scheduledDate;
  const effectiveStartMin = task.scheduledStartMin;
  const effectiveSlot = task.scheduledSlot;
  const effectiveDuration = task.durationMin;
  const dateToneClass = isOverdue ? "font-medium text-warning-text" : isToday ? "font-medium text-primary" : "text-muted-foreground";
  const wfStyle = getWorkflowStateCategoryStyle(workflowState?.category);

  return (
    <>
      {workflowState ? (
        <span className={cn("inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10.5px] font-medium", wfStyle.pillClass)} data-slot="task-workflow-state-pill">
          <span aria-hidden="true" className={cn("size-1.5 shrink-0 rounded-full", wfStyle.dotClass)} />
          <span className="truncate">{workflowState.name}</span>
        </span>
      ) : null}
      {task.recurrenceRule && (
        <span className="inline-flex items-center gap-1"><RepeatIcon className="size-3 shrink-0" /><span>{t(getTaskRecurrenceLabelKey(task.recurrenceRule))}</span></span>
      )}
      {task.dueDate && (
        <span className={cn("inline-flex items-center font-mono tabular-nums", singleLine && "xl:w-24 xl:shrink-0 xl:justify-end", DEADLINE_TEXT_CLASS[timing.deadlineStatus])}>
          {formatTaskDeadlineText(timing, task.dueDate, t)}
        </span>
      )}
      {effectivePriority !== "none" ? (
        <span className={cn("inline-flex items-center gap-1 font-medium text-foreground/85", singleLine && "xl:w-8 xl:shrink-0")}>
          <span aria-hidden="true" className={cn("size-1.5 shrink-0 rounded-full", getTaskPriorityStyle(effectivePriority).dotClass)} />
          <span>{t(getTaskPriorityLabelKey(effectivePriority, true))}</span>
        </span>
      ) : singleLine ? <span aria-hidden="true" className="hidden xl:inline-flex xl:w-8 xl:shrink-0" /> : null}
      {effectiveScheduledDate ? (
        <span className={cn("inline-flex items-center gap-1 whitespace-nowrap", singleLine && "xl:w-36 xl:shrink-0", dateToneClass)}>
          <CalendarIcon className="size-3 shrink-0" />
          <span className="font-mono tabular-nums">{effectiveScheduledDate}</span>
          {isToday && <span>· {t("tasks.todayBadge")}</span>}
          {isTomorrow && <span>· {t("tasks.tomorrowBadge")}</span>}
        </span>
      ) : (
        <span className={cn("inline-flex items-center gap-1 whitespace-nowrap text-muted-foreground", singleLine && "xl:w-36 xl:shrink-0")}>
          <CircleDashedIcon className="size-3 shrink-0" />
          <span>{t("tasks.anytimeBadge")}</span>
        </span>
      )}
      {effectiveStartMin !== null || effectiveSlot !== null ? (
        <span className={cn("inline-flex items-center gap-1.5 whitespace-nowrap", singleLine && "xl:w-24 xl:shrink-0")}>
          {effectiveStartMin !== null && <span className="inline-flex items-center gap-1 font-mono text-foreground/80 tabular-nums"><ClockIcon className="size-3 shrink-0 text-primary" /><span>{formatScheduledStartMin(effectiveStartMin)}</span></span>}
          {effectiveSlot && <span className="inline-flex items-center gap-1 text-muted-foreground"><TaskSlotIcon slot={effectiveSlot} /><span>{effectiveSlot === "evening" && isToday ? t("tasks.eveningBadge") : t(getTaskSlotLabelKey(effectiveSlot))}</span></span>}
        </span>
      ) : singleLine ? <span aria-hidden="true" className="hidden xl:inline-flex xl:w-24 xl:shrink-0" /> : null}
      {effectiveDuration !== null && effectiveDuration > 0 ? (
        <span className={cn("inline-flex items-center gap-1 font-mono tabular-nums whitespace-nowrap", singleLine && "xl:w-12 xl:shrink-0 xl:justify-end")}>
          <ClockIcon className="size-3 shrink-0" />
          <span>{formatTaskDurationLabel(effectiveDuration, t)}</span>
        </span>
      ) : singleLine ? <span aria-hidden="true" className="hidden xl:inline-flex xl:w-12 xl:shrink-0" /> : null}
    </>
  );
}

function TaskContextBadgesGroup({
  task,
  space,
  project,
  assignee,
  bindings = [],
  compact,
  showDetails,
  singleLine = false,
  mergedTags,
  activeTagFilter,
  subtasksCount,
  subtasksDone,
  subtasksExpanded,
  onToggleSubtasks,
  onJumpToContext,
  onClickTag,
  onOpenBinding,
  onMarkBindingRead,
}: Omit<TaskMetaBadgesProps, "workflowState" | "isOverdue" | "isToday" | "isTomorrow" | "timing">): React.ReactElement {
  const { t } = useInkadeTranslation();

  return (
    <>
      {subtasksCount > 0 && (
        <button
          aria-expanded={subtasksExpanded}
          aria-label={t("tasks.expandSubtasksAria")}
          className="inline-flex cursor-pointer items-center gap-1 rounded px-1 py-0.5 font-mono text-[11px] font-medium text-foreground/80 tabular-nums transition-colors hover:bg-muted/60 hover:text-foreground"
          onClick={(e) => {
            e.stopPropagation();
            onToggleSubtasks();
          }}
          type="button"
        >
          <ListCheckIcon className="size-3 shrink-0" />
          <span>{t("tasks.subtasksProgress", { done: subtasksDone, total: subtasksCount })}</span>
          <ChevronDownIcon className={cn("size-3 transition-transform duration-[var(--duration-micro)]", subtasksExpanded && "rotate-180")} />
        </button>
      )}

      {showDetails && project && (
        <button
          className="inline-flex cursor-pointer items-center gap-1 rounded px-1 py-0.5 text-[11px] text-foreground/80 transition-colors hover:bg-muted/50 hover:text-foreground"
          onClick={(e) => {
            e.stopPropagation();
            onJumpToContext?.(task);
          }}
          title={project.name}
          type="button"
        >
          <FolderKanbanIcon className="size-3 shrink-0 text-primary" />
          <span className="max-w-28 truncate">{project.name}</span>
        </button>
      )}

      {showDetails && space && !compact && (
        <span className="inline-flex items-center gap-1 text-foreground/75">
          <SpaceIcon color={space.color} icon={space.icon} size="xs" />
          <span className="max-w-24 truncate">{space.name}</span>
        </span>
      )}

      {assignee && (
        <span className="inline-flex items-center gap-1 rounded bg-muted/60 px-1.5 py-0.5 text-[10.5px] text-foreground/85" data-testid={`task-card-assignee-${task.id}`}>
          <UserIcon className="size-2.5 shrink-0" />
          <span className="max-w-20 truncate">{assignee.name}</span>
        </span>
      )}

      {showDetails && mergedTags.length > 0 && (
        <span className="min-w-12 max-w-full" onClick={(e) => e.stopPropagation()}>
          <TagList activeTag={activeTagFilter || undefined} formatOverflow={(count) => t("library.moreTagsCount", { count })} maxFallbackVisible={1} onTagClick={(tag) => onClickTag?.(tag)} size="sm" tags={mergedTags} />
        </span>
      )}

      {bindings.length > 0 ? (
        <span className={cn("inline-flex flex-wrap items-center gap-1", singleLine && "xl:w-44 xl:shrink-0 xl:justify-end")}>
          {bindings.map((binding) => (
            <AdeThreadChip binding={binding} compact key={binding.id} onMarkRead={onMarkBindingRead} onOpenInAde={onOpenBinding} />
          ))}
        </span>
      ) : singleLine ? (
        <span aria-hidden="true" className="hidden xl:inline-flex xl:w-44 xl:shrink-0" />
      ) : null}
    </>
  );
}

export function TaskMetaBadges(props: TaskMetaBadgesProps): React.ReactElement {
  const { compact = false, showDetails = true, singleLine = false, isOverdue, isToday, isTomorrow, timing, ...rest } = props;
  return (
    <div
      className={cn(
        "flex min-w-0 max-w-full flex-wrap items-center gap-x-2.5 gap-y-1 text-[11px] text-muted-foreground",
        singleLine
          ? "mt-0 justify-start xl:justify-end"
          : compact
            ? "mt-0.5"
            : "mt-1",
      )}
    >
      <TaskTimingBadgesGroup isOverdue={isOverdue} isToday={isToday} isTomorrow={isTomorrow} singleLine={singleLine} task={rest.task} timing={timing} workflowState={rest.workflowState} />
      <TaskContextBadgesGroup {...rest} compact={compact} showDetails={showDetails} singleLine={singleLine} />
    </div>
  );
}
