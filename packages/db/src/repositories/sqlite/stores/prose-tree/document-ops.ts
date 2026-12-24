import { and, desc, eq, getTableColumns, inArray, sql } from "drizzle-orm";
import {
  asDocumentId,
  asSpaceId,
  InkadeError,
  normalizeDocumentSlug,
  type CreateDocumentInput,
  type DocumentId,
  type DocumentRecord,
  type DocumentSummary,
  type SpaceId,
  type UpdateDocumentInput,
  type UserId,
  type WorkspaceId,
  CORE_ENTITY_TYPES,
  LIBRARY_PROJECTION_SORT_FIELDS,
} from "@inkade/core";
import { documents, spaces } from "../../../../schema/sqlite.ts";
import type {
  CreateDocumentOptions,
  DocumentIndexFreshnessMeta,
  DocumentSeedIdentity,
  FindDocumentBySourceUrlOptions,
  InboxCandidateDocumentCounts,
  ListDocumentsOptions,
  ListInboxCandidateDocumentsOptions,
  UpdateDocumentOptions,
} from "./types.ts";
import {
  buildDocumentListConditions,
  buildDocumentListOrder,
  DOCUMENT_SUMMARY_COLUMNS,
  resolveDocumentCursorPredicate,
} from "./document-helpers.ts";
import { unbindGuidanceRefsForDocumentSync } from "../../helpers/guidance-unbind.ts";
import { createDocumentSync, getOrCreateDailyOutlineSync } from "./document-create.ts";
import {
  listDocumentSeedIdentitiesSync,
  matchesDocumentSeedFingerprintSync,
  recordDocumentSeedIdentitySync,
} from "./document-seed-identity.ts";
import { hydrateDocumentRowSync, hydrateDocumentRowsSync } from "./document-hydrate.ts";
import {
  addDocumentTagsToDocSync,
  attestDocumentOwnerSync,
  hardDeleteDocumentSync,
  restoreDocumentSync,
  setDocumentUnreadAgentUpdateSync,
  trashDocumentSync,
} from "./document-lifecycle.ts";
import {
  countInboxCandidateDocumentsSync,
  findActiveDailyDocumentIdSync,
  findDocumentBySourceUrlRowSync,
  listInboxCandidateDocumentsSync,
} from "./document-lookup.ts";
import { applyDocumentUpdateEffectsSync } from "./document-update-effects.ts";
import {
  buildDocumentUpdatePlan,
  persistDocumentUpdateSync,
  reloadUpdatedDocumentSync,
  resolveSavedTagsSync,
} from "./document-update-plan.ts";
import {
  assertStrictIsoTimestamp,
  loadTagsForEntitiesSync,
  syncToPromise,
  type SqliteRepoContext,
} from "../../helpers/index.ts";
import { mapDocumentRow, mapDocumentSummaryRow } from "../../mappers/documents.ts";
import { buildEntityScopeConditions, type EntityScopePushdownFilter } from "../../scope-pushdown.ts";

export class DocumentOps {
  constructor(private readonly ctx: SqliteRepoContext) {}

  listDocumentSummaries(
    workspaceId: WorkspaceId,
    options?: ListDocumentsOptions,
  ): Promise<readonly DocumentSummary[]> {
    return syncToPromise(() => {
      const keysetPredicate = resolveDocumentCursorPredicate(workspaceId, options);
      const conditions = buildDocumentListConditions(workspaceId, options);
      if (!conditions) return [];
      if (keysetPredicate) conditions.push(keysetPredicate);
      let query = this.ctx.db
        .select(DOCUMENT_SUMMARY_COLUMNS)
        .from(documents)
        .$dynamic();
      if (options?.sortBy === LIBRARY_PROJECTION_SORT_FIELDS.byKey.Space) {
        query = query.leftJoin(spaces, eq(spaces.id, documents.spaceId));
      }
      query = query
        .where(and(...conditions))
        .orderBy(...buildDocumentListOrder(options));
      if (options?.limit !== null) {
        query = query.limit(options?.limit ?? 100);
      }
      return hydrateDocumentRowsSync(this.ctx, query.all(), mapDocumentSummaryRow);
    });
  }

  countDocumentSummaries(workspaceId: WorkspaceId, options?: ListDocumentsOptions): Promise<number> {
    return syncToPromise(() => {
      const conditions = buildDocumentListConditions(workspaceId, options);
      if (!conditions) return 0;
      const row = this.ctx.db
        .select({ count: sql<number>`count(*)` })
        .from(documents)
        .where(and(...conditions))
        .get();
      return Number(row?.count ?? 0);
    });
  }

  listDocuments(
    workspaceId: WorkspaceId,
    options?: ListDocumentsOptions,
  ): Promise<readonly DocumentRecord[]> {
    return syncToPromise(() => {
      const keysetPredicate = resolveDocumentCursorPredicate(workspaceId, options);
      const conditions = buildDocumentListConditions(workspaceId, options);
      if (!conditions) return [];
      if (keysetPredicate) conditions.push(keysetPredicate);
      let query = this.ctx.db
        .select(getTableColumns(documents))
        .from(documents)
        .$dynamic();
      if (options?.sortBy === LIBRARY_PROJECTION_SORT_FIELDS.byKey.Space) {
        query = query.leftJoin(spaces, eq(spaces.id, documents.spaceId));
      }
      query = query
        .where(and(...conditions))
        .orderBy(...buildDocumentListOrder(options));
      if (options?.limit !== null) {
        query = query.limit(options?.limit ?? 100);
      }
      return hydrateDocumentRowsSync(this.ctx, query.all(), mapDocumentRow);
    });
  }

  listInboxCandidateDocuments(
    workspaceId: WorkspaceId,
    options?: ListInboxCandidateDocumentsOptions,
  ): Promise<readonly DocumentSummary[]> {
    return syncToPromise(() => listInboxCandidateDocumentsSync(this.ctx, workspaceId, options));
  }

  countInboxCandidateDocuments(
    workspaceId: WorkspaceId,
    options?: Omit<ListInboxCandidateDocumentsOptions, "limit" | "before" | "stream">,
  ): Promise<InboxCandidateDocumentCounts> {
    return syncToPromise(() => countInboxCandidateDocumentsSync(this.ctx, workspaceId, options));
  }

  getDocumentById(workspaceId: WorkspaceId, documentId: DocumentId): Promise<DocumentRecord | null> {
    return syncToPromise(() => {
      const row = this.ctx.db
        .select()
        .from(documents)
        .where(and(eq(documents.workspaceId, workspaceId), eq(documents.id, documentId)))
        .get();
      return row ? hydrateDocumentRowSync(this.ctx, row) : null;
    });
  }

  getDocumentSummariesByIds(
    workspaceId: WorkspaceId,
    ids: readonly DocumentId[],
  ): Promise<ReadonlyMap<DocumentId, DocumentSummary>> {
    return syncToPromise(() => {
      const result = new Map<DocumentId, DocumentSummary>();
      if (ids.length === 0) return result;
      const uniqueIds = [...new Set(ids)];
      const BATCH_SIZE = 500;
      for (let offset = 0; offset < uniqueIds.length; offset += BATCH_SIZE) {
        const batchIds = uniqueIds.slice(offset, offset + BATCH_SIZE);
        const rows = this.ctx.db
          .select(DOCUMENT_SUMMARY_COLUMNS)
          .from(documents)
          .where(and(eq(documents.workspaceId, workspaceId), inArray(documents.id, batchIds)))
          .all();
        const hydrated = hydrateDocumentRowsSync(this.ctx, rows, mapDocumentSummaryRow);
        for (const summary of hydrated) {
          result.set(summary.id, summary);
        }
      }
      return result;
    });
  }

  getDocumentIndexFreshnessMeta(
    workspaceId: WorkspaceId,
    id: DocumentId,
  ): Promise<DocumentIndexFreshnessMeta | null> {
    return syncToPromise(() => {
      const row = this.ctx.db
        .select({
          id: documents.id,
          spaceId: documents.spaceId,
          trustTier: documents.trustTier,
          visibility: documents.visibility,
          trashedAt: documents.trashedAt,
          updatedAt: documents.updatedAt,
          version: documents.version,
        })
        .from(documents)
        .where(and(eq(documents.workspaceId, workspaceId), eq(documents.id, id)))
        .get();
      if (!row) return null;
      const tags = loadTagsForEntitiesSync(this.ctx.db, workspaceId, "document", [row.id]).get(row.id) ?? [];
      return {
        id: asDocumentId(row.id),
        spaceId: asSpaceId(row.spaceId),
        trustTier: row.trustTier,
        visibility: row.visibility,
        trashedAt: row.trashedAt,
        updatedAt: row.updatedAt,
        version: row.version,
        tags,
      };
    });
  }

  getDocumentBySlug(workspaceId: WorkspaceId, slug: string): Promise<DocumentRecord | null> {
    return syncToPromise(() => {
      const normalized = (normalizeDocumentSlug(slug) ?? slug.trim()).toLowerCase();
      if (!normalized) return null;
      const row = this.ctx.db
        .select()
        .from(documents)
        .where(
          and(
            eq(documents.workspaceId, workspaceId),
            sql`lower(${documents.slug}) = ${normalized}`,
          ),
        )
        .orderBy(sql`(${documents.trashedAt} IS NULL) DESC`, desc(documents.updatedAt))
        .limit(1)
        .get();
      return row ? hydrateDocumentRowSync(this.ctx, row) : null;
    });
  }

  /**
   * Exact, scope-pushed active slug lookup replacing unbounded `listDocuments(limit: 500)` scans.
   * Uses inline options to stay decoupled from `prose-tree/types.ts`.
   */
  findActiveDocumentsBySlug(
    workspaceId: WorkspaceId,
    slug: string,
    options?: {
      readonly spaceId?: SpaceId | undefined;
      readonly scopeFilter?: EntityScopePushdownFilter | undefined;
      readonly limit?: number | undefined;
    },
  ): Promise<readonly DocumentRecord[]> {
    return syncToPromise(() => {
      const normalized = normalizeDocumentSlug(slug);
      if (normalized === null) return [];
      const mergedFilter: EntityScopePushdownFilter = {
        ...options?.scopeFilter,
        ...(options?.spaceId !== undefined ? { spaceId: options.spaceId } : {}),
        includeTrashed: false,
        trashedOnly: false,
        includeSystem: false,
      };
      const conditions = buildEntityScopeConditions(workspaceId, ["document"], mergedFilter, {
        workspaceCol: documents.workspaceId,
        spaceIdCol: documents.spaceId,
        entityIdCol: documents.id,
        fixedEntityType: CORE_ENTITY_TYPES.byKey.Document,
        entitySubtypeCol: documents.kind,
        trashedAtCol: documents.trashedAt,
        visibilityCol: documents.visibility,
        trustTierCol: documents.trustTier,
      });
      if (!conditions) return [];
      conditions.push(sql`lower(${documents.slug}) = ${normalized.toLowerCase()}`);
      const limit = Math.max(1, Math.min(options?.limit ?? 2, 100));
      const rows = this.ctx.db
        .select()
        .from(documents)
        .where(and(...conditions))
        .limit(limit)
        .all();
      return hydrateDocumentRowsSync(this.ctx, rows, mapDocumentRow);
    });
  }

  findDocumentBySourceUrl(
    workspaceId: WorkspaceId,
    sourceUrl: string,
    options?: FindDocumentBySourceUrlOptions,
  ): Promise<DocumentRecord | null> {
    return syncToPromise(() => {
      const row = findDocumentBySourceUrlRowSync(this.ctx, workspaceId, sourceUrl, options);
      return row ? hydrateDocumentRowSync(this.ctx, row) : null;
    });
  }

  findActiveDailyDocumentId(workspaceId: WorkspaceId, dailyDate: string): Promise<DocumentId | null> {
    return syncToPromise(() => findActiveDailyDocumentIdSync(this.ctx, workspaceId, dailyDate));
  }

  getOrCreateDailyOutline(
    workspaceId: WorkspaceId,
    dailySpaceId: SpaceId,
    dailyDate: string,
    title?: string,
  ): Promise<{ readonly document: DocumentRecord; readonly created: boolean }> {
    return this.ctx.tx.runAtomic(() =>
      getOrCreateDailyOutlineSync(this.ctx, workspaceId, dailySpaceId, dailyDate, title),
    );
  }

  createDocument(
    workspaceId: WorkspaceId,
    input: CreateDocumentInput,
    options?: CreateDocumentOptions,
  ): Promise<DocumentRecord> {
    return this.ctx.tx.runAtomic(() => createDocumentSync(this.ctx, workspaceId, input, options));
  }

  updateDocument(
    workspaceId: WorkspaceId,
    documentId: DocumentId,
    input: UpdateDocumentInput,
    options?: UpdateDocumentOptions,
  ): Promise<DocumentRecord> {
    return this.ctx.tx.runAtomic(() => {
      const plan = buildDocumentUpdatePlan(this.ctx, workspaceId, documentId, input, options);
      if (plan.current.ownerAttestedHash !== null && plan.nextAttestedHash === null) {
        unbindGuidanceRefsForDocumentSync(this.ctx, workspaceId, documentId, plan.ts);
      }
      persistDocumentUpdateSync(this.ctx, workspaceId, documentId, plan, options);
      const savedTags = resolveSavedTagsSync(this.ctx, documentId, input, plan);
      applyDocumentUpdateEffectsSync(
        this.ctx,
        workspaceId,
        documentId,
        input,
        plan,
        options,
        savedTags,
      );
      return reloadUpdatedDocumentSync(this.ctx, workspaceId, documentId, savedTags);
    });
  }

  attestDocumentOwner(
    workspaceId: WorkspaceId,
    documentId: DocumentId,
    input: {
      readonly attestedBy: UserId;
      readonly attestedHash?: string | undefined;
      readonly attestedAt?: string | undefined;
      readonly expectedVersion?: number | undefined;
    },
  ): Promise<DocumentRecord> {
    return this.ctx.tx.runAtomic(() =>
      attestDocumentOwnerSync(this.ctx, workspaceId, documentId, input),
    );
  }

  trashDocument(workspaceId: WorkspaceId, documentId: DocumentId): Promise<DocumentRecord> {
    return this.ctx.tx.runAtomic(() => trashDocumentSync(this.ctx, workspaceId, documentId));
  }

  restoreDocument(workspaceId: WorkspaceId, documentId: DocumentId): Promise<DocumentRecord> {
    return this.ctx.tx.runAtomic(() => restoreDocumentSync(this.ctx, workspaceId, documentId));
  }

  /**
   * Restores an imported document's original `created_at`. Kept inside `@inkade/db` so importers
   * never run raw SQL against the kernel and so V3.2 can keep `objects.created_at` and
   * `documents.created_at` synchronized at this single seam.
   */
  restoreDocumentCreatedAt(
    workspaceId: WorkspaceId,
    documentId: DocumentId,
    createdAt: string,
  ): Promise<void> {
    assertStrictIsoTimestamp(createdAt, "createdAt");
    return this.ctx.tx.runAtomic(() => {
      const result = this.ctx.sqlite
        .query("UPDATE documents SET created_at = ? WHERE id = ? AND workspace_id = ?")
        .run(createdAt, documentId, workspaceId);
      const objectResult = this.ctx.sqlite
        .query(
          "UPDATE objects SET created_at = ?, updated_at = ? WHERE id = ? AND type_id = 'document' AND workspace_id = ?",
        )
        .run(createdAt, createdAt, documentId, workspaceId);
      if (result.changes !== 1 || objectResult.changes !== 1) {
        throw new InkadeError("NOT_FOUND", `Imported document "${documentId}" was not found`);
      }
    });
  }

  /**
   * Restores an imported document's original `updated_at` across `documents` and its canonical
   * `objects` root in one transaction, so importers never issue raw SQL against kernel tables.
   */
  restoreDocumentUpdatedAt(
    workspaceId: WorkspaceId,
    documentId: DocumentId,
    updatedAt: string,
  ): Promise<void> {
    assertStrictIsoTimestamp(updatedAt, "updatedAt");
    return this.ctx.tx.runAtomic(() => {
      const result = this.ctx.sqlite
        .query("UPDATE documents SET updated_at = ? WHERE id = ? AND workspace_id = ?")
        .run(updatedAt, documentId, workspaceId);
      const objectResult = this.ctx.sqlite
        .query(
          "UPDATE objects SET updated_at = ? WHERE id = ? AND type_id = 'document' AND workspace_id = ?",
        )
        .run(updatedAt, documentId, workspaceId);
      if (result.changes !== 1 || objectResult.changes !== 1) {
        throw new InkadeError("NOT_FOUND", `Imported document "${documentId}" was not found`);
      }
    });
  }

  hardDeleteDocument(workspaceId: WorkspaceId, documentId: DocumentId): Promise<void> {
    return this.ctx.tx.runAtomic(() => {
      hardDeleteDocumentSync(this.ctx, workspaceId, documentId);
    });
  }

  markDocumentAgentUpdateRead(workspaceId: WorkspaceId, documentId: DocumentId): Promise<DocumentRecord> {
    return this.setDocumentUnreadAgentUpdate(workspaceId, documentId, false);
  }

  setDocumentUnreadAgentUpdate(
    workspaceId: WorkspaceId,
    documentId: DocumentId,
    unread: boolean,
  ): Promise<DocumentRecord> {
    return this.ctx.tx.runAtomic(() =>
      setDocumentUnreadAgentUpdateSync(this.ctx, workspaceId, documentId, unread),
    );
  }

  recordDocumentSeedIdentity(
    workspaceId: WorkspaceId,
    documentId: DocumentId,
    input: { readonly seedKey: string; readonly seedVersion?: number | undefined },
  ): Promise<DocumentSeedIdentity> {
    return this.ctx.tx.runAtomic(() =>
      recordDocumentSeedIdentitySync(this.ctx, workspaceId, documentId, input),
    );
  }

  listDocumentSeedIdentities(workspaceId: WorkspaceId): Promise<readonly DocumentSeedIdentity[]> {
    return this.ctx.tx.runAtomic(() => listDocumentSeedIdentitiesSync(this.ctx, workspaceId));
  }

  matchesDocumentSeedFingerprint(
    workspaceId: WorkspaceId,
    documentId: DocumentId,
  ): Promise<boolean> {
    return this.ctx.tx.runAtomic(() =>
      matchesDocumentSeedFingerprintSync(this.ctx, workspaceId, documentId),
    );
  }

  addDocumentTags(
    workspaceId: WorkspaceId,
    documentId: DocumentId,
    extraTags: readonly string[],
  ): Promise<readonly string[]> {
    return this.ctx.tx.runAtomic(() =>
      addDocumentTagsToDocSync(this.ctx, workspaceId, documentId, extraTags),
    );
  }
}

