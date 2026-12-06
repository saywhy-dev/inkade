import { and, asc, desc, eq, gt, inArray, isNull, sql } from "drizzle-orm";
import {
  createId,
  ID_PREFIXES,
  type AuditBatchId,
  type AuditLogId,
  type AuditLogRecord,
  type DocumentId,
  type MutationBatchRecord,
  type MutationBatchStatus,
} from "@inkade/core";
import { auditLogs, mutationBatches } from "../../schema/sqlite.ts";
import type {
  AuditRepo,
  CreateAuditLogInput,
  EnsureMutationBatchInput,
  ListAuditLogsOptions,
} from "../ports/audit.port.ts";
import { nowIso, syncToPromise, type SqliteRepoContext } from "./helpers.ts";
import { mapAuditLogRow, mapMutationBatchRow } from "./mappers/index.ts";

export class SqliteAuditRepo implements AuditRepo {
  constructor(private readonly ctx: SqliteRepoContext) {}

  private ensureMutationBatchSync(
    workspaceId: string,
    input: EnsureMutationBatchInput,
    ts = nowIso(),
  ): MutationBatchRecord {
    const row: typeof mutationBatches.$inferSelect = {
      id: input.batchId,
      workspaceId,
      principalKind: input.principalKind,
      tokenId: input.tokenId ?? null,
      tokenName: input.tokenName ?? null,
      transport: input.transport,
      executionMode: input.executionMode ?? "autonomous",
      summary: input.summary ?? null,
      status: "active",
      reversedByAuditId: null,
      createdAt: ts,
      updatedAt: ts,
    };
    this.ctx.db
      .insert(mutationBatches)
      .values(row)
      .onConflictDoUpdate({
        target: mutationBatches.id,
        set: {
          updatedAt: ts,
          ...(input.summary !== undefined && input.summary !== null ? { summary: input.summary } : {}),
        },
      })
      .run();
    const stored = this.ctx.db
      .select()
      .from(mutationBatches)
      .where(and(eq(mutationBatches.workspaceId, workspaceId), eq(mutationBatches.id, input.batchId)))
      .get();
    return mapMutationBatchRow(stored ?? row);
  }

  createAuditLog(workspaceId: string, input: CreateAuditLogInput): Promise<AuditLogRecord> {
    return this.ctx.tx.runAtomic(() => {
      const id = createId(ID_PREFIXES.auditLog);
      const ts = nowIso();
      if (
        input.batchId &&
        input.action !== "audit.rollback" &&
        input.action !== "audit.batch_rollback"
      ) {
        this.ensureMutationBatchSync(
          workspaceId,
          {
            batchId: input.batchId,
            principalKind: input.principalKind,
            tokenId: input.tokenId,
            tokenName: input.tokenName,
            transport: input.transport,
            executionMode: input.executionMode,
            ...(input.summary ? { summary: input.summary } : {}),
          },
          ts,
        );
      }
      const row: typeof auditLogs.$inferSelect = {
        id,
        workspaceId,
        principalKind: input.principalKind,
        tokenId: input.tokenId ?? null,
        tokenName: input.tokenName ?? null,
        transport: input.transport,
        action: input.action,
        resource: input.resource,
        spaceId: input.spaceId ?? null,
        documentId: input.documentId ?? null,
        decision: input.decision,
        reason: input.reason ?? null,
        summary: input.summary ?? null,
        createdAt: ts,
        beforeRevisionId: input.beforeRevisionId ?? null,
        afterRevisionId: input.afterRevisionId ?? null,
        diffPreviewJson: input.diffPreview ? JSON.stringify(input.diffPreview) : null,
        reversible: input.reversible ?? false,
        irreversibleReason: input.irreversibleReason ?? null,
        batchId: input.batchId ?? null,
        executionMode: input.executionMode ?? "autonomous",
        reversedByAuditId: input.reversedByAuditId ?? null,
        undoPayloadJson: input.undoPayload ? JSON.stringify(input.undoPayload) : null,
      };
      this.ctx.db.insert(auditLogs).values(row).run();
      return mapAuditLogRow(row);
    });
  }

  getAuditLogById(
    workspaceId: string,
    auditLogId: AuditLogId | string,
  ): Promise<AuditLogRecord | null> {
    return syncToPromise(() => {
      const row = this.ctx.db
        .select()
        .from(auditLogs)
        .where(and(eq(auditLogs.workspaceId, workspaceId), eq(auditLogs.id, auditLogId)))
        .get();
      return row ? mapAuditLogRow(row) : null;
    });
  }

  listAuditLogs(
    workspaceId: string,
    options?: ListAuditLogsOptions,
  ): Promise<readonly AuditLogRecord[]> {
    return syncToPromise(() => {
      const conditions = [eq(auditLogs.workspaceId, workspaceId)];
      if (options?.tokenId) conditions.push(eq(auditLogs.tokenId, options.tokenId));
      if (options?.documentId) conditions.push(eq(auditLogs.documentId, options.documentId));
      if (options?.batchId) conditions.push(eq(auditLogs.batchId, options.batchId));
      if (options?.decision) conditions.push(eq(auditLogs.decision, options.decision));
      if (options?.transport) conditions.push(eq(auditLogs.transport, options.transport));
      if (options?.action) conditions.push(eq(auditLogs.action, options.action));

      const limit = Math.min(Math.max(options?.limit ?? 100, 1), 500);
      const offset = Math.max(options?.offset ?? 0, 0);

      const rows = this.ctx.db
        .select()
        .from(auditLogs)
        .where(and(...conditions))
        .orderBy(desc(auditLogs.createdAt), desc(sql`rowid`))
        .limit(limit)
        .offset(offset)
        .all();
      return rows.map(mapAuditLogRow);
    });
  }

  listAuditLogsByBatch(
    workspaceId: string,
    batchId: AuditBatchId | string,
  ): Promise<readonly AuditLogRecord[]> {
    return syncToPromise(() => {
      const rows = this.ctx.db
        .select()
        .from(auditLogs)
        .where(and(eq(auditLogs.workspaceId, workspaceId), eq(auditLogs.batchId, batchId)))
        .orderBy(asc(auditLogs.createdAt), asc(sql`rowid`))
        .all();
      return rows.map(mapAuditLogRow);
    });
  }

  listLaterExternalAuditLogs(
    workspaceId: string,
    documentId: DocumentId | string,
    afterCreatedAt: string,
    excludeBatchId: AuditBatchId | string | null,
    limit?: number,
  ): Promise<readonly AuditLogRecord[]> {
    return syncToPromise(() => {
      const conditions = [
        eq(auditLogs.workspaceId, workspaceId),
        eq(auditLogs.documentId, documentId),
        gt(auditLogs.createdAt, afterCreatedAt),
        isNull(auditLogs.reversedByAuditId),
      ];
      if (excludeBatchId !== null) {
        conditions.push(
          sql`(${auditLogs.batchId} IS NULL OR ${auditLogs.batchId} != ${excludeBatchId})`,
        );
      }
      const rows = this.ctx.db
        .select()
        .from(auditLogs)
        .where(and(...conditions))
        .orderBy(asc(auditLogs.createdAt), asc(sql`rowid`))
        .limit(Math.min(Math.max(limit ?? 1000, 1), 1000))
        .all();
      return rows.map(mapAuditLogRow);
    });
  }

  markAuditLogsReversed(
    workspaceId: string,
    auditLogIds: readonly (AuditLogId | string)[],
    reversedByAuditId: AuditLogId | string,
  ): Promise<void> {
    return this.ctx.tx.runAtomic(() => {
      if (auditLogIds.length === 0) return;
      this.ctx.db
        .update(auditLogs)
        .set({ reversedByAuditId })
        .where(
          and(
            eq(auditLogs.workspaceId, workspaceId),
            inArray(auditLogs.id, [...auditLogIds]),
          ),
        )
        .run();
    });
  }

  ensureMutationBatch(
    workspaceId: string,
    input: EnsureMutationBatchInput,
  ): Promise<MutationBatchRecord> {
    return this.ctx.tx.runAtomic(() => this.ensureMutationBatchSync(workspaceId, input));
  }

  getMutationBatchById(
    workspaceId: string,
    batchId: AuditBatchId | string,
  ): Promise<MutationBatchRecord | null> {
    return syncToPromise(() => {
      const row = this.ctx.db
        .select()
        .from(mutationBatches)
        .where(and(eq(mutationBatches.workspaceId, workspaceId), eq(mutationBatches.id, batchId)))
        .get();
      return row ? mapMutationBatchRow(row) : null;
    });
  }

  listMutationBatches(
    workspaceId: string,
    options?: { readonly limit?: number | undefined; readonly offset?: number | undefined },
  ): Promise<readonly MutationBatchRecord[]> {
    return syncToPromise(() => {
      const limit = Math.min(Math.max(options?.limit ?? 50, 1), 200);
      const offset = Math.max(options?.offset ?? 0, 0);
      const rows = this.ctx.db
        .select()
        .from(mutationBatches)
        .where(eq(mutationBatches.workspaceId, workspaceId))
        .orderBy(desc(mutationBatches.updatedAt), desc(sql`rowid`))
        .limit(limit)
        .offset(offset)
        .all();
      return rows.map(mapMutationBatchRow);
    });
  }

  markMutationBatchReversed(
    workspaceId: string,
    batchId: AuditBatchId | string,
    reversedByAuditId: AuditLogId | string,
    status: MutationBatchStatus = "rolled_back",
  ): Promise<void> {
    return this.ctx.tx.runAtomic(() => {
      this.ctx.db
        .update(mutationBatches)
        .set({
          status,
          reversedByAuditId,
          updatedAt: nowIso(),
        })
        .where(and(eq(mutationBatches.workspaceId, workspaceId), eq(mutationBatches.id, batchId)))
        .run();
    });
  }
}
