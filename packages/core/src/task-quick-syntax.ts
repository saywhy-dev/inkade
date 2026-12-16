import * as chrono from "chrono-node";
import { RRuleTemporal } from "rrule-temporal";
import {
  formatLocalIsoDate,
  MINUTES_PER_DAY,
  parseClockTimeHm,
  parseIsoCalendarDate,
  parseIsoToLocalCalendarDate,
  parseTimeRangeHm,
  shiftLocalCalendarDate,
} from "./dates.ts";
import type {
  ProjectId,
  ProjectMilestoneId,
  SpaceId,
  TaskId,
  WorkflowStateId,
} from "./ids.ts";
import { slotForScheduledStartMin, type TaskScheduleSlot } from "./schedule.ts";
import {
  RRULE_STRING_REGEX,
  type TaskPriority,
  type TaskRecurrencePreset,
  type TaskRecurrenceRule,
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

export type QuickTaskSyntaxTokenKind =
  | "priority"
  | "tag"
  | "scheduledDate"
  | "scheduledSlot"
  | "scheduledStartMin"
  | "durationMin"
  | "dueDate"
  | "dueTimeMin"
  | "recurrenceRule";

/**
 * One recognized quick-syntax phrase with its source character span and resolved value.
 * `id` is stable for the same phrase position (`kind:start:end`) so composers can dismiss it.
 */
export interface QuickTaskSyntaxToken {
  readonly id: string;
  readonly kind: QuickTaskSyntaxTokenKind;
  readonly raw: string;
  readonly start: number;
  readonly end: number;
  readonly value: string | number | null;
}

export interface ParseQuickTaskSyntaxOptions {
  /** Reference day used to resolve relative phrases such as `明天` / `tomorrow`. */
  readonly referenceDate?: Date;
  /** Token IDs the caller dismissed; their phrases stay verbatim inside `title`. */
  readonly dismissedTokenIds?: readonly string[];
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
  readonly tokens: readonly QuickTaskSyntaxToken[];
  readonly activeTokens: readonly QuickTaskSyntaxToken[];
  readonly dismissedTokens: readonly QuickTaskSyntaxToken[];
}

/** Creation-time defaults supplied by the surrounding surface (Daily date, Project, Board column, Agenda slot). */
export interface TaskCreateContextDefaults {
  readonly spaceId?: SpaceId;
  readonly projectId?: ProjectId | null;
  readonly milestoneId?: ProjectMilestoneId | null;
  readonly workflowStateId?: WorkflowStateId | null;
  readonly parentTaskId?: TaskId | null;
  readonly scheduledDate?: string | null;
  readonly scheduledSlot?: TaskScheduleSlot | null;
  readonly scheduledStartMin?: number | null;
  readonly durationMin?: number | null;
  readonly dueDate?: string | null;
  readonly dueTimeMin?: number | null;
  readonly priority?: TaskPriority;
  readonly recurrenceRule?: TaskRecurrenceRule | null;
  readonly tags?: readonly string[];
}

/** Fully resolved task fields produced by `resolveTaskCreateIntent`. */
export interface TaskCreateIntentFields {
  readonly spaceId?: SpaceId;
  readonly projectId?: ProjectId | null;
  readonly milestoneId?: ProjectMilestoneId | null;
  readonly workflowStateId?: WorkflowStateId | null;
  readonly parentTaskId?: TaskId | null;
  readonly scheduledDate: string | null;
  readonly scheduledSlot: TaskScheduleSlot | null;
  readonly scheduledStartMin: number | null;
  readonly durationMin: number | null;
  readonly dueDate: string | null;
  readonly dueTimeMin: number | null;
  readonly priority: TaskPriority;
  readonly recurrenceRule: TaskRecurrenceRule | null;
  readonly tags: readonly string[];
}

export interface ResolveTaskCreateIntentInput {
  readonly rawText: string;
  /** Caller-local today (`YYYY-MM-DD`) used to resolve relative dates. */
  readonly referenceDate: string;
  readonly contextDefaults?: Partial<TaskCreateContextDefaults>;
  readonly explicitOverrides?: Partial<TaskCreateContextDefaults>;
  readonly dismissedTokenIds?: readonly string[];
}

export interface ResolvedTaskCreateIntent {
  readonly title: string;
  readonly fields: TaskCreateIntentFields;
  readonly tokens: readonly QuickTaskSyntaxToken[];
  readonly activeTokens: readonly QuickTaskSyntaxToken[];
  readonly dismissedTokens: readonly QuickTaskSyntaxToken[];
}

interface QuickTaskFieldPatch {
  readonly priority?: TaskPriority | undefined;
  readonly scheduledDate?: string | null | undefined;
  readonly scheduledSlot?: TaskScheduleSlot | undefined;
  readonly scheduledStartMin?: number | undefined;
  readonly durationMin?: number | undefined;
  readonly dueDate?: string | null | undefined;
  readonly dueTimeMin?: number | undefined;
  readonly recurrenceRule?: TaskRecurrenceRule | undefined;
  readonly tags?: readonly string[] | undefined;
}

interface QuickTaskTokenDraft {
  readonly kind: QuickTaskSyntaxTokenKind;
  readonly start: number;
  readonly end: number;
  readonly value: string | number | null;
  readonly fields?: QuickTaskFieldPatch;
}

interface QuickTaskParserState {
  readonly raw: string;
  readonly chars: string[];
  readonly drafts: QuickTaskTokenDraft[];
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

function createQuickTaskParserState(raw: string): QuickTaskParserState {
  return { raw, chars: [...raw], drafts: [] };
}

function currentQuickTaskText(state: QuickTaskParserState): string {
  return state.chars.join("");
}

function quickTaskTokenId(draft: QuickTaskTokenDraft): string {
  return `${draft.kind}:${draft.start}:${draft.end}`;
}

/**
 * Runs `pattern` against the unconsumed text, records the resolved drafts, then blanks the
 * consumed phrase in place. The working string keeps the raw input length so every match
 * index is already a source character offset (zero mapping drift across passes).
 */
function consumeQuickTaskSyntax(
  state: QuickTaskParserState,
  pattern: RegExp,
  resolve: (match: RegExpExecArray, tokenStart: number) => readonly QuickTaskTokenDraft[] | null,
): boolean {
  const match = pattern.exec(currentQuickTaskText(state));
  if (!match) return false;
  const tokenText = match[0].trim();
  if (!tokenText) return false;
  const tokenStart = match.index + (match[0].length - match[0].trimStart().length);
  const drafts = resolve(match, tokenStart);
  if (!drafts || drafts.length === 0) return false;
  for (let index = tokenStart; index < tokenStart + tokenText.length; index += 1) {
    state.chars[index] = " ";
  }
  state.drafts.push(...drafts);
  return true;
}

function mergeQuickTaskDrafts(
  drafts: readonly QuickTaskTokenDraft[],
  dismissedIds?: ReadonlySet<string>,
): QuickTaskFieldPatch {
  const merged: {
    priority?: TaskPriority | undefined;
    scheduledDate?: string | null | undefined;
    scheduledSlot?: TaskScheduleSlot | undefined;
    scheduledStartMin?: number | undefined;
    durationMin?: number | undefined;
    dueDate?: string | null | undefined;
    dueTimeMin?: number | undefined;
    recurrenceRule?: TaskRecurrenceRule | undefined;
  } = {};
  const tags: string[] = [];
  for (const draft of drafts) {
    if (dismissedIds?.has(quickTaskTokenId(draft))) continue;
    const patch = draft.fields;
    if (!patch) continue;
    merged.priority ??= patch.priority;
    merged.scheduledDate ??= patch.scheduledDate;
    merged.scheduledSlot ??= patch.scheduledSlot;
    merged.scheduledStartMin ??= patch.scheduledStartMin;
    merged.durationMin ??= patch.durationMin;
    merged.dueDate ??= patch.dueDate;
    merged.dueTimeMin ??= patch.dueTimeMin;
    merged.recurrenceRule ??= patch.recurrenceRule;
    for (const tag of patch.tags ?? []) {
      if (!tags.includes(tag)) tags.push(tag);
    }
  }
  return { ...merged, ...(tags.length > 0 ? { tags } : {}) };
}

function hasQuickTaskField(state: QuickTaskParserState, field: keyof QuickTaskFieldPatch): boolean {
  return state.drafts.some((draft) => draft.fields?.[field] !== undefined);
}

function resolveDueTokenDrafts(
  match: RegExpExecArray,
  tokenStart: number,
  ref: Date,
): readonly QuickTaskTokenDraft[] | null {
  const rawDateToken = match[1]?.trim();
  if (!rawDateToken) return null;
  const tokenEnd = tokenStart + match[0].trim().length;
  const timeSplit = /^(.+?)[T@]([01]?\d:[0-5]\d|2[0-3]:[0-5]\d)$/i.exec(rawDateToken);
  if (timeSplit?.[1] && timeSplit[2]) {
    const dueDate = resolveRelativeDatePhrase(timeSplit[1], ref);
    const dueTimeMin = parseClockTimeHm(timeSplit[2]);
    if (!dueDate || dueTimeMin === null) return null;
    const timeStart = match.index + match[0].lastIndexOf(timeSplit[2]);
    return [
      { kind: "dueDate", start: tokenStart, end: tokenEnd, value: dueDate, fields: { dueDate } },
      {
        kind: "dueTimeMin",
        start: timeStart,
        end: timeStart + timeSplit[2].length,
        value: dueTimeMin,
        fields: { dueTimeMin },
      },
    ];
  }
  const dueDate = resolveRelativeDatePhrase(rawDateToken, ref);
  if (!dueDate) return null;
  return [{ kind: "dueDate", start: tokenStart, end: tokenEnd, value: dueDate, fields: { dueDate } }];
}

function consumeQuickTaskDeadlinePass(state: QuickTaskParserState, ref: Date): void {
  const resolve = (match: RegExpExecArray, tokenStart: number) =>
    resolveDueTokenDrafts(match, tokenStart, ref);
  if (
    consumeQuickTaskSyntax(
      state,
      /(?:^|\s)(?:@?due[:=]|@?截止[:=]?)([^\s]+)(?=\s|$)/i,
      resolve,
    )
  ) {
    return;
  }
  consumeQuickTaskSyntax(state, /(?:^|\s)⏳([^\s]+)(?=\s|$)/u, resolve);
}

function consumeQuickTaskPriorityAndTagsPass(state: QuickTaskParserState): void {
  consumeQuickTaskSyntax(
    state,
    /(?:^|\s)(!p?([1-4])|\bp([1-4])\b)(?=\s|$)/i,
    (match, tokenStart) => {
      const level = match[2] ?? match[3];
      if (!level) return null;
      const priority = `p${level}` as TaskPriority;
      return [
        {
          kind: "priority",
          start: tokenStart,
          end: tokenStart + match[0].trim().length,
          value: priority,
          fields: { priority },
        },
      ];
    },
  );

  const tagPattern =
    /(?:^|\s)#([a-zA-Z_\p{Script=Han}][a-zA-Z0-9_/\-\p{Script=Han}]{0,63})(?=\s|$)/u;
  let consumedTags = 0;
  while (consumedTags < 20) {
    const consumed = consumeQuickTaskSyntax(state, tagPattern, (match, tokenStart) => {
      const tag = match[1]?.trim().toLowerCase();
      if (!tag) return null;
      return [
        {
          kind: "tag",
          start: tokenStart,
          end: tokenStart + match[0].trim().length,
          value: tag,
          fields: { tags: [tag] },
        },
      ];
    });
    if (!consumed) break;
    consumedTags += 1;
  }
}

const RECURRENCE_KEYWORD_RULES: readonly (readonly [RegExp, TaskRecurrencePreset])[] = [
  [/(?:^|\s)(every\s+day|daily|每天|每日)(?=\s|$)/i, "daily"],
  [/(?:^|\s)(every\s+weekdays?|weekdays|工作日)(?=\s|$)/i, "weekdays"],
  [/(?:^|\s)(every\s+week|weekly|每周)(?=\s|$)/i, "weekly"],
  [/(?:^|\s)(every\s+month|monthly|每月)(?=\s|$)/i, "monthly"],
];

function consumeQuickTaskRecurrencePass(state: QuickTaskParserState): void {
  const consumedRule = consumeQuickTaskSyntax(
    state,
    /(?:^|\s)(?:rrule:)?(FREQ=(?:DAILY|WEEKLY|MONTHLY|YEARLY)(?:;[A-Z0-9_]+=[A-Z0-9_,+-]+)*)(?=\s|$)/i,
    (match, tokenStart) => {
      const rule = match[1]?.toUpperCase();
      if (!rule || !isValidTaskRecurrenceRule(rule)) return null;
      return [
        {
          kind: "recurrenceRule",
          start: tokenStart,
          end: tokenStart + match[0].trim().length,
          value: rule,
          fields: { recurrenceRule: rule },
        },
      ];
    },
  );
  if (consumedRule) return;
  for (const [pattern, preset] of RECURRENCE_KEYWORD_RULES) {
    const consumed = consumeQuickTaskSyntax(state, pattern, (match, tokenStart) => [
      {
        kind: "recurrenceRule",
        start: tokenStart,
        end: tokenStart + match[0].trim().length,
        value: preset,
        fields: { recurrenceRule: preset },
      },
    ]);
    if (consumed) return;
  }
}

function consumeQuickTaskTimeAndDurationPass(state: QuickTaskParserState): void {
  const consumedRange = consumeQuickTaskSyntax(
    state,
    /(?:^|\s)⏰?(\d{1,2}:[0-5]\d\s*[-~–]\s*\d{1,2}:[0-5]\d)(?=\s|$)/u,
    (match, tokenStart) => {
      const tokenText = match[0].trim();
      const rangeText = match[1]?.trim();
      if (!rangeText) return null;
      const tokenEnd = tokenStart + tokenText.length;
      const startPart = rangeText.split(/[-~–]/)[0]?.trim();
      if (!startPart) return null;
      const startOffset = Math.max(0, tokenText.indexOf(startPart));
      const range = parseTimeRangeHm(rangeText);
      if (!range) {
        const fallbackStart = parseClockTimeHm(startPart);
        if (fallbackStart === null) return null;
        return [
          {
            kind: "scheduledStartMin",
            start: tokenStart + startOffset,
            end: tokenStart + startOffset + startPart.length,
            value: fallbackStart,
            fields: { scheduledStartMin: fallbackStart },
          },
        ];
      }
      return [
        {
          kind: "scheduledStartMin",
          start: tokenStart + startOffset,
          end: tokenStart + startOffset + startPart.length,
          value: range.startMin,
          fields: { scheduledStartMin: range.startMin },
        },
        {
          kind: "durationMin",
          start: tokenStart,
          end: tokenEnd,
          value: range.durationMin,
          fields: { durationMin: range.durationMin },
        },
      ];
    },
  );

  if (!consumedRange) {
    consumeQuickTaskSyntax(
      state,
      /(?:^|\s)⏰?([01]?\d:[0-5]\d|2[0-3]:[0-5]\d)(?=\s|$)/u,
      (match, _tokenStart) => {
        const clock = match[1];
        if (!clock) return null;
        const parsed = parseClockTimeHm(clock);
        if (parsed === null) return null;
        const clockStart = match.index + match[0].lastIndexOf(clock);
        return [
          {
            kind: "scheduledStartMin",
            start: clockStart,
            end: clockStart + clock.length,
            value: parsed,
            fields: { scheduledStartMin: parsed },
          },
        ];
      },
    );
  }

  if (!hasQuickTaskField(state, "durationMin")) {
    const consumedHours = consumeQuickTaskSyntax(
      state,
      /(?:^|\s)~?(\d+(?:\.\d+)?)\s*(hours?|hrs?|h|小时)(?=\s|$)/i,
      (match, tokenStart) => {
        const num = Number(match[1]);
        if (!Number.isFinite(num) || num <= 0 || num > 24) return null;
        const durationMin = Math.round(num * 60);
        return [
          {
            kind: "durationMin",
            start: tokenStart,
            end: tokenStart + match[0].trim().length,
            value: durationMin,
            fields: { durationMin },
          },
        ];
      },
    );
    if (!consumedHours) {
      consumeQuickTaskSyntax(
        state,
        /(?:^|\s)~?(\d+)\s*(minutes?|mins?|m|分钟|分)(?=\s|$)/i,
        (match, tokenStart) => {
          const num = Number(match[1]);
          if (!Number.isFinite(num) || num <= 0 || num > MINUTES_PER_DAY) return null;
          const durationMin = Math.round(num);
          return [
            {
              kind: "durationMin",
              start: tokenStart,
              end: tokenStart + match[0].trim().length,
              value: durationMin,
              fields: { durationMin },
            },
          ];
        },
      );
    }
  }
}

const SLOT_KEYWORD_RULES: readonly (readonly [RegExp, TaskScheduleSlot])[] = [
  [/(?:^|\s)(morning|上午|早上)(?=\s|$)/i, "morning"],
  [/(?:^|\s)(afternoon|下午)(?=\s|$)/i, "afternoon"],
  [/(?:^|\s)(evening|tonight|晚上|今晚)(?=\s|$)/i, "evening"],
];

const DATE_EXTRACTOR_RULES: readonly (
  readonly [RegExp, (match: RegExpExecArray, ref: Date) => string | null | undefined]
)[] = [
  [/(?:^|\s)@?(anytime|随时|待定)(?=\s|$)/i, () => null],
  [
    /(?:^|\s)@?(\d{4}-\d{2}-\d{2})(?=\s|$)/,
    (match) => (match[1] && parseIsoCalendarDate(match[1]) ? match[1] : undefined),
  ],
  [/(?:^|\s)@?(today|今天|今日)(?=\s|$)/i, (_match, ref) => formatLocalIsoDate(ref)],
  [
    /(?:^|\s)@?(tomorrow|明天|明日)(?=\s|$)/i,
    (_match, ref) => formatLocalIsoDate(shiftLocalCalendarDate(ref, 1)),
  ],
  [
    /(?:^|\s)@?(next\s+monday|下周一)(?=\s|$)/i,
    (_match, ref) => {
      const dow = ref.getDay();
      return formatLocalIsoDate(shiftLocalCalendarDate(ref, dow === 0 ? 1 : 8 - dow));
    },
  ],
];

function consumeQuickTaskScheduleDatePass(state: QuickTaskParserState, ref: Date): void {
  for (const [pattern, resolver] of DATE_EXTRACTOR_RULES) {
    const consumed = consumeQuickTaskSyntax(state, pattern, (match, tokenStart) => {
      const scheduledDate = resolver(match, ref);
      if (scheduledDate === undefined) return null;
      return [
        {
          kind: "scheduledDate",
          start: tokenStart,
          end: tokenStart + match[0].trim().length,
          value: scheduledDate,
          fields: { scheduledDate },
        },
      ];
    });
    if (consumed) return;
  }
}

function consumeQuickTaskSlotPass(state: QuickTaskParserState): void {
  for (const [pattern, slot] of SLOT_KEYWORD_RULES) {
    const consumed = consumeQuickTaskSyntax(state, pattern, (match, tokenStart) => [
      {
        kind: "scheduledSlot",
        start: tokenStart,
        end: tokenStart + match[0].trim().length,
        value: slot,
        fields: { scheduledSlot: slot },
      },
    ]);
    if (consumed) return;
  }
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

function consumeQuickTaskChronoFallbackPass(
  state: QuickTaskParserState,
  referenceDate: Date,
): void {
  const working = currentQuickTaskText(state);
  const current = mergeQuickTaskDrafts(state.drafts);
  const hasNaturalTimeHint = /(?:\d+\s*(?:点|时|am|pm)|\d{1,2}[:：]\d{2}|at\s+\d)/i.test(working);
  const canSkip =
    current.scheduledDate === null ||
    (current.scheduledDate !== undefined &&
      (current.scheduledStartMin !== undefined || !hasNaturalTimeHint));
  if (canSkip) return;

  const candidates = [
    ...chrono.zh.hans.parse(working, referenceDate, { forwardDate: true }),
    ...chrono.en.strict.parse(working, referenceDate, { forwardDate: true }),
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
  if (!match) return;

  const resolved = resolveChronoMatchFields(match, {
    scheduledDate: current.scheduledDate,
    scheduledStartMin: current.scheduledStartMin,
    durationMin: current.durationMin,
  });
  const start = match.index > 0 && working[match.index - 1] === "@" ? match.index - 1 : match.index;
  const end = match.index + match.text.length;
  const drafts: QuickTaskTokenDraft[] = [];
  if (resolved.scheduledDate !== undefined && current.scheduledDate === undefined) {
    drafts.push({
      kind: "scheduledDate",
      start,
      end,
      value: resolved.scheduledDate,
      fields: { scheduledDate: resolved.scheduledDate },
    });
  }
  if (resolved.scheduledStartMin !== undefined && current.scheduledStartMin === undefined) {
    drafts.push({
      kind: "scheduledStartMin",
      start,
      end,
      value: resolved.scheduledStartMin,
      fields: { scheduledStartMin: resolved.scheduledStartMin },
    });
  }
  if (resolved.durationMin !== undefined && current.durationMin === undefined) {
    drafts.push({
      kind: "durationMin",
      start,
      end,
      value: resolved.durationMin,
      fields: { durationMin: resolved.durationMin },
    });
  }
  if (drafts.length === 0) return;
  for (let index = start; index < end; index += 1) {
    state.chars[index] = " ";
  }
  state.drafts.push(...drafts);
}

function expandDismissedTokenIds(
  tokens: readonly QuickTaskSyntaxToken[],
  dismissedTokenIds: readonly string[] | undefined,
): ReadonlySet<string> {
  const dismissed = new Set(dismissedTokenIds ?? []);
  if (dismissed.size === 0) return dismissed;
  // Dismissing any part of a compound phrase (time range, deadline with clock) keeps the whole phrase literal.
  let expanded = true;
  while (expanded) {
    expanded = false;
    for (const token of tokens) {
      if (!dismissed.has(token.id)) continue;
      for (const other of tokens) {
        if (dismissed.has(other.id)) continue;
        if (token.start < other.end && other.start < token.end) {
          dismissed.add(other.id);
          expanded = true;
        }
      }
    }
  }
  return dismissed;
}

function buildQuickTaskTitle(
  raw: string,
  activeTokens: readonly QuickTaskSyntaxToken[],
): string {
  const chars = [...raw];
  for (const token of activeTokens) {
    for (let index = token.start; index < token.end; index += 1) {
      chars[index] = " ";
    }
  }
  const stripped = chars.join("").replace(/\s+/g, " ").trim();
  return stripped || raw.trim();
}

function finalizeQuickTaskSyntax(
  state: QuickTaskParserState,
  ref: Date,
  dismissedTokenIds: readonly string[] | undefined,
): ParsedQuickTaskSyntax {
  const tokens: readonly QuickTaskSyntaxToken[] = state.drafts
    .map((draft) => ({
      id: quickTaskTokenId(draft),
      kind: draft.kind,
      raw: state.raw.slice(draft.start, draft.end),
      start: draft.start,
      end: draft.end,
      value: draft.value,
    }))
    .sort((a, b) => a.start - b.start || a.end - b.end);
  const dismissedIds = expandDismissedTokenIds(tokens, dismissedTokenIds);
  const activeTokens = tokens.filter((token) => !dismissedIds.has(token.id));
  const dismissedTokens = tokens.filter((token) => dismissedIds.has(token.id));
  const merged = mergeQuickTaskDrafts(state.drafts, dismissedIds);

  const scheduledStartMin = merged.scheduledStartMin;
  const durationMin = merged.durationMin;
  const recurrenceRule = merged.recurrenceRule;
  const scheduledSlot =
    merged.scheduledSlot ??
    (scheduledStartMin !== undefined ? slotForScheduledStartMin(scheduledStartMin) : undefined);
  const scheduledDate =
    merged.scheduledDate !== undefined
      ? merged.scheduledDate
      : scheduledSlot !== undefined ||
          scheduledStartMin !== undefined ||
          recurrenceRule !== undefined
        ? formatLocalIsoDate(ref)
        : undefined;

  return {
    title: buildQuickTaskTitle(state.raw, activeTokens),
    ...(merged.priority !== undefined ? { priority: merged.priority } : {}),
    ...(scheduledDate !== undefined ? { scheduledDate } : {}),
    ...(scheduledStartMin !== undefined ? { scheduledStartMin } : {}),
    ...(scheduledSlot !== undefined ? { scheduledSlot } : {}),
    ...(durationMin !== undefined ? { durationMin } : {}),
    ...(merged.dueDate !== undefined ? { dueDate: merged.dueDate } : {}),
    ...(merged.dueTimeMin !== undefined ? { dueTimeMin: merged.dueTimeMin } : {}),
    ...(recurrenceRule !== undefined ? { recurrenceRule } : {}),
    ...(merged.tags !== undefined && merged.tags.length > 0 ? { tags: merged.tags } : {}),
    tokens,
    activeTokens,
    dismissedTokens,
  };
}

/**
 * Parses quick-add task syntax in English, Chinese, or mixed input into first-class `Task` fields.
 * Accepts either a reference `Date` (repo-layer callers) or a structured options object.
 */
export function parseQuickTaskSyntax(
  rawText: string,
  reference?: Date | ParseQuickTaskSyntaxOptions,
): ParsedQuickTaskSyntax {
  const options: ParseQuickTaskSyntaxOptions =
    reference instanceof Date ? { referenceDate: reference } : reference ?? {};
  const referenceDate = options.referenceDate ?? new Date();
  const ref = new Date(
    referenceDate.getFullYear(),
    referenceDate.getMonth(),
    referenceDate.getDate(),
  );
  const state = createQuickTaskParserState(rawText);

  consumeQuickTaskDeadlinePass(state, ref);
  consumeQuickTaskPriorityAndTagsPass(state);
  consumeQuickTaskRecurrencePass(state);
  consumeQuickTaskTimeAndDurationPass(state);
  consumeQuickTaskScheduleDatePass(state, ref);
  consumeQuickTaskSlotPass(state);
  consumeQuickTaskChronoFallbackPass(state, referenceDate);

  return finalizeQuickTaskSyntax(state, ref, options.dismissedTokenIds);
}

function pickResolvedIntentField<T>(
  explicitValue: T | undefined,
  parsedValue: T | undefined,
  contextValue: T | undefined,
  fallback: T,
): T {
  if (explicitValue !== undefined) return explicitValue;
  if (parsedValue !== undefined) return parsedValue;
  if (contextValue !== undefined) return contextValue;
  return fallback;
}

function resolveIntentIdentityField<
  K extends "spaceId" | "projectId" | "milestoneId" | "workflowStateId" | "parentTaskId",
>(
  key: K,
  context: Partial<TaskCreateContextDefaults>,
  explicit: Partial<TaskCreateContextDefaults>,
): TaskCreateContextDefaults[K] {
  return explicit[key] !== undefined ? explicit[key] : context[key];
}

function mergeTaskCreateIntentFields(
  parsed: ParsedQuickTaskSyntax,
  context: Partial<TaskCreateContextDefaults>,
  explicit: Partial<TaskCreateContextDefaults>,
): TaskCreateIntentFields {
  const spaceId = resolveIntentIdentityField("spaceId", context, explicit);
  const projectId = resolveIntentIdentityField("projectId", context, explicit);
  const milestoneId = resolveIntentIdentityField("milestoneId", context, explicit);
  const workflowStateId = resolveIntentIdentityField("workflowStateId", context, explicit);
  const parentTaskId = resolveIntentIdentityField("parentTaskId", context, explicit);

  const tags: string[] = [];
  const seenTags = new Set<string>();
  for (const source of [context.tags, parsed.tags, explicit.tags]) {
    for (const tag of source ?? []) {
      const normalized = tag.trim().toLowerCase();
      if (!normalized || seenTags.has(normalized)) continue;
      seenTags.add(normalized);
      tags.push(normalized);
    }
  }

  return {
    ...(spaceId !== undefined ? { spaceId } : {}),
    ...(projectId !== undefined ? { projectId } : {}),
    ...(milestoneId !== undefined ? { milestoneId } : {}),
    ...(workflowStateId !== undefined ? { workflowStateId } : {}),
    ...(parentTaskId !== undefined ? { parentTaskId } : {}),
    scheduledDate: pickResolvedIntentField(
      explicit.scheduledDate,
      parsed.scheduledDate,
      context.scheduledDate,
      null,
    ),
    scheduledSlot: pickResolvedIntentField(
      explicit.scheduledSlot,
      parsed.scheduledSlot,
      context.scheduledSlot,
      null,
    ),
    scheduledStartMin: pickResolvedIntentField(
      explicit.scheduledStartMin,
      parsed.scheduledStartMin,
      context.scheduledStartMin,
      null,
    ),
    durationMin: pickResolvedIntentField(
      explicit.durationMin,
      parsed.durationMin,
      context.durationMin,
      null,
    ),
    dueDate: pickResolvedIntentField(explicit.dueDate, parsed.dueDate, context.dueDate, null),
    dueTimeMin: pickResolvedIntentField(
      explicit.dueTimeMin,
      parsed.dueTimeMin,
      context.dueTimeMin,
      null,
    ),
    priority: explicit.priority ?? parsed.priority ?? context.priority ?? "none",
    recurrenceRule: pickResolvedIntentField(
      explicit.recurrenceRule,
      parsed.recurrenceRule,
      context.recurrenceRule,
      null,
    ),
    tags,
  };
}

/**
 * Single source of truth for task creation: merges surface context defaults, quick-syntax tokens,
 * and explicit caller overrides into one clean title + structured fields payload.
 *
 * Precedence: `explicitOverrides` > active `quickSyntax` > `contextDefaults`; tags are unioned.
 * Dismissed tokens stay verbatim inside `title` and never contribute parsed fields.
 */
export function resolveTaskCreateIntent(
  input: ResolveTaskCreateIntentInput,
): ResolvedTaskCreateIntent {
  const parsed = parseQuickTaskSyntax(input.rawText, {
    referenceDate: parseIsoToLocalCalendarDate(input.referenceDate),
    ...(input.dismissedTokenIds !== undefined
      ? { dismissedTokenIds: input.dismissedTokenIds }
      : {}),
  });
  return {
    title: parsed.title,
    fields: mergeTaskCreateIntentFields(
      parsed,
      input.contextDefaults ?? {},
      input.explicitOverrides ?? {},
    ),
    tokens: parsed.tokens,
    activeTokens: parsed.activeTokens,
    dismissedTokens: parsed.dismissedTokens,
  };
}

