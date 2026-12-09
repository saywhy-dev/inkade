import type { ListItem, Nodes, Root } from "mdast";
import { toString as mdastToString } from "mdast-util-to-string";
import {
  MINUTES_PER_DAY,
  parseClockTimeHm,
  parseIsoCalendarDate,
  parseTimeRangeHm,
} from "./dates.ts";
import { parseAst } from "./markdown/ast.ts";
import {
  formatScheduledStartMin,
  slotForScheduledStartMin,
  type TaskScheduleSlot,
} from "./schedule.ts";
import type { TaskPriority, TaskRecurrenceRule } from "./task-schemas.ts";
import { isValidTaskRecurrenceRule } from "./tasks.ts";
import { normalizeLineEndings } from "./text.ts";
import { hashTextForEmbedding } from "./utils/hash.ts";

export interface ExtractedMarkdownTask {
  readonly lineIndex: number;
  readonly blockKey: string;
  readonly completed: boolean;
  readonly title: string;
  readonly bodyMarkdown: string;
  readonly priority: TaskPriority | null;
  readonly scheduledDate: string | null;
  readonly scheduledStartMin: number | null;
  readonly scheduledSlot: TaskScheduleSlot | null;
  readonly durationMin: number | null;
  readonly dueDate: string | null;
  readonly recurrenceRule: TaskRecurrenceRule | null;
}

export interface MarkdownTaskSelector {
  readonly blockKey?: string | undefined;
  readonly lineIndex?: number | null | undefined;
  readonly title?: string | undefined;
}

export interface MarkdownTaskPatch {
  readonly title?: string | undefined;
  readonly contentMarkdown?: string | undefined;
  readonly completed?: boolean | undefined;
  readonly priority?: TaskPriority | null | undefined;
  readonly scheduledDate?: string | null | undefined;
  readonly scheduledStartMin?: number | null | undefined;
  readonly durationMin?: number | null | undefined;
  readonly dueDate?: string | null | undefined;
  readonly recurrenceRule?: TaskRecurrenceRule | null | undefined;
}

const TASK_LINE_PREFIX_REGEX = /^((?:\s*>\s*)*\s*(?:[-*+]|\d+[.)])\s+\[)([ xX])(\]\s*)(.*)$/;

/**
 * Replaces backtick-delimited inline code spans with equal-length spaces so
 * metadata regexes never parse literal code tokens.
 */
function maskInlineCode(rawRemainder: string): string {
  let out = "";
  let i = 0;
  while (i < rawRemainder.length) {
    if (rawRemainder[i] !== "`") {
      out += rawRemainder[i];
      i++;
      continue;
    }
    let tickCount = 0;
    while (i + tickCount < rawRemainder.length && rawRemainder[i + tickCount] === "`") {
      tickCount++;
    }
    const closer = "`".repeat(tickCount);
    const closeIdx = rawRemainder.indexOf(closer, i + tickCount);
    if (closeIdx === -1) {
      out += rawRemainder[i];
      i++;
      continue;
    }
    const totalLen = closeIdx + tickCount - i;
    out += " ".repeat(totalLen);
    i += totalLen;
  }
  return out;
}

interface RemovalSpan {
  readonly start: number;
  readonly end: number;
}

function removeSpans(raw: string, spans: readonly RemovalSpan[]): string {
  if (spans.length === 0) return raw.trim();
  const sorted = [...spans].sort((a, b) => a.start - b.start);
  let cursor = 0;
  let result = "";
  for (const span of sorted) {
    if (span.start < cursor) continue;
    result += raw.slice(cursor, span.start);
    cursor = span.end;
  }
  result += raw.slice(cursor);
  return result.replace(/\s{2,}/g, " ").trim();
}

function stripInlineMarkdownForTitle(mdFragment: string): string {
  const tree = parseAst(mdFragment);
  const plain = mdastToString(tree).replace(/\s+/g, " ").trim();
  return plain || mdFragment.trim();
}

function parseRemainderMetadata(rawRemainder: string): {
  readonly bodyMarkdown: string;
  readonly priority: TaskPriority | null;
  readonly scheduledDate: string | null;
  readonly scheduledStartMin: number | null;
  readonly scheduledSlot: TaskScheduleSlot | null;
  readonly durationMin: number | null;
  readonly dueDate: string | null;
  readonly recurrenceRule: TaskRecurrenceRule | null;
} {
  const masked = maskInlineCode(rawRemainder);
  const spans: RemovalSpan[] = [];

  let priority: TaskPriority | null = null;
  let scheduledDate: string | null = null;
  let scheduledStartMin: number | null = null;
  let durationMin: number | null = null;
  let dueDate: string | null = null;
  let recurrenceRule: TaskRecurrenceRule | null = null;

  const consumeFirst = (regex: RegExp, onMatch: (m: RegExpExecArray) => boolean): void => {
    const match = regex.exec(masked);
    if (!match) return;
    const accepted = onMatch(match);
    if (!accepted) return;
    spans.push({ start: match.index, end: match.index + match[0].length });
  };

  // Scheduled date: 📅YYYY-MM-DD
  consumeFirst(/(?:^|\s)📅(\d{4}-\d{2}-\d{2})(?=\s|$)/u, (m) => {
    if (!m[1] || !parseIsoCalendarDate(m[1])) return false;
    scheduledDate = m[1];
    return true;
  });

  // Time / range: ⏰HH:mm-HH:mm or ⏰HH:mm
  consumeFirst(
    /(?:^|\s)⏰([01]\d|2[0-3]):([0-5]\d)(?:-([01]\d|2[0-4]):([0-5]\d))?(?=\s|$)/u,
    (m) => {
      if (m[3] && m[4]) {
        const range = parseTimeRangeHm(`${m[1]}:${m[2]}-${m[3]}:${m[4]}`);
        if (range) {
          scheduledStartMin = range.startMin;
          durationMin = range.durationMin;
          return true;
        }
      }
      const startMin = parseClockTimeHm(`${m[1]}:${m[2]}`, { allowSingleDigitHour: false });
      if (startMin === null) return false;
      scheduledStartMin = startMin;
      return true;
    },
  );

  // Explicit duration token: ~30m or ~1.5h
  if (durationMin === null) {
    consumeFirst(/(?:^|\s)~(\d+(?:\.\d+)?)(h|m)(?=\s|$)/i, (m) => {
      const num = Number(m[1]);
      if (!Number.isFinite(num) || num <= 0) return false;
      const mins = m[2]?.toLowerCase() === "h" ? Math.round(num * 60) : Math.round(num);
      if (mins < 1 || mins > MINUTES_PER_DAY) return false;
      durationMin = mins;
      return true;
    });
  }

  // Deadline date: ⏳YYYY-MM-DD
  consumeFirst(/(?:^|\s)⏳(\d{4}-\d{2}-\d{2})(?=\s|$)/u, (m) => {
    if (!m[1] || !parseIsoCalendarDate(m[1])) return false;
    dueDate = m[1];
    return true;
  });

  // Priority: !p1..!p4 or !1..!4
  consumeFirst(/(?:^|\s)!p?([1-4])(?=\s|$)/i, (m) => {
    if (!m[1]) return false;
    priority = `p${m[1]}` as TaskPriority;
    return true;
  });

  // Recurrence: 🔁daily|weekdays|weekly|monthly|FREQ=...
  consumeFirst(/(?:^|\s)🔁([^\s]+)(?=\s|$)/u, (m) => {
    const rawRule = m[1]?.trim();
    if (!rawRule || !isValidTaskRecurrenceRule(rawRule)) return false;
    recurrenceRule = rawRule;
    return true;
  });

  const bodyMarkdown = removeSpans(rawRemainder, spans);
  const scheduledSlot =
    scheduledStartMin !== null ? slotForScheduledStartMin(scheduledStartMin) : null;

  return {
    bodyMarkdown,
    priority,
    scheduledDate,
    scheduledStartMin,
    scheduledSlot,
    durationMin,
    dueDate,
    recurrenceRule,
  };
}

function collectTaskListItems(tree: Root): ListItem[] {
  const items: ListItem[] = [];
  const visit = (node: Nodes): void => {
    if (node.type === "listItem" && typeof node.checked === "boolean") {
      items.push(node);
    }
    if ("children" in node && Array.isArray(node.children)) {
      for (const child of node.children) {
        visit(child);
      }
    }
  };
  visit(tree);
  return items;
}

function getOwnParagraphText(item: ListItem): string {
  const firstChild = item.children[0];
  if (firstChild && firstChild.type === "paragraph") {
    return mdastToString(firstChild).replace(/\s+/g, " ").trim();
  }
  return "";
}

/**
 * Extracts GFM `- [ ]` / `* [x]` task list items using the remark AST.
 * Code blocks (` ``` `) and inline code spans are safely ignored.
 */
export function extractMarkdownTasks(markdown: string): ExtractedMarkdownTask[] {
  if (!markdown.trim()) return [];
  const normalizedNewlines = normalizeLineEndings(markdown);
  const lines = normalizedNewlines.split("\n");
  const tree = parseAst(normalizedNewlines);
  const listItems = collectTaskListItems(tree);

  const occurrenceMap = new Map<string, number>();
  const results: ExtractedMarkdownTask[] = [];

  for (const item of listItems) {
    const startLine1Based = item.position?.start.line;
    if (!startLine1Based) continue;
    const lineIndex = startLine1Based - 1;
    const rawLine = lines[lineIndex];
    if (rawLine === undefined) continue;

    const lineMatch = TASK_LINE_PREFIX_REGEX.exec(rawLine);
    if (!lineMatch) continue;
    const rawRemainder = lineMatch[4] ?? "";
    const meta = parseRemainderMetadata(rawRemainder);
    const hasMetadata =
      meta.priority !== null ||
      meta.scheduledDate !== null ||
      meta.scheduledStartMin !== null ||
      meta.durationMin !== null ||
      meta.dueDate !== null ||
      meta.recurrenceRule !== null;
    const titleSource = meta.bodyMarkdown
      ? meta.bodyMarkdown
      : !hasMetadata && !rawRemainder.trim()
        ? getOwnParagraphText(item)
        : "";
    const title = titleSource ? stripInlineMarkdownForTitle(titleSource) : "";
    const normalizedKey = (title || rawRemainder).toLowerCase();
    const occ = occurrenceMap.get(normalizedKey) ?? 0;
    occurrenceMap.set(normalizedKey, occ + 1);
    const blockKey = `md_${hashTextForEmbedding(normalizedKey).slice(0, 12)}_${occ}`;

    results.push({
      lineIndex,
      blockKey,
      completed: item.checked === true,
      title,
      bodyMarkdown: meta.bodyMarkdown,
      priority: meta.priority,
      scheduledDate: meta.scheduledDate,
      scheduledStartMin: meta.scheduledStartMin,
      scheduledSlot: meta.scheduledSlot,
      durationMin: meta.durationMin,
      dueDate: meta.dueDate,
      recurrenceRule: meta.recurrenceRule,
    });
  }

  return results;
}

function buildMetadataSuffix(fields: {
  readonly scheduledDate: string | null;
  readonly scheduledStartMin: number | null;
  readonly durationMin: number | null;
  readonly dueDate: string | null;
  readonly priority: TaskPriority | null;
  readonly recurrenceRule: TaskRecurrenceRule | null;
}): string[] {
  const tokens: string[] = [];
  if (fields.scheduledDate) {
    tokens.push(`📅${fields.scheduledDate}`);
  }
  if (fields.scheduledStartMin !== null) {
    const startHm = formatScheduledStartMin(fields.scheduledStartMin);
    if (
      fields.durationMin !== null &&
      fields.durationMin > 0 &&
      fields.scheduledStartMin + fields.durationMin <= MINUTES_PER_DAY
    ) {
      const endTotal = fields.scheduledStartMin + fields.durationMin;
      const endHm = endTotal === 1440 ? "24:00" : formatScheduledStartMin(endTotal);
      tokens.push(`⏰${startHm}-${endHm}`);
    } else {
      tokens.push(`⏰${startHm}`);
      if (fields.durationMin !== null && fields.durationMin > 0) {
        tokens.push(`~${fields.durationMin}m`);
      }
    }
  } else if (fields.durationMin !== null && fields.durationMin > 0) {
    tokens.push(`~${fields.durationMin}m`);
  }
  if (fields.dueDate) {
    tokens.push(`⏳${fields.dueDate}`);
  }
  if (fields.priority && fields.priority !== "none") {
    tokens.push(`!${fields.priority}`);
  }
  if (fields.recurrenceRule) {
    tokens.push(`🔁${fields.recurrenceRule}`);
  }
  return tokens;
}

export function findMatchingMarkdownTask(
  tasks: readonly ExtractedMarkdownTask[],
  selector: MarkdownTaskSelector,
): ExtractedMarkdownTask | undefined {
  const expectedTitle = selector.title?.trim().toLowerCase() ?? "";
  const byBlockKey = selector.blockKey
    ? tasks.find((task) => task.blockKey === selector.blockKey)
    : undefined;
  if (byBlockKey) return byBlockKey;

  // `lineIndex` is only a corroborating hint: it must agree with the expected title when one is
  // supplied, otherwise a stale replica (task renamed/reordered on another device) would patch
  // whichever task now happens to sit on that line.
  if (selector.lineIndex !== undefined && selector.lineIndex !== null) {
    const byLineIndex = tasks.find((task) => task.lineIndex === selector.lineIndex);
    if (byLineIndex && (!expectedTitle || byLineIndex.title.toLowerCase() === expectedTitle)) {
      return byLineIndex;
    }
  }

  return expectedTitle
    ? tasks.find((task) => task.title.toLowerCase() === expectedTitle)
    : undefined;
}

/**
 * Splits Markdown into line bodies plus each line's original terminator (`\r\n`, `\r`, `\n`, or `""`
 * for a trailing line) so single-line edits can be re-joined without rewriting every other line's
 * line endings.
 */
function splitMarkdownLinesPreservingEol(markdown: string): {
  readonly lines: string[];
  readonly eols: string[];
} {
  const lines: string[] = [];
  const eols: string[] = [];
  const lineBreakRegex = /\r\n|\r|\n/g;
  let cursor = 0;
  let match = lineBreakRegex.exec(markdown);
  while (match) {
    lines.push(markdown.slice(cursor, match.index));
    eols.push(match[0]);
    cursor = match.index + match[0].length;
    match = lineBreakRegex.exec(markdown);
  }
  lines.push(markdown.slice(cursor));
  eols.push("");
  return { lines, eols };
}

function joinMarkdownLinesPreservingEol(lines: readonly string[], eols: readonly string[]): string {
  let out = "";
  for (let index = 0; index < lines.length; index += 1) {
    out += lines[index] ?? "";
    out += eols[index] ?? "";
  }
  return out;
}

function resolveNextTaskBody(
  patch: MarkdownTaskPatch,
  target: ExtractedMarkdownTask,
): string {
  if (patch.contentMarkdown !== undefined) {
    return patch.contentMarkdown.trim() || target.bodyMarkdown;
  }
  if (patch.title !== undefined) {
    const trimmedTitle = patch.title.trim();
    if (trimmedTitle && trimmedTitle !== target.title.trim()) {
      return trimmedTitle;
    }
  }
  return target.bodyMarkdown;
}

/**
 * Updates a single GFM task list item line in-place while leaving every other line byte-identical.
 */
export function updateMarkdownTaskLine(
  markdown: string,
  selector: MarkdownTaskSelector,
  patch: MarkdownTaskPatch,
): { readonly markdown: string; readonly updatedTask: ExtractedMarkdownTask } | null {
  const tasks = extractMarkdownTasks(markdown);
  const target = findMatchingMarkdownTask(tasks, selector);

  if (!target) return null;

  const { lines, eols } = splitMarkdownLinesPreservingEol(markdown);
  const rawLine = lines[target.lineIndex];
  if (rawLine === undefined) return null;

  const lineMatch = TASK_LINE_PREFIX_REGEX.exec(rawLine);
  if (!lineMatch) return null;

  const prefixStart = lineMatch[1] ?? "- [";
  const prefixEnd = lineMatch[3] ?? "] ";
  const nextCompleted = patch.completed ?? target.completed;
  const nextBody = resolveNextTaskBody(patch, target);
  const nextScheduledDate =
    patch.scheduledDate !== undefined ? patch.scheduledDate : target.scheduledDate;
  const nextScheduledStartMin =
    patch.scheduledStartMin !== undefined ? patch.scheduledStartMin : target.scheduledStartMin;
  const nextDurationMin = patch.durationMin !== undefined ? patch.durationMin : target.durationMin;
  const nextDueDate = patch.dueDate !== undefined ? patch.dueDate : target.dueDate;
  const nextPriority = patch.priority !== undefined ? patch.priority : target.priority;
  const nextRecurrenceRule =
    patch.recurrenceRule !== undefined ? patch.recurrenceRule : target.recurrenceRule;

  const metaTokens = buildMetadataSuffix({
    scheduledDate: nextScheduledDate,
    scheduledStartMin: nextScheduledStartMin,
    durationMin: nextDurationMin,
    dueDate: nextDueDate,
    priority: nextPriority,
    recurrenceRule: nextRecurrenceRule,
  });

  const bodyParts = [nextBody, ...metaTokens].filter((part) => part.length > 0);
  lines[target.lineIndex] = `${prefixStart}${nextCompleted ? "x" : " "}${prefixEnd}${bodyParts.join(" ")}`;
  const nextMarkdown = joinMarkdownLinesPreservingEol(lines, eols);
  const reExtracted = extractMarkdownTasks(nextMarkdown);
  const updatedTask =
    reExtracted.find((task) => task.lineIndex === target.lineIndex) ?? {
      ...target,
      completed: nextCompleted,
      title: stripInlineMarkdownForTitle(nextBody),
      bodyMarkdown: nextBody,
      priority: nextPriority,
      scheduledDate: nextScheduledDate,
      scheduledStartMin: nextScheduledStartMin,
      scheduledSlot:
        nextScheduledStartMin !== null ? slotForScheduledStartMin(nextScheduledStartMin) : null,
      durationMin: nextDurationMin,
      dueDate: nextDueDate,
      recurrenceRule: nextRecurrenceRule,
    };

  return {
    markdown: nextMarkdown,
    updatedTask,
  };
}

/**
 * Detects whether trailing Markdown ends inside an unclosed fenced code block
 * (ignoring blockquote prefixes so both top-level and quoted fences are closed).
 */
function findTrailingUnclosedFence(normalizedMarkdown: string): string | null {
  let openFence: { readonly char: "`" | "~"; readonly length: number; readonly prefix: string } | null =
    null;
  for (const line of normalizedMarkdown.split("\n")) {
    const match = /^((?:\s*>\s*)*\s*)(`{3,}|~{3,})(.*)$/.exec(line);
    if (!match) continue;
    const prefix = match[1] ?? "";
    const fence = match[2] ?? "";
    const rest = match[3] ?? "";
    const fenceChar = fence[0] as "`" | "~";
    if (!openFence) {
      if (fenceChar === "`" && rest.includes("`")) continue;
      openFence = { char: fenceChar, length: fence.length, prefix };
      continue;
    }
    if (
      fenceChar === openFence.char &&
      fence.length >= openFence.length &&
      /^\s*$/.test(rest)
    ) {
      openFence = null;
    }
  }
  return openFence ? `${openFence.prefix}${openFence.char.repeat(openFence.length)}` : null;
}

export interface AppendMarkdownTaskSafeInput {
  readonly title: string;
  readonly completed?: boolean | undefined;
  readonly priority?: TaskPriority | null | undefined;
  readonly scheduledDate?: string | null | undefined;
  readonly scheduledStartMin?: number | null | undefined;
  readonly durationMin?: number | null | undefined;
  readonly dueDate?: string | null | undefined;
  readonly recurrenceRule?: TaskRecurrenceRule | null | undefined;
}

export interface AppendMarkdownTaskSafeResult {
  readonly markdown: string;
  readonly createdTask: ExtractedMarkdownTask | null;
  readonly closedUnclosedFence: boolean;
}

/**
 * Safely appends a GFM task line, automatically closing any trailing unclosed code fence
 * and verifying the newly inserted line parses as a live task at its exact line index.
 */
export function appendMarkdownTaskLineSafe(
  markdown: string,
  input: AppendMarkdownTaskSafeInput,
): AppendMarkdownTaskSafeResult {
  const usesCrlf = markdown.includes("\r\n");
  const eol = usesCrlf ? "\r\n" : "\n";
  const tokens = buildMetadataSuffix({
    scheduledDate: input.scheduledDate ?? null,
    scheduledStartMin: input.scheduledStartMin ?? null,
    durationMin: input.durationMin ?? null,
    dueDate: input.dueDate ?? null,
    priority: input.priority ?? null,
    recurrenceRule: input.recurrenceRule ?? null,
  });
  const body = [input.title.trim(), ...tokens].filter((part) => part.length > 0).join(" ");
  const line = body ? `- [${input.completed ? "x" : " "}] ${body}` : `- [${input.completed ? "x" : " "}]`;
  const trimmedTail = markdown.replace(/\s+$/, "");
  const closingFence = trimmedTail ? findTrailingUnclosedFence(trimmedTail.replace(/\r\n/g, "\n")) : null;

  let nextMarkdown: string;
  let closedUnclosedFence = false;
  if (trimmedTail && closingFence) {
    nextMarkdown = `${trimmedTail}${eol}${closingFence}${eol}${eol}${line}${eol}`;
    closedUnclosedFence = true;
  } else {
    nextMarkdown = trimmedTail ? `${trimmedTail}${eol}${line}${eol}` : `${line}${eol}`;
  }

  const normalizedLines = nextMarkdown.replace(/\r\n/g, "\n").split("\n");
  const expectedLineIndex = Math.max(0, normalizedLines.length - 2);
  const createdTask =
    extractMarkdownTasks(nextMarkdown).find((task) => task.lineIndex === expectedLineIndex) ?? null;

  return { markdown: nextMarkdown, createdTask, closedUnclosedFence };
}

/**
 * Removes a single GFM task list item line in-place while leaving surrounding lines byte-identical.
 */
export function removeMarkdownTaskLine(
  markdown: string,
  selector: MarkdownTaskSelector,
): { readonly markdown: string; readonly removedTask: ExtractedMarkdownTask } | null {
  const tasks = extractMarkdownTasks(markdown);
  const target = findMatchingMarkdownTask(tasks, selector);

  if (!target) return null;

  const { lines, eols } = splitMarkdownLinesPreservingEol(markdown);
  if (lines[target.lineIndex] === undefined) return null;
  // Drop the removed line's own terminator so every surviving line keeps its original line ending.
  // Removing the final (unterminated) line instead drops the preceding terminator, otherwise the
  // document would gain a trailing newline it never had.
  const terminatorIndex =
    eols[target.lineIndex] === "" ? Math.max(0, target.lineIndex - 1) : target.lineIndex;
  eols.splice(terminatorIndex, 1);
  lines.splice(target.lineIndex, 1);
  return {
    markdown: joinMarkdownLinesPreservingEol(lines, eols),
    removedTask: target,
  };
}
