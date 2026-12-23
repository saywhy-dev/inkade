import { and, asc, desc, eq, gt, inArray, isNull, or, sql } from "drizzle-orm";
import {
  CORE_ENTITY_TYPES,
  createId,
  ID_PREFIXES,
  type AuditBatchId,
  type AuditLogId,
  type AuditLogRecord,
  type EntityRef,
  type MutationBatchRecord,
  type MutationBatchStatus,
  type WorkspaceId,
  MUTATION_BATCH_STATUSES,
} from "@inkade/core";
import { auditLogs, mutationBatches } from "../../../../schema/sqlite.ts";
import { nowIso, syncToPromise, type SqliteRepoContext } from "../../helpers/index.ts";
import { mapAuditLogRow, mapMutationBatchRow } from "../../mappers/automation.ts";
import type { CreateAuditLogInput, EnsureMutationBatchInput, ListAuditLogsOptions } from "./types.ts";

/** Drizzle narrows `and()`/`or()` to `SQL | undefined`; a failed condition build must fail closed. */
function requireSqlCondition(condition: ReturnType<typeof and>): NonNullable<ReturnType<typeof and>> {
  if (!condition) throw new Error("Failed to build audit entity scope condition");
  return condition;
}
function ensureMutationBatchSync(
  ctx: SqliteRepoContext,
  workspaceId: WorkspaceId,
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
    status: MUTATION_BATCH_STATUSES.byKey.Active,
    reversedByAuditId: null,
    createdAt: ts,
    updatedAt: ts,
  };
  ctx.db
    .insert(mutationBatches)
    .values(row)
    .onConflictDoUpdate({
      target: mutationBatches.id,
      set: {
        updatedAt: ts,
        ...(input.summary !== undefined && input.summary !== null
          ? { summary: input.summary }
          : {}),
      },
    })
    .run();
  const stored = ctx.db
    .select()
    .from(mutationBatches)
    .where(and(eq(mutationBatches.workspaceId, workspaceId), eq(mutationBatches.id, input.batchId)))
    .get();
  return mapMutationBatchRow(stored ?? row);
}

export function createAuditOps(ctx: SqliteRepoContext) {
  return {
  createAuditLog(workspaceId: WorkspaceId, input: CreateAuditLogInput): Promise<AuditLogRecord> {
    return ctx.tx.runAtomic(() => {
      const id = createId(ID_PREFIXES.auditLog);
      const ts = nowIso();
      if (
        input.batchId &&
        input.action !== "audit.rollback" &&
        input.action !== "audit.batch_rollback"
      ) {
        ensureMutationBatchSync(ctx, 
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

      const resolvedEntityType =
        input.entityType !== undefined
          ? input.entityType
          : input.documentId
            ? ("document" as const)
            : null;
      const resolvedEntityId =
        input.entityId !== undefined ? input.entityId : (input.documentId ?? null);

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
        entityType: resolvedEntityType,
        entityId: resolvedEntityId,
        entityVersionBefore: input.entityVersionBefore ?? null,
        entityVersionAfter: input.entityVersionAfter ?? null,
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
      ctx.db.insert(auditLogs).values(row).run();
      return mapAuditLogRow(row);
    });
  },

  getAuditLogById(
    workspaceId: WorkspaceId,
    auditLogId: AuditLogId | string,
  ): Promise<AuditLogRecord | null> {
    return syncToPromise(() => {
      const row = ctx.db
        .select()
        .from(auditLogs)
        .where(and(eq(auditLogs.workspaceId, workspaceId), eq(auditLogs.id, auditLogId)))
        .get();
      return row ? mapAuditLogRow(row) : null;
    });
  },

  listAuditLogs(
    workspaceId: WorkspaceId,
    options?: ListAuditLogsOptions,
  ): Promise<readonly AuditLogRecord[]> {
    return syncToPromise(() => {
      const conditions = [eq(auditLogs.workspaceId, workspaceId)];
      if (options?.tokenId) conditions.push(eq(auditLogs.tokenId, options.tokenId));
      if (options?.documentId) conditions.push(eq(auditLogs.documentId, options.documentId));
      if (options?.entityType) conditions.push(eq(auditLogs.entityType, options.entityType));
      if (options?.entityId) conditions.push(eq(auditLogs.entityId, options.entityId));
      if (options?.batchId) conditions.push(eq(auditLogs.batchId, options.batchId));
      if (options?.decision) conditions.push(eq(auditLogs.decision, options.decision));
      if (options?.transport) conditions.push(eq(auditLogs.transport, options.transport));
      if (options?.action) conditions.push(eq(auditLogs.action, options.action));

      const limit = Math.min(Math.max(options?.limit ?? 100, 1), 500);
      const offset = Math.max(options?.offset ?? 0, 0);

      const rows = ctx.db
        .select()
        .from(auditLogs)
        .where(and(...conditions))
        .orderBy(desc(auditLogs.createdAt), desc(sql`rowid`))
        .limit(limit)
        .offset(offset)
        .all();
      return rows.map(mapAuditLogRow);
    });
  },

  listAuditLogsByBatch(
    workspaceId: WorkspaceId,
    batchId: AuditBatchId | string,
  ): Promise<readonly AuditLogRecord[]> {
    return syncToPromise(() => {
      const rows = ctx.db
        .select()
        .from(auditLogs)
        .where(and(eq(auditLogs.workspaceId, workspaceId), eq(auditLogs.batchId, batchId)))
        .orderBy(asc(auditLogs.createdAt), asc(sql`rowid`))
        .all();
      return rows.map(mapAuditLogRow);
    });
  },

  listLaterExternalAuditLogs(
    workspaceId: WorkspaceId,
    target: EntityRef,
    afterCreatedAt: string,
    excludeBatchId: AuditBatchId | string | null,
    limit?: number,
  ): Promise<readonly AuditLogRecord[]> {
    return syncToPromise(() => {
      const entityMatch = requireSqlCondition(
        target.entityType === CORE_ENTITY_TYPES.byKey.Document
          ? or(
              and(eq(auditLogs.entityType, "document"), eq(auditLogs.entityId, target.entityId)),
              and(isNull(auditLogs.entityType), eq(auditLogs.documentId, target.entityId)),
            )
          : and(eq(auditLogs.entityType, target.entityType), eq(auditLogs.entityId, target.entityId)),
      );

      const conditions = [
        eq(auditLogs.workspaceId, workspaceId),
        entityMatch,
        gt(auditLogs.createdAt, afterCreatedAt),
        isNull(auditLogs.reversedByAuditId),
      ];
      if (excludeBatchId !== null) {
        conditions.push(
          sql`(${auditLogs.batchId} IS NULL OR ${auditLogs.batchId} != ${excludeBatchId})`,
        );
      }
      const rows = ctx.db
        .select()
        .from(auditLogs)
        .where(and(...conditions))
        .orderBy(asc(auditLogs.createdAt), asc(sql`rowid`))
        .limit(Math.min(Math.max(limit ?? 1000, 1), 1000))
        .all();
      return rows.map(mapAuditLogRow);
    });
  },

  markAuditLogsReversed(
    workspaceId: WorkspaceId,
    auditLogIds: readonly (AuditLogId | string)[],
    reversedByAuditId: AuditLogId | string,
  ): Promise<void> {
    return ctx.tx.runAtomic(() => {
      if (auditLogIds.length === 0) return;
      ctx.db
        .update(auditLogs)
        .set({ reversedByAuditId })
        .where(
          and(eq(auditLogs.workspaceId, workspaceId), inArray(auditLogs.id, [...auditLogIds])),
        )
        .run();
    });
  },

  ensureMutationBatch(
    workspaceId: WorkspaceId,
    input: EnsureMutationBatchInput,
  ): Promise<MutationBatchRecord> {
    return ctx.tx.runAtomic(() => ensureMutationBatchSync(ctx, workspaceId, input));
  },

  getMutationBatchById(
    workspaceId: WorkspaceId,
    batchId: AuditBatchId | string,
  ): Promise<MutationBatchRecord | null> {
    return syncToPromise(() => {
      const row = ctx.db
        .select()
        .from(mutationBatches)
        .where(and(eq(mutationBatches.workspaceId, workspaceId), eq(mutationBatches.id, batchId)))
        .get();
      return row ? mapMutationBatchRow(row) : null;
    });
  },

  listMutationBatches(
    workspaceId: WorkspaceId,
    options?: { readonly limit?: number | undefined; readonly offset?: number | undefined },
  ): Promise<readonly MutationBatchRecord[]> {
    return syncToPromise(() => {
      const limit = Math.min(Math.max(options?.limit ?? 50, 1), 200);
      const offset = Math.max(options?.offset ?? 0, 0);
      const rows = ctx.db
        .select()
        .from(mutationBatches)
        .where(eq(mutationBatches.workspaceId, workspaceId))
        .orderBy(desc(mutationBatches.updatedAt), desc(sql`rowid`))
        .limit(limit)
        .offset(offset)
        .all();
      return rows.map(mapMutationBatchRow);
    });
  },

  markMutationBatchReversed(
    workspaceId: WorkspaceId,
    batchId: AuditBatchId | string,
    reversedByAuditId: AuditLogId | string,
    status: MutationBatchStatus = MUTATION_BATCH_STATUSES.byKey.RolledBack,
  ): Promise<void> {
    return ctx.tx.runAtomic(() => {
      ctx.db
        .update(mutationBatches)
        .set({
          status,
          reversedByAuditId,
          updatedAt: nowIso(),
        })
        .where(and(eq(mutationBatches.workspaceId, workspaceId), eq(mutationBatches.id, batchId)))
        .run();
    });
  },
  };
}
