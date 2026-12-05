import {
  type BatchOutlineNodesResult,
  formatLocalIsoDate,
  parseIsoCalendarDate,
  type AdeThreadStatus,
  type DocumentRecord,
  type DocumentSummary,
  extractToc,
  type OutlineBatchOperation,
  type OutlineNode,
  type OutlineNodeId,
  type TocEntry,
} from "@inkade/core";
import type { useInkadeTranslation } from "@inkade/i18n";
import { OutlineBatchChunkError } from "@inkade/sdk";
import { getTodayDailyDate, shiftDailyDate } from "./dates.ts";

export type OutlineDeferTarget = "tomorrow" | "next_monday";

export interface DocumentReadingStats {
  readonly wordCount: number;
  readonly charCount: number;
  readonly minutes: number;
}

/**
 * Computes the target YYYY-MM-DD date when deferring an outline node to tomorrow or next Monday.
 */
export function computeDeferTargetDate(baseDate: string, target: OutlineDeferTarget): string {
  const parsed = parseIsoCalendarDate(baseDate);
  const validBase = parsed ? baseDate : getTodayDailyDate();
  if (target === "tomorrow") {
    return shiftDailyDate(validBase, 1);
  }
  const effectiveDt = parsed ?? parseIsoCalendarDate(validBase) ?? new Date();
  const dayOfWeek = effectiveDt.getUTCDay();
  const daysUntilNextMonday = (8 - dayOfWeek) % 7 || 7;
  return shiftDailyDate(validBase, daysUntilNextMonday);
}

/**
 * Reads `properties.reviewedAt` from a daily document if set to a non-empty string.
 */
export function getDailyReviewedAt(
  doc: Pick<DocumentRecord, "properties"> | null | undefined,
): string | null {
  const props = doc?.properties;
  const raw = props?.["reviewedAt"];
  return typeof raw === "string" && raw.trim().length > 0 ? raw : null;
}

/**
 * Returns a new properties object updating `reviewedAt` while preserving all existing keys.
 */
export function withDailyReviewedAt(
  properties: Record<string, unknown> | null | undefined,
  reviewedAt: string | null,
): Record<string, unknown> {
  return {
    ...(properties ?? {}),
    reviewedAt,
  };
}

/**
 * Formats an ISO timestamp into the caller's local `YYYY-MM-DD` calendar date.
 */
export function toLocalDailyDate(isoTimestamp: string): string | null {
  const parsed = new Date(isoTimestamp);
  if (Number.isNaN(parsed.getTime())) return null;
  return formatLocalIsoDate(parsed);
}

/**
 * Filters workspace documents created on `targetDate` (local YYYY-MM-DD match),
 * excluding trashed documents and the daily outline document itself.
 */
export function filterDocumentsCreatedOnDate(
  docs: readonly DocumentSummary[],
  targetDate: string,
  excludeDocumentId?: string | null,
): readonly DocumentSummary[] {
  const seenIds = new Set<string>();
  return docs
    .filter((doc) => {
      if (doc.trashedAt !== null) return false;
      if (excludeDocumentId && doc.id === excludeDocumentId) return false;
      if (doc.kind === "outline" && doc.dailyDate === targetDate) return false;
      if (toLocalDailyDate(doc.createdAt) !== targetDate) return false;
      if (seenIds.has(doc.id)) return false;
      seenIds.add(doc.id);
      return true;
    })
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/**
 * Extracts H1..maxDepth headings with duplicate leading title heading stripped.
 */
export function extractDocumentHeadings(
  markdown: string,
  docTitle?: string,
  maxDepth = 3,
): readonly TocEntry[] {
  const safeMarkdown = typeof markdown === "string" ? markdown : "";
  const entries = extractToc(safeMarkdown);
  const normalizedTitle = docTitle?.trim().toLowerCase() ?? "";
  const deduped =
    normalizedTitle &&
    entries.length > 0 &&
    entries[0]?.depth === 1 &&
    entries[0].text.trim().toLowerCase() === normalizedTitle
      ? entries.slice(1)
      : entries;
  return deduped.filter((entry) => entry.depth >= 1 && entry.depth <= maxDepth);
}

/**
 * Computes CJK-aware word count, non-whitespace character count, and estimated reading minutes.
 */
export function computeDocumentReadingStats(markdown: string): DocumentReadingStats {
  const safeMarkdown = typeof markdown === "string" ? markdown : "";
  const plain = safeMarkdown
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`[^`]*`/g, " ")
    .replace(/[#>*_\-[\]()!|]/g, " ")
    .trim();
  if (!plain) {
    return { wordCount: 0, charCount: 0, minutes: 0 };
  }
  const cjkChars = (plain.match(/[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/g) ?? []).length;
  const nonCjk = plain.replace(/[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/g, " ").trim();
  const latinWords = nonCjk ? nonCjk.split(/\s+/).filter(Boolean).length : 0;
  const wordCount = cjkChars + latinWords;
  const charCount = plain.replace(/\s+/g, "").length;
  return {
    wordCount,
    charCount,
    minutes: wordCount === 0 ? 0 : Math.max(1, Math.ceil(wordCount / 260)),
  };
}

/**
 * Returns true if an ADE thread binding is queued, running, waiting for input, or failed.
 */
export function isPendingAdeStatus(status: AdeThreadStatus): boolean {
  return (
    status === "queued" ||
    status === "running" ||
    status === "waiting_input" ||
    status === "failed"
  );
}

export interface BuildClonedSubtreesOptions {
  readonly targetScheduledDate?: string | null | undefined;
  readonly tempIdPrefix?: string | undefined;
}

export interface ClonedSubtreesBatchResult {
  readonly operations: readonly OutlineBatchOperation[];
  readonly clonedSourceNodeIds: readonly OutlineNodeId[];
}

function compareOutlineSiblingOrder(a: OutlineNode, b: OutlineNode): number {
  return a.orderKey < b.orderKey ? -1 : a.orderKey > b.orderKey ? 1 : a.id.localeCompare(b.id);
}

function hasAncestorInSet(
  node: OutlineNode,
  selectedIds: ReadonlySet<OutlineNodeId>,
  activeById: ReadonlyMap<OutlineNodeId, OutlineNode>,
): boolean {
  let cursor = node.parentNodeId;
  const seen = new Set<OutlineNodeId>([node.id]);
  while (cursor && !seen.has(cursor)) {
    if (selectedIds.has(cursor)) {
      return true;
    }
    seen.add(cursor);
    cursor = activeById.get(cursor)?.parentNodeId ?? null;
  }
  return false;
}

/**
 * Builds atomic `create` batch operations to clone one or more outline subtrees into another
 * daily outline document while deduplicating overlapping ancestor/descendant roots and
 * preserving text, notes, task state, schedule/priority/recurrence attributes, and ADE bindings.
 */
export function buildClonedSubtreesBatchOps(
  nodes: readonly OutlineNode[],
  roots: readonly (OutlineNode | OutlineNodeId)[],
  options: BuildClonedSubtreesOptions = {},
): ClonedSubtreesBatchResult {
  const { targetScheduledDate, tempIdPrefix = "defer" } = options;
  const activeById = new Map<OutlineNodeId, OutlineNode>();
  for (const node of nodes) {
    if (node.deletedAt === null) {
      activeById.set(node.id, node);
    }
  }
  for (const entry of roots) {
    if (typeof entry !== "string" && entry.deletedAt === null && !activeById.has(entry.id)) {
      activeById.set(entry.id, entry);
    }
  }

  const childrenByParent = new Map<OutlineNodeId | null, OutlineNode[]>();
  for (const node of activeById.values()) {
    const list = childrenByParent.get(node.parentNodeId);
    if (list) list.push(node);
    else childrenByParent.set(node.parentNodeId, [node]);
  }
  for (const siblings of childrenByParent.values()) {
    siblings.sort(compareOutlineSiblingOrder);
  }

  const resolvedRoots: OutlineNode[] = [];
  const seenRequestedIds = new Set<OutlineNodeId>();
  for (const entry of roots) {
    const id = typeof entry === "string" ? entry : entry.id;
    if (seenRequestedIds.has(id)) continue;
    const resolved = activeById.get(id);
    if (!resolved) continue;
    seenRequestedIds.add(id);
    resolvedRoots.push(resolved);
  }

  const selectedIds = new Set<OutlineNodeId>(resolvedRoots.map((r) => r.id));
  const topLevelRoots = resolvedRoots
    .filter((root) => !hasAncestorInSet(root, selectedIds, activeById))
    .sort(compareOutlineSiblingOrder);

  const operations: OutlineBatchOperation[] = [];
  const clonedSourceNodeIds: OutlineNodeId[] = [];
  const visited = new Set<OutlineNodeId>();
  let seq = 0;

  function visit(node: OutlineNode, parentTempId: string | null): void {
    if (visited.has(node.id)) return;
    visited.add(node.id);
    clonedSourceNodeIds.push(node.id);
    seq += 1;
    const tempId = `${tempIdPrefix}_${seq}`;

    const resolvedScheduledDate =
      targetScheduledDate !== undefined
        ? node.scheduledDate != null || node.checked !== null
          ? targetScheduledDate
          : undefined
        : node.scheduledDate;

    operations.push({
      op: "create",
      tempId,
      parentNodeId: parentTempId,
      contentMarkdown: node.contentMarkdown,
      ...(node.noteMarkdown ? { noteMarkdown: node.noteMarkdown } : {}),
      checked: node.checked,
      collapsed: node.collapsed,
      authorType: node.authorType,
      ...(node.authorId != null ? { authorId: node.authorId } : {}),
      ...(node.sourceBindingId != null ? { sourceBindingId: node.sourceBindingId } : {}),
      ...(node.mirrorOfNodeId != null ? { mirrorOfNodeId: node.mirrorOfNodeId } : {}),
      ...(node.priority != null ? { priority: node.priority } : {}),
      ...(resolvedScheduledDate !== undefined ? { scheduledDate: resolvedScheduledDate } : {}),
      ...(node.scheduledSlot != null ? { scheduledSlot: node.scheduledSlot } : {}),
      ...(node.scheduledStartMin != null ? { scheduledStartMin: node.scheduledStartMin } : {}),
      ...(node.dueDate != null ? { dueDate: node.dueDate } : {}),
      ...(node.durationMin != null ? { durationMin: node.durationMin } : {}),
      ...(node.recurrenceRule != null ? { recurrenceRule: node.recurrenceRule } : {}),
    });

    for (const child of childrenByParent.get(node.id) ?? []) {
      visit(child, tempId);
    }
  }

  for (const root of topLevelRoots) {
    visit(root, null);
  }
  return { operations, clonedSourceNodeIds };
}

/**
 * Builds atomic `create` batch operations to clone a single outline node and its active descendants
 * into another daily outline document while preserving text, notes, task attributes, and ADE bindings.
 */
export function buildClonedSubtreeBatchOps(
  nodes: readonly OutlineNode[],
  rootNode: OutlineNode,
  options?: BuildClonedSubtreesOptions,
): readonly OutlineBatchOperation[] {
  return buildClonedSubtreesBatchOps(nodes, [rootNode], options).operations;
}

/**
 * Executes an outline batch mutation with chunked partial-commit recovery.
 * When `OutlineBatchChunkError` carries committed chunks, applies `partialResult.nodes`
 * and returns a partial `BatchOutlineNodesResult` so ProseMirror can reconcile `tempIdMap`.
 */
export async function runDailyOutlineBatchWithRecovery(options: {
  readonly execute: () => Promise<BatchOutlineNodesResult>;
  readonly applyNodesToCache: (nodes: readonly OutlineNode[]) => void;
  readonly onPartialOrSuccessInvalidate?: (() => void) | undefined;
  readonly onFullFailureInvalidate: () => void;
  readonly onErrorToast: (message: string, err: unknown) => void;
  readonly t: ReturnType<typeof useInkadeTranslation>["t"];
}): Promise<BatchOutlineNodesResult | void> {
  const {
    execute,
    applyNodesToCache,
    onPartialOrSuccessInvalidate,
    onFullFailureInvalidate,
    onErrorToast,
    t,
  } = options;
  try {
    const result = await execute();
    applyNodesToCache(result.nodes);
    onPartialOrSuccessInvalidate?.();
    return result;
  } catch (err) {
    if (err instanceof OutlineBatchChunkError) {
      if (err.partialResult.documentId !== null) {
        applyNodesToCache(err.partialResult.nodes);
        onPartialOrSuccessInvalidate?.();
        onErrorToast(
          t("daily.batchPartialSaveFailed", {
            committed: err.failedChunkIndex,
            total: err.totalChunks,
          }),
          err,
        );
        return {
          documentId: err.partialResult.documentId,
          tempIdMap: err.partialResult.tempIdMap,
          created: err.partialResult.created,
          updated: err.partialResult.updated,
          moved: err.partialResult.moved,
          deletedIds: err.partialResult.deletedIds,
          nodes: err.partialResult.nodes,
        };
      }
      onErrorToast(t("daily.batchSaveFailed"), err);
      return undefined;
    }
    onErrorToast(t("daily.batchSaveFailed"), err);
    onFullFailureInvalidate();
    return undefined;
  }
}
