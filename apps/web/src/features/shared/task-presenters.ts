import {
  extractInlineTags,
  type TaskPriority,
  type TaskRecurrenceRule,
  type TaskScheduleSlot,
  type TaskSourceEngine,
} from "@inkade/core";

export type KanbanGroupMode = "status" | "priority" | "branch";

export interface TaskPriorityStyleSpec {
  readonly iconClass: string;
  readonly dotClass: string;
  readonly pillClass: string;
}

export const TASK_PRIORITY_STYLES: Readonly<Record<TaskPriority, TaskPriorityStyleSpec>> = {
  p1: {
    iconClass: "text-red-500 dark:text-red-400",
    dotClass: "bg-red-500",
    pillClass:
      "bg-red-500/10 text-red-700 dark:bg-red-500/15 dark:text-red-400",
  },
  p2: {
    iconClass: "text-amber-600 dark:text-warning",
    dotClass: "bg-warning",
    pillClass:
      "bg-warning/10 text-warning-text dark:bg-warning/15 dark:text-warning",
  },
  p3: {
    iconClass: "text-sky-600 dark:text-sky-400",
    dotClass: "bg-blue-500",
    pillClass:
      "bg-sky-500/10 text-sky-700 dark:bg-sky-500/15 dark:text-sky-400",
  },
  p4: {
    iconClass: "text-muted-foreground",
    dotClass: "bg-slate-400 dark:bg-slate-500",
    pillClass: "bg-muted/70 text-muted-foreground",
  },
  none: {
    iconClass: "",
    dotClass: "bg-muted-foreground/35",
    pillClass: "",
  },
};

export type TaskPriorityLabelKey =
  | "tasks.priorityP1"
  | "tasks.priorityP2"
  | "tasks.priorityP3"
  | "tasks.priorityP4"
  | "tasks.priorityNone"
  | "tasks.priorityShortP1"
  | "tasks.priorityShortP2"
  | "tasks.priorityShortP3"
  | "tasks.priorityShortP4";

const FULL_PRIORITY_LABEL_KEYS: Readonly<Record<TaskPriority, TaskPriorityLabelKey>> = {
  p1: "tasks.priorityP1",
  p2: "tasks.priorityP2",
  p3: "tasks.priorityP3",
  p4: "tasks.priorityP4",
  none: "tasks.priorityNone",
};

const SHORT_PRIORITY_LABEL_KEYS: Readonly<Record<TaskPriority, TaskPriorityLabelKey>> = {
  p1: "tasks.priorityShortP1",
  p2: "tasks.priorityShortP2",
  p3: "tasks.priorityShortP3",
  p4: "tasks.priorityShortP4",
  none: "tasks.priorityNone",
};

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
  | "tasks.slotEvening"
  | "tasks.slotToday";

const TASK_SLOT_LABEL_KEYS: Readonly<Record<TaskScheduleSlot, TaskSlotLabelKey>> = {
  morning: "tasks.slotMorning",
  afternoon: "tasks.slotAfternoon",
  evening: "tasks.slotEvening",
  today: "tasks.slotToday",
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

const RECURRENCE_LABEL_KEYS: Readonly<Record<TaskRecurrenceRule, TaskRecurrenceLabelKey>> = {
  daily: "tasks.recurrenceDaily",
  weekdays: "tasks.recurrenceWeekdays",
  weekly: "tasks.recurrenceWeekly",
  monthly: "tasks.recurrenceMonthly",
  custom: "tasks.recurrenceCustom",
};

export function getTaskRecurrenceLabelKey(rule: TaskRecurrenceRule): TaskRecurrenceLabelKey {
  return RECURRENCE_LABEL_KEYS[rule] ?? "tasks.recurrenceCustom";
}

export type TaskSourceEngineBadgeKey =
  | "tasks.sourceBadgeOutline"
  | "tasks.sourceBadgeArticle"
  | "tasks.sourceBadgeClip";

export function getTaskSourceEngineBadgeKey(
  sourceEngine?: TaskSourceEngine,
  docKind?: string,
): TaskSourceEngineBadgeKey {
  const effectiveKind = docKind ?? (sourceEngine === "markdown" ? "article" : "outline");
  if (effectiveKind === "clip") return "tasks.sourceBadgeClip";
  if (effectiveKind === "article" || sourceEngine === "markdown") {
    return "tasks.sourceBadgeArticle";
  }
  return "tasks.sourceBadgeOutline";
}

export function isMarkdownTaskItem(item: {
  readonly sourceEngine?: TaskSourceEngine | undefined;
  readonly document?: { readonly kind?: string | undefined } | undefined;
}): boolean {
  return (
    item.sourceEngine === "markdown" ||
    item.document?.kind === "article" ||
    item.document?.kind === "clip"
  );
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
  node: {
    readonly contentText?: string | null | undefined;
    readonly contentMarkdown?: string | null | undefined;
  },
  fallback = "",
  options?: ResolveTaskDisplayTitleOptions,
): string {
  const raw = options?.preferMarkdown
    ? (node.contentMarkdown || node.contentText || "").trim()
    : (node.contentText || node.contentMarkdown || "").trim();
  if (!raw) return fallback;
  const inlineTags = node.contentMarkdown ? extractInlineTags(node.contentMarkdown) : [];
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
