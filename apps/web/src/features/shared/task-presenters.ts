import {
  extractInlineTags,
  TASK_PRIORITIES,
  type TaskPriority,
  type TaskRecurrencePreset,
  type TaskRecurrenceRule,
  type TaskScheduleSlot,
  type WorkflowStateCategory,
} from "@inkade/core";

export type TaskPriorityShortcut = "1" | "2" | "3" | "4" | "0";

export type TaskPriorityFullLabelKey =
  | "tasks.priorityP1"
  | "tasks.priorityP2"
  | "tasks.priorityP3"
  | "tasks.priorityP4"
  | "tasks.priorityNone";

export type TaskPriorityShortLabelKey =
  | "tasks.priorityShortP1"
  | "tasks.priorityShortP2"
  | "tasks.priorityShortP3"
  | "tasks.priorityShortP4"
  | "tasks.priorityShortNone";

export type TaskPrioritySemanticLabelKey =
  | "tasks.priorityUrgent"
  | "tasks.priorityHigh"
  | "tasks.priorityMedium"
  | "tasks.priorityLow";

export type TaskPriorityLabelKey = TaskPriorityFullLabelKey | TaskPriorityShortLabelKey;

export interface TaskPriorityStyleSpec {
  readonly iconClass: string;
  readonly dotClass: string;
  readonly pillClass: string;
}

export interface TaskPriorityMeta extends TaskPriorityStyleSpec {
  readonly priority: TaskPriority;
  readonly shortcut: TaskPriorityShortcut;
  readonly labelKey: TaskPriorityFullLabelKey;
  readonly shortLabelKey: TaskPriorityShortLabelKey;
  readonly semanticKey: TaskPrioritySemanticLabelKey | null;
}

/**
 * Single source of truth for ordered task priority metadata, shortcuts (`none` = `"0"`),
 * semantic classes, and i18n keys across Web pickers, badges, and keyboard cycling.
 */
export const TASK_PRIORITY_META: readonly TaskPriorityMeta[] = [
  {
    priority: TASK_PRIORITIES.byKey.P1,
    shortcut: "1",
    iconClass: "text-red-500 dark:text-red-400",
    dotClass: "bg-red-500",
    pillClass:
      "border-red-500/25 bg-red-500/10 text-red-700 dark:border-red-400/30 dark:bg-red-500/15 dark:text-red-400",
    labelKey: "tasks.priorityP1",
    shortLabelKey: "tasks.priorityShortP1",
    semanticKey: "tasks.priorityUrgent",
  },
  {
    priority: TASK_PRIORITIES.byKey.P2,
    shortcut: "2",
    iconClass: "text-amber-600 dark:text-warning",
    dotClass: "bg-warning",
    pillClass: "border-warning-border bg-warning-subtle text-warning-text",
    labelKey: "tasks.priorityP2",
    shortLabelKey: "tasks.priorityShortP2",
    semanticKey: "tasks.priorityHigh",
  },
  {
    priority: TASK_PRIORITIES.byKey.P3,
    shortcut: "3",
    iconClass: "text-sky-600 dark:text-sky-400",
    dotClass: "bg-blue-500",
    pillClass:
      "border-sky-500/25 bg-sky-500/10 text-sky-700 dark:border-sky-400/30 dark:bg-sky-500/15 dark:text-sky-400",
    labelKey: "tasks.priorityP3",
    shortLabelKey: "tasks.priorityShortP3",
    semanticKey: "tasks.priorityMedium",
  },
  {
    priority: TASK_PRIORITIES.byKey.P4,
    shortcut: "4",
    iconClass: "text-muted-foreground",
    dotClass: "bg-slate-400 dark:bg-slate-500",
    pillClass: "border-border/70 bg-muted/70 text-muted-foreground",
    labelKey: "tasks.priorityP4",
    shortLabelKey: "tasks.priorityShortP4",
    semanticKey: "tasks.priorityLow",
  },
  {
    priority: TASK_PRIORITIES.byKey.None,
    shortcut: "0",
    iconClass: "",
    dotClass: "bg-muted-foreground/35",
    pillClass: "",
    labelKey: "tasks.priorityNone",
    shortLabelKey: "tasks.priorityShortNone",
    semanticKey: null,
  },
];

export const TASK_PRIORITY_STYLES: Readonly<Record<TaskPriority, TaskPriorityStyleSpec>> =
  Object.fromEntries(
    TASK_PRIORITY_META.map((entry) => [
      entry.priority,
      {
        iconClass: entry.iconClass,
        dotClass: entry.dotClass,
        pillClass: entry.pillClass,
      },
    ]),
  ) as Record<TaskPriority, TaskPriorityStyleSpec>;

const FULL_PRIORITY_LABEL_KEYS: Readonly<Record<TaskPriority, TaskPriorityLabelKey>> =
  Object.fromEntries(
    TASK_PRIORITY_META.map((entry) => [entry.priority, entry.labelKey]),
  ) as Record<TaskPriority, TaskPriorityLabelKey>;

const SHORT_PRIORITY_LABEL_KEYS: Readonly<Record<TaskPriority, TaskPriorityLabelKey>> =
  Object.fromEntries(
    TASK_PRIORITY_META.map((entry) => [
      entry.priority,
      entry.priority === TASK_PRIORITIES.byKey.None ? entry.labelKey : entry.shortLabelKey,
    ]),
  ) as Record<TaskPriority, TaskPriorityLabelKey>;

export function getTaskPriorityStyle(
  priority: TaskPriority | null | undefined,
): TaskPriorityStyleSpec {
  const key = priority ?? "none";
  return Object.prototype.hasOwnProperty.call(TASK_PRIORITY_STYLES, key)
    ? TASK_PRIORITY_STYLES[key]
    : TASK_PRIORITY_STYLES.none;
}

export function getTaskPriorityLabelKey(
  priority: TaskPriority | null | undefined,
  short = false,
): TaskPriorityLabelKey {
  const key = priority ?? "none";
  const table = short ? SHORT_PRIORITY_LABEL_KEYS : FULL_PRIORITY_LABEL_KEYS;
  return Object.prototype.hasOwnProperty.call(table, key) ? table[key] : "tasks.priorityNone";
}

export type TaskSlotLabelKey =
  | "tasks.slotMorning"
  | "tasks.slotAfternoon"
  | "tasks.slotEvening";

const TASK_SLOT_LABEL_KEYS: Readonly<Record<TaskScheduleSlot, TaskSlotLabelKey>> = {
  morning: "tasks.slotMorning",
  afternoon: "tasks.slotAfternoon",
  evening: "tasks.slotEvening",
};

export function getTaskSlotLabelKey(slot: TaskScheduleSlot): TaskSlotLabelKey {
  return TASK_SLOT_LABEL_KEYS[slot];
}

export type TaskRecurrenceLabelKey =
  | "tasks.recurrenceDaily"
  | "tasks.recurrenceWeekdays"
  | "tasks.recurrenceWeekly"
  | "tasks.recurrenceMonthly"
  | "tasks.recurrenceCustom";

const RECURRENCE_LABEL_KEYS: Readonly<Record<TaskRecurrencePreset, TaskRecurrenceLabelKey>> = {
  daily: "tasks.recurrenceDaily",
  weekdays: "tasks.recurrenceWeekdays",
  weekly: "tasks.recurrenceWeekly",
  monthly: "tasks.recurrenceMonthly",
};

export function getTaskRecurrenceLabelKey(rule: TaskRecurrenceRule): TaskRecurrenceLabelKey {
  if (Object.prototype.hasOwnProperty.call(RECURRENCE_LABEL_KEYS, rule)) {
    return RECURRENCE_LABEL_KEYS[rule as TaskRecurrencePreset];
  }
  return "tasks.recurrenceCustom";
}

export interface WorkflowStateCategoryStyleSpec {
  readonly dotClass: string;
  readonly pillClass: string;
  readonly textClass: string;
}

const WORKFLOW_STATE_CATEGORY_STYLES: Readonly<
  Record<WorkflowStateCategory, WorkflowStateCategoryStyleSpec>
> = {
  triage: {
    dotClass: "bg-amber-500",
    pillClass:
      "border-amber-500/25 bg-amber-500/10 text-amber-700 dark:border-amber-400/30 dark:bg-amber-500/15 dark:text-amber-400",
    textClass: "text-amber-600 dark:text-amber-400",
  },
  backlog: {
    dotClass: "bg-slate-400 dark:bg-slate-500",
    pillClass: "border-border/70 bg-muted/70 text-muted-foreground",
    textClass: "text-muted-foreground",
  },
  unstarted: {
    dotClass: "bg-sky-500",
    pillClass:
      "border-sky-500/25 bg-sky-500/10 text-sky-700 dark:border-sky-400/30 dark:bg-sky-500/15 dark:text-sky-400",
    textClass: "text-sky-600 dark:text-sky-400",
  },
  started: {
    dotClass: "bg-indigo-500",
    pillClass:
      "border-indigo-500/25 bg-indigo-500/10 text-indigo-700 dark:border-indigo-400/30 dark:bg-indigo-500/15 dark:text-indigo-400",
    textClass: "text-indigo-600 dark:text-indigo-400",
  },
  completed: {
    dotClass: "bg-emerald-500",
    pillClass:
      "border-emerald-500/25 bg-emerald-500/10 text-emerald-700 dark:border-emerald-400/30 dark:bg-emerald-500/15 dark:text-emerald-400",
    textClass: "text-emerald-600 dark:text-emerald-400",
  },
  canceled: {
    dotClass: "bg-rose-400",
    pillClass:
      "border-rose-500/25 bg-rose-500/10 text-rose-700 dark:border-rose-400/30 dark:bg-rose-500/15 dark:text-rose-400",
    textClass: "text-rose-600 dark:text-rose-400",
  },
};

export function getWorkflowStateCategoryStyle(
  category: WorkflowStateCategory | null | undefined,
): WorkflowStateCategoryStyleSpec {
  const key = category ?? "unstarted";
  return Object.prototype.hasOwnProperty.call(WORKFLOW_STATE_CATEGORY_STYLES, key)
    ? WORKFLOW_STATE_CATEGORY_STYLES[key]
    : WORKFLOW_STATE_CATEGORY_STYLES.unstarted;
}

function stripTrailingInlineTags(text: string, tags: readonly string[]): string {
  if (!text || tags.length === 0) return text;
  const tagSet = new Set(tags.map((tag) => tag.toLowerCase()));
  let result = text.trimEnd();
  while (result.length > 0) {
    const match = result.match(/(?:\s+|^)#([\p{L}\p{N}_/-]+)$/u);
    if (!match) break;
    const matchedTag = match[1];
    if (!matchedTag || !tagSet.has(matchedTag.toLowerCase())) break;
    result = result.slice(0, result.length - match[0].length).trimEnd();
  }
  return result.length > 0 ? result : text;
}

export interface ResolveTaskDisplayTitleOptions {
  readonly preferMarkdown?: boolean;
  readonly extraTags?: readonly string[];
}

/**
 * Resolves the canonical single-line task title for cards, board items, and calendar events,
 * stripping trailing inline `#tags` that are already displayed as separate TagPills.
 */
export function resolveTaskDisplayTitle(
  item: {
    readonly title?: string | null | undefined;
    readonly contentText?: string | null | undefined;
    readonly contentMarkdown?: string | null | undefined;
  },
  fallback = "",
  options?: ResolveTaskDisplayTitleOptions,
): string {
  const raw = options?.preferMarkdown
    ? (item.contentMarkdown || item.title || item.contentText || "").trim()
    : (item.title || item.contentText || item.contentMarkdown || "").trim();
  if (!raw) return fallback;
  const tagSource = item.contentMarkdown || item.title || "";
  const inlineTags = tagSource ? extractInlineTags(tagSource) : [];
  const tags = options?.extraTags?.length
    ? [...new Set([...inlineTags, ...options.extraTags])]
    : inlineTags;
  const stripped = stripTrailingInlineTags(raw, tags);
  return stripped || fallback;
}

export const AGENDA_CONFIG = {
  startHour: 6,
  endHour: 22,
  endHourBound: 22.5,
  defaultDurationMin: 30,
  minDurationMin: 15,
  maxDurationMin: 480,
  slotGranularityMin: 15,
  maxStartMinOfDay: 23 * 60 + 45,
  scrollTime: "08:00:00",
  slotMinTime: "06:00:00",
  slotMaxTime: "22:30:00",
  slotDuration: "00:15:00",
  snapDuration: "00:15:00",
} as const;

export function clampAgendaDurationMin(durationMin: number | null | undefined): number {
  if (durationMin === null || durationMin === undefined || !Number.isFinite(durationMin)) {
    return AGENDA_CONFIG.defaultDurationMin;
  }
  return Math.max(
    AGENDA_CONFIG.minDurationMin,
    Math.min(AGENDA_CONFIG.maxDurationMin, Math.round(durationMin)),
  );
}
