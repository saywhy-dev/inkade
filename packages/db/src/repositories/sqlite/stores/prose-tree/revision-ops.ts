import { and, desc, eq, inArray, lt, sql } from "drizzle-orm";
import {
  asActorId,
  asAuditBatchId,
  asAuditLogId,
  asDocumentId,
  asRevisionId,
  computeBoundCursorFingerprint,
  createId,
  decodeBoundCursor,
  encodeBoundCursor,
  ID_PREFIXES,
  InkadeError,
  outlineSnapshotSchema,
  parseJsonWithSchema,
  type AuditLogId,
  type BoundCursorSortEntry,
  type DocumentId,
  type DocumentRevision,
  type DocumentRevisionSummary,
  type PaginatedDocumentRevisionsResponse,
  type RevisionId,
  BOUND_CURSOR_DOMAINS,
  SORT_DIRECTIONS,
} from "@inkade/core";
import { documentRevisions } from "../../../../schema/sqlite.ts";
import {
  DEFAULT_REVISIONS_LIMIT,
  MAX_REVISIONS_LIMIT,
  type CreateRevisionRecordInput,
  type ListRevisionsOptions,
  type RecordOutlinePostMutationRevisionInput,
  type RevisionWithOutlineSnapshot,
} from "./types.ts";
import { nowIso, syncToPromise, type SqliteRepoContext } from "../../helpers/index.ts";
import { mapDocumentRevisionRow } from "../../mappers/entities.ts";
import {
  ensureOutlineBaselineRevisionSync,
  recordOutlinePostMutationRevisionSync,
} from "./revision-helpers.ts";

const REVISION_SORT: readonly BoundCursorSortEntry[] = [{ field: "version", dir: SORT_DIRECTIONS.byKey.Desc }];

function buildRevisionFingerprint(documentId: string, scopeHash?: string): string {
  return computeBoundCursorFingerprint({
    domain: "revisions",
    documentId,
    scopeHash,
    sort: REVISION_SORT,
  });
}

function decodeRevisionCursorVersion(
  documentId: string,
  cursor: string,
  scopeHash?: string,
): number {
  const payload = decodeBoundCursor(cursor, {
    domain: BOUND_CURSOR_DOMAINS.byKey.Revisions,
    fingerprint: buildRevisionFingerprint(documentId, scopeHash),
    sort: REVISION_SORT,
    keyLength: 1,
  });
  const version = payload.key[0];
  if (typeof version !== "number" || !Number.isInteger(version) || version < 1) {
    throw new InkadeError("VALIDATION_ERROR", "Invalid revision cursor key");
  }
  return version;
}

export class RevisionOps {
  constructor(private readonly ctx: SqliteRepoContext) {}

  listRevisions(
    documentId: DocumentId | string,
    options?: ListRevisionsOptions,
  ): Promise<readonly DocumentRevision[]> {
    const limit = Math.min(
      Math.max(options?.limit ?? DEFAULT_REVISIONS_LIMIT, 1),
      MAX_REVISIONS_LIMIT,
    );
    return syncToPromise(() => {
      const conds = [eq(documentRevisions.documentId, documentId)];
      if (options?.cursor) {
        const afterVersion = decodeRevisionCursorVersion(documentId, options.cursor, options.scopeHash);
        conds.push(lt(documentRevisions.version, afterVersion));
      }
      const rows = this.ctx.db
        .select()
        .from(documentRevisions)
        .where(and(...conds))
        .orderBy(desc(documentRevisions.version))
        .limit(limit)
        .all()
        .map(mapDocumentRevisionRow);
      return rows;
    });
  }

  listRevisionsPage(
    documentId: DocumentId | string,
    options?: ListRevisionsOptions,
  ): Promise<{
    readonly revisions: readonly DocumentRevision[];
    readonly total: number;
    readonly hasMore: boolean;
    readonly nextCursor: string | null;
  }> {
    const limit = Math.min(
      Math.max(options?.limit ?? DEFAULT_REVISIONS_LIMIT, 1),
      MAX_REVISIONS_LIMIT,
    );
    return syncToPromise(() => {
      const fingerprint = buildRevisionFingerprint(documentId, options?.scopeHash);
      const conds = [eq(documentRevisions.documentId, documentId)];
      if (options?.cursor) {
        const afterVersion = decodeRevisionCursorVersion(documentId, options.cursor, options.scopeHash);
        conds.push(lt(documentRevisions.version, afterVersion));
      }
      const totalRow = this.ctx.db
        .select({ total: sql<number>`COUNT(*)` })
        .from(documentRevisions)
        .where(eq(documentRevisions.documentId, documentId))
        .get();
      const total = Number(totalRow?.total ?? 0);
      const rows = this.ctx.db
        .select()
        .from(documentRevisions)
        .where(and(...conds))
        .orderBy(desc(documentRevisions.version))
        .limit(limit + 1)
        .all();
      const hasMore = rows.length > limit;
      const pageRows = hasMore ? rows.slice(0, limit) : rows;
      const lastRow = pageRows[pageRows.length - 1];
      const nextCursor =
        hasMore && lastRow
          ? encodeBoundCursor({
              domain: BOUND_CURSOR_DOMAINS.byKey.Revisions,
              fingerprint,
              sort: REVISION_SORT,
              key: [lastRow.version],
            })
          : null;
      return {
        revisions: pageRows.map(mapDocumentRevisionRow),
        total,
        hasMore,
        nextCursor,
      };
    });
  }

  listRevisionSummariesPage(
    documentId: DocumentId | string,
    options?: ListRevisionsOptions,
  ): Promise<PaginatedDocumentRevisionsResponse> {
    return listRevisionSummariesPage(this.ctx, documentId, options);
  }

  getRevision(documentId: DocumentId, version: number): Promise<DocumentRevision | null> {
    return syncToPromise(() => {
      const row = this.ctx.db
        .select()
        .from(documentRevisions)
        .where(
          and(
            eq(documentRevisions.documentId, documentId),
            eq(documentRevisions.version, version),
          ),
        )
        .get();
      return row ? mapDocumentRevisionRow(row) : null;
    });
  }

  getRevisionId(documentId: DocumentId, version: number): Promise<RevisionId | null> {
    return syncToPromise(() => {
      const row = this.ctx.db
        .select({ id: documentRevisions.id })
        .from(documentRevisions)
        .where(
          and(
            eq(documentRevisions.documentId, documentId),
            eq(documentRevisions.version, version),
          ),
        )
        .get();
      return row ? asRevisionId(row.id) : null;
    });
  }

  getRevisionById(revisionId: RevisionId): Promise<RevisionWithOutlineSnapshot | null> {
    return syncToPromise(() => {
      const row = this.ctx.db
        .select()
        .from(documentRevisions)
        .where(eq(documentRevisions.id, revisionId))
        .get();
      if (!row) return null;
      const outlineSnapshot = parseJsonWithSchema(
        row.outlineSnapshotJson,
        outlineSnapshotSchema.nullable(),
        null,
      );
      return { ...mapDocumentRevisionRow(row), outlineSnapshot };
    });
  }

  getLatestRevision(documentId: DocumentId): Promise<DocumentRevision | null> {
    return syncToPromise(() => {
      const row = this.ctx.db
        .select()
        .from(documentRevisions)
        .where(eq(documentRevisions.documentId, documentId))
        .orderBy(desc(documentRevisions.version))
        .limit(1)
        .get();
      return row ? mapDocumentRevisionRow(row) : null;
    });
  }

  getLatestRevisionId(documentId: DocumentId): Promise<RevisionId | null> {
    return syncToPromise(() => {
      const row = this.ctx.db
        .select({ id: documentRevisions.id })
        .from(documentRevisions)
        .where(eq(documentRevisions.documentId, documentId))
        .orderBy(desc(documentRevisions.version))
        .limit(1)
        .get();
      return row ? asRevisionId(row.id) : null;
    });
  }

  createRevision(input: CreateRevisionRecordInput): Promise<DocumentRevision> {
    return this.ctx.tx.runAtomic(() => {
      const row: typeof documentRevisions.$inferSelect = {
        id: input.id ?? createId(ID_PREFIXES.revision),
        documentId: input.documentId,
        version: input.version,
        contentMarkdown: input.contentMarkdown,
        outlineSnapshotJson: input.outlineSnapshotJson ?? null,
        changeSummary: input.changeSummary ?? null,
        actorType: input.actorType,
        actorId: input.actorId ?? null,
        batchId: input.batchId ?? null,
        executionMode: input.executionMode ?? "autonomous",
        reversedByAuditId: input.reversedByAuditId ?? null,
        createdAt: input.createdAt ?? nowIso(),
      };
      this.ctx.db.insert(documentRevisions).values(row).run();
      return mapDocumentRevisionRow(row);
    });
  }

  markRevisionsReversed(
    revisionIds: readonly (RevisionId | string)[],
    reversedByAuditId: AuditLogId | string,
  ): Promise<void> {
    return this.ctx.tx.runAtomic(() => {
      if (revisionIds.length === 0) return;
      this.ctx.db
        .update(documentRevisions)
        .set({ reversedByAuditId })
        .where(inArray(documentRevisions.id, [...revisionIds]))
        .run();
    });
  }

  ensureOutlineBaselineRevision(
    doc: { readonly id: string; readonly version: number; readonly createdAt: string },
    ts?: string,
  ): Promise<void> {
    return this.ctx.tx.runAtomic(() =>
      ensureOutlineBaselineRevisionSync(this.ctx.db, doc, ts ?? nowIso()),
    );
  }

  recordOutlinePostMutationRevision(
    input: RecordOutlinePostMutationRevisionInput,
  ): Promise<DocumentRevision> {
    return this.ctx.tx.runAtomic(() => {
      const saved = recordOutlinePostMutationRevisionSync(this.ctx.db, {
        documentId: input.documentId,
        currentVersion: input.currentVersion,
        actorType: input.actorType,
        actorId: input.actorId ?? null,
        changeSummary: input.changeSummary,
        batchId: input.batchId,
        executionMode: input.executionMode,
        ts: input.ts ?? nowIso(),
        updateLastEditedBy: input.updateLastEditedBy,
      });
      return mapDocumentRevisionRow(saved);
    });
  }
}

export function listRevisionSummariesPage(
  ctx: SqliteRepoContext,
  documentId: DocumentId | string,
  options?: ListRevisionsOptions,
): Promise<PaginatedDocumentRevisionsResponse> {
  const limit = Math.min(
    Math.max(options?.limit ?? DEFAULT_REVISIONS_LIMIT, 1),
    MAX_REVISIONS_LIMIT,
  );
  return syncToPromise(() => {
    const fingerprint = buildRevisionFingerprint(documentId, options?.scopeHash);
    const conds = [eq(documentRevisions.documentId, documentId)];
    if (options?.cursor) {
      const afterVersion = decodeRevisionCursorVersion(documentId, options.cursor, options.scopeHash);
      conds.push(lt(documentRevisions.version, afterVersion));
    }
    const totalRow = ctx.db
      .select({ total: sql<number>`COUNT(*)` })
      .from(documentRevisions)
      .where(eq(documentRevisions.documentId, documentId))
      .get();
    const total = Number(totalRow?.total ?? 0);
    const rows = ctx.db
      .select({
        id: documentRevisions.id,
        documentId: documentRevisions.documentId,
        version: documentRevisions.version,
        contentChars: sql<number>`length(${documentRevisions.contentMarkdown})`,
        changeSummary: documentRevisions.changeSummary,
        actorType: documentRevisions.actorType,
        actorId: documentRevisions.actorId,
        createdAt: documentRevisions.createdAt,
        batchId: documentRevisions.batchId,
        executionMode: documentRevisions.executionMode,
        reversedByAuditId: documentRevisions.reversedByAuditId,
      })
      .from(documentRevisions)
      .where(and(...conds))
      .orderBy(desc(documentRevisions.version))
      .limit(limit + 1)
      .all();
    const hasMore = rows.length > limit;
    const pageRows = hasMore ? rows.slice(0, limit) : rows;
    const lastRow = pageRows[pageRows.length - 1];
    const nextCursor =
      hasMore && lastRow
        ? encodeBoundCursor({
            domain: BOUND_CURSOR_DOMAINS.byKey.Revisions,
            fingerprint,
            sort: REVISION_SORT,
            key: [lastRow.version],
          })
        : null;
    const revisions: DocumentRevisionSummary[] = pageRows.map((row) => ({
      id: asRevisionId(row.id),
      documentId: asDocumentId(row.documentId),
      version: row.version,
      contentChars: Number(row.contentChars ?? 0),
      changeSummary: row.changeSummary,
      actorType: row.actorType,
      actorId: row.actorId ? asActorId(row.actorId) : null,
      createdAt: row.createdAt,
      batchId: row.batchId ? asAuditBatchId(row.batchId) : null,
      executionMode: row.executionMode,
      reversedByAuditId: row.reversedByAuditId ? asAuditLogId(row.reversedByAuditId) : null,
    }));
    return { revisions, total, hasMore, nextCursor };
  });
}

