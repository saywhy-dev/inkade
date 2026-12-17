import {
  asSpaceId,
  formatRelativeTime,
  projectLibraryDocuments,
  type CommentAnchorKind,
  type CommentColor,
  type DocumentKind,
  type DocumentStatus,
  type DocumentSummary,
  type EntityCommentListItem,
  type LibraryProjectionSortField,
  type SavedView,
  type Space,
  type SpaceId,
} from "@inkade/core";

export type LibraryViewMode = "documents" | "projects" | "highlights" | "trash";
export type LibrarySortMode = "updated" | "created" | "title";
export type LibraryKindFilter = "all" | DocumentKind;

export type CommentColorLabelKey =
  | "mobile.highlights.colorAmber"
  | "mobile.highlights.colorEmerald"
  | "mobile.highlights.colorRose"
  | "mobile.comments.colorSky"
  | "mobile.comments.colorViolet"
  | "mobile.comments.colorSlate";

export const COMMENT_COLOR_LABEL_KEYS: Readonly<Record<CommentColor, CommentColorLabelKey>> = {
  amber: "mobile.highlights.colorAmber",
  rose: "mobile.highlights.colorRose",
  emerald: "mobile.highlights.colorEmerald",
  sky: "mobile.comments.colorSky",
  violet: "mobile.comments.colorViolet",
  slate: "mobile.comments.colorSlate",
};

export function resolveCommentColorLabelKey(color: CommentColor): CommentColorLabelKey {
  return COMMENT_COLOR_LABEL_KEYS[color];
}

export function parseLibraryViewParam(
  raw: string | readonly string[] | undefined,
): LibraryViewMode | null {
  const first = typeof raw === "string" ? raw : raw?.[0];
  const normalized = typeof first === "string" ? first.trim().toLowerCase() : "";
  if (normalized === "comments") return "highlights";
  if (
    normalized === "documents" ||
    normalized === "projects" ||
    normalized === "highlights" ||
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
  readonly spaces?: readonly Pick<Space, "id" | "parentId" | "name">[] | undefined;
  readonly spaceId?: SpaceId | null | undefined;
  readonly kind?: LibraryKindFilter | undefined;
  readonly tag?: string | null | undefined;
  readonly sort?: LibrarySortMode | undefined;
  readonly trashed?: boolean | undefined;
  readonly showEmptyDailies?: boolean | undefined;
  readonly untitledFallback?: string | undefined;
}

export interface LibraryCommentsFilter {
  readonly spaceId?: SpaceId | null | undefined;
  readonly color?: CommentColor | null | undefined;
  readonly anchorKind?: CommentAnchorKind | null | undefined;
}

export type DocumentSolarIconName =
  | "CalendarDays"
  | "Inbox"
  | "BookOpen"
  | "FolderKanban"
  | "Folder"
  | "Rocket"
  | "Cpu"
  | "Sparkles"
  | "FlaskConical"
  | "Code2"
  | "FileText"
  | "Compass"
  | "Layers"
  | "Lightbulb"
  | "Shield"
  | "Bookmark"
  | "Briefcase"
  | "Globe"
  | "Archive"
  | "Heart"
  | "Star"
  | "Terminal"
  | "Database"
  | "Tag";

const DOCUMENT_SOLAR_ICON_NAMES: ReadonlySet<string> = new Set<DocumentSolarIconName>([
  "CalendarDays",
  "Inbox",
  "BookOpen",
  "FolderKanban",
  "Folder",
  "Rocket",
  "Cpu",
  "Sparkles",
  "FlaskConical",
  "Code2",
  "FileText",
  "Compass",
  "Layers",
  "Lightbulb",
  "Shield",
  "Bookmark",
  "Briefcase",
  "Globe",
  "Archive",
  "Heart",
  "Star",
  "Terminal",
  "Database",
  "Tag",
]);

const EMOJI_LEADING_REGEX = /^[\p{Extended_Pictographic}\p{Emoji_Presentation}]/u;

export type ResolvedDocumentIcon =
  | { readonly kind: "solar"; readonly name: DocumentSolarIconName }
  | { readonly kind: "emoji"; readonly glyph: string };

/**
 * Classifies optional `doc.icon` into either a known preset icon token or a leading emoji glyph.
 */
export function parseDocumentIcon(icon?: string | null): ResolvedDocumentIcon | null {
  if (!icon) return null;
  const trimmed = icon.trim();
  if (!trimmed) return null;
  if (DOCUMENT_SOLAR_ICON_NAMES.has(trimmed)) {
    return { kind: "solar", name: trimmed as DocumentSolarIconName };
  }
  if (EMOJI_LEADING_REGEX.test(trimmed)) {
    return { kind: "emoji", glyph: trimmed };
  }
  return null;
}

export type DocumentStatusLabelKey =
  | "document.statusDraft"
  | "document.statusActive"
  | "document.statusEvergreen"
  | "document.statusArchived";

export type DocumentStatusBadgeTone = "muted" | "info" | "success";

export interface DocumentStatusBadgeSpec {
  readonly key: DocumentStatusLabelKey;
  readonly tone: DocumentStatusBadgeTone;
}

const DOCUMENT_STATUS_BADGE_SPECS: Readonly<Record<DocumentStatus, DocumentStatusBadgeSpec>> = {
  draft: { key: "document.statusDraft", tone: "muted" },
  active: { key: "document.statusActive", tone: "info" },
  evergreen: { key: "document.statusEvergreen", tone: "success" },
  archived: { key: "document.statusArchived", tone: "muted" },
};

export function resolveDocumentStatusBadgeSpec(
  status?: DocumentStatus | null,
): DocumentStatusBadgeSpec | null {
  if (!status) return null;
  return DOCUMENT_STATUS_BADGE_SPECS[status] ?? null;
}

export function isEntityDiscussionComment(comment: {
  readonly anchorKind?: CommentAnchorKind | undefined;
  readonly anchor?: { readonly quote?: string | undefined } | null | undefined;
  readonly quote?: string | undefined;
}): boolean {
  const quoteText = comment.anchor?.quote ?? comment.quote ?? "";
  return comment.anchorKind === "entity" || quoteText.trim().length === 0;
}

export interface DocumentRowMetaSignal {
  readonly key: "space" | "time" | "kind" | "tag";
  readonly label: string;
  readonly dotColor?: string | undefined;
}

const SORT_MODE_TO_FIELD: Readonly<Record<LibrarySortMode, LibraryProjectionSortField>> = {
  updated: "updatedAt",
  created: "createdAt",
  title: "title",
};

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
 * Pure filter & sort pipeline for Library document lists and Trash lists,
 * backed directly by `@inkade/core`'s canonical `projectLibraryDocuments`.
 */
export function filterAndSortLibraryDocuments(
  docs: readonly DocumentSummary[],
  filter: LibraryDocumentsFilter = {},
): readonly DocumentSummary[] {
  const sort = filter.sort ?? "updated";
  return projectLibraryDocuments(docs, {
    spaces: filter.spaces,
    spaceId: filter.spaceId ?? null,
    includeDescendantSpaces: Boolean(filter.spaces),
    kind: filter.kind ?? "all",
    tag: filter.tag ?? null,
    trashed: filter.trashed === true,
    showEmptyDailies: filter.showEmptyDailies ?? true,
    sortBy: SORT_MODE_TO_FIELD[sort],
    untitledFallback: filter.untitledFallback ?? "",
  }).documents;
}

/**
 * Filters and sorts V2 Entity Comment feed items by space, comment color, and anchor kind.
 */
export function filterLibraryComments(
  comments: readonly EntityCommentListItem[],
  filter: LibraryCommentsFilter = {},
): readonly EntityCommentListItem[] {
  const spaceId = filter.spaceId ?? null;
  const color = filter.color ?? null;
  const anchorKind = filter.anchorKind ?? null;

  const matched = comments.filter((item) => {
    if (item.deletedAt !== null) return false;
    if (spaceId && item.spaceId !== spaceId) return false;
    if (color && item.color !== color) return false;
    if (anchorKind && item.anchorKind !== anchorKind) return false;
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
 * Resolves up to 3 crisp 15px trailing micro-indicators for a Library document row.
 */
export function resolveLibraryRowMicroIndicators(
  doc: DocumentSummary,
  relations?: LibraryRowRelationFlags,
): readonly LibraryRowMicroIndicatorKind[] {
  const indicators: LibraryRowMicroIndicatorKind[] = [];
  if (doc.pinned) indicators.push("pinned");
  if (relations?.hasLinkedThreads) indicators.push("threads");
  if (relations?.hasHighlights) indicators.push("highlights");
  if (relations?.hasTasks) indicators.push("tasks");
  if (doc.kind === "clip") indicators.push("clip");
  else if (doc.kind === "outline") indicators.push("outline");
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
    signals.push({ key: "tag", label: `#${firstTag}` });
  } else {
    signals.push({ key: "kind", label: options.kindLabels[doc.kind] });
  }

  return signals.slice(0, 3);
}

export interface JumpBackInDocItem {
  readonly doc: DocumentSummary;
  readonly readingProgress: number;
}

/**
 * Selects recent non-trashed, non-daily documents for the Domain 3 Library Launchpad
 * "Jump Back In" horizontal strip, prioritizing active reading progress then recency.
 */
export function selectJumpBackInDocuments(
  docs: readonly DocumentSummary[],
  readingProgressMap: Readonly<Record<string, number>> = {},
  limit = 6,
): readonly JumpBackInDocItem[] {
  const candidates = docs
    .filter((doc) => doc.trashedAt === null && doc.dailyDate === null)
    .map((doc) => {
      const rawProgress = readingProgressMap[doc.id] ?? 0;
      const readingProgress = Number.isFinite(rawProgress)
        ? Math.max(0, Math.min(1, rawProgress))
        : 0;
      return { doc, readingProgress };
    });

  candidates.sort((a, b) => {
    const aActive = a.readingProgress > 0 && a.readingProgress < 1 ? 1 : 0;
    const bActive = b.readingProgress > 0 && b.readingProgress < 1 ? 1 : 0;
    if (aActive !== bActive) return bActive - aActive;
    const updatedCmp = compareLexicalDesc(a.doc.updatedAt, b.doc.updatedAt);
    if (updatedCmp !== 0) return updatedCmp;
    return compareLexicalAsc(a.doc.id, b.doc.id);
  });

  return candidates.slice(0, Math.max(0, limit));
}

export type SavedViewMobileAction =
  | { readonly kind: "tasks"; readonly projectId?: string | undefined }
  | { readonly kind: "projects"; readonly spaceId: SpaceId | null }
  | {
      readonly kind: "documents";
      readonly spaceId: SpaceId | null;
      readonly kindFilter: LibraryKindFilter;
      readonly sortMode: LibrarySortMode;
    };

function resolveSavedViewSortMode(sortBy?: SavedView["filter"]["sortBy"]): LibrarySortMode {
  if (sortBy === "createdAt") return "created";
  if (sortBy === "title") return "title";
  return "updated";
}

/**
 * Resolves a read-only Saved View tap on mobile into either a Library filter update
 * or navigation to Projects / Tasks without mutating the Saved View definition.
 */
export function resolveSavedViewAction(view: SavedView): SavedViewMobileAction {
  if (view.targetEntityType === "task" || view.filter.target === "tasks") {
    return {
      kind: "tasks",
      ...(view.filter.projectId ? { projectId: view.filter.projectId } : {}),
    };
  }
  if (view.targetEntityType === "project" || view.filter.target === "projects") {
    return {
      kind: "projects",
      spaceId: view.filter.spaceId ?? null,
    };
  }
  return {
    kind: "documents",
    spaceId: view.filter.spaceId ?? null,
    kindFilter: view.filter.kind ?? "all",
    sortMode: resolveSavedViewSortMode(view.filter.sortBy),
  };
}

/**
 * Formats a concise read-only subtitle describing a Saved View's space and entity target.
 */
export function formatSavedViewSummary(
  view: SavedView,
  options: {
    readonly spaceById: ReadonlyMap<SpaceId, Space>;
    readonly allSpacesLabel: string;
    readonly documentsLabel: string;
    readonly tasksLabel: string;
    readonly projectsLabel: string;
    readonly kindLabels?: Readonly<Record<DocumentKind, string>> | undefined;
  },
): string {
  const spaceName = view.filter.spaceId
    ? (options.spaceById.get(view.filter.spaceId)?.name ?? options.allSpacesLabel)
    : options.allSpacesLabel;
  let targetLabel = options.documentsLabel;
  if (view.targetEntityType === "task" || view.filter.target === "tasks") {
    targetLabel = options.tasksLabel;
  } else if (view.targetEntityType === "project" || view.filter.target === "projects") {
    targetLabel = options.projectsLabel;
  } else if (view.filter.kind && options.kindLabels) {
    targetLabel = options.kindLabels[view.filter.kind];
  }
  return view.filter.tag ? `${spaceName} · ${targetLabel} · #${view.filter.tag}` : `${spaceName} · ${targetLabel}`;
}
