import {
  analyzeTaskTiming,
  formatScheduledStartMin,
  TASK_PRIORITIES,
  TASK_SCHEDULE_SLOTS,
  type AdeThreadBinding,
  type ProjectRecord,
  type Space,
  type TaskRecord,
  type WorkflowStateRecord,
  type WorkspaceMember,
} from "@inkade/core";
import { AdeThreadChip } from "@inkade/editor/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Badge, cn, resolveUserFacingError, SpaceIcon, StatusDot, TagList } from "@inkade/ui";
import {
  AlertTriangleIcon,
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
import type { TaskSyncIssue } from "../hooks/useTaskSyncIssues.ts";

type TaskTimingSummary = ReturnType<typeof analyzeTaskTiming>;

const DEADLINE_TEXT_CLASS: Readonly<Record<TaskTimingSummary["deadlineStatus"], string>> = {
  overdue: "font-medium text-destructive-text",
  due_today: "font-medium text-warning-text",
  due_soon: "text-muted-foreground",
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
  readonly syncIssue?: TaskSyncIssue | undefined;
  readonly compact?: boolean | undefined;
  readonly showDetails?: boolean | undefined;
  readonly singleLine?: boolean | undefined;
  readonly hideRepeatedDate?: boolean | undefined;
  readonly hideRepeatedStatus?: boolean | undefined;
  readonly hideRepeatedProject?: boolean | undefined;
  readonly hideRepeatedPriority?: boolean | undefined;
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

function WorkflowStatePill({
  rail = false,
  workflowState,
}: {
  readonly rail?: boolean | undefined;
  readonly workflowState?: WorkflowStateRecord | undefined;
}): React.ReactElement | null {
  if (!workflowState) {
    return rail ? (
      <span
        aria-hidden="true"
        className="hidden xl:inline-block xl:w-[5.75rem] xl:shrink-0"
        data-slot="task-rail-status-placeholder"
      />
    ) : null;
  }
  const wfStyle = getWorkflowStateCategoryStyle(workflowState.category);
  return (
    <span
      className={cn(
        "inline-flex h-[var(--inkade-pill-h-compact)] items-center gap-1 rounded-[var(--nest-radius,var(--pill-radius))] border px-1.5 text-[length:var(--inkade-pill-text)] leading-none font-medium",
        wfStyle.pillClass,
        rail && "xl:w-[5.75rem] xl:shrink-0 xl:justify-center",
      )}
      data-slot="task-workflow-state-pill"
    >
      <StatusDot className={wfStyle.dotClass} size="xs" />
      <span className="min-w-0 truncate">{workflowState.name}</span>
    </span>
  );
}

function PriorityBadge({
  priority,
  rail = false,
}: {
  readonly priority: TaskRecord["priority"];
  readonly rail?: boolean | undefined;
}): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  if (priority === TASK_PRIORITIES.byKey.None) {
    return rail ? (
      <span
        aria-hidden="true"
        className="hidden xl:inline-block xl:w-10 xl:shrink-0"
        data-slot="task-rail-priority-placeholder"
      />
    ) : null;
  }
  return (
    <span
      className={cn("inline-flex items-center gap-1 text-[11px] leading-[1.2] font-medium text-foreground/85", rail && "xl:w-10 xl:shrink-0 xl:justify-center")}
      data-slot="task-priority-badge"
    >
      <StatusDot className={getTaskPriorityStyle(priority).dotClass} size="xs" />
      <span>{t(getTaskPriorityLabelKey(priority, true))}</span>
    </span>
  );
}

function ScheduledDateBadge({
  isOverdue,
  isToday,
  isTomorrow,
  rail = false,
  scheduledDate,
}: {
  readonly isOverdue: boolean;
  readonly isToday: boolean;
  readonly isTomorrow: boolean;
  readonly rail?: boolean | undefined;
  readonly scheduledDate: TaskRecord["scheduledDate"];
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const dateToneClass = isOverdue ? "font-medium text-warning-text" : isToday ? "font-medium text-primary" : "text-muted-foreground";
  if (scheduledDate) {
    return (
      <span
        className={cn("inline-flex items-center gap-1 whitespace-nowrap text-[11px] leading-[1.2]", rail && "xl:w-36 xl:shrink-0 xl:justify-end", dateToneClass)}
        data-slot="task-scheduled-date-badge"
      >
        <CalendarIcon className="size-3 shrink-0" />
        <span className="tabular-nums">{scheduledDate}</span>
        {isToday && <span>· {t("tasks.todayBadge")}</span>}
        {isTomorrow && <span>· {t("tasks.tomorrowBadge")}</span>}
      </span>
    );
  }
  return (
    <span
      className={cn("inline-flex items-center gap-1 whitespace-nowrap text-[11px] leading-[1.2] text-muted-foreground", rail && "xl:w-36 xl:shrink-0 xl:justify-end")}
      data-slot="task-scheduled-date-badge"
    >
      <CircleDashedIcon className="size-3 shrink-0" />
      <span>{t("tasks.anytimeBadge")}</span>
    </span>
  );
}

function RecurrenceBadge({ recurrenceRule }: { readonly recurrenceRule: TaskRecord["recurrenceRule"] }): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  if (!recurrenceRule) return null;
  return (
    <span className="inline-flex items-center gap-1 text-[11px] leading-[1.2]">
      <RepeatIcon className="size-3 shrink-0" />
      <span>{t(getTaskRecurrenceLabelKey(recurrenceRule))}</span>
    </span>
  );
}

function DeadlineBadge({
  dueDate,
  timing,
}: {
  readonly dueDate: TaskRecord["dueDate"];
  readonly timing: TaskTimingSummary;
}): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  if (!dueDate) return null;
  return (
    <span
      className={cn("inline-flex items-center gap-1 text-[11px] leading-[1.2] tabular-nums", DEADLINE_TEXT_CLASS[timing.deadlineStatus])}
      data-slot="task-deadline-badge"
    >
      <ClockIcon className="size-3 shrink-0" />
      <span>{formatTaskDeadlineText(timing, dueDate, t)}</span>
    </span>
  );
}

function TimeBadges({
  isToday,
  scheduledSlot,
  scheduledStartMin,
}: {
  readonly isToday: boolean;
  readonly scheduledSlot: TaskRecord["scheduledSlot"];
  readonly scheduledStartMin: TaskRecord["scheduledStartMin"];
}): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  if (scheduledStartMin == null && scheduledSlot == null) return null;
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-[11px] leading-[1.2]">
      {scheduledStartMin != null && (
        <span className="inline-flex items-center gap-1 text-foreground/80 tabular-nums">
          <ClockIcon className="size-3 shrink-0 text-muted-foreground" />
          <span>{formatScheduledStartMin(scheduledStartMin)}</span>
        </span>
      )}
      {scheduledSlot && (
        <span className="inline-flex items-center gap-1 text-muted-foreground">
          <TaskSlotIcon slot={scheduledSlot} />
          <span>{scheduledSlot === TASK_SCHEDULE_SLOTS.byKey.Evening && isToday ? t("tasks.eveningBadge") : t(getTaskSlotLabelKey(scheduledSlot))}</span>
        </span>
      )}
    </span>
  );
}

function DurationBadge({ durationMin }: { readonly durationMin: TaskRecord["durationMin"] }): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  if (durationMin == null || durationMin <= 0) return null;
  return (
    <span
      className="inline-flex items-center gap-1 text-[11px] leading-[1.2] tabular-nums whitespace-nowrap"
      data-slot="task-duration-badge"
    >
      <ClockIcon className="size-3 shrink-0" />
      <span>{formatTaskDurationLabel(durationMin, t)}</span>
    </span>
  );
}

function TaskSyncIssueBadge({
  syncIssue,
}: {
  readonly syncIssue?: TaskSyncIssue | undefined;
}): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  if (!syncIssue) return null;
  const label =
    syncIssue.kind === "dead_letter"
      ? t("tasks.syncIssueFailedBadge")
      : syncIssue.kind === "conflict"
        ? t("tasks.syncIssueConflictBadge")
        : t("tasks.syncIssueBlockedBadge");
  const variant = syncIssue.kind === "dead_letter" ? "destructive" : "warning";
  const detail =
    syncIssue.errorCode || syncIssue.errorMessage
      ? resolveUserFacingError(
          { code: syncIssue.errorCode, message: syncIssue.errorMessage },
          { isWriteOperation: true },
        ).description
      : label;
  return (
    <span data-testid="task-sync-issue-badge" role="status" title={detail}>
      <Badge size="sm" variant={variant}>
        <AlertTriangleIcon className="size-3 shrink-0" />
        <span>{label}</span>
      </Badge>
    </span>
  );
}

function SubtasksBadge({
  subtasksCount,
  subtasksDone,
  subtasksExpanded,
  onToggleSubtasks,
}: Pick<TaskMetaBadgesProps, "subtasksCount" | "subtasksDone" | "subtasksExpanded" | "onToggleSubtasks">): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  if (subtasksCount === 0) return null;
  return (
    <button
      aria-expanded={subtasksExpanded}
      aria-label={t("tasks.expandSubtasksAria")}
      className="inline-flex h-[var(--inkade-pill-h-compact)] cursor-pointer items-center gap-1 rounded-[var(--nest-radius,var(--pill-radius))] px-1 text-[length:var(--inkade-pill-text)] leading-none font-medium text-foreground/80 tabular-nums transition-colors hover:bg-muted/60 hover:text-foreground"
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
  hideRepeatedProject = false,
  mergedTags,
  activeTagFilter,
  onClickTag,
  onJumpToContext,
  onOpenBinding,
  onMarkBindingRead,
}: Omit<TaskMetaBadgesProps, "workflowState" | "isOverdue" | "isToday" | "isTomorrow" | "timing" | "subtasksCount" | "subtasksDone" | "subtasksExpanded" | "onToggleSubtasks">): React.ReactElement {
  const { t } = useInkadeTranslation();

  return (
    <>
      {!singleLine && showDetails && !hideRepeatedProject && project && (
        <button
          className="inline-flex h-[var(--inkade-pill-h-compact)] cursor-pointer items-center gap-1 rounded-[var(--nest-radius,var(--pill-radius))] px-1 text-[length:var(--inkade-pill-text)] leading-none text-foreground/80 transition-colors hover:bg-muted/50 hover:text-foreground"
          onClick={(e) => {
            e.stopPropagation();
            onJumpToContext?.(task);
          }}
          title={project.name}
          type="button"
        >
          <FolderKanbanIcon className="size-3 shrink-0 text-muted-foreground" />
          <span className="max-w-28 truncate">{project.name}</span>
        </button>
      )}

      {!singleLine && showDetails && space && !compact && (
        <span className="inline-flex items-center gap-1 text-foreground/75">
          <SpaceIcon color={space.color} icon={space.icon} size="xs" />
          <span className="max-w-24 truncate">{space.name}</span>
        </span>
      )}

      {assignee && (
        <span className="inline-flex h-[var(--inkade-pill-h-compact)] items-center gap-1 rounded-[var(--nest-radius,var(--pill-radius))] border border-border/55 bg-muted/60 px-1.5 text-[length:var(--inkade-pill-text)] leading-none text-foreground/85" data-testid={`task-card-assignee-${task.id}`}>
          <UserIcon className="size-2.5 shrink-0" />
          <span className="max-w-20 truncate">{assignee.name}</span>
        </span>
      )}

      {!singleLine && showDetails && mergedTags.length > 0 && (
        <span className="min-w-12 max-w-full" onClick={(e) => e.stopPropagation()}>
          <TagList activeTag={activeTagFilter || undefined} formatOverflow={(count) => t("library.moreTagsCount", { count })} maxFallbackVisible={1} onTagClick={onClickTag ? (tag) => onClickTag(tag) : undefined} size="sm" tags={mergedTags} />
        </span>
      )}

      {bindings.length > 0 ? (
        <span className="inline-flex flex-wrap items-center gap-1">
          {bindings.map((binding) => (
            <AdeThreadChip binding={binding} compact key={binding.id} onMarkRead={onMarkBindingRead} onOpenInAde={onOpenBinding} />
          ))}
        </span>
      ) : null}
    </>
  );
}

export function TaskMetaBadges(props: TaskMetaBadgesProps): React.ReactElement {
  const {
    compact = false,
    showDetails = true,
    singleLine = false,
    hideRepeatedDate = false,
    hideRepeatedStatus = false,
    hideRepeatedProject = false,
    hideRepeatedPriority = false,
    isOverdue,
    isToday,
    isTomorrow,
    timing,
    ...rest
  } = props;
  const baseClass = "flex min-w-0 max-w-full flex-wrap items-center gap-x-2.5 gap-y-1 text-[11px] leading-[1.2] text-muted-foreground";
  const contextBadges = (
    <TaskContextBadgesGroup {...rest} compact={compact} hideRepeatedProject={hideRepeatedProject} showDetails={showDetails} singleLine={singleLine} />
  );

  if (singleLine) {
    return (
      <div className={cn(baseClass, "mt-0 justify-start xl:justify-end")}>
        <TaskSyncIssueBadge syncIssue={rest.syncIssue} />
        <SubtasksBadge
          subtasksCount={rest.subtasksCount}
          subtasksDone={rest.subtasksDone}
          subtasksExpanded={rest.subtasksExpanded}
          onToggleSubtasks={rest.onToggleSubtasks}
        />
        <RecurrenceBadge recurrenceRule={rest.task.recurrenceRule} />
        <DeadlineBadge dueDate={rest.task.dueDate} timing={timing} />
        <TimeBadges isToday={isToday} scheduledSlot={rest.task.scheduledSlot} scheduledStartMin={rest.task.scheduledStartMin} />
        <DurationBadge durationMin={rest.task.durationMin} />
        {contextBadges}
        <div
          className="flex shrink-0 items-center gap-x-2.5 gap-y-1 xl:gap-1.5"
          data-slot="task-rail-right-columns"
        >
          <div
            className="flex items-center gap-1.5 xl:w-[8.625rem] xl:shrink-0"
            data-slot="task-rail-status-priority-group"
          >
            {hideRepeatedStatus ? (
              <span
                aria-hidden="true"
                className="hidden xl:inline-block xl:w-[5.75rem] xl:shrink-0"
                data-slot="task-rail-status-placeholder"
              />
            ) : (
              <WorkflowStatePill rail workflowState={rest.workflowState} />
            )}
            {hideRepeatedPriority ? null : <PriorityBadge priority={rest.task.priority} rail />}
          </div>
          {hideRepeatedDate ? (
            <span
              aria-hidden="true"
              className="hidden xl:inline-block xl:w-36 xl:shrink-0"
              data-slot="task-rail-date-placeholder"
            />
          ) : (
            <ScheduledDateBadge isOverdue={isOverdue} isToday={isToday} isTomorrow={isTomorrow} rail scheduledDate={rest.task.scheduledDate} />
          )}
        </div>
      </div>
    );
  }

  return (
    <div className={cn(baseClass, compact ? "mt-0.5" : "mt-1")}>
      <TaskSyncIssueBadge syncIssue={rest.syncIssue} />
      {hideRepeatedStatus ? null : <WorkflowStatePill workflowState={rest.workflowState} />}
      <RecurrenceBadge recurrenceRule={rest.task.recurrenceRule} />
      <DeadlineBadge dueDate={rest.task.dueDate} timing={timing} />
      {hideRepeatedPriority ? null : <PriorityBadge priority={rest.task.priority} />}
      {hideRepeatedDate ? null : (
        <ScheduledDateBadge isOverdue={isOverdue} isToday={isToday} isTomorrow={isTomorrow} scheduledDate={rest.task.scheduledDate} />
      )}
      <TimeBadges isToday={isToday} scheduledSlot={rest.task.scheduledSlot} scheduledStartMin={rest.task.scheduledStartMin} />
      <DurationBadge durationMin={rest.task.durationMin} />
      <SubtasksBadge
        subtasksCount={rest.subtasksCount}
        subtasksDone={rest.subtasksDone}
        subtasksExpanded={rest.subtasksExpanded}
        onToggleSubtasks={rest.onToggleSubtasks}
      />
      {contextBadges}
    </div>
  );
}
