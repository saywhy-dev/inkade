import {
  analyzeTaskTiming,
  formatScheduledStartMin,
  resolveDocumentDisplayTitle,
  type AdeThreadBinding,
  type Space,
  type WorkspaceTaskItem,
} from "@inkade/core";
import { AdeThreadChip } from "@inkade/editor/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Badge, cn, SpaceIcon, TagList } from "@inkade/ui";
import { AltArrowDownIcon } from "@solar-icons/react/linear/alt-arrow-down";
import { CalendarIcon } from "@solar-icons/react/linear/calendar";
import { CircleDashedIcon } from "@solar-icons/react/linear/circle-dashed";
import { ClockCircleIcon } from "@solar-icons/react/linear/clock-circle";
import { FileTextIcon } from "@solar-icons/react/linear/file-text";
import { ListCheckMinimalisticIcon } from "@solar-icons/react/linear/list-check-minimalistic";
import { RepeatIcon } from "@solar-icons/react/linear/repeat";
import type React from "react";
import { formatTaskDurationLabel } from "../../shared/formatters.ts";
import {
  getTaskPriorityLabelKey,
  getTaskRecurrenceLabelKey,
  getTaskSlotLabelKey,
  getTaskSourceEngineBadgeKey,
  TASK_PRIORITY_STYLES,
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

export const DEADLINE_BADGE_VARIANT: Readonly<
  Record<Exclude<TaskTimingSummary["deadlineStatus"], "none">, "destructive" | "warning" | "outline">
> = {
  overdue: "destructive",
  due_today: "warning",
  due_soon: "outline",
  upcoming: "outline",
};

export function formatTaskDeadlineText(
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
  const label =
    timing.deadlineStatus === "upcoming"
      ? timing.daysUntilDue !== null
        ? t("tasks.dueInDays", { days: timing.daysUntilDue })
        : dueDate
      : formatTaskDeadlineText(timing, dueDate, t);
  return <Badge size="sm" variant={DEADLINE_BADGE_VARIANT[timing.deadlineStatus]}>{label}</Badge>;
}

export interface TaskMetaBadgesProps {
  readonly item: WorkspaceTaskItem;
  readonly space?: Space | undefined;
  readonly compact?: boolean | undefined;
  readonly showDetails?: boolean | undefined;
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
  readonly onJumpToContext?: ((item: WorkspaceTaskItem) => void) | undefined;
  readonly onClickTag?: ((tag: string) => void) | undefined;
  readonly onOpenBinding?: ((binding: AdeThreadBinding) => void) | undefined;
  readonly onMarkBindingRead?: ((binding: AdeThreadBinding) => void) | undefined;
}

export function TaskMetaBadges({
  item,
  space,
  compact = false,
  showDetails = true,
  isOverdue,
  isToday,
  isTomorrow,
  timing,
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
}: TaskMetaBadgesProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const effectivePriority = item.node.priority ?? "none";
  const effectiveScheduledDate = item.node.scheduledDate ?? null;
  const effectiveStartMin = item.node.scheduledStartMin ?? null;
  const effectiveSlot = item.node.scheduledSlot ?? null;
  const effectiveDuration = item.node.durationMin ?? null;
  const isDailyDoc = Boolean(item.document.dailyDate);
  const sourceBadgeKey = getTaskSourceEngineBadgeKey(item.sourceEngine, item.document.kind);

  return (
    <div className={cn("flex min-w-0 max-w-full flex-wrap items-center gap-x-2.5 gap-y-1 text-[11px] text-muted-foreground", compact ? "mt-0.5" : "mt-1")}>
      {effectivePriority !== "none" && (
        <span className="inline-flex items-center gap-1 font-medium text-foreground/85">
          <span aria-hidden="true" className={cn("size-1.5 shrink-0 rounded-full", TASK_PRIORITY_STYLES[effectivePriority].dotClass)} />
          <span>{t(getTaskPriorityLabelKey(effectivePriority, true))}</span>
        </span>
      )}

      {effectiveScheduledDate ? (
        <span className={cn("inline-flex items-center gap-1", isOverdue ? "font-medium text-warning-text" : isToday ? "font-medium text-primary" : "text-muted-foreground")}>
          <CalendarIcon className="size-3 shrink-0" />
          <span className="font-mono tabular-nums">{effectiveScheduledDate}</span>
          {isToday && <span>· {t("tasks.todayBadge")}</span>}
          {isTomorrow && <span>· {t("tasks.tomorrowBadge")}</span>}
        </span>
      ) : (
        <span className="inline-flex items-center gap-1 text-muted-foreground">
          <CircleDashedIcon className="size-3 shrink-0" />
          <span>{t("tasks.anytimeBadge")}</span>
        </span>
      )}

      {effectiveStartMin !== null && (
        <span className="inline-flex items-center gap-1 font-mono text-foreground/80 tabular-nums">
          <ClockCircleIcon className="size-3 shrink-0 text-primary" />
          <span>{formatScheduledStartMin(effectiveStartMin)}</span>
        </span>
      )}

      {effectiveSlot && effectiveSlot !== "today" && (
        <span className="inline-flex items-center gap-1 text-muted-foreground">
          <TaskSlotIcon slot={effectiveSlot} />
          <span>{effectiveSlot === "evening" && isToday ? t("tasks.eveningBadge") : t(getTaskSlotLabelKey(effectiveSlot))}</span>
        </span>
      )}

      {effectiveDuration !== null && effectiveDuration > 0 && (
        <span className="inline-flex items-center gap-1 font-mono tabular-nums">
          <ClockCircleIcon className="size-3 shrink-0" />
          <span>{formatTaskDurationLabel(effectiveDuration, t)}</span>
        </span>
      )}

      {item.node.recurrenceRule && (
        <span className="inline-flex items-center gap-1">
          <RepeatIcon className="size-3 shrink-0" />
          <span>{t(getTaskRecurrenceLabelKey(item.node.recurrenceRule))}</span>
        </span>
      )}

      {item.node.dueDate && (
        <span className={cn("inline-flex items-center font-mono tabular-nums", DEADLINE_TEXT_CLASS[timing.deadlineStatus])}>
          {formatTaskDeadlineText(timing, item.node.dueDate, t)}
        </span>
      )}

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
          <ListCheckMinimalisticIcon className="size-3 shrink-0" />
          <span>{t("tasks.subtasksProgress", { done: subtasksDone, total: subtasksCount })}</span>
          <AltArrowDownIcon className={cn("size-3 transition-transform duration-[var(--duration-micro)]", subtasksExpanded && "rotate-180")} />
        </button>
      )}

      {showDetails && space && !compact && !isDailyDoc && (
        <span className="inline-flex items-center gap-1 text-foreground/75">
          <SpaceIcon color={space.color} icon={space.icon} size="xs" />
          <span className="max-w-28 truncate">{space.name}</span>
        </span>
      )}

      {showDetails && (
        <button
          className={cn("inline-flex min-w-0 max-w-full cursor-pointer items-center gap-1 overflow-hidden rounded px-1 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground", !compact && "sm:max-w-56")}
          onClick={(e) => {
            e.stopPropagation();
            onJumpToContext?.(item);
          }}
          title={t("tasks.jumpToContext")}
          type="button"
        >
          <FileTextIcon className="size-3 shrink-0 opacity-75" />
          {!isDailyDoc && <span className="shrink-0 whitespace-nowrap text-[10px] text-muted-foreground">{t(sourceBadgeKey)} ·</span>}
          <span className="min-w-0 flex-1 truncate">{resolveDocumentDisplayTitle(item.document, t("common.untitled"))}</span>
        </button>
      )}

      {item.node.rolledOverToDocId && (
        <span className="text-[11px] text-muted-foreground">{t("tasks.rescheduledBadge")}</span>
      )}

      {showDetails && mergedTags.length > 0 && (
        <span className="min-w-12 max-w-full" onClick={(e) => e.stopPropagation()}>
          <TagList activeTag={activeTagFilter || undefined} formatOverflow={(count) => t("library.moreTagsCount", { count })} maxFallbackVisible={1} onTagClick={(tag) => onClickTag?.(tag)} size="sm" tags={mergedTags} />
        </span>
      )}

      {item.bindings.map((binding) => (
        <AdeThreadChip binding={binding} compact key={binding.id} onMarkRead={onMarkBindingRead} onOpenInAde={onOpenBinding} />
      ))}
    </div>
  );
}
