import { isSystemInternalDocument } from "../document-text.ts";
import { defineLiteralSet } from "../domain-literals.ts";
import { SORT_DIRECTIONS } from "../domain-constants-pure.ts";
import type { SpaceId } from "../ids-pure.ts";
import type {
  DocumentKind,
  DocumentSummary,
  SortDirection,
  Space,
} from "../types/index.ts";

export const LIBRARY_PROJECTION_SORT_FIELDS = /*#__PURE__*/ defineLiteralSet([
  "updatedAt",
  "createdAt",
  "title",
  "kind",
  "space",
]);

export type LibraryProjectionSortField =
  (typeof LIBRARY_PROJECTION_SORT_FIELDS.values)[number];

export interface LibraryCursorSortEntry {
  readonly field: string;
  readonly dir: SortDirection;
}

/**
 * ASCII-only lowercase fold matching SQLite `LOWER()` identically so SQL, replica, and Web
 * sorting stay in lockstep for non-ASCII letters (`É`/`é`, `Ä`/`ä`) and Emoji.
 */
export function foldAsciiLower(value: string): string {
  let out = "";
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    out += code >= 65 && code <= 90 ? String.fromCharCode(code + 32) : (value[i] ?? "");
  }
  return out;
}

/**
 * Compares two strings by Unicode code point order (isomorphic to SQLite UTF-8 BINARY collation,
 * avoiding UTF-16 surrogate inversion on supplementary plane Emoji vs `U+E000..U+FFFF`).
 */
export function compareCodePointsAsc(a: string, b: string): number {
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    const cpA = a.codePointAt(i) ?? 0;
    const cpB = b.codePointAt(j) ?? 0;
    if (cpA !== cpB) return cpA < cpB ? -1 : 1;
    i += cpA > 0xffff ? 2 : 1;
    j += cpB > 0xffff ? 2 : 1;
  }
  return a.length - b.length;
}

/** Mirrors SQLite `LOWER(TRIM(COALESCE(col, '')))` deterministically without locale folding. */
export function normalizeLibrarySortText(value: string | null | undefined): string {
  return foldAsciiLower((value ?? "").replace(/^ +| +$/g, ""));
}

/** Single-source matrix: only recency sorts float pinned documents first. */
export function isLibrarySortPinnedFirst(sortBy: LibraryProjectionSortField): boolean {
  return (
    sortBy === LIBRARY_PROJECTION_SORT_FIELDS.byKey.UpdatedAt ||
    sortBy === LIBRARY_PROJECTION_SORT_FIELDS.byKey.CreatedAt
  );
}

export function resolveLibrarySortSpec(options?: {
  readonly sortBy?: LibraryProjectionSortField | undefined;
  readonly sortDir?: SortDirection | undefined;
  readonly trashedOnly?: boolean | undefined;
}): {
  readonly isTrash: boolean;
  readonly sortBy: LibraryProjectionSortField;
  readonly sortDir: SortDirection;
  readonly pinnedFirst: boolean;
  readonly cursorSort: readonly LibraryCursorSortEntry[];
} {
  const isTrash = options?.trashedOnly === true;
  const sortBy: LibraryProjectionSortField =
    options?.sortBy ?? LIBRARY_PROJECTION_SORT_FIELDS.byKey.UpdatedAt;
  const defaultDir: SortDirection =
    sortBy === LIBRARY_PROJECTION_SORT_FIELDS.byKey.Title ||
    sortBy === LIBRARY_PROJECTION_SORT_FIELDS.byKey.Space
      ? "asc"
      : "desc";
  const sortDir: SortDirection = options?.sortDir ?? defaultDir;
  const pinnedFirst = !isTrash && isLibrarySortPinnedFirst(sortBy);

  if (isTrash) {
    return {
      isTrash: true,
      sortBy,
      sortDir: SORT_DIRECTIONS.byKey.Desc,
      pinnedFirst: false,
      cursorSort: [
        { field: "trashed_at", dir: SORT_DIRECTIONS.byKey.Desc },
        { field: "id", dir: SORT_DIRECTIONS.byKey.Asc },
      ],
    };
  }
  if (sortBy === LIBRARY_PROJECTION_SORT_FIELDS.byKey.UpdatedAt) {
    return {
      isTrash: false,
      sortBy,
      sortDir,
      pinnedFirst,
      cursorSort: [
        { field: "pinned", dir: SORT_DIRECTIONS.byKey.Desc },
        { field: "updated_at", dir: sortDir },
        { field: "id", dir: SORT_DIRECTIONS.byKey.Asc },
      ],
    };
  }
  if (sortBy === LIBRARY_PROJECTION_SORT_FIELDS.byKey.CreatedAt) {
    return {
      isTrash: false,
      sortBy,
      sortDir,
      pinnedFirst,
      cursorSort: [
        { field: "pinned", dir: SORT_DIRECTIONS.byKey.Desc },
        { field: "created_at", dir: sortDir },
        { field: "updated_at", dir: SORT_DIRECTIONS.byKey.Desc },
        { field: "id", dir: SORT_DIRECTIONS.byKey.Asc },
      ],
    };
  }
  return {
    isTrash: false,
    sortBy,
    sortDir,
    pinnedFirst: false,
    cursorSort: [
      { field: sortBy, dir: sortDir },
      { field: "updated_at", dir: SORT_DIRECTIONS.byKey.Desc },
      { field: "id", dir: SORT_DIRECTIONS.byKey.Asc },
    ],
  };
}

/** Builds the canonical document cursor key tuple matching `resolveLibrarySortSpec`. */
export function buildLibraryDocumentCursorKey(
  doc: Pick<DocumentSummary, "id" | "pinned" | "updatedAt" | "createdAt" | "trashedAt" | "title" | "kind" | "spaceId">,
  spec: ReturnType<typeof resolveLibrarySortSpec>,
  spaceNameById?: ReadonlyMap<SpaceId, string>,
): readonly (string | number)[] {
  if (spec.isTrash) {
    return [doc.trashedAt ?? "", doc.id];
  }
  if (spec.sortBy === LIBRARY_PROJECTION_SORT_FIELDS.byKey.UpdatedAt) {
    return [doc.pinned ? 1 : 0, doc.updatedAt, doc.id];
  }
  if (spec.sortBy === LIBRARY_PROJECTION_SORT_FIELDS.byKey.CreatedAt) {
    return [doc.pinned ? 1 : 0, doc.createdAt, doc.updatedAt, doc.id];
  }
  if (spec.sortBy === LIBRARY_PROJECTION_SORT_FIELDS.byKey.Title) {
    return [normalizeLibrarySortText(doc.title), doc.updatedAt, doc.id];
  }
  if (spec.sortBy === LIBRARY_PROJECTION_SORT_FIELDS.byKey.Kind) {
    return [doc.kind, doc.updatedAt, doc.id];
  }
  return [normalizeLibrarySortText(spaceNameById?.get(doc.spaceId) ?? doc.spaceId), doc.updatedAt, doc.id];
}

export interface FilterAndSortLibraryDocumentsOptions {
  readonly spaces?: readonly Pick<Space, "id" | "parentId" | "name">[] | undefined;
  readonly spaceId?: SpaceId | null | undefined;
  readonly includeDescendantSpaces?: boolean | undefined;
  readonly matchingSpaceIds?: ReadonlySet<SpaceId> | null | undefined;
  readonly kind?: "all" | DocumentKind | undefined;
  readonly tag?: string | null | undefined;
  readonly pinnedOnly?: boolean | undefined;
  readonly unreadOnly?: boolean | undefined;
  readonly query?: string | undefined;
  readonly trashed?: boolean | undefined;
  readonly showEmptyDailies?: boolean | undefined;
  readonly sortBy?: LibraryProjectionSortField | undefined;
  readonly sortDir?: SortDirection | undefined;
  readonly pinnedFirst?: boolean | undefined;
  readonly spaceNameById?: ReadonlyMap<SpaceId, string> | undefined;
  readonly untitledFallback?: string | undefined;
}

export interface LibraryDocumentProjectionResult<TDoc extends DocumentSummary = DocumentSummary> {
  readonly documents: readonly TDoc[];
  readonly hiddenEmptyDailyCount: number;
  readonly hasEmptyDailyDocs: boolean;
}

function compareLexicalAsc(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function compareIsoTimestamps(a: string, b: string): number {
  const ta = Date.parse(a);
  const tb = Date.parse(b);
  if (Number.isFinite(ta) && Number.isFinite(tb) && ta !== tb) {
    return ta - tb;
  }
  return compareLexicalAsc(a, b);
}

/**
 * Collects a Space ID and all of its recursive descendant Space IDs (cycle-safe fixpoint).
 */
export function buildMatchingSpaceIds(
  spaces: readonly Pick<Space, "id" | "parentId">[],
  spaceFilterId: SpaceId | null | undefined,
): Set<SpaceId> | null {
  if (!spaceFilterId) return null;

  const childrenByParent = new Map<SpaceId, SpaceId[]>();
  for (const space of spaces) {
    if (space.parentId === null) continue;
    const list = childrenByParent.get(space.parentId);
    if (list) {
      list.push(space.id);
    } else {
      childrenByParent.set(space.parentId, [space.id]);
    }
  }

  const matched = new Set<SpaceId>([spaceFilterId]);
  const queue: SpaceId[] = [spaceFilterId];
  while (queue.length > 0) {
    const current = queue.pop();
    if (!current) continue;
    const children = childrenByParent.get(current);
    if (!children) continue;
    for (const childId of children) {
      if (!matched.has(childId)) {
        matched.add(childId);
        queue.push(childId);
      }
    }
  }
  return matched;
}

/**
 * Matches a document tag against a hierarchical filter tag (`eng/search` matches `eng`, `english` does not).
 */
export function tagMatchesHierarchyFilter(docTag: string, filterTag: string): boolean {
  const normalizedDoc = docTag.trim().replace(/^#+/, "").toLowerCase();
  const normalizedFilter = filterTag.trim().replace(/^#+/, "").toLowerCase();
  if (!normalizedFilter) return true;
  return (
    normalizedDoc === normalizedFilter || normalizedDoc.startsWith(`${normalizedFilter}/`)
  );
}

/**
 * Identifies boilerplate daily outline documents that carry no meaningful excerpt, tags, pins, or agent updates.
 */
export function isEmptyDailyDocument(
  doc: Pick<DocumentSummary, "dailyDate" | "pinned" | "unreadAgentUpdate" | "tags" | "excerpt">,
): boolean {
  if (!doc.dailyDate || doc.pinned || doc.unreadAgentUpdate || doc.tags.length > 0) {
    return false;
  }
  const stripped = doc.excerpt.replace(/^#?\s*\d{4}-\d{2}-\d{2}[^\n]*\n*/u, "").trim();
  return stripped.length === 0;
}

function resolveEffectiveSpaceFilter(
  options: FilterAndSortLibraryDocumentsOptions,
): ReadonlySet<SpaceId> | null {
  if (options.matchingSpaceIds) {
    return options.matchingSpaceIds;
  }
  if (!options.spaceId) {
    return null;
  }
  if (options.includeDescendantSpaces !== false && options.spaces) {
    return buildMatchingSpaceIds(options.spaces, options.spaceId);
  }
  return new Set<SpaceId>([options.spaceId]);
}

function resolveSpaceNameMap(
  options: FilterAndSortLibraryDocumentsOptions,
): ReadonlyMap<SpaceId, string> | undefined {
  if (options.spaceNameById) return options.spaceNameById;
  if (!options.spaces) return undefined;
  return new Map(options.spaces.map((space) => [space.id, space.name]));
}

function compareLibraryDocs<TDoc extends DocumentSummary>(
  a: TDoc,
  b: TDoc,
  sortBy: LibraryProjectionSortField,
  sortDir: SortDirection,
  pinnedFirst: boolean,
  spaceNameById: ReadonlyMap<SpaceId, string> | undefined,
): number {
  if (pinnedFirst && a.pinned !== b.pinned) {
    return a.pinned ? -1 : 1;
  }
  const dir = sortDir === SORT_DIRECTIONS.byKey.Asc ? 1 : -1;
  let cmp = 0;

  if (sortBy === LIBRARY_PROJECTION_SORT_FIELDS.byKey.UpdatedAt) {
    cmp = compareIsoTimestamps(a.updatedAt, b.updatedAt);
  } else if (sortBy === LIBRARY_PROJECTION_SORT_FIELDS.byKey.CreatedAt) {
    cmp = compareIsoTimestamps(a.createdAt, b.createdAt);
  } else if (sortBy === LIBRARY_PROJECTION_SORT_FIELDS.byKey.Title) {
    cmp = compareCodePointsAsc(
      normalizeLibrarySortText(a.title),
      normalizeLibrarySortText(b.title),
    );
  } else if (sortBy === LIBRARY_PROJECTION_SORT_FIELDS.byKey.Kind) {
    cmp = compareCodePointsAsc(a.kind, b.kind);
  } else {
    const sa = normalizeLibrarySortText(spaceNameById?.get(a.spaceId) ?? a.spaceId);
    const sb = normalizeLibrarySortText(spaceNameById?.get(b.spaceId) ?? b.spaceId);
    cmp = compareCodePointsAsc(sa, sb);
  }

  if (cmp !== 0) return cmp * dir;
  const updatedTie = compareIsoTimestamps(b.updatedAt, a.updatedAt);
  if (updatedTie !== 0) return updatedTie;
  return compareCodePointsAsc(a.id, b.id);
}

interface CompiledLibraryFilter {
  readonly wantTrashed: boolean;
  readonly spaceSet: ReadonlySet<SpaceId> | null;
  readonly kind: "all" | DocumentKind;
  readonly tagFilter: string | null;
  readonly pinnedOnly: boolean;
  readonly unreadOnly: boolean;
  readonly query: string;
}

function matchesLibraryFilter(doc: DocumentSummary, filter: CompiledLibraryFilter): boolean {
  if (isSystemInternalDocument(doc)) return false;
  const isTrashed = typeof doc.trashedAt === "string" && doc.trashedAt.length > 0;
  if (filter.wantTrashed !== isTrashed) return false;
  if (filter.spaceSet && !filter.spaceSet.has(doc.spaceId)) return false;
  if (filter.kind !== "all" && doc.kind !== filter.kind) return false;
  if (filter.tagFilter && !doc.tags.some((item) => tagMatchesHierarchyFilter(item, filter.tagFilter!))) {
    return false;
  }
  if (filter.pinnedOnly && !doc.pinned) return false;
  if (filter.unreadOnly && !doc.unreadAgentUpdate && doc.triage?.markedUnread !== true) return false;
  if (!filter.query) return true;
  return (
    doc.title.toLowerCase().includes(filter.query) ||
    doc.slug.toLowerCase().includes(filter.query) ||
    doc.excerpt.toLowerCase().includes(filter.query) ||
    doc.tags.some((item) => item.toLowerCase().includes(filter.query))
  );
}

/**
 * Shared Library filter, empty-daily collapse, and sort projection returning both documents and empty-daily metadata.
 */
export function projectLibraryDocuments<TDoc extends DocumentSummary>(
  docs: readonly TDoc[],
  options: FilterAndSortLibraryDocumentsOptions = {},
): LibraryDocumentProjectionResult<TDoc> {
  const filter: CompiledLibraryFilter = {
    wantTrashed: options.trashed === true,
    spaceSet: resolveEffectiveSpaceFilter(options),
    kind: options.kind ?? "all",
    tagFilter: options.tag?.trim() ? options.tag.trim() : null,
    pinnedOnly: options.pinnedOnly === true,
    unreadOnly: options.unreadOnly === true,
    query: options.query?.trim().toLowerCase() ?? "",
  };
  const matched: TDoc[] = [];
  let hiddenEmptyDailyCount = 0;
  let hasEmptyDailyDocs = false;
  const hideEmptyDailies =
    !filter.wantTrashed &&
    options.showEmptyDailies === false &&
    !filter.query &&
    !filter.pinnedOnly &&
    !filter.unreadOnly &&
    !filter.tagFilter;

  for (const doc of docs) {
    if (!matchesLibraryFilter(doc, filter)) continue;
    const emptyDaily = !filter.wantTrashed && isEmptyDailyDocument(doc);
    if (emptyDaily) hasEmptyDailyDocs = true;
    if (hideEmptyDailies && emptyDaily) {
      hiddenEmptyDailyCount += 1;
      continue;
    }
    matched.push(doc);
  }

  if (filter.wantTrashed) {
    matched.sort((a, b) => {
      const trashedCmp = compareIsoTimestamps(b.trashedAt ?? "", a.trashedAt ?? "");
      return trashedCmp !== 0 ? trashedCmp : compareLexicalAsc(a.id, b.id);
    });
    return { documents: matched, hiddenEmptyDailyCount, hasEmptyDailyDocs };
  }

  const { sortBy, sortDir, pinnedFirst: defaultPinnedFirst } = resolveLibrarySortSpec({
    sortBy: options.sortBy,
    sortDir: options.sortDir,
  });
  const pinnedFirst = options.pinnedFirst ?? defaultPinnedFirst;
  const spaceNameById = resolveSpaceNameMap(options);

  matched.sort((a, b) =>
    compareLibraryDocs(a, b, sortBy, sortDir, pinnedFirst, spaceNameById),
  );

  return { documents: matched, hiddenEmptyDailyCount, hasEmptyDailyDocs };
}

/**
 * Convenience wrapper returning the filtered and sorted Library document list directly.
 */
export function filterAndSortLibraryDocuments<TDoc extends DocumentSummary>(
  docs: readonly TDoc[],
  options: FilterAndSortLibraryDocumentsOptions = {},
): readonly TDoc[] {
  return projectLibraryDocuments(docs, options).documents;
}
