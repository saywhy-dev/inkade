import type {
  BoundCursorSortEntry,
  DocumentKind,
  DocumentRecord,
  DocumentSummary,
  DocumentTemplate,
  ObjectQueryAST,
  ObjectQueryFilterLeaf,
  PaginatedDocumentListResponse,
  SavedView,
  Space,
  WorkspaceId,
  WorkspaceTagEntry,
  WorkspaceTagMeta,
} from "@inkade/core";
import {
  asSpaceId,
  asWorkspaceId,
  buildLibraryDocumentCursorKey,
  compareCodePointsAsc,
  computeDocumentListFingerprint,
  decodeBoundCursor,
  deduplicateTags,
  DOCUMENT_KINDS,
  DOCUMENT_VISIBILITIES,
  encodeBoundCursor,
  LIBRARY_PROJECTION_SORT_FIELDS,
  stripMarkdownToExcerpt,
  InkadeError,
  normalizeLibrarySortText,
  normalizeTagKey,
  OBJECT_QUERY_MAX_LIMIT,
  OBJECT_QUERY_SORT_FIELDS,
  resolveLibrarySortSpec,
  stripTagPrefix,
  BOUND_CURSOR_DOMAINS,
  QUERY_FILTER_OPERATORS,
  SORT_DIRECTIONS,
} from "@inkade/core/pure";
import type { LocalReplicaStore, StoredSyncEntity } from "@inkade/sync-engine";
import type { DailyOutlineResponse, ListDocumentsParams } from "@inkade/sdk";
import { queryAllReplicaEntitiesByAst, queryReplicaSinglePageByAst } from "./replica-ast-query.ts";
import {
  readReplicaDocument,
  readReplicaOutlineNodes,
} from "./replica-document-readers.ts";
import {
  compareLexicalAsc,
  compareLexicalDesc,
  hasBootstrappedReplica,
  parseStoredEntity,
} from "./replica-reader-primitives.ts";

export { readReplicaDocument, readReplicaOutlineNodes } from "./replica-document-readers.ts";
export {
  hasBootstrappedReplica,
  parseStoredEntity,
  toReplicaSyncEntityType,
} from "./replica-reader-primitives.ts";
export {
  readReplicaAttachments,
  readReplicaEntityComments,
  readReplicaEntityLinks,
  readReplicaEntityTags,
  readReplicaObjectBlobs,
  readReplicaProjectMilestones,
  readReplicaProjects,
  readReplicaPropertySchemas,
  readReplicaWorkflowStates,
  type ReadReplicaEntityCommentsFilter,
  type ReadReplicaEntityLinksParams,
  type ReadReplicaEntityTagsParams,
  type ReadReplicaObjectBlobsFilter,
  type ReadReplicaProjectsParams,
  type ReadReplicaPropertySchemasParams,
  type ReadReplicaWorkflowStatesParams,
} from "./replica-entity-readers.ts";

export interface ReadReplicaDocumentsParams extends ListDocumentsParams {
  readonly dailyDate?: string | undefined;
  readonly pinned?: boolean | undefined;
  readonly trashed?: boolean | undefined;
}

export interface ReadReplicaSpacesOptions {
  readonly includeArchived?: boolean | undefined;
}

function extractReplicaReadingMinutes(doc: DocumentRecord): number | undefined {
  if (
    typeof doc.readingMinutes === "number" &&
    Number.isFinite(doc.readingMinutes) &&
    Number.isInteger(doc.readingMinutes) &&
    doc.readingMinutes > 0
  ) {
    return doc.readingMinutes;
  }
  const raw = doc.sourceMeta?.readingMinutes;
  if (typeof raw === "number" && Number.isFinite(raw) && Number.isInteger(raw) && raw > 0) {
    return raw;
  }
  return undefined;
}

function buildDocumentSummary(doc: DocumentRecord): DocumentSummary {
  const {
    contentMarkdown: _md,
    contentText: _txt,
    readingMinutes: _rawReadingMinutes,
    ...rest
  } = doc;
  const fallbackExcerpt =
    typeof doc.excerpt === "string" && doc.excerpt.length > 0
      ? doc.excerpt
      : stripMarkdownToExcerpt(doc.contentMarkdown ?? "");
  const readingMinutes = extractReplicaReadingMinutes(doc);
  return {
    ...rest,
    ...(readingMinutes !== undefined ? { readingMinutes } : {}),
    excerpt: fallbackExcerpt,
    tags: Array.isArray(doc.tags) ? deduplicateTags(doc.tags) : [],
  };
}

function matchesDocumentSearchQuery(doc: DocumentRecord, rawQuery: string): boolean {
  const q = rawQuery.trim().toLowerCase();
  if (!q) return true;
  if (doc.title.toLowerCase().includes(q) || doc.slug.toLowerCase().includes(q)) return true;
  if ((doc.excerpt ?? "").toLowerCase().includes(q) || (doc.contentText ?? "").toLowerCase().includes(q)) {
    return true;
  }
  return Array.isArray(doc.tags) && doc.tags.some((t) => typeof t === "string" && t.toLowerCase().includes(q));
}

function matchesDocumentListFilter(
  doc: DocumentRecord,
  params: ReadReplicaDocumentsParams,
  normalizedTag: string | null,
): boolean {
  if (doc.visibility === DOCUMENT_VISIBILITIES.byKey.SystemHidden) return false;
  const isTrashed = typeof doc.trashedAt === "string" && doc.trashedAt.length > 0;
  const wantTrashed = params.trashed ?? params.trashedOnly;
  if (wantTrashed === true && !isTrashed) return false;
  if (wantTrashed === false && isTrashed) return false;
  if (wantTrashed === undefined && !params.includeTrashed && isTrashed) return false;
  const trimmedSpaceId = params.spaceId?.trim();
  if (trimmedSpaceId !== undefined && (trimmedSpaceId === "" || doc.spaceId !== trimmedSpaceId)) {
    return false;
  }
  if (params.kind !== undefined && doc.kind !== params.kind) return false;
  if (normalizedTag !== null) {
    const tags = Array.isArray(doc.tags) ? doc.tags.filter((t): t is string => typeof t === "string") : [];
    if (!tags.some((t) => normalizeTagKey(t) === normalizedTag)) return false;
  }
  const wantPinned = params.pinnedOnly ?? params.pinned;
  if (wantPinned === true && !doc.pinned) return false;
  if (wantPinned === false && doc.pinned) return false;
  if (params.unreadOnly && !doc.unreadAgentUpdate && !doc.triage?.markedUnread) return false;
  if (params.dailyDate !== undefined && doc.dailyDate !== params.dailyDate) return false;
  if (params.q && !matchesDocumentSearchQuery(doc, params.q)) return false;
  return true;
}

function buildDocumentListAst(
  params: ReadReplicaDocumentsParams,
  limit = OBJECT_QUERY_MAX_LIMIT,
): { readonly ast: ObjectQueryAST; readonly hasEmptyStringParam: boolean; readonly canUseDirectPage: boolean } {
  const wantTrashed = params.trashed ?? params.trashedOnly;
  const filters: ObjectQueryFilterLeaf[] = [];
  if (params.kind !== undefined) {
    filters.push({ field: "kind", op: QUERY_FILTER_OPERATORS.byKey.Eq, value: params.kind });
  }
  if (params.dailyDate !== undefined) {
    filters.push({ field: "daily_date", op: QUERY_FILTER_OPERATORS.byKey.Eq, value: params.dailyDate });
  }
  const wantPinned = params.pinnedOnly ?? params.pinned;
  if (typeof wantPinned === "boolean") {
    filters.push({ field: "pinned", op: QUERY_FILTER_OPERATORS.byKey.Eq, value: wantPinned });
  }

  const trimmedSpaceId = params.spaceId?.trim();
  const hasEmptySpaceParam = params.spaceId !== undefined && trimmedSpaceId === "";
  const cleanedTag = params.tag !== undefined ? stripTagPrefix(params.tag).trim().toLowerCase() : "";

  const ast: ObjectQueryAST = {
    entityTypes: ["document"],
    ...(trimmedSpaceId ? { spaceIds: [trimmedSpaceId] } : {}),
    ...(cleanedTag.length > 0 ? { tagPrefixes: [cleanedTag], tagMode: "any" as const } : {}),
    ...(wantTrashed === true
      ? { trashedOnly: true }
      : { includeTrashed: wantTrashed === undefined ? params.includeTrashed === true : false }),
    includeSystem: false,
    ...(filters.length > 0 ? { filters } : {}),
    // OBJECT_QUERY_SORT_FIELDS does not include `trashed_at`, so `trashedOnly` keeps
    // `canUseDirectPage = false`, fetches with OBJECT_QUERY_MAX_LIMIT, and sorts in memory
    // by `trashedAt DESC, id ASC` to match server order.
    sort:
      wantTrashed === true
        ? [
            { field: OBJECT_QUERY_SORT_FIELDS.byKey.UpdatedAt, dir: SORT_DIRECTIONS.byKey.Desc },
            { field: OBJECT_QUERY_SORT_FIELDS.byKey.Id, dir: SORT_DIRECTIONS.byKey.Asc },
          ]
        : [
            { field: OBJECT_QUERY_SORT_FIELDS.byKey.Pinned, dir: SORT_DIRECTIONS.byKey.Desc },
            { field: OBJECT_QUERY_SORT_FIELDS.byKey.UpdatedAt, dir: SORT_DIRECTIONS.byKey.Desc },
            { field: OBJECT_QUERY_SORT_FIELDS.byKey.Id, dir: SORT_DIRECTIONS.byKey.Asc },
          ],
    limit,
  };

  const isDefaultSort =
    (params.sortBy === undefined || params.sortBy === LIBRARY_PROJECTION_SORT_FIELDS.byKey.UpdatedAt) &&
    (params.sortDir === undefined || params.sortDir === SORT_DIRECTIONS.byKey.Desc);
  const canUseDirectPage =
    isDefaultSort &&
    !hasEmptySpaceParam &&
    wantTrashed !== true &&
    params.tag === undefined &&
    !params.unreadOnly &&
    !params.q &&
    !params.cursor &&
    params.limit !== undefined &&
    params.limit >= 1 &&
    params.limit <= OBJECT_QUERY_MAX_LIMIT;

  return { ast, hasEmptyStringParam: hasEmptySpaceParam, canUseDirectPage };
}

export function buildReplicaDocumentCursorContext(filter: ReadReplicaDocumentsParams) {
  const isTrash = (filter.trashed ?? filter.trashedOnly) === true;
  const spec = resolveLibrarySortSpec({
    sortBy: filter.sortBy,
    sortDir: filter.sortDir,
    trashedOnly: isTrash,
  });
  const sort: readonly BoundCursorSortEntry[] = spec.cursorSort;
  const fingerprint = computeDocumentListFingerprint({
    scopeHash: "replica",
    spaceId: filter.spaceId,
    kind: filter.kind,
    tag: filter.tag,
    pinnedOnly: filter.pinnedOnly ?? filter.pinned,
    includeTrashed: filter.includeTrashed,
    trashedOnly: isTrash,
    unreadOnly: filter.unreadOnly,
    captureSource: filter.captureSource,
    captureOriginGroup: filter.captureOriginGroup,
    query: filter.q,
    sort,
  });
  return { isTrash, spec, sort, fingerprint };
}

function compareReplicaDocsBySpec(
  a: Pick<DocumentSummary, "id" | "pinned" | "updatedAt" | "createdAt" | "trashedAt" | "title" | "kind" | "spaceId">,
  b: Pick<DocumentSummary, "id" | "pinned" | "updatedAt" | "createdAt" | "trashedAt" | "title" | "kind" | "spaceId">,
  spec: ReturnType<typeof resolveLibrarySortSpec>,
  spaceNameById?: ReadonlyMap<Space["id"], string>,
): number {
  if (spec.isTrash) {
    const trashCmp = compareLexicalDesc(a.trashedAt ?? "", b.trashedAt ?? "");
    return trashCmp !== 0 ? trashCmp : compareCodePointsAsc(a.id, b.id);
  }
  const dir = spec.sortDir === SORT_DIRECTIONS.byKey.Asc ? 1 : -1;
  if (spec.sortBy === LIBRARY_PROJECTION_SORT_FIELDS.byKey.UpdatedAt) {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    const cmp = compareCodePointsAsc(a.updatedAt, b.updatedAt);
    return cmp !== 0 ? cmp * dir : compareCodePointsAsc(a.id, b.id);
  }
  if (spec.sortBy === LIBRARY_PROJECTION_SORT_FIELDS.byKey.CreatedAt) {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    const cmp = compareCodePointsAsc(a.createdAt, b.createdAt);
    if (cmp !== 0) return cmp * dir;
    const updCmp = compareCodePointsAsc(b.updatedAt, a.updatedAt);
    return updCmp !== 0 ? updCmp : compareCodePointsAsc(a.id, b.id);
  }
  let cmp = 0;
  if (spec.sortBy === LIBRARY_PROJECTION_SORT_FIELDS.byKey.Title) {
    cmp = compareCodePointsAsc(normalizeLibrarySortText(a.title), normalizeLibrarySortText(b.title));
  } else if (spec.sortBy === LIBRARY_PROJECTION_SORT_FIELDS.byKey.Kind) {
    cmp = compareCodePointsAsc(a.kind, b.kind);
  } else {
    cmp = compareCodePointsAsc(
      normalizeLibrarySortText(spaceNameById?.get(a.spaceId) ?? a.spaceId),
      normalizeLibrarySortText(spaceNameById?.get(b.spaceId) ?? b.spaceId),
    );
  }
  if (cmp !== 0) return cmp * dir;
  const updCmp = compareCodePointsAsc(b.updatedAt, a.updatedAt);
  return updCmp !== 0 ? updCmp : compareCodePointsAsc(a.id, b.id);
}

function isAfterRecencyCursor(
  doc: DocumentSummary,
  sortBy:
    | typeof LIBRARY_PROJECTION_SORT_FIELDS.byKey.UpdatedAt
    | typeof LIBRARY_PROJECTION_SORT_FIELDS.byKey.CreatedAt,
  key: readonly (string | number | boolean | null)[],
  dir: number,
): boolean {
  if (sortBy === LIBRARY_PROJECTION_SORT_FIELDS.byKey.UpdatedAt) {
    const [pinnedVal, updatedAt, id] = key;
    if ((pinnedVal !== 0 && pinnedVal !== 1) || typeof updatedAt !== "string" || typeof id !== "string") {
      return true;
    }
    const docPinned = doc.pinned ? 1 : 0;
    if (docPinned !== pinnedVal) return docPinned < pinnedVal;
    const updatedCmp = compareCodePointsAsc(doc.updatedAt, updatedAt) * dir;
    return updatedCmp > 0 || (updatedCmp === 0 && compareCodePointsAsc(doc.id, id) > 0);
  }
  const [pinnedVal, createdAt, updatedAt, id] = key;
  if (
    (pinnedVal !== 0 && pinnedVal !== 1) ||
    typeof createdAt !== "string" ||
    typeof updatedAt !== "string" ||
    typeof id !== "string"
  ) {
    return true;
  }
  const docPinned = doc.pinned ? 1 : 0;
  if (docPinned !== pinnedVal) return docPinned < pinnedVal;
  const createdCmp = compareCodePointsAsc(doc.createdAt, createdAt) * dir;
  if (createdCmp !== 0) return createdCmp > 0;
  const updatedCmp = compareCodePointsAsc(updatedAt, doc.updatedAt);
  return updatedCmp > 0 || (updatedCmp === 0 && compareCodePointsAsc(doc.id, id) > 0);
}

function resolveDocPrimarySortKey(
  doc: DocumentSummary,
  sortBy: ReturnType<typeof resolveLibrarySortSpec>["sortBy"],
  spaceNameById?: ReadonlyMap<Space["id"], string>,
): string {
  if (sortBy === LIBRARY_PROJECTION_SORT_FIELDS.byKey.Title) return normalizeLibrarySortText(doc.title);
  if (sortBy === LIBRARY_PROJECTION_SORT_FIELDS.byKey.Kind) return doc.kind;
  return normalizeLibrarySortText(spaceNameById?.get(doc.spaceId) ?? doc.spaceId);
}

export function isDocumentStrictlyAfterCursor(
  doc: DocumentSummary,
  isTrash: boolean,
  key: readonly (string | number | boolean | null)[],
  spec?: ReturnType<typeof resolveLibrarySortSpec>,
  spaceNameById?: ReadonlyMap<Space["id"], string>,
): boolean {
  const effectiveSpec = spec ?? resolveLibrarySortSpec({ trashedOnly: isTrash });
  if (effectiveSpec.isTrash) {
    const [trashedAt, id] = key;
    if (typeof trashedAt !== "string" || typeof id !== "string") return true;
    const trashCmp = compareLexicalDesc(doc.trashedAt ?? "", trashedAt);
    return trashCmp > 0 || (trashCmp === 0 && compareCodePointsAsc(doc.id, id) > 0);
  }
  const dir = effectiveSpec.sortDir === SORT_DIRECTIONS.byKey.Asc ? 1 : -1;
  if (
    effectiveSpec.sortBy === LIBRARY_PROJECTION_SORT_FIELDS.byKey.UpdatedAt ||
    effectiveSpec.sortBy === LIBRARY_PROJECTION_SORT_FIELDS.byKey.CreatedAt
  ) {
    return isAfterRecencyCursor(doc, effectiveSpec.sortBy, key, dir);
  }
  const [primaryVal, updatedAt, id] = key;
  if (typeof primaryVal !== "string" || typeof updatedAt !== "string" || typeof id !== "string") {
    return true;
  }
  const primaryCmp =
    compareCodePointsAsc(resolveDocPrimarySortKey(doc, effectiveSpec.sortBy, spaceNameById), primaryVal) * dir;
  if (primaryCmp !== 0) return primaryCmp > 0;
  const updatedCmp = compareCodePointsAsc(updatedAt, doc.updatedAt);
  return updatedCmp > 0 || (updatedCmp === 0 && compareCodePointsAsc(doc.id, id) > 0);
}

function assertValidDocumentCursorKey(
  isTrash: boolean,
  key: readonly (string | number | boolean | null)[],
  spec?: ReturnType<typeof resolveLibrarySortSpec>,
): void {
  const effectiveSpec = spec ?? resolveLibrarySortSpec({ trashedOnly: isTrash });
  if (effectiveSpec.isTrash) {
    const [trashedAt, id] = key;
    if (typeof trashedAt !== "string" || typeof id !== "string") {
      throw new InkadeError("VALIDATION_ERROR", "Invalid trash document cursor key");
    }
    return;
  }
  if (effectiveSpec.sortBy === LIBRARY_PROJECTION_SORT_FIELDS.byKey.UpdatedAt) {
    const [pinnedVal, updatedAt, id] = key;
    if ((pinnedVal !== 0 && pinnedVal !== 1) || typeof updatedAt !== "string" || typeof id !== "string") {
      throw new InkadeError("VALIDATION_ERROR", "Invalid document cursor key");
    }
    return;
  }
  if (effectiveSpec.sortBy === LIBRARY_PROJECTION_SORT_FIELDS.byKey.CreatedAt) {
    const [pinnedVal, createdAt, updatedAt, id] = key;
    if (
      (pinnedVal !== 0 && pinnedVal !== 1) ||
      typeof createdAt !== "string" ||
      typeof updatedAt !== "string" ||
      typeof id !== "string"
    ) {
      throw new InkadeError("VALIDATION_ERROR", "Invalid document cursor key");
    }
    return;
  }
  const [primaryVal, updatedAt, id] = key;
  if (typeof primaryVal !== "string" || typeof updatedAt !== "string" || typeof id !== "string") {
    throw new InkadeError("VALIDATION_ERROR", "Invalid document cursor key");
  }
}

export interface DecodedReplicaDocumentCursor {
  readonly isTrash: boolean;
  readonly key: readonly (string | number | boolean | null)[];
}

/**
 * Matches a cursor issued locally with `scopeHash: "replica"` for the exact `filter` and sort,
 * returning its validated sort key or `null` for server-scoped/foreign cursors.
 */
export function tryDecodeReplicaDocumentCursorKey(
  cursor: string,
  filter: ReadReplicaDocumentsParams,
): DecodedReplicaDocumentCursor | null {
  const { limit: _ignoredLimit, cursor: _ignoredCursor, ...filterWithoutPaging } = filter;
  const ctx = buildReplicaDocumentCursorContext(filterWithoutPaging);
  try {
    const decoded = decodeBoundCursor(cursor, {
      domain: BOUND_CURSOR_DOMAINS.byKey.Documents,
      fingerprint: ctx.fingerprint,
      sort: ctx.sort,
      keyLength: ctx.sort.length,
    });
    assertValidDocumentCursorKey(ctx.isTrash, decoded.key, ctx.spec);
    return { isTrash: ctx.isTrash, key: decoded.key };
  } catch {
    // intentional-fallback: server-scoped or unrelated cursors return null and pass through.
    return null;
  }
}

/**
 * Paginates local replica documents using bound keyset cursors matching server order.
 */
export async function readReplicaDocumentPage(
  replicaStore: LocalReplicaStore,
  filter: ReadReplicaDocumentsParams,
  cursor: string | null | undefined,
  pageSize: number,
  engineBootstrapped = false,
): Promise<PaginatedDocumentListResponse | null> {
  const { limit: _ignoredLimit, cursor: _ignoredCursor, ...filterWithoutPaging } = filter;
  const ctx = buildReplicaDocumentCursorContext(filterWithoutPaging);
  const [meta, allMatched, spaceNameById] = await Promise.all([
    replicaStore.getMeta(),
    readReplicaDocuments(replicaStore, filterWithoutPaging),
    ctx.spec.sortBy === LIBRARY_PROJECTION_SORT_FIELDS.byKey.Space
      ? readReplicaSpaces(replicaStore, { includeArchived: true }).then(
          (spaces) => new Map<Space["id"], string>(spaces.map((s) => [s.id, s.name])),
        )
      : Promise.resolve(undefined),
  ]);
  if (!engineBootstrapped && !hasBootstrappedReplica(meta) && allMatched.length === 0) {
    return null;
  }
  let remaining = allMatched;
  if (typeof cursor === "string" && cursor.length > 0) {
    const decoded = decodeBoundCursor(cursor, {
      domain: BOUND_CURSOR_DOMAINS.byKey.Documents,
      fingerprint: ctx.fingerprint,
      sort: ctx.sort,
      keyLength: ctx.sort.length,
      allowForeignFingerprint: true,
    });
    assertValidDocumentCursorKey(ctx.isTrash, decoded.key, ctx.spec);
    remaining = allMatched.filter((doc) =>
      isDocumentStrictlyAfterCursor(doc, ctx.isTrash, decoded.key, ctx.spec, spaceNameById),
    );
  }
  const slice = remaining.slice(0, pageSize);
  const hasMore = remaining.length > pageSize;
  const lastDoc = slice[slice.length - 1];
  const nextCursor =
    hasMore && lastDoc
      ? encodeBoundCursor({
          domain: BOUND_CURSOR_DOMAINS.byKey.Documents,
          fingerprint: ctx.fingerprint,
          sort: ctx.sort,
          key: buildLibraryDocumentCursorKey(lastDoc, ctx.spec, spaceNameById),
        })
      : null;
  return {
    documents: slice,
    total: allMatched.length,
    hasMore,
    nextCursor,
  };
}

export async function readReplicaDocuments(
  replicaStore: LocalReplicaStore,
  params: ReadReplicaDocumentsParams = {},
): Promise<DocumentSummary[]> {
  const wantTrashed = params.trashed ?? params.trashedOnly;
  const { ast, hasEmptyStringParam, canUseDirectPage } = buildDocumentListAst(
    params,
    wantTrashed !== true &&
      params.limit !== undefined &&
      params.limit >= 1 &&
      params.limit <= OBJECT_QUERY_MAX_LIMIT
      ? params.limit
      : OBJECT_QUERY_MAX_LIMIT,
  );
  if (hasEmptyStringParam) {
    return [];
  }

  if (canUseDirectPage) {
    const directPage = await queryReplicaSinglePageByAst(replicaStore, ast);
    if (directPage) {
      const directMatched: DocumentSummary[] = [];
      for (const entity of directPage.items) {
        const doc = parseStoredEntity("document", entity.data);
        if (doc) {
          directMatched.push(buildDocumentSummary(doc));
        }
      }
      return directMatched;
    }
  }

  const trimmedSpaceId = params.spaceId?.trim();
  const entities = await queryAllReplicaEntitiesByAst(
    replicaStore,
    ast,
    () =>
      replicaStore.listEntities(
        "document",
        trimmedSpaceId && trimmedSpaceId.length > 0 ? { spaceId: asSpaceId(trimmedSpaceId) } : {},
      ),
  );
  const normalizedTag = params.tag !== undefined ? normalizeTagKey(params.tag) : null;
  const matched: DocumentRecord[] = [];
  for (const entity of entities) {
    const doc = parseStoredEntity("document", entity.data);
    if (doc && matchesDocumentListFilter(doc, params, normalizedTag)) {
      matched.push(doc);
    }
  }
  const sortSpec = resolveLibrarySortSpec({
    sortBy: params.sortBy,
    sortDir: params.sortDir,
    trashedOnly: wantTrashed === true,
  });
  const spaceNameById =
    sortSpec.sortBy === LIBRARY_PROJECTION_SORT_FIELDS.byKey.Space
      ? new Map<Space["id"], string>(
          (await readReplicaSpaces(replicaStore, { includeArchived: true })).map((s) => [s.id, s.name]),
        )
      : undefined;
  const sorted = [...matched].sort((a, b) =>
    compareReplicaDocsBySpec(a, b, sortSpec, spaceNameById),
  );
  const end = params.limit !== undefined && params.limit >= 0 ? params.limit : undefined;
  return sorted.slice(0, end).map(buildDocumentSummary);
}

export async function readReplicaSpaces(
  replicaStore: LocalReplicaStore,
  options: ReadReplicaSpacesOptions = {},
): Promise<Space[]> {
  const entities = await queryAllReplicaEntitiesByAst(
    replicaStore,
    { entityTypes: ["space"], includeSystem: true, includeTrashed: true },
    () => replicaStore.listEntities("space"),
  );
  const spaces: Space[] = [];
  for (const entity of entities) {
    const space = parseStoredEntity("space", entity.data);
    if (!space) continue;
    const isArchived = typeof space.archivedAt === "string" && space.archivedAt.length > 0;
    if (!options.includeArchived && isArchived) continue;
    spaces.push(space);
  }
  return [...spaces].sort((a, b) => {
    if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
    const createdCmp = compareLexicalAsc(a.createdAt, b.createdAt);
    return createdCmp !== 0 ? createdCmp : compareLexicalAsc(a.id, b.id);
  });
}

export async function readReplicaSavedViews(replicaStore: LocalReplicaStore): Promise<SavedView[]> {
  const entities = await queryAllReplicaEntitiesByAst(
    replicaStore,
    { entityTypes: ["saved_view"], includeSystem: true, includeTrashed: true },
    () => replicaStore.listEntities("saved_view"),
  );
  const views: SavedView[] = [];
  for (const entity of entities) {
    const view = parseStoredEntity("saved_view", entity.data);
    if (view) views.push(view);
  }
  return [...views].sort((a, b) =>
    a.sortOrder !== b.sortOrder ? a.sortOrder - b.sortOrder : compareLexicalAsc(a.createdAt, b.createdAt) || compareLexicalAsc(a.id, b.id),
  );
}

export async function readReplicaTemplates(
  replicaStore: LocalReplicaStore,
  kind?: DocumentKind,
): Promise<DocumentTemplate[]> {
  const entities = await queryAllReplicaEntitiesByAst(
    replicaStore,
    {
      entityTypes: ["document_template"],
      includeSystem: true,
      includeTrashed: true,
      ...(kind !== undefined ? { filters: [{ field: "kind", op: QUERY_FILTER_OPERATORS.byKey.Eq, value: kind }] } : {}),
    },
    () => replicaStore.listEntities("document_template"),
  );
  const templates: DocumentTemplate[] = [];
  for (const entity of entities) {
    const tpl = parseStoredEntity("document_template", entity.data);
    if (tpl && (kind === undefined || tpl.kind === kind)) templates.push(tpl);
  }
  return [...templates].sort((a, b) => {
    if (a.isDefaultDaily !== b.isDefaultDaily) return a.isDefaultDaily ? -1 : 1;
    return compareLexicalAsc(a.name, b.name) || compareLexicalAsc(a.id, b.id);
  });
}

export async function readReplicaDailyOutline(
  replicaStore: LocalReplicaStore,
  date: string,
): Promise<DailyOutlineResponse | null> {
  const entities = await queryAllReplicaEntitiesByAst(
    replicaStore,
    {
      entityTypes: ["document"],
      includeSystem: true,
      includeTrashed: false,
      filters: [
        { field: "daily_date", op: QUERY_FILTER_OPERATORS.byKey.Eq, value: date },
        { field: "kind", op: QUERY_FILTER_OPERATORS.byKey.Eq, value: "outline" },
      ],
    },
    () => replicaStore.listEntities("document"),
  );
  let matchedEntity: StoredSyncEntity | null = null;
  let matchedDocId: DocumentRecord["id"] | null = null;
  for (const entity of entities) {
    const doc = parseStoredEntity("document", entity.data);
    if (
      doc &&
      doc.dailyDate === date &&
      doc.trashedAt === null &&
      doc.kind === DOCUMENT_KINDS.byKey.Outline
    ) {
      if (!matchedEntity || (matchedEntity.syncSeq === 0 && entity.syncSeq > 0)) {
        matchedEntity = entity;
        matchedDocId = doc.id;
      }
      if (matchedEntity.syncSeq > 0) break;
    }
  }
  const matchedDoc = matchedDocId ? await readReplicaDocument(replicaStore, matchedDocId) : null;
  if (!matchedDoc) return null;
  const nodes = await readReplicaOutlineNodes(replicaStore, matchedDoc.id);
  return { document: matchedDoc, nodes, created: false };
}

export async function readReplicaWorkspaceTags(
  replicaStore: LocalReplicaStore,
): Promise<WorkspaceTagEntry[]> {
  const [tagMetaEntities, entityTagEntities, docEntities] = await Promise.all([
    queryAllReplicaEntitiesByAst(
      replicaStore,
      { entityTypes: ["workspace_tag"], includeSystem: true, includeTrashed: true },
      () => replicaStore.listEntities("workspace_tag"),
    ),
    queryAllReplicaEntitiesByAst(
      replicaStore,
      { entityTypes: ["entity_tag"], includeSystem: true, includeTrashed: true },
      () => replicaStore.listEntities("entity_tag"),
    ),
    queryAllReplicaEntitiesByAst(
      replicaStore,
      { entityTypes: ["document"], includeSystem: false, includeTrashed: false },
      () => replicaStore.listEntities("document"),
    ),
  ]);

  const metaByTag = new Map<string, WorkspaceTagMeta>();
  let fallbackWorkspaceId: WorkspaceId | null = null;
  for (const entity of tagMetaEntities) {
    const meta = parseStoredEntity("workspace_tag", entity.data);
    if (!meta) continue;
    fallbackWorkspaceId ??= meta.workspaceId;
    metaByTag.set(meta.tagKey, meta);
  }

  const countsByTag = new Map<string, number>();
  const tagWorkspaceIds = new Map<string, WorkspaceId>();
  const countedEntityTags = new Set<string>();
  for (const entity of entityTagEntities) {
    const tag = parseStoredEntity("entity_tag", entity.data);
    if (!tag || tag.deletedAt !== null) continue;
    const dedupeKey = `${tag.entityType}:${tag.entityId}:${tag.tagKey}`;
    if (countedEntityTags.has(dedupeKey)) continue;
    countedEntityTags.add(dedupeKey);
    fallbackWorkspaceId ??= tag.workspaceId;
    countsByTag.set(tag.tagKey, (countsByTag.get(tag.tagKey) ?? 0) + 1);
    if (!tagWorkspaceIds.has(tag.tagKey)) tagWorkspaceIds.set(tag.tagKey, tag.workspaceId);
  }
  for (const entity of docEntities) {
    const doc = parseStoredEntity("document", entity.data);
    if (!doc || doc.trashedAt || doc.visibility === DOCUMENT_VISIBILITIES.byKey.SystemHidden) continue;
    fallbackWorkspaceId ??= doc.workspaceId;
    const rawTags = Array.isArray(doc.tags) ? doc.tags.filter((t): t is string => typeof t === "string") : [];
    for (const tagKey of deduplicateTags(rawTags)) {
      const dedupeKey = `document:${doc.id}:${tagKey}`;
      if (countedEntityTags.has(dedupeKey)) continue;
      countedEntityTags.add(dedupeKey);
      countsByTag.set(tagKey, (countsByTag.get(tagKey) ?? 0) + 1);
      if (!tagWorkspaceIds.has(tagKey)) tagWorkspaceIds.set(tagKey, doc.workspaceId);
    }
  }

  const resolvedWorkspaceId = fallbackWorkspaceId ?? asWorkspaceId("ws_default");
  const fallbackTs = new Date().toISOString();
  return [...new Set([...countsByTag.keys(), ...metaByTag.keys()])]
    .map((tagKey) => {
      const meta = metaByTag.get(tagKey);
      return {
        workspaceId: meta?.workspaceId ?? tagWorkspaceIds.get(tagKey) ?? resolvedWorkspaceId,
        tagKey,
        displayName: meta?.displayName ?? tagKey,
        color: meta?.color ?? null,
        icon: meta?.icon ?? null,
        description: meta?.description ?? "",
        createdAt: meta?.createdAt ?? fallbackTs,
        updatedAt: meta?.updatedAt ?? fallbackTs,
        count: countsByTag.get(tagKey) ?? 0,
      };
    })
    .sort((a, b) => (b.count !== a.count ? b.count - a.count : compareLexicalAsc(a.tagKey, b.tagKey)));
}

export interface ReplicaEntityWriteMeta {
  readonly existing?: StoredSyncEntity | null | undefined;
  readonly spaceId?: StoredSyncEntity["spaceId"] | undefined;
  readonly scopeRootType?: StoredSyncEntity["scopeRootType"] | undefined;
  readonly scopeRootId?: StoredSyncEntity["scopeRootId"] | undefined;
  readonly version?: number | null | undefined;
  readonly updatedAt: string;
  readonly optimistic?: boolean | undefined;
}

/** Builds a V2 `StoredSyncEntity` with `spaceId`, `scopeRootType`, `scopeRootId`, and monotonic metadata. */
export function buildReplicaEntityRecord<T>(
  entityType: StoredSyncEntity["entityType"],
  entityId: string,
  data: T,
  meta: ReplicaEntityWriteMeta,
): StoredSyncEntity<T> {
  const previousUpdated = meta.existing?.updatedAt;
  const updatedAt =
    previousUpdated !== undefined && previousUpdated > meta.updatedAt ? previousUpdated : meta.updatedAt;
  return {
    key: `${entityType}:${entityId}`,
    entityType,
    entityId,
    spaceId: meta.spaceId !== undefined ? meta.spaceId : (meta.existing?.spaceId ?? null),
    scopeRootType:
      meta.scopeRootType !== undefined ? meta.scopeRootType : (meta.existing?.scopeRootType ?? null),
    scopeRootId:
      meta.scopeRootId !== undefined ? meta.scopeRootId : (meta.existing?.scopeRootId ?? null),
    syncSeq: (meta.optimistic ?? true) ? 0 : (meta.existing?.syncSeq ?? 0),
    version: meta.version !== undefined ? meta.version : (meta.existing?.version ?? null),
    updatedAt,
    data,
  };
}
