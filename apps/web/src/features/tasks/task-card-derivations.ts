import {
  ADE_THREAD_STATUSES,
  analyzeTaskTiming,
  classifyTaskDateTone,
  extractInlineTags,
  isTaskCompleted,
  WORKFLOW_STATE_CATEGORIES,
  type AdeThreadBinding,
  type ProjectRecord,
  type Space,
  type TaskBucket,
  type TaskDeadlineStatus,
  type TaskRecord,
  type TaskScheduleQuadrant,
  type WorkflowStateRecord,
} from "@inkade/core";
import { computeDeferTargetDate } from "../shell/daily-studio.ts";
import { resolveTaskDisplayTitle } from "../shared/task-presenters.ts";

interface TaskCardTiming {
  readonly bucket: TaskBucket;
  readonly deadlineStatus: TaskDeadlineStatus;
  readonly daysUntilDue: number | null;
  readonly quadrant: TaskScheduleQuadrant;
}

export interface TaskCardDerivationInput {
  readonly task: TaskRecord;
  readonly todayDate: string;
  readonly untitledLabel: string;
  readonly space?: Space | undefined;
  readonly project?: ProjectRecord | undefined;
  readonly workflowState?: WorkflowStateRecord | undefined;
  readonly subtasks?: readonly TaskRecord[] | undefined;
  readonly bindings?: readonly AdeThreadBinding[] | undefined;
  readonly readonly?: boolean | undefined;
  readonly selected?: boolean | undefined;
  readonly checkedForBatch?: boolean | undefined;
  readonly selectionActive?: boolean | undefined;
  readonly schedulePopoverOpen?: boolean | undefined;
  readonly compact?: boolean | undefined;
  readonly hasToggleBatchSelect: boolean;
}

export interface TaskCardDerivations {
  readonly effectiveScheduledDate: string | null;
  readonly isCompleted: boolean;
  readonly timing: TaskCardTiming;
  readonly isOverdue: boolean;
  readonly isToday: boolean;
  readonly isTomorrow: boolean;
  readonly mergedTags: readonly string[];
  readonly cleanTitle: string;
  readonly cleanMarkdownTitle: string;
  readonly subtasks: readonly TaskRecord[];
  readonly subtasksDone: number;
  readonly bindings: readonly AdeThreadBinding[];
  readonly activeDelegateBinding: AdeThreadBinding | null;
  readonly showHoverActions: boolean;
  readonly showLeadingBatch: boolean;
}

export function resolveTaskCardDerivations(input: TaskCardDerivationInput): TaskCardDerivations {
  const { checkedForBatch, compact, task, todayDate, untitledLabel, workflowState } = input;
  const readonly = input.readonly ?? false;
  const selected = input.selected ?? false;
  const selectionActive = input.selectionActive ?? false;
  const schedulePopoverOpen = input.schedulePopoverOpen;

  const effectiveScheduledDate = task.scheduledDate ?? null;
  const isCompleted =
    isTaskCompleted(task) ||
    workflowState?.category === WORKFLOW_STATE_CATEGORIES.byKey.Completed ||
    workflowState?.category === WORKFLOW_STATE_CATEGORIES.byKey.Canceled;
  const timing = analyzeTaskTiming(
    {
      completedAt: isCompleted ? (task.completedAt ?? task.updatedAt) : null,
      canceledAt: task.canceledAt,
      scheduledDate: effectiveScheduledDate,
      dueDate: task.dueDate,
    },
    todayDate,
  );
  const dateTone = classifyTaskDateTone(effectiveScheduledDate, todayDate, isCompleted);
  const tagLimit = compact ? 2 : 3;
  const mergedTags = [
    ...new Set([...extractInlineTags(task.title), ...extractInlineTags(task.descriptionMarkdown), ...task.tags]),
  ].slice(0, tagLimit);
  const subtasks = input.subtasks ?? [];
  const bindings = input.bindings ?? [];
  const activeDelegateBinding = task.delegatedBindingId
    ? bindings.find((b) => b.id === task.delegatedBindingId) ?? null
    : bindings.find((b) => b.releasedAt === null && (b.status === ADE_THREAD_STATUSES.byKey.Running || b.status === ADE_THREAD_STATUSES.byKey.WaitingInput || b.status === ADE_THREAD_STATUSES.byKey.Queued)) ?? null;

  return {
    effectiveScheduledDate,
    isCompleted,
    timing,
    isOverdue: dateTone === "overdue",
    isToday: dateTone === "today",
    isTomorrow: effectiveScheduledDate === computeDeferTargetDate(todayDate, "tomorrow"),
    mergedTags,
    cleanTitle: resolveTaskDisplayTitle({ title: task.title }, untitledLabel, { extraTags: mergedTags }),
    cleanMarkdownTitle: resolveTaskDisplayTitle(
      { title: task.title, contentMarkdown: task.title },
      "",
      { preferMarkdown: true, extraTags: mergedTags },
    ),
    subtasks,
    subtasksDone: subtasks.filter((sub) => isTaskCompleted(sub)).length,
    bindings,
    activeDelegateBinding,
    showHoverActions: !compact && !(selected || checkedForBatch || schedulePopoverOpen),
    showLeadingBatch:
      !readonly &&
      input.hasToggleBatchSelect &&
      !compact &&
      (checkedForBatch || selectionActive),
  };
}

type CardMode = "compact" | "list";
type CardState = "recent" | "batch" | "selected" | "default";

const CARD_MODES: Readonly<Record<CardMode, Readonly<Record<CardState, string>>>> = {
  compact: {
    recent: "border-border/60 bg-background opacity-55",
    batch: "border-primary/65 bg-primary/[0.04]",
    selected: "border-primary/65 bg-surface-active shadow-xs",
    default: "border-border/65 bg-background hover:border-foreground/20",
  },
  list: {
    recent: "bg-transparent opacity-55",
    batch: "bg-primary/[0.06]",
    selected: "bg-surface-active",
    default: "bg-transparent hover:bg-accent",
  },
};

function resolveCardState(params: {
  readonly recentlyCompleted: boolean;
  readonly checkedForBatch: boolean;
  readonly selected: boolean;
}): CardState {
  if (params.recentlyCompleted) return "recent";
  if (params.checkedForBatch) return "batch";
  if (params.selected) return "selected";
  return "default";
}

function resolveTaskCardSurfaceClass(params: {
  readonly compact: boolean;
  readonly recentlyCompleted: boolean;
  readonly checkedForBatch: boolean;
  readonly selected: boolean;
}): string {
  return CARD_MODES[params.compact ? "compact" : "list"][resolveCardState(params)];
}

/** Card shell geometry: compact cards are bordered tiles, list rows are flush dividers. */
export function resolveTaskCardShellClass(params: {
  readonly compact: boolean;
  readonly showDetails?: boolean | undefined;
  readonly recentlyCompleted: boolean;
  readonly checkedForBatch: boolean;
  readonly selected: boolean;
  readonly draggable: boolean;
  readonly readonly: boolean;
  readonly isDragging: boolean;
}): string {
  const isSingleLineList = !params.compact && !(params.showDetails ?? true);
  const base = [
    "group relative flex flex-col transition-[border-color,background-color,opacity,box-shadow] duration-[var(--duration-micro)] focus:outline-none",
    isSingleLineList ? "gap-0" : "gap-1.5",
  ].join(" ");
  const shape = params.compact
    ? "overflow-hidden rounded-lg border p-2.5"
    : isSingleLineList
      ? "overflow-visible min-h-[44px] justify-center rounded-md px-2.5 py-1.5"
      : "overflow-visible min-h-[44px] justify-center rounded-md px-2.5 py-2";
  return [
    base,
    shape,
    resolveTaskCardSurfaceClass(params),
    params.draggable && !params.readonly ? "cursor-grab active:cursor-grabbing" : "cursor-pointer",
    params.isDragging
      ? "border-dashed border-primary/55 bg-muted/20 [&>*]:invisible"
      : "",
  ]
    .filter(Boolean)
    .join(" ");
}
