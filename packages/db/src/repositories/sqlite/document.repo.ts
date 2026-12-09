import { and, eq, sql } from "drizzle-orm";
import type {
  DocumentId,
  DocumentRecord,
  DocumentSummary,
  CreateDocumentInput,
  UpdateDocumentInput,
} from "@inkade/core";
import { documents } from "../../schema/sqlite.ts";
import type {
  CreateDocumentOptions,
  DocumentRepo,
  FindDocumentBySourceUrlOptions,
  ListDocumentsOptions,
  UpdateDocumentOptions,
} from "../ports/document.port.ts";
import {
  buildDocumentListConditions,
  buildDocumentListOrder,
  DOCUMENT_SUMMARY_COLUMNS,
} from "./document-helpers.ts";
import { syncToPromise, type SqliteRepoContext } from "./helpers.ts";
import { mapDocumentRow, mapDocumentSummaryRow } from "./mappers/index.ts";
import { hydrateDocumentRowSync, hydrateDocumentRowsSync } from "./document-repo-hydrate.ts";
import {
  buildDocumentUpdatePlan,
  persistDocumentUpdateSync,
  reloadUpdatedDocumentSync,
  resolveSavedTagsSync,
} from "./document-repo-update-plan.ts";
import { applyDocumentUpdateEffectsSync } from "./document-repo-update-effects.ts";
import {
  findActiveDailyDocumentIdSync,
  findDocumentBySourceUrlRowSync,
} from "./document-repo-lookup.ts";
import { createDocumentSync, getOrCreateDailyOutlineSync } from "./document-repo-create.ts";
import {
  addDocumentTagsToDocSync,
  hardDeleteDocumentSync,
  restoreDocumentSync,
  setDocumentUnreadAgentUpdateSync,
  trashDocumentSync,
} from "./document-repo-lifecycle.ts";

export class SqliteDocumentRepo implements DocumentRepo {
  constructor(private readonly ctx: SqliteRepoContext) {}

  listDocumentSummaries(
    workspaceId: string,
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

  countDocumentSummaries(workspaceId: string, options?: ListDocumentsOptions): Promise<number> {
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
    workspaceId: string,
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

  getDocumentById(workspaceId: string, documentId: string): Promise<DocumentRecord | null> {
    return syncToPromise(() => {
      const row = this.ctx.db
        .select()
        .from(documents)
        .where(and(eq(documents.workspaceId, workspaceId), eq(documents.id, documentId)))
        .get();
      return row ? hydrateDocumentRowSync(this.ctx, row) : null;
    });
  }

  getDocumentBySlug(workspaceId: string, slug: string): Promise<DocumentRecord | null> {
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
    workspaceId: string,
    sourceUrl: string,
    options?: FindDocumentBySourceUrlOptions,
  ): Promise<DocumentRecord | null> {
    return syncToPromise(() => {
      const row = findDocumentBySourceUrlRowSync(this.ctx, workspaceId, sourceUrl, options);
      return row ? hydrateDocumentRowSync(this.ctx, row) : null;
    });
  }

  findActiveDailyDocumentId(workspaceId: string, dailyDate: string): Promise<DocumentId | null> {
    return syncToPromise(() => findActiveDailyDocumentIdSync(this.ctx, workspaceId, dailyDate));
  }

  getOrCreateDailyOutline(
    workspaceId: string,
    dailySpaceId: string,
    dailyDate: string,
    title?: string,
  ): Promise<{ readonly document: DocumentRecord; readonly created: boolean }> {
    return this.ctx.tx.runAtomic(() =>
      getOrCreateDailyOutlineSync(this.ctx, workspaceId, dailySpaceId, dailyDate, title),
    );
  }

  createDocument(
    workspaceId: string,
    input: CreateDocumentInput,
    options?: CreateDocumentOptions,
  ): Promise<DocumentRecord> {
    return this.ctx.tx.runAtomic(() => createDocumentSync(this.ctx, workspaceId, input, options));
  }

  /**
   * Update pipeline: validate + resolve the whole next state (`buildDocumentUpdatePlan`),
   * persist it (`persistDocumentUpdateSync`), then run every derived side effect in order
   * (`applyDocumentUpdateEffectsSync`). Every step stays a named single-responsibility unit.
   */
  updateDocument(
    workspaceId: string,
    documentId: string,
    input: UpdateDocumentInput,
    options?: UpdateDocumentOptions,
  ): Promise<DocumentRecord> {
    return this.ctx.tx.runAtomic(() => {
      const plan = buildDocumentUpdatePlan(this.ctx, workspaceId, documentId, input, options);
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

  trashDocument(workspaceId: string, documentId: string): Promise<DocumentRecord> {
    return this.ctx.tx.runAtomic(() => trashDocumentSync(this.ctx, workspaceId, documentId));
  }

  restoreDocument(workspaceId: string, documentId: string): Promise<DocumentRecord> {
    return this.ctx.tx.runAtomic(() => restoreDocumentSync(this.ctx, workspaceId, documentId));
  }

  hardDeleteDocument(workspaceId: string, documentId: string): Promise<void> {
    return this.ctx.tx.runAtomic(() => {
      hardDeleteDocumentSync(this.ctx, workspaceId, documentId);
    });
  }

  markDocumentAgentUpdateRead(workspaceId: string, documentId: string): Promise<DocumentRecord> {
    return this.setDocumentUnreadAgentUpdate(workspaceId, documentId, false);
  }

  setDocumentUnreadAgentUpdate(
    workspaceId: string,
    documentId: string,
    unread: boolean,
  ): Promise<DocumentRecord> {
    return this.ctx.tx.runAtomic(() =>
      setDocumentUnreadAgentUpdateSync(this.ctx, workspaceId, documentId, unread),
    );
  }

  addDocumentTags(documentId: string, extraTags: readonly string[]): Promise<readonly string[]> {
    return this.ctx.tx.runAtomic(() =>
      addDocumentTagsToDocSync(this.ctx, documentId, extraTags),
    );
  }
}
