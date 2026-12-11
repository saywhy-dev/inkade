import { and, eq, or, sql, type SQL } from "drizzle-orm";
import type {
  CreateDocumentInput,
  DocumentId,
  DocumentRecord,
  DocumentSummary,
  SpaceId,
  UpdateDocumentInput,
  UserId,
  WorkspaceId,
} from "@inkade/core";
import { documents } from "../../schema/sqlite.ts";
import type {
  CreateDocumentOptions,
  DocumentRepo,
  FindDocumentBySourceUrlOptions,
  ListDocumentsOptions,
  ListInboxCandidateDocumentsOptions,
  UpdateDocumentOptions,
} from "../ports/document.port.ts";
import {
  buildDocumentListConditions,
  buildDocumentListOrder,
  DOCUMENT_SUMMARY_COLUMNS,
  unbindGuidanceRefsForDocumentSync,
} from "./document-helpers.ts";
import { createDocumentSync, getOrCreateDailyOutlineSync } from "./document-repo-create.ts";
import { hydrateDocumentRowSync, hydrateDocumentRowsSync } from "./document-repo-hydrate.ts";
import {
  addDocumentTagsToDocSync,
  attestDocumentOwnerSync,
  hardDeleteDocumentSync,
  restoreDocumentSync,
  setDocumentUnreadAgentUpdateSync,
  trashDocumentSync,
} from "./document-repo-lifecycle.ts";
import {
  findActiveDailyDocumentIdSync,
  findDocumentBySourceUrlRowSync,
} from "./document-repo-lookup.ts";
import { applyDocumentUpdateEffectsSync } from "./document-repo-update-effects.ts";
import {
  buildDocumentUpdatePlan,
  persistDocumentUpdateSync,
  reloadUpdatedDocumentSync,
  resolveSavedTagsSync,
} from "./document-repo-update-plan.ts";
import { syncToPromise, type SqliteRepoContext } from "./helpers/index.ts";
import { mapDocumentRow, mapDocumentSummaryRow } from "./mappers/documents.ts";
import { buildEntityScopeConditions } from "./scope-pushdown.ts";

export class SqliteDocumentRepo implements DocumentRepo {
  constructor(private readonly ctx: SqliteRepoContext) {}

  listDocumentSummaries(
    workspaceId: WorkspaceId,
    options?: ListDocumentsOptions,
  ): Promise<readonly DocumentSummary[]> {
    return syncToPromise(() => {
      const conditions = buildDocumentListConditions(workspaceId, options);
      if (!conditions) return [];
      let query = this.ctx.db
        .select(DOCUMENT_SUMMARY_COLUMNS)
        .from(documents)
        .where(and(...conditions))
        .orderBy(...buildDocumentListOrder(options))
        .$dynamic();
      if (options?.limit !== null) {
        query = query.limit(options?.limit ?? 100).offset(options?.offset ?? 0);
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
      const conditions = buildDocumentListConditions(workspaceId, options);
      if (!conditions) return [];
      let query = this.ctx.db
        .select()
        .from(documents)
        .where(and(...conditions))
        .orderBy(...buildDocumentListOrder(options))
        .$dynamic();
      if (options?.limit !== null) {
        query = query.limit(options?.limit ?? 100).offset(options?.offset ?? 0);
      }
      return hydrateDocumentRowsSync(this.ctx, query.all(), mapDocumentRow);
    });
  }

  listInboxCandidateDocuments(
    workspaceId: WorkspaceId,
    options?: ListInboxCandidateDocumentsOptions,
  ): Promise<readonly DocumentSummary[]> {
    return syncToPromise(() => {
      const conditions = buildEntityScopeConditions(
        workspaceId,
        ["document"],
        {
          spaceIds: options?.spaceIds,
          entitySubtypes: options?.entitySubtypes,
          allowedEntityTypes: options?.allowedEntityTypes,
          tagAllowlist: options?.tagAllowlist,
          includeSystem: false,
          includeTrashed: false,
        },
        {
          workspaceCol: documents.workspaceId,
          spaceIdCol: documents.spaceId,
          entityIdCol: documents.id,
          fixedEntityType: "document",
          entitySubtypeCol: documents.kind,
          trashedAtCol: documents.trashedAt,
          visibilityCol: documents.visibility,
          trustTierCol: documents.trustTier,
          allowedVisibilities: ["user"],
        },
      );
      if (!conditions) return [];

      const eligibilityClauses: SQL[] = [
        eq(documents.kind, "clip"),
        eq(documents.unreadAgentUpdate, true),
        sql`EXISTS (SELECT 1 FROM document_triage dt WHERE dt.document_id = ${documents.id} AND dt.workspace_id = ${workspaceId} AND (dt.marked_unread = 1 OR dt.snoozed_until IS NOT NULL OR dt.archived = 0))`,
        sql`EXISTS (SELECT 1 FROM ade_thread_bindings tb WHERE tb.target_type = 'document' AND tb.target_id = ${documents.id} AND tb.workspace_id = ${workspaceId} AND tb.released_at IS NULL AND (tb.status = 'waiting_input' OR tb.pending_approval_json IS NOT NULL))`,
      ];
      if (options?.inboxSpaceId) {
        eligibilityClauses.push(eq(documents.spaceId, options.inboxSpaceId));
      }
      if (options?.includeRead) {
        eligibilityClauses.push(eq(documents.lastEditedByType, "agent"));
      }
      const inboxEligibility = or(...eligibilityClauses);
      if (inboxEligibility) conditions.push(inboxEligibility);

      let query = this.ctx.db
        .select(DOCUMENT_SUMMARY_COLUMNS)
        .from(documents)
        .where(and(...conditions))
        .orderBy(...buildDocumentListOrder())
        .$dynamic();
      if (typeof options?.limit === "number") {
        query = query.limit(options.limit);
      }
      return hydrateDocumentRowsSync(this.ctx, query.all(), mapDocumentSummaryRow);
    });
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

  getDocumentBySlug(workspaceId: WorkspaceId, slug: string): Promise<DocumentRecord | null> {
    return syncToPromise(() => {
      const row = this.ctx.db
        .select()
        .from(documents)
        .where(and(eq(documents.workspaceId, workspaceId), eq(documents.slug, slug)))
        .get();
      return row ? hydrateDocumentRowSync(this.ctx, row) : null;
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

export function createSqliteDocumentRepo(ctx: SqliteRepoContext): DocumentRepo {
  return new SqliteDocumentRepo(ctx);
}
