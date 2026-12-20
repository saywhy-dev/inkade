import {
  computeReadingStats,
  DOCUMENT_KINDS,
  normalizeLineEndings,
  type DocumentKind,
  type DocumentRecord,
  type OutlineNode,
  type RelatedDocumentHit,
} from "@inkade/core";

export interface DocumentTaskCounts {
  readonly completed: number;
  readonly total: number;
  readonly remaining: number;
  readonly progress: number;
}

export interface DocumentInspectorStats {
  readonly wordCount: number;
  readonly charCount: number;
  readonly readingMinutes: number;
  readonly completedTasks: number;
  readonly totalTasks: number;
  readonly remainingTasks: number;
  readonly taskProgress: number;
}

export interface InNoteFindCounterState {
  readonly kind: "empty" | "no_matches" | "matches";
  readonly text: string;
}

const MARKDOWN_TASK_LINE_REGEX =
  /^(?:\s*>\s*)*\s*(?:[-*+]|\d+[.)])\s+\[([ xX])\](?:\s+|$)/;
const CODE_FENCE_REGEX = /^\s*(`{3,}|~{3,})/;

/**
 * Counts completed & total checklist tasks for a document:
 * - Outline documents count non-deleted nodes where `checked !== null`.
 * - Article/Clip documents scan Markdown lines while skipping fenced code blocks.
 */
export function countDocumentChecklistTasks(input: {
  readonly kind: DocumentKind;
  readonly contentMarkdown: string;
  readonly outlineNodes?: readonly OutlineNode[] | undefined;
}): DocumentTaskCounts {
  if (input.kind === DOCUMENT_KINDS.byKey.Outline && input.outlineNodes) {
    let total = 0;
    let completed = 0;
    for (const node of input.outlineNodes) {
      if (node.deletedAt !== null) continue;
      if (node.checked === null) continue;
      total += 1;
      if (node.checked) completed += 1;
    }
    const remaining = Math.max(0, total - completed);
    return {
      completed,
      total,
      remaining,
      progress: total > 0 ? completed / total : 0,
    };
  }

  const normalized = normalizeLineEndings(input.contentMarkdown || "");
  if (!normalized) {
    return { completed: 0, total: 0, remaining: 0, progress: 0 };
  }

  let total = 0;
  let completed = 0;
  let activeFenceChar: string | null = null;
  let activeFenceLen = 0;

  const lines = normalized.split("\n");
  for (const line of lines) {
    const fenceMatch = CODE_FENCE_REGEX.exec(line);
    if (fenceMatch?.[1]) {
      const marker = fenceMatch[1];
      const fenceChar = marker[0] ?? "`";
      if (activeFenceChar === null) {
        activeFenceChar = fenceChar;
        activeFenceLen = marker.length;
        continue;
      }
      if (activeFenceChar === fenceChar && marker.length >= activeFenceLen) {
        activeFenceChar = null;
        activeFenceLen = 0;
        continue;
      }
    }
    if (activeFenceChar !== null) continue;

    const match = MARKDOWN_TASK_LINE_REGEX.exec(line);
    if (!match) continue;
    total += 1;
    const state = match[1];
    if (state === "x" || state === "X") {
      completed += 1;
    }
  }

  const remaining = Math.max(0, total - completed);
  return {
    completed,
    total,
    remaining,
    progress: total > 0 ? completed / total : 0,
  };
}

/**
 * Flomo-inspired cross-topic resurfacing filter: hides related notes sharing any tag
 * (case-insensitive, stripping leading `#`) with the current document when enabled.
 */
export function filterRelatedByHideSameTag(
  relatedDocs: readonly RelatedDocumentHit[],
  currentDocTags: readonly string[],
  hideSameTag: boolean,
): readonly RelatedDocumentHit[] {
  if (!hideSameTag || currentDocTags.length === 0) {
    return relatedDocs;
  }
  const activeTagSet = new Set(
    currentDocTags
      .map((tag) => tag.replace(/^#+/, "").trim().toLowerCase())
      .filter(Boolean),
  );
  if (activeTagSet.size === 0) {
    return relatedDocs;
  }
  return relatedDocs.filter(
    (item) =>
      !item.tags.some((tag) =>
        activeTagSet.has(tag.replace(/^#+/, "").trim().toLowerCase()),
      ),
  );
}

/**
 * Computes Bear 2 style 2x2 Bento inspector stats powered by `@inkade/core`'s `computeReadingStats`
 * and checklist task counts across both Article/Clip and Outline documents.
 */
export function computeDocumentInspectorStats(
  document?: Pick<DocumentRecord, "kind" | "contentMarkdown"> | null,
  outlineNodes?: readonly OutlineNode[],
): DocumentInspectorStats {
  if (!document) {
    return {
      wordCount: 0,
      charCount: 0,
      readingMinutes: 0,
      completedTasks: 0,
      totalTasks: 0,
      remainingTasks: 0,
      taskProgress: 0,
    };
  }

  let sourceText = document.contentMarkdown;
  if (document.kind === DOCUMENT_KINDS.byKey.Outline && outlineNodes && outlineNodes.length > 0) {
    const parts: string[] = [];
    for (const node of outlineNodes) {
      if (node.deletedAt !== null) continue;
      if (node.contentMarkdown.trim()) parts.push(node.contentMarkdown);
      if (node.noteMarkdown?.trim()) parts.push(node.noteMarkdown);
    }
    sourceText = parts.join("\n");
  }

  const reading = computeReadingStats(sourceText);
  const charCount = sourceText.replace(/[\r\n]/g, "").length;
  const tasks = countDocumentChecklistTasks({
    kind: document.kind,
    contentMarkdown: document.contentMarkdown,
    outlineNodes,
  });

  return {
    wordCount: reading.words,
    charCount,
    readingMinutes: reading.readingMinutes,
    completedTasks: tasks.completed,
    totalTasks: tasks.total,
    remainingTasks: tasks.remaining,
    taskProgress: tasks.progress,
  };
}

/**
 * Formats integer inspector KPI counts (words, characters) with locale grouping (e.g. `1,250`).
 */
export function formatInspectorCount(value: number, locale?: string): string {
  const safe = Number.isFinite(value) ? Math.max(0, Math.round(value)) : 0;
  try {
    return new Intl.NumberFormat(locale || undefined).format(safe);
  } catch {
    // intentional-fallback: best-effort operation failed; use safe fallback value
    return new Intl.NumberFormat().format(safe);
  }
}

/**
 * Pure formatter for the in-note find match counter (`"3/7"` vs no-matches vs empty query).
 */
export function formatInNoteFindCounter(
  query: string,
  current: number,
  total: number,
  noMatchesLabel: string,
): InNoteFindCounterState {
  if (!query.trim()) {
    return { kind: "empty", text: "" };
  }
  const safeTotal = Math.max(0, Math.floor(total));
  if (safeTotal === 0) {
    return { kind: "no_matches", text: noMatchesLabel };
  }
  const safeCurrent = Math.max(1, Math.min(safeTotal, Math.floor(current)));
  return { kind: "matches", text: `${safeCurrent}/${safeTotal}` };
}
