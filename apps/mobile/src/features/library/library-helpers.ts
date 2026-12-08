import {
  asSpaceId,
  formatRelativeTime,
  isSystemInternalDocument,
  resolveDocumentDisplayTitle,
  type DocumentKind,
  type DocumentSummary,
  type HighlightColor,
  type Space,
  type SpaceId,
  type WorkspaceHighlightItem,
} from "@inkade/core";

export type LibraryViewMode = "documents" | "highlights" | "tasks" | "trash";
export type LibrarySortMode = "updated" | "created" | "title";
export type LibraryKindFilter = "all" | DocumentKind;

export type HighlightColorLabelKey =
  | "mobile.highlights.colorAmber"
  | "mobile.highlights.colorEmerald"
  | "mobile.highlights.colorBlue"
  | "mobile.highlights.colorRose";

export const HIGHLIGHT_COLOR_LABEL_KEYS: Readonly<Record<HighlightColor, HighlightColorLabelKey>> = {
  amber: "mobile.highlights.colorAmber",
  emerald: "mobile.highlights.colorEmerald",
  blue: "mobile.highlights.colorBlue",
  rose: "mobile.highlights.colorRose",
};

export function resolveHighlightColorLabelKey(color: HighlightColor): HighlightColorLabelKey {
  return HIGHLIGHT_COLOR_LABEL_KEYS[color];
}

export function parseLibraryViewParam(
  raw: string | readonly string[] | undefined,
): LibraryViewMode | null {
  const first = typeof raw === "string" ? raw : raw?.[0];
  const normalized = typeof first === "string" ? first.trim().toLowerCase() : "";
  if (
    normalized === "documents" ||
    normalized === "highlights" ||
    normalized === "tasks" ||
    normalized === "trash"
  ) {
    return normalized;
  }
  return null;
}

export function parseLibrarySpaceIdParam(
  raw: string | readonly string[] | undefined,
): SpaceId | null {
  const first = typeof raw === "string" ? raw : raw?.[0];
  const trimmed = typeof first === "string" ? first.trim() : "";
  return trimmed ? asSpaceId(trimmed) : null;
}

export interface LibraryDocumentsFilter {
  readonly spaceId?: SpaceId | null | undefined;
  readonly kind?: LibraryKindFilter | undefined;
  readonly sort?: LibrarySortMode | undefined;
  readonly trashed?: boolean | undefined;
  readonly untitledFallback?: string | undefined;
}

export interface LibraryHighlightsFilter {
  readonly spaceId?: SpaceId | null | undefined;
  readonly color?: HighlightColor | null | undefined;
}

export interface DocumentRowMetaSignal {
  readonly key: "space" | "time" | "kind" | "tag";
  readonly label: string;
  readonly dotColor?: string | undefined;
}

function compareLexicalAsc(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function compareLexicalDesc(a: string, b: string): number {
  if (a > b) return -1;
  if (a < b) return 1;
  return 0;
}

/**
 * Pure filter & sort pipeline for Library document lists and Trash lists.
 * Always excludes system-internal backing documents (`tasks_inbox`, `system_hidden`).
 */
export function filterAndSortLibraryDocuments(
  docs: readonly DocumentSummary[],
  filter: LibraryDocumentsFilter = {},
): readonly DocumentSummary[] {
  const spaceId = filter.spaceId ?? null;
  const kind = filter.kind ?? "all";
  const sort = filter.sort ?? "updated";
  const wantTrashed = filter.trashed === true;
  const untitledFallback = filter.untitledFallback ?? "";

  const matched: DocumentSummary[] = [];
  for (const doc of docs) {
    if (isSystemInternalDocument(doc)) {
      continue;
    }
    const isTrashed = typeof doc.trashedAt === "string" && doc.trashedAt.length > 0;
    if (wantTrashed !== isTrashed) {
      continue;
    }
    if (spaceId && doc.spaceId !== spaceId) {
      continue;
    }
    if (kind !== "all" && doc.kind !== kind) {
      continue;
    }
    matched.push(doc);
  }

  return matched.sort((a, b) => {
    if (wantTrashed) {
      const trashedCmp = compareLexicalDesc(a.trashedAt ?? "", b.trashedAt ?? "");
      if (trashedCmp !== 0) return trashedCmp;
      return compareLexicalAsc(a.id, b.id);
    }

    if (sort === "title") {
      const titleA = resolveDocumentDisplayTitle(a, untitledFallback);
      const titleB = resolveDocumentDisplayTitle(b, untitledFallback);
      const titleCmp = titleA.localeCompare(titleB, undefined, { sensitivity: "base" });
      if (titleCmp !== 0) return titleCmp;
      return compareLexicalAsc(a.id, b.id);
    }

    if (a.pinned !== b.pinned) {
      return a.pinned ? -1 : 1;
    }

    const fieldCmp =
      sort === "created"
        ? compareLexicalDesc(a.createdAt, b.createdAt)
        : compareLexicalDesc(a.updatedAt, b.updatedAt);
    if (fieldCmp !== 0) return fieldCmp;
    return compareLexicalAsc(a.id, b.id);
  });
}

/**
 * Filters and sorts Global Highlights Feed (G2) items by space and optional highlight color.
 */
export function filterLibraryHighlights(
  highlights: readonly WorkspaceHighlightItem[],
  filter: LibraryHighlightsFilter = {},
): readonly WorkspaceHighlightItem[] {
  const spaceId = filter.spaceId ?? null;
  const color = filter.color ?? null;

  const matched = highlights.filter((item) => {
    if (spaceId && item.spaceId !== spaceId) return false;
    if (color && item.color !== color) return false;
    return true;
  });

  return matched.sort((a, b) => {
    const createdCmp = compareLexicalDesc(a.createdAt, b.createdAt);
    if (createdCmp !== 0) return createdCmp;
    return compareLexicalAsc(a.id, b.id);
  });
}

export type LibraryRowMicroIndicatorKind =
  | "pinned"
  | "threads"
  | "highlights"
  | "tasks"
  | "clip"
  | "outline";

export interface LibraryRowRelationFlags {
  readonly hasLinkedThreads?: boolean | undefined;
  readonly hasHighlights?: boolean | undefined;
  readonly hasTasks?: boolean | undefined;
}

/**
 * Resolves up to 3 crisp 15px trailing micro-indicators for a Library document row
 * (pinned, linked threads, highlights, open tasks, and non-article document kind)
 * without adding metadata text clutter.
 */
export function resolveLibraryRowMicroIndicators(
  doc: DocumentSummary,
  relations?: LibraryRowRelationFlags,
): readonly LibraryRowMicroIndicatorKind[] {
  const indicators: LibraryRowMicroIndicatorKind[] = [];
  if (doc.pinned) {
    indicators.push("pinned");
  }
  if (relations?.hasLinkedThreads) {
    indicators.push("threads");
  }
  if (relations?.hasHighlights) {
    indicators.push("highlights");
  }
  if (relations?.hasTasks) {
    indicators.push("tasks");
  }
  if (doc.kind === "clip") {
    indicators.push("clip");
  } else if (doc.kind === "outline") {
    indicators.push("outline");
  }
  return indicators.slice(0, 3);
}

/**
 * Builds at most 3 concise metadata signals (`space`, `time`, `kind` or first `#tag`)
 * for high-scannability mobile document cards.
 */
export function buildDocumentMetaSignals(
  doc: DocumentSummary,
  options: {
    readonly spaceById: ReadonlyMap<SpaceId, Space>;
    readonly resolveColor: (color?: string) => string;
    readonly kindLabels: Readonly<Record<DocumentKind, string>>;
    readonly nowMs?: number | undefined;
    readonly locale?: string | undefined;
    readonly timestampIso?: string | undefined;
  },
): readonly DocumentRowMetaSignal[] {
  const signals: DocumentRowMetaSignal[] = [];
  const space = options.spaceById.get(doc.spaceId);
  if (space) {
    signals.push({
      key: "space",
      label: space.name,
      dotColor: options.resolveColor(space.color),
    });
  }

  const timeSource = options.timestampIso ?? doc.updatedAt;
  signals.push({
    key: "time",
    label: formatRelativeTime(timeSource, {
      ...(options.nowMs !== undefined ? { nowMs: options.nowMs } : {}),
      ...(options.locale !== undefined ? { locale: options.locale } : {}),
    }),
  });

  const firstTag = doc.tags[0];
  if (firstTag) {
    signals.push({
      key: "tag",
      label: `#${firstTag}`,
    });
  } else {
    signals.push({
      key: "kind",
      label: options.kindLabels[doc.kind],
    });
  }

  return signals.slice(0, 3);
}
