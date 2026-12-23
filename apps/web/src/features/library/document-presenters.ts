import {
  ADE_THREAD_STATUSES,
  extractExcerpt,
  formatPropertyScalar,
  stripLeadingDuplicateExcerptTitle,
  TASK_PRIORITIES,
  trimReadableExcerpt,
  type AdeThreadBinding,
  type AdeThreadStatus,
  type DocumentRecord,
  type DocumentSummary,
  type PropertyFieldDefinition,
  type Space,
  type TaskPriority,
} from "@inkade/core";
import { ADE_STATUS_META } from "@inkade/editor/core";
import { getInkadeLocale, t as translateInkade, type InkadeLocale } from "@inkade/i18n";
import {
  getTaskPriorityLabelKey,
  getTaskPriorityStyle,
  type TaskPriorityStyleSpec,
} from "../shared/task-presenters.ts";
import {
  extractDisplayProperties,
  type ExtractedDocumentProperties,
  type ExtractedPropertyEntry,
} from "../shell/typed-properties.ts";

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

/**
 * Compact timestamp for dense Library rows: `HH:mm` when updated today, `MM/DD` within the
 * current year, or `YYYY/MM/DD` for older documents — avoiding repetitive `24分钟前` noise.
 */
export function formatLibraryCompactDate(
  iso: string,
  nowMs: number = Date.now(),
  _locale: InkadeLocale = getInkadeLocale(),
): string {
  if (!iso) return "";
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return "";
  const now = new Date(nowMs);
  if (
    parsed.getFullYear() === now.getFullYear() &&
    parsed.getMonth() === now.getMonth() &&
    parsed.getDate() === now.getDate()
  ) {
    return `${pad2(parsed.getHours())}:${pad2(parsed.getMinutes())}`;
  }
  if (parsed.getFullYear() === now.getFullYear()) {
    return `${pad2(parsed.getMonth() + 1)}/${pad2(parsed.getDate())}`;
  }
  return `${parsed.getFullYear()}/${pad2(parsed.getMonth() + 1)}/${pad2(parsed.getDate())}`;
}

function sanitizeExcerptTextPreservingOperators(raw: string): string {
  return raw
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/```[^\n]*\n[\s\S]*?```/g, " ")
    .replace(/```[\s\S]*$/g, " ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/\[\[ade:[^|\]]+\|([^\]]+)\]\]/g, "$1")
    .replace(/\[\[([^|\]]+)\|([^\]]+)\]\]/g, "$2")
    .replace(/\[\[([^\]]+)\]\]/g, "$1")
    .replace(/(?:^|\n)[ \t]*>[ \t]*(?=\[!(?:NOTE|TIP|IMPORTANT|WARNING|CAUTION)\])/gi, "\n")
    .replace(/\[!(?:NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*/gi, "")
    .replace(/^#{1,6}[ \t]+/gm, "")
    // Strip only genuine Markdown blockquotes (`> text` or bare `>`), never `>= 85%` or `->`.
    .replace(/^[ \t]*>(?:[ \t]+|$)/gm, "")
    .replace(/^[\t ]*[-*+][ \t]+(?:\[[ xX]\][ \t]+)?/gm, "")
    .replace(/^[\t ]*\d+\.[ \t]+/gm, "")
    .replace(/^[-*_]{3,}$/gm, " ")
    // Match real HTML tags only (`<b>`, `</span>`), never `< 2s · >= 85%`.
    .replace(/<\/?[a-zA-Z][a-zA-Z0-9-]*(?:\s+[^<>]*)?\/?>/g, " ")
    .replace(/(\*\*|~~|==|\*)/g, "")
    .replace(/(?<![\p{L}\p{N}_])_+|_+(?![\p{L}\p{N}_])/gu, "")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Derives a clean, `>`-preserving Library excerpt: prefers AST-derived `extractExcerpt` for raw
 * Markdown and safe operator-preserving cleanup for precomputed `excerpt`/`contentText`.
 */
export function presentLibraryExcerpt(
  doc: Partial<Pick<DocumentRecord, "title" | "contentText" | "contentMarkdown">> &
    Pick<DocumentRecord, "excerpt">,
  maxLen = 160,
): string {
  const title = doc.title ?? "";
  const precomputed = [doc.excerpt, doc.contentText];
  for (const candidate of precomputed) {
    if (typeof candidate !== "string" || !candidate.trim()) continue;
    const cleaned = sanitizeExcerptTextPreservingOperators(candidate);
    if (!cleaned) continue;
    const deduped = stripLeadingDuplicateExcerptTitle(cleaned, title);
    const chosen = deduped || cleaned;
    return trimReadableExcerpt(chosen, maxLen);
  }
  if (typeof doc.contentMarkdown === "string" && doc.contentMarkdown.trim()) {
    const astExcerpt = extractExcerpt(doc.contentMarkdown, Math.max(maxLen * 2, 320));
    if (!astExcerpt) return "";
    const deduped = stripLeadingDuplicateExcerptTitle(astExcerpt, title);
    return trimReadableExcerpt(deduped || astExcerpt, maxLen);
  }
  return "";
}

type TranslateFn = typeof translateInkade;

export function extractDocPriority(doc: Pick<DocumentRecord, "properties">): TaskPriority {
  const raw = doc.properties?.["priority"];
  if (raw === "p1" || raw === "p2" || raw === "p3" || raw === "p4") {
    return raw;
  }
  return TASK_PRIORITIES.byKey.None;
}

/** Single source of truth for displaying and exporting a document's Priority column label. */
export function formatDocumentPriorityLabel(
  doc: Pick<DocumentRecord, "properties">,
  schemaPriorityField?: PropertyFieldDefinition | null,
  t: TranslateFn = translateInkade,
): string {
  if (schemaPriorityField) {
    const raw = doc.properties?.[schemaPriorityField.key];
    if (raw !== undefined && raw !== null && raw !== "") {
      const strVal = formatPropertyScalar(raw);
      const matchedOpt = schemaPriorityField.options.find((o) => o.value === strVal);
      return matchedOpt?.label ?? strVal;
    }
    return "—";
  }
  const priority = extractDocPriority(doc);
  if (priority === TASK_PRIORITIES.byKey.None) return "—";
  return t(getTaskPriorityLabelKey(priority, true));
}
export interface AdeSummary {
  readonly total: number;
  readonly waitingCount: number;
  readonly failedCount: number;
  readonly primaryStatus: AdeThreadStatus;
}

/** Summarizes a document's bound ADE threads using shared ADE_STATUS_META priority ordering. */
export function summarizeDocAde(
  bindings: readonly AdeThreadBinding[] | undefined,
): AdeSummary | null {
  if (!bindings || bindings.length === 0) return null;
  let waitingCount = 0;
  let failedCount = 0;
  let primaryStatus: AdeThreadStatus = bindings[0]!.status;
  for (const binding of bindings) {
    if (binding.status === ADE_THREAD_STATUSES.byKey.WaitingInput) waitingCount += 1;
    if (binding.status === ADE_THREAD_STATUSES.byKey.Failed) failedCount += 1;
    if (ADE_STATUS_META[binding.status].priority < ADE_STATUS_META[primaryStatus].priority) {
      primaryStatus = binding.status;
    }
  }
  return {
    total: bindings.length,
    waitingCount,
    failedCount,
    primaryStatus,
  };
}

export type LibraryListRowTone = "bulk" | "split" | "unread" | "default";
export type LibraryGridCardTone = "bulk" | "cursor" | "unread" | "default";

function resolveListRowTone({
  isBulkSelected,
  isSplitActive,
  unreadAgentUpdate,
}: {
  readonly isBulkSelected: boolean;
  readonly isSplitActive: boolean;
  readonly unreadAgentUpdate: boolean;
}): LibraryListRowTone {
  if (isBulkSelected) return "bulk";
  if (isSplitActive) return "split";
  if (unreadAgentUpdate) return "unread";
  return "default";
}

function resolveGridCardTone({
  isBulkSelected,
  isActiveCursor,
  unreadAgentUpdate,
}: {
  readonly isBulkSelected: boolean;
  readonly isActiveCursor: boolean;
  readonly unreadAgentUpdate: boolean;
}): LibraryGridCardTone {
  if (isBulkSelected) return "bulk";
  if (isActiveCursor) return "cursor";
  if (unreadAgentUpdate) return "unread";
  return "default";
}

export interface PresentLibraryCardInput {
  readonly doc: DocumentSummary;
  readonly space: Space | undefined;
  readonly bindings?: readonly AdeThreadBinding[] | undefined;
  readonly ade?: AdeSummary | null | undefined;
  readonly priorityField?: PropertyFieldDefinition | null | undefined;
  readonly isSelected?: boolean | undefined;
  readonly isBulkSelected?: boolean | undefined;
  readonly isSplitActive?: boolean | undefined;
  readonly isActiveCursor?: boolean | undefined;
  readonly excerptMaxLength?: number | undefined;
  readonly t?: TranslateFn | undefined;
}

export interface LibraryCardViewModel {
  readonly doc: DocumentSummary;
  readonly space: Space | undefined;
  readonly priority: TaskPriority;
  readonly priorityStyle: TaskPriorityStyleSpec;
  readonly priorityLabel: string;
  readonly adeSummary: AdeSummary | null;
  readonly propsInfo: ExtractedDocumentProperties;
  readonly cardProperties: readonly ExtractedPropertyEntry[];
  readonly firstListProperty: ExtractedPropertyEntry | null;
  readonly excerpt: string;
  readonly listRowTone: LibraryListRowTone;
  readonly gridCardTone: LibraryGridCardTone;
  readonly isListSelected: boolean;
}

/** Pure card/row view-model projection for virtualized library grid, list, and board cards. */
export function presentLibraryCard({
  doc,
  space,
  bindings,
  ade,
  priorityField,
  isSelected = false,
  isBulkSelected = false,
  isSplitActive = false,
  isActiveCursor = false,
  excerptMaxLength = 160,
  t = translateInkade,
}: PresentLibraryCardInput): LibraryCardViewModel {
  const priority = extractDocPriority(doc);
  const propsInfo = extractDisplayProperties(doc);
  const cardProperties = propsInfo.presetEntries
    .filter(
      (entry) =>
        !(entry.key === "sourceUrl" && propsInfo.sourceDomain) &&
        entry.displayValue !== propsInfo.primaryStatus,
    )
    .slice(0, 2);
  const firstListProperty =
    propsInfo.presetEntries.find(
      (entry) => !(entry.key === "sourceUrl" && propsInfo.sourceDomain),
    ) ?? null;

  return {
    doc,
    space,
    priority,
    priorityStyle: getTaskPriorityStyle(priority),
    priorityLabel: formatDocumentPriorityLabel(doc, priorityField, t),
    adeSummary: ade !== undefined ? ade : summarizeDocAde(bindings),
    propsInfo,
    cardProperties,
    firstListProperty,
    excerpt: presentLibraryExcerpt(doc, excerptMaxLength),
    listRowTone: resolveListRowTone({
      isBulkSelected,
      isSplitActive,
      unreadAgentUpdate: doc.unreadAgentUpdate,
    }),
    gridCardTone: resolveGridCardTone({
      isBulkSelected,
      isActiveCursor,
      unreadAgentUpdate: doc.unreadAgentUpdate,
    }),
    isListSelected: isSelected && !isBulkSelected && !isSplitActive,
  };
}
