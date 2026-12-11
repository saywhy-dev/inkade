import { and, desc, eq, inArray } from "drizzle-orm";
import {
  createId,
  ID_PREFIXES,
  outlineSnapshotSchema,
  parseJsonWithSchema,
  type AuditLogId,
  type DocumentId,
  type DocumentRevision,
  type RevisionId,
} from "@inkade/core";
import { documentRevisions } from "../../schema/sqlite.ts";
import {
  DEFAULT_REVISIONS_LIMIT,
  MAX_REVISIONS_LIMIT,
  type CreateRevisionRecordInput,
  type ListRevisionsOptions,
  type RecordOutlinePostMutationRevisionInput,
  type RevisionRepo,
  type RevisionWithOutlineSnapshot,
} from "../ports/revision-link.port.ts";
import { nowIso, syncToPromise, type SqliteRepoContext } from "./helpers/index.ts";
import { mapDocumentRevisionRow } from "./mappers/entities.ts";
import {
  ensureOutlineBaselineRevisionSync,
  recordOutlinePostMutationRevisionSync,
} from "./revision-helpers.ts";

export class SqliteRevisionRepo implements RevisionRepo {
  constructor(private readonly ctx: SqliteRepoContext) {}

  listRevisions(
    documentId: DocumentId | string,
    options?: ListRevisionsOptions,
  ): Promise<readonly DocumentRevision[]> {
    const limit = Math.min(
      Math.max(options?.limit ?? DEFAULT_REVISIONS_LIMIT, 1),
      MAX_REVISIONS_LIMIT,
    );
    const offset = Math.max(options?.offset ?? 0, 0);
    return syncToPromise(() =>
      this.ctx.db
        .select()
        .from(documentRevisions)
        .where(eq(documentRevisions.documentId, documentId))
        .orderBy(desc(documentRevisions.version))
        .limit(limit)
        .offset(offset)
        .all()
        .map(mapDocumentRevisionRow),
    );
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

export function createSqliteRevisionRepo(ctx: SqliteRepoContext): RevisionRepo {
  return new SqliteRevisionRepo(ctx);
}
