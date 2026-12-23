import { and, asc, desc, eq, sql, type SQL } from "drizzle-orm";
import {
  asSpaceId,
  asWorkspaceId,
  computeBoundCursorScopeHash,
  computeDocumentListFingerprint,
  computeGuidanceContentHash,
  computeReadingStats,
  CONTENT_TRUST_TIERS,
  createId,
  decodeBoundCursor,
  DOCUMENT_KINDS,
  DOCUMENT_VISIBILITIES,
  ID_PREFIXES,
  InkadeError,
  jsonRecordSchema,
  parseJsonWithSchema,
  resolveCaptureSourceIntersection,
  type ActorType,
  type BoundCursorSortEntry,
  type DocumentKind,
  type DocumentRecord,
  type DocumentSummary,
  type ExecutionMode,
  type ExtractedWikilink,
  BOUND_CURSOR_DOMAINS,
  CORE_ENTITY_TYPES,
  SORT_DIRECTIONS,
  SYNC_CHANGELOG_OPS,
} from "@inkade/core";
import { documentRevisions, documents, projects, spaces } from "../../../../schema/sqlite.ts";
import type { ListDocumentsOptions } from "./types.ts";
import { upsertObjectRootSync } from "../../helpers/objects-root.ts";
import {
  ASYNC_FTS_THRESHOLD_CHARS,
  deletePendingIndexJobSync,
  enqueuePendingIndexJobSync,
  replaceOutgoingEntityLinksSync,
  resolveSameSpacePendingLinksSync,
  syncOutgoingEntityLinksSync,
  toSqlLikePattern,
  upsertSearchIndexAndFtsSync,
  upsertSearchIndexOnlySync,
  type SqliteRepoContext,
} from "../../helpers/index.ts";
import { mapDocumentRow } from "../../mappers/documents.ts";
import { buildEntityScopeConditions } from "../../scope-pushdown.ts";
import { recordSyncChangeSync } from "../../sync-tracker.ts";

export const DOCUMENT_SUMMARY_COLUMNS = {
  id: documents.id,
  workspaceId: documents.workspaceId,
  spaceId: documents.spaceId,
  kind: documents.kind,
  visibility: documents.visibility,
  trustTier: documents.trustTier,
  ownerAttestedAt: documents.ownerAttestedAt,
  ownerAttestedBy: documents.ownerAttestedBy,
  ownerAttestedHash: documents.ownerAttestedHash,
  title: documents.title,
  icon: documents.icon,
  docStatus: documents.docStatus,
  slug: documents.slug,
  dailyDate: documents.dailyDate,
  excerpt: documents.excerpt,
  sourceUrl: documents.sourceUrl,
  sourceMetaJson: documents.sourceMetaJson,
  propertiesJson: documents.propertiesJson,
  version: documents.version,
  pinned: documents.pinned,
  unreadAgentUpdate: documents.unreadAgentUpdate,
  lastEditedByType: documents.lastEditedByType,
  trashedAt: documents.trashedAt,
  trashGeneration: documents.trashGeneration,
  createdAt: documents.createdAt,
  updatedAt: documents.updatedAt,
} as const;

export function requireDocumentSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
  documentId: string,
): typeof documents.$inferSelect {
  const row = ctx.db
    .select()
    .from(documents)
    .where(and(eq(documents.workspaceId, workspaceId), eq(documents.id, documentId)))
    .get();
  if (!row) {
    throw new InkadeError("NOT_FOUND", `Document "${documentId}" not found`);
  }
  return row;
}

export function requireSpaceSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
  spaceId: string,
): void {
  const space = ctx.db
    .select({ id: spaces.id })
    .from(spaces)
    .where(and(eq(spaces.workspaceId, workspaceId), eq(spaces.id, spaceId)))
    .get();
  if (!space) {
    throw new InkadeError("NOT_FOUND", `Space "${spaceId}" not found`);
  }
}

export function buildDocumentListConditions(
  workspaceId: string,
  options?: ListDocumentsOptions,
): SQL[] | null {
  const conditions = buildEntityScopeConditions(
    workspaceId,
    ["document"],
    {
      spaceId: options?.spaceId,
      spaceIds: options?.spaceIds,
      entitySubtypes: options?.entitySubtypes ?? (options?.kind ? [options.kind] : undefined),
      allowedEntityTypes: options?.allowedEntityTypes,
      visibility: options?.visibility,
      tag: options?.tag,
      tags: options?.tags,
      tagAllowlist: options?.tagAllowlist,
      allowedTrustTiers: options?.allowedTrustTiers,
      includeTrashed: options?.includeTrashed,
      trashedOnly: options?.trashedOnly,
      includeSystem: options?.includeSystem,
    },
    {
      workspaceCol: documents.workspaceId,
      spaceIdCol: documents.spaceId,
      entityIdCol: documents.id,
      fixedEntityType: CORE_ENTITY_TYPES.byKey.Document,
      entitySubtypeCol: documents.kind,
      trashedAtCol: documents.trashedAt,
      visibilityCol: documents.visibility,
      trustTierCol: documents.trustTier,
    },
  );
  if (!conditions) return null;
  if (options?.kind) conditions.push(eq(documents.kind, options.kind));
  if (options?.pinnedOnly) conditions.push(eq(documents.pinned, true));
  if (options?.unreadOnly) {
    conditions.push(
      sql`EXISTS (SELECT 1 FROM document_triage tri WHERE tri.document_id = ${documents.id} AND tri.marked_unread = 1)`,
    );
  }
  const captureSources = resolveCaptureSourceIntersection({
    captureSource: options?.captureSource,
    captureOriginGroup: options?.captureOriginGroup,
  });
  if (captureSources !== null) {
    if (captureSources.length === 0) {
      conditions.push(sql`0 = 1`);
    } else {
      const sourceLiterals = captureSources.map((source) => sql`${source}`);
      conditions.push(
        sql`CASE WHEN json_valid(${documents.sourceMetaJson}) THEN json_extract(${documents.sourceMetaJson}, '$.captureSource') ELSE NULL END IN (${sql.join(sourceLiterals, sql`, `)})`,
      );
    }
  }
  if (options?.query) {
    const pattern = toSqlLikePattern(options.query);
    conditions.push(
      sql`(${documents.title} LIKE ${pattern} ESCAPE '\\' OR ${documents.slug} LIKE ${pattern} ESCAPE '\\' OR ${documents.excerpt} LIKE ${pattern} ESCAPE '\\' OR EXISTS (SELECT 1 FROM entity_tags et WHERE et.workspace_id = ${documents.workspaceId} AND et.entity_type = 'document' AND et.entity_id = ${documents.id} AND et.deleted_at IS NULL AND et.tag_key LIKE ${pattern} ESCAPE '\\'))`,
    );
  }
  return conditions;
}

const DOCUMENT_REGULAR_SORT: readonly BoundCursorSortEntry[] = [
  { field: "pinned", dir: SORT_DIRECTIONS.byKey.Desc },
  { field: "updated_at", dir: SORT_DIRECTIONS.byKey.Desc },
  { field: "id", dir: SORT_DIRECTIONS.byKey.Asc },
];
const DOCUMENT_TRASH_SORT: readonly BoundCursorSortEntry[] = [
  { field: "trashed_at", dir: SORT_DIRECTIONS.byKey.Desc },
  { field: "id", dir: SORT_DIRECTIONS.byKey.Asc },
];

export function buildDocumentListOrder(options?: ListDocumentsOptions): SQL[] {
  if (options?.trashedOnly) {
    return [desc(documents.trashedAt), asc(documents.id)];
  }
  return [desc(documents.pinned), desc(documents.updatedAt), asc(documents.id)];
}

export function resolveDocumentCursorPredicate(
  workspaceId: string,
  options?: ListDocumentsOptions,
): SQL | null {
  if (!options?.cursor) return null;
  const scopeHash = computeBoundCursorScopeHash({
    workspaceId,
    spaceIds: options.spaceIds,
    allowedEntityTypes: options.allowedEntityTypes,
    tagAllowlist: options.tagAllowlist,
    allowedTrustTiers: options.allowedTrustTiers,
    includeSystem: options.includeSystem,
  });
  const isTrash = options.trashedOnly === true;
  const sort = isTrash ? DOCUMENT_TRASH_SORT : DOCUMENT_REGULAR_SORT;
  const fingerprint = computeDocumentListFingerprint({
    scopeHash,
    spaceId: options.spaceId,
    kind: options.kind,
    tag: options.tag,
    tags: options.tags,
    pinnedOnly: options.pinnedOnly,
    includeTrashed: options.includeTrashed,
    trashedOnly: options.trashedOnly,
    unreadOnly: options.unreadOnly,
    captureSource: options.captureSource,
    captureOriginGroup: options.captureOriginGroup,
    query: options.query,
    sort,
  });
  const payload = decodeBoundCursor(options.cursor, {
    domain: BOUND_CURSOR_DOMAINS.byKey.Documents,
    fingerprint,
    sort,
    keyLength: isTrash ? 2 : 3,
  });
  if (isTrash) {
    const [trashedAt, id] = payload.key;
    if (typeof trashedAt !== "string" || typeof id !== "string") {
      throw new InkadeError("VALIDATION_ERROR", "Invalid trash document cursor key");
    }
    return sql`(${documents.trashedAt} < ${trashedAt} OR (${documents.trashedAt} = ${trashedAt} AND ${documents.id} > ${id}))`;
  }
  const [pinnedVal, updatedAt, id] = payload.key;
  if (
    (pinnedVal !== 0 && pinnedVal !== 1) ||
    typeof updatedAt !== "string" ||
    typeof id !== "string"
  ) {
    throw new InkadeError("VALIDATION_ERROR", "Invalid document cursor key");
  }
  return sql`(${documents.pinned} < ${pinnedVal} OR (${documents.pinned} = ${pinnedVal} AND ${documents.updatedAt} < ${updatedAt}) OR (${documents.pinned} = ${pinnedVal} AND ${documents.updatedAt} = ${updatedAt} AND ${documents.id} > ${id}))`;
}

export function encodeOptionalJson(
  val: Record<string, unknown> | null | undefined,
  prev: string | null,
): string | null {
  if (val === undefined) return prev;
  return val ? JSON.stringify(val) : null;
}

/**
 * Extracts a positive integer `readingMinutes` value from parsed `sourceMeta`.
 * Missing, corrupted, zero, negative, or fractional values safely yield `undefined`.
 */
function extractReadingMinutesFromSourceMeta(
  sourceMeta: Record<string, unknown> | null,
): number | undefined {
  const raw = sourceMeta?.readingMinutes;
  if (typeof raw !== "number" || !Number.isFinite(raw) || !Number.isInteger(raw) || raw <= 0) {
    return undefined;
  }
  return raw;
}

/** Projects `sourceMeta.readingMinutes` onto a `DocumentSummary` / `DocumentRecord` without scanning body columns. */
export function withProjectedReadingMinutes<T extends DocumentSummary>(summary: T): T {
  const readingMinutes = extractReadingMinutesFromSourceMeta(summary.sourceMeta);
  if (readingMinutes === undefined) return summary;
  return { ...summary, readingMinutes };
}

/**
 * Losslessly merges `computeReadingStats(contentMarkdown).readingMinutes` into `source_meta_json`
 * for `article`/`clip` documents while preserving all unrelated metadata keys.
 * Empty documents remove any stale `readingMinutes` key instead of writing `0`.
 */
export function mergeReadingMinutesIntoSourceMetaJson(
  kind: DocumentKind,
  contentMarkdown: string,
  sourceMetaJson: string | null,
): string | null {
  if (kind !== DOCUMENT_KINDS.byKey.Article && kind !== DOCUMENT_KINDS.byKey.Clip) {
    return sourceMetaJson;
  }
  const readingMinutes = computeReadingStats(contentMarkdown).readingMinutes;
  const parsed = parseJsonWithSchema(sourceMetaJson, jsonRecordSchema.nullable(), null);
  if (readingMinutes > 0) {
    return JSON.stringify(parsed ? { ...parsed, readingMinutes } : { readingMinutes });
  }
  if (!parsed || !Object.prototype.hasOwnProperty.call(parsed, "readingMinutes")) {
    return sourceMetaJson;
  }
  const next: Record<string, unknown> = { ...parsed };
  delete next.readingMinutes;
  return Object.keys(next).length > 0 ? JSON.stringify(next) : null;
}

export function upsertDocumentSearchIndexSync(
  sqlite: SqliteRepoContext["sqlite"],
  doc: typeof documents.$inferSelect,
  updatedAt: string,
): void {
  const entityKey = `doc:${doc.id}`;
  if (doc.visibility === DOCUMENT_VISIBILITIES.byKey.SystemHidden) {
    deletePendingIndexJobSync(sqlite, entityKey);
    return;
  }
  const isOutline = doc.kind === DOCUMENT_KINDS.byKey.Outline;
  const body = isOutline ? "" : doc.contentText;
  if (!isOutline && doc.trashedAt === null && body.length >= ASYNC_FTS_THRESHOLD_CHARS) {
    upsertSearchIndexOnlySync(sqlite, {
      entityKey,
      workspaceId: doc.workspaceId,
      entityType: CORE_ENTITY_TYPES.byKey.Document,
      entitySubtype: doc.kind,
      entityId: doc.id,
      scopeRootId: doc.id,
      spaceId: doc.spaceId,
      trustTier: doc.trustTier,
      trashedAt: null,
      updatedAt,
    });
    enqueuePendingIndexJobSync(sqlite, {
      entityKey,
      workspaceId: doc.workspaceId,
      entityType: CORE_ENTITY_TYPES.byKey.Document,
      entityId: doc.id,
      scopeRootId: doc.id,
      spaceId: doc.spaceId,
      targetVersion: doc.version,
      trashedAt: null,
      updatedAt,
      nextRetryAt: updatedAt,
    });
    return;
  }
  upsertSearchIndexAndFtsSync(sqlite, {
    entityKey,
    workspaceId: doc.workspaceId,
    entityType: CORE_ENTITY_TYPES.byKey.Document,
    entitySubtype: doc.kind,
    entityId: doc.id,
    scopeRootId: doc.id,
    spaceId: doc.spaceId,
    trustTier: doc.trustTier,
    trashedAt: doc.trashedAt,
    updatedAt,
    title: doc.title,
    body,
  });
}

export function restoreActiveOutlineNodesFtsSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
  doc: typeof documents.$inferSelect,
): void {
  if (doc.visibility === DOCUMENT_VISIBILITIES.byKey.SystemHidden) return;
  const activeNodes = ctx.sqlite
    .query<{ id: string; content_text: string; note_text: string }, [string]>(
      "SELECT id, content_text, note_text FROM outline_nodes WHERE document_id = ? AND deleted_at IS NULL",
    )
    .all(doc.id);
  for (const node of activeNodes) {
    upsertSearchIndexAndFtsSync(ctx.sqlite, {
      entityKey: `nod:${node.id}`,
      workspaceId,
      entityType: CORE_ENTITY_TYPES.byKey.OutlineNode,
      entitySubtype: doc.kind,
      entityId: node.id,
      scopeRootId: doc.id,
      spaceId: doc.spaceId,
      trustTier: doc.trustTier,
      trashedAt: null,
      updatedAt: doc.updatedAt,
      title: doc.title,
      body: [node.content_text, node.note_text].filter((s) => s.length > 0).join(" "),
    });
  }
}

export function syncDocumentOutgoingLinksSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
  sourceDocumentId: string,
  sourceSpaceId: string,
  sourceNodeId: string | null,
  extracted: readonly ExtractedWikilink[],
): void {
  replaceOutgoingEntityLinksSync(ctx.sqlite, ctx.db, {
    workspaceId,
    srcType: sourceNodeId ? "outline_node" : "document",
    srcId: sourceNodeId ?? sourceDocumentId,
    srcSpaceId: sourceSpaceId,
    extracted,
  });
}

export function finalizeCreatedDocumentSync(
  ctx: SqliteRepoContext,
  params: {
    readonly workspaceId: string;
    readonly row: typeof documents.$inferSelect;
    readonly tags: readonly string[];
    readonly changeSummary: string;
    readonly actorType: ActorType;
    readonly actorId: string | null;
    readonly outlineSnapshotJson: string | null;
    readonly batchId?: string | null | undefined;
    readonly executionMode?: ExecutionMode | undefined;
    readonly extractedWikilinks?: readonly ExtractedWikilink[] | undefined;
  },
): DocumentRecord {
  const { workspaceId, row } = params;
  upsertObjectRootSync(ctx.db, {
    workspaceId: asWorkspaceId(workspaceId),
    entityType: CORE_ENTITY_TYPES.byKey.Document,
    entityId: row.id,
    spaceId: asSpaceId(row.spaceId),
    trashedAt: row.trashedAt,
  });
  ctx.db
    .insert(documentRevisions)
    .values({
      id: createId(ID_PREFIXES.revision),
      documentId: row.id,
      version: 1,
      contentMarkdown: row.contentMarkdown,
      outlineSnapshotJson: params.outlineSnapshotJson,
      changeSummary: params.changeSummary,
      actorType: params.actorType,
      actorId: params.actorId,
      batchId: params.batchId ?? null,
      executionMode: params.executionMode ?? "autonomous",
      reversedByAuditId: null,
      createdAt: row.createdAt,
    })
    .run();
  if (params.extractedWikilinks !== undefined) {
    syncDocumentOutgoingLinksSync(ctx, workspaceId, row.id, row.spaceId, null, params.extractedWikilinks);
  } else {
    syncOutgoingEntityLinksSync(ctx.sqlite, ctx.db, {
      workspaceId,
      srcType: CORE_ENTITY_TYPES.byKey.Document,
      srcId: row.id,
      srcSpaceId: row.spaceId,
      markdown: row.contentMarkdown,
    });
  }
  resolveSameSpacePendingLinksSync(ctx.sqlite, workspaceId, {
    id: row.id,
    spaceId: row.spaceId,
    slug: row.slug,
    title: row.title,
  });
  upsertDocumentSearchIndexSync(ctx.sqlite, row, row.updatedAt);
  recordSyncChangeSync(ctx.sqlite, workspaceId, [
    {
      entityType: CORE_ENTITY_TYPES.byKey.Document,
      entityId: row.id,
      op: SYNC_CHANGELOG_OPS.byKey.Put,
      scopeRootType: CORE_ENTITY_TYPES.byKey.Document,
      scopeRootId: row.id,
      spaceId: asSpaceId(row.spaceId),
      entitySubtype: row.kind,
      visibility: row.visibility,
      occurredAt: row.createdAt,
    },
  ]);
  // Freshly created document has no document_triage row yet; pass explicit null context.
  return withProjectedReadingMinutes(mapDocumentRow(row, params.tags, null));
}

const GUIDANCE_HASH_HEX_RE = /^[0-9a-f]{64}$/;

/** Validates that a guidance document is an active, owner-attested `article` matching its digest. */
export function assertValidGuidanceDocumentSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
  guidanceDocId: string | null | undefined,
): void {
  if (!guidanceDocId) return;
  const doc = ctx.db
    .select({
      id: documents.id,
      kind: documents.kind,
      title: documents.title,
      contentMarkdown: documents.contentMarkdown,
      trustTier: documents.trustTier,
      ownerAttestedAt: documents.ownerAttestedAt,
      ownerAttestedHash: documents.ownerAttestedHash,
      trashedAt: documents.trashedAt,
    })
    .from(documents)
    .where(and(eq(documents.workspaceId, workspaceId), eq(documents.id, guidanceDocId)))
    .get();
  if (!doc) throw new InkadeError("NOT_FOUND", `Document "${guidanceDocId}" not found`);
  const normalizedHash = doc.ownerAttestedHash?.trim().toLowerCase() ?? "";
  if (
    doc.trashedAt !== null ||
    doc.kind !== DOCUMENT_KINDS.byKey.Article ||
    doc.trustTier !== CONTENT_TRUST_TIERS.byKey.OwnerAuthored ||
    !doc.ownerAttestedAt ||
    doc.ownerAttestedAt.trim().length === 0 ||
    !GUIDANCE_HASH_HEX_RE.test(normalizedHash) ||
    normalizedHash !== computeGuidanceContentHash(doc.title, doc.contentMarkdown)
  ) {
    throw new InkadeError(
      "VALIDATION_ERROR",
      `Guidance document "${guidanceDocId}" must be an active, owner_authored, owner-attested article`,
    );
  }
}

/** Unbinds any Space/Project `guidanceDocId` pointing at `documentId` and records sync changes. */
export function unbindGuidanceRefsForDocumentSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
  documentId: string,
  ts: string,
): void {
  const affectedSpaces = ctx.db
    .select({ id: spaces.id })
    .from(spaces)
    .where(and(eq(spaces.workspaceId, workspaceId), eq(spaces.guidanceDocId, documentId)))
    .all();
  if (affectedSpaces.length > 0) {
    ctx.db
      .update(spaces)
      .set({ guidanceDocId: null, updatedAt: ts })
      .where(and(eq(spaces.workspaceId, workspaceId), eq(spaces.guidanceDocId, documentId)))
      .run();
    recordSyncChangeSync(
      ctx.sqlite,
      workspaceId,
      affectedSpaces.map((s) => ({
        entityType: "space" as const,
        entityId: s.id,
        op: "put" as const,
        scopeRootType: "space" as const,
        scopeRootId: s.id,
        spaceId: asSpaceId(s.id),
        occurredAt: ts,
      })),
    );
  }
  const affectedProjects = ctx.db
    .select({ id: projects.id, spaceId: projects.spaceId, version: projects.version })
    .from(projects)
    .where(and(eq(projects.workspaceId, workspaceId), eq(projects.guidanceDocId, documentId)))
    .all();
  if (affectedProjects.length > 0) {
    for (const p of affectedProjects) {
      ctx.db
        .update(projects)
        .set({ guidanceDocId: null, version: p.version + 1, updatedAt: ts })
        .where(and(eq(projects.workspaceId, workspaceId), eq(projects.id, p.id)))
        .run();
    }
    recordSyncChangeSync(
      ctx.sqlite,
      workspaceId,
      affectedProjects.map((p) => ({
        entityType: "project" as const,
        entityId: p.id,
        op: "put" as const,
        scopeRootType: "project" as const,
        scopeRootId: p.id,
        spaceId: asSpaceId(p.spaceId),
        occurredAt: ts,
      })),
    );
  }
}
