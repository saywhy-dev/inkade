import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import {
  createId,
  ID_PREFIXES,
  type AuditBatchId,
  type AuditLogId,
  type AuditLogRecord,
} from "@inkade/core";
import { auditLogs } from "../../schema/sqlite.ts";
import type {
  AuditRepo,
  CreateAuditLogInput,
  ListAuditLogsOptions,
} from "../ports/audit.port.ts";
import { nowIso, syncToPromise, type SqliteRepoContext } from "./helpers.ts";
import { mapAuditLogRow } from "./mappers.ts";

export class SqliteAuditRepo implements AuditRepo {
  constructor(private readonly ctx: SqliteRepoContext) {}

  createAuditLog(workspaceId: string, input: CreateAuditLogInput): Promise<AuditLogRecord> {
    return syncToPromise(() => {
      const id = createId(ID_PREFIXES.auditLog);
      const ts = nowIso();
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

  markAuditLogsReversed(
    workspaceId: string,
    auditLogIds: readonly (AuditLogId | string)[],
    reversedByAuditId: AuditLogId | string,
  ): Promise<void> {
    return syncToPromise(() => {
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
}
