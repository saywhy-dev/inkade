import {
  analyzeTaskTiming,
  classifyTaskDateTone,
  extractInlineTags,
  type Space,
  type TaskBucket,
  type TaskDeadlineStatus,
  type TaskScheduleQuadrant,
  type WorkspaceTaskItem,
} from "@inkade/core";
import { computeDeferTargetDate } from "../shell/daily-studio.ts";
import { resolveTaskDisplayTitle } from "../shared/task-presenters.ts";

interface TaskCardTiming {
  readonly bucket: TaskBucket;
  readonly deadlineStatus: TaskDeadlineStatus;
  readonly daysUntilDue: number | null;
  readonly quadrant: TaskScheduleQuadrant;
}

/** Structural subset of `TaskItemCardProps` the derivations read; keeps this module cycle-free. */
export interface TaskCardDerivationInput {
  readonly item: WorkspaceTaskItem;
  readonly todayDate: string;
  readonly untitledLabel: string;
  readonly space?: Space | undefined;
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
  readonly subtasks: NonNullable<WorkspaceTaskItem["subtasks"]>;
  readonly subtasksDone: number;
  readonly showHoverActions: boolean;
  readonly showLeadingBatch: boolean;
}

/**
 * Every derived boolean a card renders from. Extracted so the component tree stays declarative and
 * each date/tag/title decision is inspectable instead of buried in JSX branches.
 */
export function resolveTaskCardDerivations(input: TaskCardDerivationInput): TaskCardDerivations {
  const { checkedForBatch, compact, item, todayDate, untitledLabel } = input;
  const readonly = input.readonly ?? false;
  const selected = input.selected ?? false;
  const selectionActive = input.selectionActive ?? false;
  const schedulePopoverOpen = input.schedulePopoverOpen;

  const effectiveScheduledDate = item.node.scheduledDate ?? null;
  const isCompleted = item.node.checked === true;
  const timing = analyzeTaskTiming(
    {
      checked: item.node.checked,
      scheduledDate: effectiveScheduledDate,
      dueDate: item.node.dueDate ?? null,
    },
    todayDate,
  );
  const dateTone = classifyTaskDateTone(effectiveScheduledDate, todayDate, isCompleted);
  const tagLimit = compact ? 2 : 3;
  const mergedTags = [
    ...new Set([...extractInlineTags(item.node.contentMarkdown), ...item.document.tags]),
  ].slice(0, tagLimit);
  const subtasks = item.subtasks ?? [];

  return {
    effectiveScheduledDate,
    isCompleted,
    timing,
    isOverdue: !item.node.rolledOverToDocId && dateTone === "overdue",
    isToday: dateTone === "today",
    isTomorrow: effectiveScheduledDate === computeDeferTargetDate(todayDate, "tomorrow"),
    mergedTags,
    cleanTitle: resolveTaskDisplayTitle(item.node, untitledLabel, { extraTags: mergedTags }),
    cleanMarkdownTitle: resolveTaskDisplayTitle(item.node, "", {
      preferMarkdown: true,
      extraTags: mergedTags,
    }),
    subtasks,
    subtasksDone: subtasks.filter((sub) => sub.checked).length,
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
    selected: "border-primary/70 bg-surface-active ring-2 ring-primary/25",
    default: "border-border/65 bg-background hover:border-foreground/20",
  },
  list: {
    recent: "bg-transparent opacity-55",
    batch: "bg-primary/[0.05] ring-1 ring-inset ring-primary/35",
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
      ? "overflow-visible min-h-[44px] justify-center rounded-md border-b border-border/45 px-2.5 py-1.5"
      : "overflow-visible min-h-[44px] justify-center rounded-md border-b border-border/45 px-2.5 py-2";
  return [
    base,
    shape,
    resolveTaskCardSurfaceClass(params),
    params.draggable && !params.readonly ? "cursor-grab active:cursor-grabbing" : "",
    params.isDragging ? "border-primary/60 opacity-45" : "",
  ]
    .filter(Boolean)
    .join(" ");
}
