import * as chrono from "chrono-node";
import { RRuleTemporal } from "rrule-temporal";
import { Temporal } from "temporal-polyfill";
import {
  formatLocalIsoDate,
  MINUTES_PER_DAY,
  parseClockTimeHm,
  parseIsoCalendarDate,
  parseTimeRangeHm,
  shiftLocalCalendarDate,
} from "./dates.ts";
import {
  slotForScheduledStartMin,
  TASK_SCHEDULE_SLOTS,
  type TaskScheduleSlot,
} from "./schedule.ts";
import {
  RRULE_STRING_REGEX,
  type TaskBucket,
  type TaskDeadlineStatus,
  type TaskPriority,
  type TaskRecurrencePreset,
  type TaskRecurrenceRule,
  type TaskScheduleQuadrant,
} from "./task-schemas.ts";

export function normalizeTaskRecurrenceRruleBody(rule: string): string | null {
  const trimmed = rule.trim();
  if (!trimmed) return null;
  switch (trimmed.toLowerCase()) {
    case "daily":
      return "FREQ=DAILY";
    case "weekdays":
      return "FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR";
    case "weekly":
      return "FREQ=WEEKLY";
    case "monthly":
      return "FREQ=MONTHLY";
    default: {
      if (!RRULE_STRING_REGEX.test(trimmed)) return null;
      return trimmed.replace(/^RRULE:/i, "").toUpperCase();
    }
  }
}

export function isValidTaskRecurrenceRule(value: string): boolean {
  const body = normalizeTaskRecurrenceRruleBody(value);
  if (!body) return false;
  try {
    // Validate against rrule-temporal parser using a canonical UTC DTSTART.
    new RRuleTemporal({
      rruleString: `DTSTART;TZID=UTC:20260101T000000\nRRULE:${body}`,
    });
    return true;
  } catch {
    // intentional-fallback: best-effort check failed; treat as false
    return false;
  }
}

export interface ParsedQuickTaskSyntax {
  readonly title: string;
  readonly priority?: TaskPriority | undefined;
  /** `null` when explicitly targeted at Anytime; `undefined` when unspecified in text. */
  readonly scheduledDate?: string | null | undefined;
  readonly scheduledStartMin?: number | undefined;
  readonly scheduledSlot?: TaskScheduleSlot | undefined;
  readonly durationMin?: number | undefined;
  readonly dueDate?: string | null | undefined;
  readonly dueTimeMin?: number | undefined;
  readonly recurrenceRule?: TaskRecurrenceRule | undefined;
  readonly tags?: readonly string[] | undefined;
}

export interface TaskTimingInput {
  readonly completedAt?: string | null | undefined;
  readonly canceledAt?: string | null | undefined;
  readonly scheduledDate?: string | null | undefined;
  readonly dueDate?: string | null | undefined;
}

function resolveRelativeDatePhrase(phrase: string, ref: Date): string | null {
  const trimmed = phrase.trim();
  if (!trimmed) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed) && parseIsoCalendarDate(trimmed)) {
    return trimmed;
  }
  if (/^(today|今天|今日)$/i.test(trimmed)) {
    return formatLocalIsoDate(ref);
  }
  if (/^(tomorrow|明天|明日)$/i.test(trimmed)) {
    return formatLocalIsoDate(shiftLocalCalendarDate(ref, 1));
  }
  if (/^(next\s+monday|下周一)$/i.test(trimmed)) {
    const dow = ref.getDay();
    const delta = dow === 0 ? 1 : 8 - dow;
    return formatLocalIsoDate(shiftLocalCalendarDate(ref, delta));
  }
  const zhMatch = chrono.zh.hans.parse(trimmed, ref, { forwardDate: true })[0];
  if (zhMatch && (zhMatch.start.isCertain("day") || zhMatch.start.isCertain("weekday"))) {
    return formatLocalIsoDate(zhMatch.start.date());
  }
  const enMatch = chrono.en.parse(trimmed, ref, { forwardDate: true })[0];
  if (enMatch && (enMatch.start.isCertain("day") || enMatch.start.isCertain("weekday"))) {
    return formatLocalIsoDate(enMatch.start.date());
  }
  return null;
}

function stripOnce(
  text: string,
  pattern: RegExp,
  onMatch: (m: RegExpExecArray) => boolean,
): string {
  const match = pattern.exec(text);
  if (!match || !onMatch(match)) return text;
  return `${text.slice(0, match.index)} ${text.slice(match.index + match[0].length)}`;
}

function extractDeadlineField(
  input: string,
  ref: Date,
): { working: string; dueDate?: string | null; dueTimeMin?: number } {
  let working = input;
  let dueDate: string | null | undefined;
  let dueTimeMin: number | undefined;

  const parseDueToken = (rawToken: string): boolean => {
    const splitMatch = /^(.+?)[T@]([01]?\d:[0-5]\d|2[0-3]:[0-5]\d)$/i.exec(rawToken);
    if (splitMatch?.[1] && splitMatch[2]) {
      const dateResolved = resolveRelativeDatePhrase(splitMatch[1], ref);
      const timeParsed = parseClockTimeHm(splitMatch[2]);
      if (!dateResolved || timeParsed === null) return false;
      dueDate = dateResolved;
      dueTimeMin = timeParsed;
      return true;
    }
    const resolved = resolveRelativeDatePhrase(rawToken, ref);
    if (!resolved) return false;
    dueDate = resolved;
    return true;
  };

  working = stripOnce(working, /(?:^|\s)(?:@?due[:=]|@?截止[:=]?)([^\s]+)(?=\s|$)/i, (m) =>
    m[1] ? parseDueToken(m[1]) : false,
  );
  if (dueDate === undefined) {
    working = stripOnce(working, /(?:^|\s)⏳([^\s]+)(?=\s|$)/u, (m) =>
      m[1] ? parseDueToken(m[1]) : false,
    );
  }
  return {
    working,
    ...(dueDate !== undefined ? { dueDate } : {}),
    ...(dueTimeMin !== undefined ? { dueTimeMin } : {}),
  };
}

function extractPriorityAndTags(input: string): {
  working: string;
  priority?: TaskPriority;
  tags?: readonly string[];
} {
  let priority: TaskPriority | undefined;
  let working = stripOnce(input, /(?:^|\s)(!p?([1-4])|\bp([1-4])\b)(?=\s|$)/i, (m) => {
    const level = m[2] ?? m[3];
    if (!level) return false;
    priority = `p${level}` as TaskPriority;
    return true;
  });

  const tagSet = new Set<string>();
  const tagPattern = /(?:^|\s)#([a-zA-Z_\p{Script=Han}][a-zA-Z0-9_/\-\p{Script=Han}]{0,63})(?=\s|$)/u;
  while (tagSet.size < 20) {
    const next = stripOnce(working, tagPattern, (m) => {
      const tag = m[1]?.trim().toLowerCase();
      if (!tag) return false;
      tagSet.add(tag);
      return true;
    });
    if (next === working) break;
    working = next;
  }

  return {
    working,
    ...(priority !== undefined ? { priority } : {}),
    ...(tagSet.size > 0 ? { tags: [...tagSet] } : {}),
  };
}

const RECURRENCE_KEYWORD_RULES: readonly (readonly [RegExp, TaskRecurrencePreset])[] = [
  [/(?:^|\s)(every\s+day|daily|每天|每日)(?=\s|$)/i, "daily"],
  [/(?:^|\s)(every\s+weekdays?|weekdays|工作日)(?=\s|$)/i, "weekdays"],
  [/(?:^|\s)(every\s+week|weekly|每周)(?=\s|$)/i, "weekly"],
  [/(?:^|\s)(every\s+month|monthly|每月)(?=\s|$)/i, "monthly"],
];

function extractRecurrenceField(input: string): {
  working: string;
  recurrenceRule?: TaskRecurrenceRule;
} {
  let recurrenceRule: TaskRecurrenceRule | undefined;
  let working = stripOnce(
    input,
    /(?:^|\s)(?:rrule:)?(FREQ=(?:DAILY|WEEKLY|MONTHLY|YEARLY)(?:;[A-Z0-9_]+=[A-Z0-9_,+-]+)*)(?=\s|$)/i,
    (m) => {
      const rule = m[1]?.toUpperCase();
      if (!rule || !isValidTaskRecurrenceRule(rule)) return false;
      recurrenceRule = rule;
      return true;
    },
  );
  if (recurrenceRule) {
    return { working, recurrenceRule };
  }
  for (const [pattern, preset] of RECURRENCE_KEYWORD_RULES) {
    working = stripOnce(working, pattern, () => {
      recurrenceRule = preset;
      return true;
    });
    if (recurrenceRule) break;
  }
  return {
    working,
    ...(recurrenceRule !== undefined ? { recurrenceRule } : {}),
  };
}

function extractTimeAndDuration(input: string): {
  working: string;
  scheduledStartMin?: number;
  durationMin?: number;
} {
  let scheduledStartMin: number | undefined;
  let durationMin: number | undefined;
  let working = stripOnce(
    input,
    /(?:^|\s)⏰?(\d{1,2}:[0-5]\d\s*[-~–]\s*\d{1,2}:[0-5]\d)(?=\s|$)/u,
    (m) => {
      const range = m[1] ? parseTimeRangeHm(m[1]) : null;
      if (!range) {
        const startPart = m[1]?.split(/[-~–]/)[0];
        const fallbackStart = startPart ? parseClockTimeHm(startPart) : null;
        if (fallbackStart === null) return false;
        scheduledStartMin = fallbackStart;
        return true;
      }
      scheduledStartMin = range.startMin;
      durationMin = range.durationMin;
      return true;
    },
  );
  if (scheduledStartMin === undefined) {
    working = stripOnce(working, /(?:^|\s)⏰?([01]?\d:[0-5]\d|2[0-3]:[0-5]\d)(?=\s|$)/u, (m) => {
      const parsed = m[1] ? parseClockTimeHm(m[1]) : null;
      if (parsed === null) return false;
      scheduledStartMin = parsed;
      return true;
    });
  }
  if (durationMin === undefined) {
    working = stripOnce(working, /(?:^|\s)~?(\d+(?:\.\d+)?)\s*(hours?|hrs?|h|小时)(?=\s|$)/i, (m) => {
      const num = Number(m[1]);
      if (!Number.isFinite(num) || num <= 0 || num > 24) return false;
      durationMin = Math.round(num * 60);
      return true;
    });
  }
  if (durationMin === undefined) {
    working = stripOnce(working, /(?:^|\s)~?(\d+)\s*(minutes?|mins?|m|分钟|分)(?=\s|$)/i, (m) => {
      const num = Number(m[1]);
      if (!Number.isFinite(num) || num <= 0 || num > MINUTES_PER_DAY) return false;
      durationMin = Math.round(num);
      return true;
    });
  }
  return {
    working,
    ...(scheduledStartMin !== undefined ? { scheduledStartMin } : {}),
    ...(durationMin !== undefined ? { durationMin } : {}),
  };
}

const SLOT_KEYWORD_RULES: readonly (readonly [RegExp, TaskScheduleSlot])[] = [
  [/(?:^|\s)(morning|上午|早上)(?=\s|$)/i, "morning"],
  [/(?:^|\s)(afternoon|下午)(?=\s|$)/i, "afternoon"],
  [/(?:^|\s)(evening|tonight|晚上|今晚)(?=\s|$)/i, "evening"],
];

function extractScheduleDateAndSlot(
  input: string,
  ref: Date,
): { working: string; scheduledDate?: string | null; scheduledSlot?: TaskScheduleSlot } {
  let scheduledDate: string | null | undefined;
  let scheduledSlot: TaskScheduleSlot | undefined;

  const dateExtractors: readonly (readonly [RegExp, (m: RegExpExecArray) => string | null | undefined])[] = [
    [/(?:^|\s)@?(anytime|随时|待定)(?=\s|$)/i, () => null],
    [
      /(?:^|\s)@?(\d{4}-\d{2}-\d{2})(?=\s|$)/,
      (m) => (m[1] && parseIsoCalendarDate(m[1]) ? m[1] : undefined),
    ],
    [/(?:^|\s)@?(today|今天|今日)(?=\s|$)/i, () => formatLocalIsoDate(ref)],
    [/(?:^|\s)@?(tomorrow|明天|明日)(?=\s|$)/i, () => formatLocalIsoDate(shiftLocalCalendarDate(ref, 1))],
    [
      /(?:^|\s)@?(next\s+monday|下周一)(?=\s|$)/i,
      () => {
        const dow = ref.getDay();
        return formatLocalIsoDate(shiftLocalCalendarDate(ref, dow === 0 ? 1 : 8 - dow));
      },
    ],
  ];

  let working = input;
  for (const [pattern, resolver] of dateExtractors) {
    working = stripOnce(working, pattern, (m) => {
      const resolved = resolver(m);
      if (resolved === undefined) return false;
      scheduledDate = resolved;
      return true;
    });
    if (scheduledDate !== undefined) break;
  }

  for (const [pattern, slot] of SLOT_KEYWORD_RULES) {
    working = stripOnce(working, pattern, () => {
      scheduledSlot = slot;
      return true;
    });
    if (scheduledSlot) break;
  }

  return {
    working,
    ...(scheduledDate !== undefined ? { scheduledDate } : {}),
    ...(scheduledSlot !== undefined ? { scheduledSlot } : {}),
  };
}

function resolveChronoMatchFields(
  match: chrono.ParsedResult,
  current: {
    readonly scheduledDate?: string | null | undefined;
    readonly scheduledStartMin?: number | undefined;
    readonly durationMin?: number | undefined;
  },
): {
  scheduledDate?: string | null;
  scheduledStartMin?: number;
  durationMin?: number;
} {
  let { scheduledDate, scheduledStartMin, durationMin } = current;
  const startDate = match.start.date();
  const hasCalendarDay =
    match.start.isCertain("day") ||
    match.start.isCertain("weekday") ||
    match.start.isCertain("month");
  if (scheduledDate === undefined && hasCalendarDay) {
    scheduledDate = formatLocalIsoDate(startDate);
  }
  if (scheduledStartMin === undefined && match.start.isCertain("hour")) {
    const hh = match.start.get("hour") ?? startDate.getHours();
    const mm = match.start.get("minute") ?? startDate.getMinutes();
    scheduledStartMin = Math.max(0, Math.min(1439, hh * 60 + mm));
    if (match.end?.isCertain("hour") && durationMin === undefined) {
      const diffMin = Math.round((match.end.date().getTime() - startDate.getTime()) / 60000);
      if (diffMin > 0 && diffMin <= MINUTES_PER_DAY) {
        durationMin = diffMin;
      }
    }
  }
  return {
    ...(scheduledDate !== undefined ? { scheduledDate } : {}),
    ...(scheduledStartMin !== undefined ? { scheduledStartMin } : {}),
    ...(durationMin !== undefined ? { durationMin } : {}),
  };
}

function applyChronoFallback(
  input: string,
  referenceDate: Date,
  current: {
    readonly scheduledDate?: string | null | undefined;
    readonly scheduledStartMin?: number | undefined;
    readonly durationMin?: number | undefined;
  },
): {
  working: string;
  scheduledDate?: string | null;
  scheduledStartMin?: number;
  durationMin?: number;
} {
  const hasNaturalTimeHint = /(?:\d+\s*(?:点|时|am|pm)|\d{1,2}[:：]\d{2}|at\s+\d)/i.test(input);
  const canSkip =
    current.scheduledDate === null ||
    (current.scheduledDate !== undefined &&
      (current.scheduledStartMin !== undefined || !hasNaturalTimeHint));
  if (canSkip) {
    return {
      working: input,
      ...(current.scheduledDate !== undefined ? { scheduledDate: current.scheduledDate } : {}),
      ...(current.scheduledStartMin !== undefined
        ? { scheduledStartMin: current.scheduledStartMin }
        : {}),
      ...(current.durationMin !== undefined ? { durationMin: current.durationMin } : {}),
    };
  }

  const candidates = [
    ...chrono.zh.hans.parse(input, referenceDate, { forwardDate: true }),
    ...chrono.en.strict.parse(input, referenceDate, { forwardDate: true }),
  ];
  const match = candidates.find((candidate) => {
    const trimmedText = candidate.text.trim();
    if (!trimmedText || /^\d+$/.test(trimmedText)) return false;
    return (
      candidate.start.isCertain("day") ||
      candidate.start.isCertain("weekday") ||
      (candidate.start.isCertain("hour") && /\d/.test(trimmedText))
    );
  });

  if (!match) {
    return {
      working: input,
      ...(current.scheduledDate !== undefined ? { scheduledDate: current.scheduledDate } : {}),
      ...(current.scheduledStartMin !== undefined
        ? { scheduledStartMin: current.scheduledStartMin }
        : {}),
      ...(current.durationMin !== undefined ? { durationMin: current.durationMin } : {}),
    };
  }

  const resolved = resolveChronoMatchFields(match, current);
  const startIdx = match.index > 0 && input[match.index - 1] === "@" ? match.index - 1 : match.index;
  const working = `${input.slice(0, startIdx)} ${input.slice(match.index + match.text.length)}`;
  return { working, ...resolved };
}

/**
 * Parses quick-add task syntax in English, Chinese, or mixed input into first-class `Task` fields.
 */
export function parseQuickTaskSyntax(
  raw: string,
  referenceDate: Date = new Date(),
): ParsedQuickTaskSyntax {
  const ref = new Date(
    referenceDate.getFullYear(),
    referenceDate.getMonth(),
    referenceDate.getDate(),
  );

  const deadlinePass = extractDeadlineField(raw, ref);
  const priorityTagPass = extractPriorityAndTags(deadlinePass.working);
  const recurrencePass = extractRecurrenceField(priorityTagPass.working);
  const timePass = extractTimeAndDuration(recurrencePass.working);
  const dateSlotPass = extractScheduleDateAndSlot(timePass.working, ref);
  const nlpPass = applyChronoFallback(dateSlotPass.working, referenceDate, {
    scheduledDate: dateSlotPass.scheduledDate,
    scheduledStartMin: timePass.scheduledStartMin,
    durationMin: timePass.durationMin,
  });

  const scheduledStartMin = nlpPass.scheduledStartMin;
  const durationMin = nlpPass.durationMin;
  const scheduledSlot =
    dateSlotPass.scheduledSlot ??
    (scheduledStartMin !== undefined ? slotForScheduledStartMin(scheduledStartMin) : undefined);

  const scheduledDate =
    nlpPass.scheduledDate === undefined &&
    (scheduledSlot !== undefined ||
      scheduledStartMin !== undefined ||
      recurrencePass.recurrenceRule !== undefined)
      ? formatLocalIsoDate(ref)
      : nlpPass.scheduledDate;

  const title = nlpPass.working.replace(/\s+/g, " ").trim() || raw.trim();

  return {
    title,
    ...(priorityTagPass.priority !== undefined ? { priority: priorityTagPass.priority } : {}),
    ...(scheduledDate !== undefined ? { scheduledDate } : {}),
    ...(scheduledStartMin !== undefined ? { scheduledStartMin } : {}),
    ...(scheduledSlot !== undefined ? { scheduledSlot } : {}),
    ...(durationMin !== undefined ? { durationMin } : {}),
    ...(deadlinePass.dueDate !== undefined ? { dueDate: deadlinePass.dueDate } : {}),
    ...(deadlinePass.dueTimeMin !== undefined ? { dueTimeMin: deadlinePass.dueTimeMin } : {}),
    ...(recurrencePass.recurrenceRule !== undefined
      ? { recurrenceRule: recurrencePass.recurrenceRule }
      : {}),
    ...(priorityTagPass.tags !== undefined ? { tags: priorityTagPass.tags } : {}),
  };
}

/**
 * Computes the next scheduled ISO date (`YYYY-MM-DD`) when a recurring task is completed.
 * Uses `rrule-temporal` + `temporal-polyfill` for arbitrary RFC 5545 rules while preserving
 * month-end clamping for the preset `"monthly"` rule (e.g. Jan 31 -> Feb 28/29).
 */
export function computeNextRecurrenceDate(
  baseIsoDate: string,
  rule: TaskRecurrenceRule,
): string {
  const validIso = parseIsoCalendarDate(baseIsoDate)
    ? baseIsoDate
    : Temporal.Now.plainDateISO().toString();
  const basePlain = Temporal.PlainDate.from(validIso);

  if (rule === "monthly") {
    return basePlain.add({ months: 1 }).toString();
  }

  const rruleBody = normalizeTaskRecurrenceRruleBody(rule);
  if (!rruleBody) {
    return basePlain.add({ days: 1 }).toString();
  }

  const dtstartStamp = `${validIso.replace(/-/g, "")}T000000`;
  const rrule = new RRuleTemporal({
    rruleString: `DTSTART;TZID=UTC:${dtstartStamp}\nRRULE:${rruleBody}`,
  });
  const after = basePlain.toPlainDateTime({ hour: 0, minute: 0, second: 1 }).toZonedDateTime("UTC");
  const nextOccurrence = rrule.next(after);
  if (nextOccurrence) {
    return nextOccurrence.toPlainDate().toString();
  }
  return basePlain.add({ days: 1 }).toString();
}

/**
 * Returns the canonical scheduled ISO date (`YYYY-MM-DD`) or `null` for unscheduled backlog tasks.
 */
export function resolveEffectiveScheduledDate(
  task: { readonly scheduledDate?: string | null | undefined },
  fallbackDate?: string | null,
): string | null {
  if (task.scheduledDate !== undefined) {
    return task.scheduledDate;
  }
  return fallbackDate ?? null;
}

export function isTaskCompleted(task: Pick<TaskTimingInput, "completedAt" | "canceledAt">): boolean {
  return Boolean(task.completedAt) || Boolean(task.canceledAt);
}

/**
 * Evaluates Schedule × Deadline quadrant state, bucket, and deadline countdown days relative to `todayIso`.
 */
export function analyzeTaskTiming(
  task: TaskTimingInput,
  todayIso: string,
): {
  readonly bucket: TaskBucket;
  readonly deadlineStatus: TaskDeadlineStatus;
  readonly daysUntilDue: number | null;
  readonly quadrant: TaskScheduleQuadrant;
} {
  const sched = task.scheduledDate ?? null;
  const due = task.dueDate ?? null;
  const quadrant: TaskScheduleQuadrant =
    sched && due
      ? "scheduled_and_due"
      : sched
        ? "scheduled_only"
        : due
          ? "due_only"
          : "unscheduled";

  let deadlineStatus: TaskDeadlineStatus = "none";
  let daysUntilDue: number | null = null;
  if (due && parseIsoCalendarDate(due) && parseIsoCalendarDate(todayIso)) {
    const duePlain = Temporal.PlainDate.from(due);
    const todayPlain = Temporal.PlainDate.from(todayIso);
    daysUntilDue = todayPlain.until(duePlain, { largestUnit: "days" }).days;
    if (!isTaskCompleted(task)) {
      if (daysUntilDue < 0) deadlineStatus = "overdue";
      else if (daysUntilDue === 0) deadlineStatus = "due_today";
      else if (daysUntilDue <= 3) deadlineStatus = "due_soon";
      else deadlineStatus = "upcoming";
    }
  }

  return {
    bucket: classifyTaskBucket(task, todayIso),
    deadlineStatus,
    daysUntilDue,
    quadrant,
  };
}

/**
 * Classifies a task item into Things/Amie-style enterprise buckets relative to `todayIso`,
 * factoring both `scheduledDate` and unscheduled urgent `dueDate` deadlines.
 */
export function classifyTaskBucket(task: TaskTimingInput, todayIso: string): TaskBucket {
  if (isTaskCompleted(task)) {
    return "completed";
  }
  const effectiveTarget = task.scheduledDate ?? task.dueDate ?? null;
  if (!effectiveTarget) {
    return "anytime";
  }
  if (effectiveTarget < todayIso) {
    return "overdue";
  }
  if (effectiveTarget === todayIso) {
    return "today";
  }
  if (parseIsoCalendarDate(todayIso)) {
    const todayPlain = Temporal.PlainDate.from(todayIso);
    const tomorrowIso = todayPlain.add({ days: 1 }).toString();
    if (effectiveTarget === tomorrowIso) {
      return "tomorrow";
    }
    const endOfWeekIso = todayPlain.add({ days: 7 }).toString();
    if (effectiveTarget <= endOfWeekIso) {
      return "week";
    }
  }
  return "upcoming";
}

export const TASK_SLOT_SET = new Set<string>(TASK_SCHEDULE_SLOTS);
export type { TaskScheduleSlot };
