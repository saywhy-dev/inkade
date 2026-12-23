import { and, desc, eq, isNotNull, isNull, lte } from "drizzle-orm";
import { ADE_THREAD_STATUSES, agentActivityItemSchema, asSpaceId, CORE_ENTITY_TYPES, createId, DEFAULT_HOST_KIND, ID_PREFIXES, InkadeError, isPendingExternalThreadId, parseJsonWithSchema, PENDING_THREAD_PREFIX, type AdeThreadBinding, type AdeThreadStatus, type AgentActivityItem, type ApiTokenId, type ClaimThreadBindingInput, type CreateThreadBindingInput, type OpenEntityType, type SyncChangelogOp, type SyncEntityType, type ThreadBindingId, type UpdateThreadBindingInput, type WorkspaceId } from "@inkade/core";
import { adeThreadBindings, objects, outlineNodes } from "../../../../schema/sqlite.ts";
import type { ListThreadBindingsOptions } from "../object.store.ts";
import { escapeSqlLike, loadThreadTokenScopeSummariesSync, nowIso, syncToPromise, type SqliteRepoContext } from "../../helpers/index.ts";
import { mapThreadBindingRow } from "../../mappers/automation.ts";
import { recordSyncChangeSync } from "../../sync-tracker.ts";

const activityArraySchema = agentActivityItemSchema.array();

function resolveSyncScopeRootSync(
  ctx: SqliteRepoContext,
  targetType: OpenEntityType,
  targetId: string,
): { readonly scopeRootType: SyncEntityType; readonly scopeRootId: string } {
  if (targetType === CORE_ENTITY_TYPES.byKey.EntityPropertyIndex) return { scopeRootType: CORE_ENTITY_TYPES.byKey.Document, scopeRootId: targetId };
  if (targetType === CORE_ENTITY_TYPES.byKey.OutlineNode) {
    const node = ctx.db.select({ documentId: outlineNodes.documentId }).from(outlineNodes).where(eq(outlineNodes.id, targetId)).get();
    if (node) return { scopeRootType: CORE_ENTITY_TYPES.byKey.Document, scopeRootId: node.documentId };
  }
  return { scopeRootType: targetType as SyncEntityType, scopeRootId: targetId };
}

function emitBindingSync(
  ctx: SqliteRepoContext, workspaceId: string,
  row: { id: string; spaceId: string; targetType: OpenEntityType; targetId: string },
  op: SyncChangelogOp, ts: string,
): void {
  const scopeRoot = resolveSyncScopeRootSync(ctx, row.targetType, row.targetId);
  recordSyncChangeSync(ctx.sqlite, workspaceId, [{
    entityType: CORE_ENTITY_TYPES.byKey.ThreadBinding,
    entityId: row.id,
    op,
    scopeRootType: scopeRoot.scopeRootType,
    scopeRootId: scopeRoot.scopeRootId,
    spaceId: asSpaceId(row.spaceId),
    occurredAt: ts,
  }], ts);
}

function resolveNextRunningSince(
  nextStatus: AdeThreadStatus, explicitRunningSince: string | null | undefined,
  prevStatus: AdeThreadStatus, prevRunningSince: string | null, fallbackTs: string,
): string | null {
  if (nextStatus !== ADE_THREAD_STATUSES.byKey.Running) return null;
  if (explicitRunningSince !== undefined) return explicitRunningSince ?? fallbackTs;
  return prevStatus === ADE_THREAD_STATUSES.byKey.Running ? (prevRunningSince ?? fallbackTs) : fallbackTs;
}

function serializeOptionalJson(val: unknown, prev: string | null): string | null {
  if (val === undefined) return prev;
  return val ? JSON.stringify(val) : null;
}

function requireBindingRowSync(ctx: SqliteRepoContext, workspaceId: string, bindingId: string) {
  const row = ctx.db.select().from(adeThreadBindings)
    .where(and(eq(adeThreadBindings.workspaceId, workspaceId), eq(adeThreadBindings.id, bindingId))).get();
  if (!row) throw new InkadeError("NOT_FOUND", `Thread binding "${bindingId}" not found`);
  return row;
}

function mapBindingRowSync(
  ctx: SqliteRepoContext,
  row: typeof adeThreadBindings.$inferSelect,
): AdeThreadBinding {
  const summaries = loadThreadTokenScopeSummariesSync(ctx.db, row.workspaceId, [row.createdByTokenId]);
  return mapThreadBindingRow(row, summaries);
}

interface UpsertThreadBindingOptions {
  readonly id?: ThreadBindingId | undefined;
  readonly createdByTokenId?: ApiTokenId | null | undefined;
}

function resolveUpsertSpaceIdSync(
  ctx: SqliteRepoContext,
  workspaceId: WorkspaceId,
  input: CreateThreadBindingInput,
) {
  const root = ctx.db.select({ spaceId: objects.spaceId, trashedAt: objects.trashedAt })
    .from(objects).where(and(
      eq(objects.workspaceId, workspaceId),
      eq(objects.typeId, input.target.entityType),
      eq(objects.id, input.target.entityId),
    )).get();
  if (!root || root.trashedAt !== null) {
    throw new InkadeError("NOT_FOUND", `Target entity ${input.target.entityType} "${input.target.entityId}" not found`);
  }
  const spaceId = input.spaceId ?? root.spaceId;
  if (!spaceId) throw new InkadeError("VALIDATION_ERROR", "Thread binding requires a valid spaceId");
  return spaceId;
}

function resolveExistingBindingForUpsertSync(
  ctx: SqliteRepoContext,
  workspaceId: WorkspaceId,
  adeKind: string,
  externalThreadId: string,
  bindingId: ThreadBindingId | undefined,
): typeof adeThreadBindings.$inferSelect | undefined {
  const byExternal = ctx.db.select().from(adeThreadBindings).where(
    and(eq(adeThreadBindings.workspaceId, workspaceId), eq(adeThreadBindings.adeKind, adeKind), eq(adeThreadBindings.externalThreadId, externalThreadId)),
  ).get();
  if (bindingId && byExternal && byExternal.id !== bindingId) {
    throw new InkadeError(
      "CONFLICT",
      `External thread "${externalThreadId}" is already bound to "${byExternal.id}"`,
    );
  }
  const byId = bindingId
    ? ctx.db.select().from(adeThreadBindings).where(eq(adeThreadBindings.id, bindingId)).get()
    : undefined;
  if (byId && byId.workspaceId !== workspaceId) {
    throw new InkadeError("FORBIDDEN", `Thread binding "${bindingId}" belongs to another workspace`);
  }
  return byExternal ?? byId;
}

function applyExistingBindingUpsertSync(
  ctx: SqliteRepoContext,
  workspaceId: WorkspaceId,
  existing: typeof adeThreadBindings.$inferSelect,
  spaceId: typeof adeThreadBindings.$inferSelect["spaceId"],
  adeKind: string,
  input: CreateThreadBindingInput,
  ts: string,
): AdeThreadBinding {
  const nextStatus = input.status ?? existing.status;
  ctx.db.update(adeThreadBindings).set({
    spaceId,
    targetType: input.target.entityType,
    targetId: input.target.entityId,
    anchorJson: serializeOptionalJson(input.anchor, existing.anchorJson),
    adeKind,
    externalWorkspaceId: input.externalWorkspaceId !== undefined ? input.externalWorkspaceId : existing.externalWorkspaceId,
    externalThreadId: input.externalThreadId,
    deepLink: input.deepLink !== undefined ? input.deepLink : existing.deepLink,
    title: input.title,
    status: nextStatus,
    runningSince: resolveNextRunningSince(nextStatus, input.runningSince, existing.status, existing.runningSince, ts),
    lastSummary: input.lastSummary !== undefined ? input.lastSummary : existing.lastSummary,
    unreadResult: input.unreadResult ?? existing.unreadResult,
    lastSyncedAt: ts,
    parentBindingId: input.parentBindingId !== undefined ? input.parentBindingId : existing.parentBindingId,
    progressStepsJson: input.progressSteps !== undefined ? JSON.stringify(input.progressSteps) : existing.progressStepsJson,
    activitiesJson: input.activities !== undefined ? JSON.stringify(input.activities) : existing.activitiesJson,
    pendingApprovalJson: serializeOptionalJson(input.pendingApproval, existing.pendingApprovalJson),
    steeringQueueJson: input.steeringQueue !== undefined ? JSON.stringify(input.steeringQueue) : existing.steeringQueueJson,
    leaseExpiresAt: input.leaseExpiresAt !== undefined ? input.leaseExpiresAt : existing.leaseExpiresAt,
    releasedAt: null,
  }).where(eq(adeThreadBindings.id, existing.id)).run();
  const refreshed = requireBindingRowSync(ctx, workspaceId, existing.id);
  emitBindingSync(ctx, workspaceId, refreshed, "put", ts);
  return mapBindingRowSync(ctx, refreshed);
}

function insertNewBindingUpsertSync(
  ctx: SqliteRepoContext,
  workspaceId: WorkspaceId,
  spaceId: typeof adeThreadBindings.$inferSelect["spaceId"],
  adeKind: string,
  input: CreateThreadBindingInput,
  options: UpsertThreadBindingOptions | undefined,
  ts: string,
): AdeThreadBinding {
  const initialStatus = input.status ?? "queued";
  const row: typeof adeThreadBindings.$inferSelect = {
    id: options?.id ?? createId(ID_PREFIXES.threadBinding),
    workspaceId, spaceId,
    targetType: input.target.entityType, targetId: input.target.entityId,
    anchorJson: input.anchor ? JSON.stringify(input.anchor) : null,
    adeKind, externalWorkspaceId: input.externalWorkspaceId ?? null,
    externalThreadId: input.externalThreadId, deepLink: input.deepLink ?? null,
    title: input.title, status: initialStatus, lastSummary: input.lastSummary ?? null,
    unreadResult: input.unreadResult ?? false, lastSyncedAt: ts, createdAt: ts,
    createdByTokenId: options?.createdByTokenId ?? null,
    runningSince: initialStatus === ADE_THREAD_STATUSES.byKey.Running ? (input.runningSince ?? ts) : null,
    parentBindingId: input.parentBindingId ?? null,
    progressStepsJson: input.progressSteps ? JSON.stringify(input.progressSteps) : null,
    activitiesJson: JSON.stringify(input.activities ?? []),
    pendingApprovalJson: input.pendingApproval ? JSON.stringify(input.pendingApproval) : null,
    steeringQueueJson: input.steeringQueue ? JSON.stringify(input.steeringQueue) : null,
    lastAckAt: null, cancelRequestedAt: null,
    leaseExpiresAt: input.leaseExpiresAt ?? null, releasedAt: null,
  };
  ctx.db.insert(adeThreadBindings).values(row).run();
  emitBindingSync(ctx, workspaceId, row, "put", ts);
  return mapBindingRowSync(ctx, row);
}

export function createThreadBindingStore(ctx: SqliteRepoContext) {
  return {
    listThreadBindings(workspaceId: WorkspaceId, options?: ListThreadBindingsOptions): Promise<readonly AdeThreadBinding[]> {
      return syncToPromise(() => {
        const conds = [eq(adeThreadBindings.workspaceId, workspaceId)];
        if (options?.targetType) conds.push(eq(adeThreadBindings.targetType, options.targetType));
        if (options?.targetId) conds.push(eq(adeThreadBindings.targetId, options.targetId));
        if (options?.spaceId) conds.push(eq(adeThreadBindings.spaceId, options.spaceId));
        if (options?.status) conds.push(eq(adeThreadBindings.status, options.status));
        if (!options?.includeReleased) conds.push(isNull(adeThreadBindings.releasedAt));
        const rows = ctx.db.select().from(adeThreadBindings).where(and(...conds))
          .orderBy(desc(adeThreadBindings.lastSyncedAt)).all();
        const summaries = loadThreadTokenScopeSummariesSync(
          ctx.db,
          workspaceId,
          rows.map((row) => row.createdByTokenId),
        );
        return rows.map((row) => mapThreadBindingRow(row, summaries));
      });
    },

    getThreadBindingById(workspaceId: WorkspaceId, bindingId: ThreadBindingId): Promise<AdeThreadBinding | null> {
      return syncToPromise(() => {
        const row = ctx.db.select().from(adeThreadBindings)
          .where(and(eq(adeThreadBindings.workspaceId, workspaceId), eq(adeThreadBindings.id, bindingId))).get();
        return row ? mapBindingRowSync(ctx, row) : null;
      });
    },

    getThreadBindingByExternal(workspaceId: WorkspaceId, adeKind: string, externalThreadId: string): Promise<AdeThreadBinding | null> {
      return syncToPromise(() => {
        const row = ctx.db.select().from(adeThreadBindings).where(
          and(eq(adeThreadBindings.workspaceId, workspaceId), eq(adeThreadBindings.adeKind, adeKind), eq(adeThreadBindings.externalThreadId, externalThreadId)),
        ).get();
        return row ? mapBindingRowSync(ctx, row) : null;
      });
    },

    upsertThreadBinding(
      workspaceId: WorkspaceId,
      input: CreateThreadBindingInput,
      options?: UpsertThreadBindingOptions,
    ): Promise<AdeThreadBinding> {
      return ctx.tx.runAtomic(() => {
        const spaceId = resolveUpsertSpaceIdSync(ctx, workspaceId, input);
        const adeKind = input.adeKind ?? DEFAULT_HOST_KIND;
        const existing = resolveExistingBindingForUpsertSync(
          ctx,
          workspaceId,
          adeKind,
          input.externalThreadId,
          options?.id,
        );
        const ts = nowIso();
        if (existing) {
          return applyExistingBindingUpsertSync(ctx, workspaceId, existing, spaceId, adeKind, input, ts);
        }
        return insertNewBindingUpsertSync(ctx, workspaceId, spaceId, adeKind, input, options, ts);
      });
    },

    updateThreadBinding(workspaceId: WorkspaceId, bindingId: ThreadBindingId, input: UpdateThreadBindingInput): Promise<AdeThreadBinding> {
      return ctx.tx.runAtomic(() => {
        const current = requireBindingRowSync(ctx, workspaceId, bindingId);
        const ts = input.lastSyncedAt ?? nowIso();
        const nextStatus = input.status ?? current.status;
        let nextActivitiesJson = current.activitiesJson;
        if (input.activities !== undefined) {
          nextActivitiesJson = JSON.stringify(input.activities);
        } else if (input.appendActivity) {
          const list = parseJsonWithSchema(current.activitiesJson, activityArraySchema, []);
          nextActivitiesJson = JSON.stringify([...list, input.appendActivity]);
        }
        ctx.db.update(adeThreadBindings).set({
          title: input.title ?? current.title,
          status: nextStatus,
          runningSince: resolveNextRunningSince(nextStatus, input.runningSince, current.status, current.runningSince, ts),
          deepLink: input.deepLink !== undefined ? input.deepLink : current.deepLink,
          lastSummary: input.lastSummary !== undefined ? input.lastSummary : current.lastSummary,
          unreadResult: input.unreadResult ?? current.unreadResult,
          lastSyncedAt: ts,
          parentBindingId: input.parentBindingId !== undefined ? input.parentBindingId : current.parentBindingId,
          progressStepsJson: input.progressSteps !== undefined ? JSON.stringify(input.progressSteps) : current.progressStepsJson,
          activitiesJson: nextActivitiesJson,
          pendingApprovalJson: serializeOptionalJson(input.pendingApproval, current.pendingApprovalJson),
          steeringQueueJson: input.steeringQueue !== undefined ? JSON.stringify(input.steeringQueue) : current.steeringQueueJson,
          lastAckAt: input.lastAckAt !== undefined ? input.lastAckAt : current.lastAckAt,
          cancelRequestedAt: input.cancelRequestedAt !== undefined ? input.cancelRequestedAt : current.cancelRequestedAt,
          leaseExpiresAt: input.leaseExpiresAt !== undefined ? input.leaseExpiresAt : current.leaseExpiresAt,
          releasedAt: input.releasedAt !== undefined ? input.releasedAt : current.releasedAt,
        }).where(eq(adeThreadBindings.id, bindingId)).run();
        const updated = requireBindingRowSync(ctx, workspaceId, bindingId);
        emitBindingSync(ctx, workspaceId, updated, "put", ts);
        return mapBindingRowSync(ctx, updated);
      });
    },

    appendThreadActivity(workspaceId: WorkspaceId, bindingId: ThreadBindingId, activity: AgentActivityItem): Promise<AdeThreadBinding> {
      return this.updateThreadBinding(workspaceId, bindingId, { appendActivity: activity });
    },

    claimThreadBinding(workspaceId: WorkspaceId, bindingId: ThreadBindingId, input: ClaimThreadBindingInput): Promise<AdeThreadBinding> {
      return ctx.tx.runAtomic(() => {
        const current = requireBindingRowSync(ctx, workspaceId, bindingId);
        if (!isPendingExternalThreadId(current.externalThreadId)) {
        throw new InkadeError("CONFLICT", `Thread binding "${bindingId}" has already been claimed (${current.externalThreadId})`);
        }
        const targetAdeKind = input.adeKind ?? current.adeKind;
        const dup = ctx.db.select({ id: adeThreadBindings.id }).from(adeThreadBindings).where(
          and(eq(adeThreadBindings.workspaceId, workspaceId), eq(adeThreadBindings.adeKind, targetAdeKind), eq(adeThreadBindings.externalThreadId, input.externalThreadId)),
        ).get();
        if (dup && dup.id !== bindingId) {
        throw new InkadeError("CONFLICT", `External thread "${input.externalThreadId}" is already bound`);
        }
        const ts = nowIso();
        const targetStatus = input.status ?? "running";
        const res = ctx.sqlite.query(
        `UPDATE ade_thread_bindings
         SET ade_kind = ?, external_thread_id = ?,
             external_workspace_id = COALESCE(?, external_workspace_id),
             deep_link = COALESCE(?, deep_link), status = COALESCE(?, status),
             last_summary = COALESCE(?, last_summary), last_synced_at = ?,
             running_since = CASE WHEN COALESCE(?, status) = 'running' THEN COALESCE(running_since, ?) ELSE NULL END
         WHERE id = ? AND workspace_id = ? AND external_thread_id LIKE ? ESCAPE '\\'`,
        ).run(
          targetAdeKind, input.externalThreadId, input.externalWorkspaceId ?? null, input.deepLink ?? null,
          targetStatus, input.lastSummary ?? null, ts, targetStatus, ts,
        bindingId, workspaceId, `${escapeSqlLike(PENDING_THREAD_PREFIX)}%`,
        );
      if (res.changes !== 1) throw new InkadeError("CONFLICT", `Thread binding "${bindingId}" was claimed concurrently`);
        const updated = requireBindingRowSync(ctx, workspaceId, bindingId);
        emitBindingSync(ctx, workspaceId, updated, "put", ts);
        return mapBindingRowSync(ctx, updated);
      });
    },

    releaseThreadBinding(workspaceId: WorkspaceId, bindingId: ThreadBindingId, releasedAt?: string): Promise<AdeThreadBinding> {
      return ctx.tx.runAtomic(() => {
        requireBindingRowSync(ctx, workspaceId, bindingId);
        const ts = releasedAt ?? nowIso();
        ctx.db.update(adeThreadBindings).set({ releasedAt: ts, leaseExpiresAt: null, lastSyncedAt: ts })
          .where(and(eq(adeThreadBindings.workspaceId, workspaceId), eq(adeThreadBindings.id, bindingId))).run();
        const updated = requireBindingRowSync(ctx, workspaceId, bindingId);
        emitBindingSync(ctx, workspaceId, updated, "put", ts);
        return mapBindingRowSync(ctx, updated);
      });
    },

    listExpiredLeaseBindings(workspaceId: WorkspaceId, asOfIso: string): Promise<readonly AdeThreadBinding[]> {
      return syncToPromise(() =>
        ctx.db.select().from(adeThreadBindings).where(
          and(
            eq(adeThreadBindings.workspaceId, workspaceId),
            isNull(adeThreadBindings.releasedAt),
            isNotNull(adeThreadBindings.leaseExpiresAt),
            lte(adeThreadBindings.leaseExpiresAt, asOfIso),
          ),
        ).all().map((row) => mapBindingRowSync(ctx, row)),
      );
    },

    listCancelTimedOutBindings(workspaceId: WorkspaceId, beforeCancelRequestedAtIso: string): Promise<readonly AdeThreadBinding[]> {
      return syncToPromise(() =>
        ctx.db.select().from(adeThreadBindings).where(
          and(
            eq(adeThreadBindings.workspaceId, workspaceId),
            isNull(adeThreadBindings.releasedAt),
            isNotNull(adeThreadBindings.cancelRequestedAt),
            lte(adeThreadBindings.cancelRequestedAt, beforeCancelRequestedAtIso),
          ),
        ).all().map((row) => mapBindingRowSync(ctx, row)),
      );
    },

    deleteThreadBinding(workspaceId: WorkspaceId, bindingId: ThreadBindingId): Promise<void> {
      return ctx.tx.runAtomic(() => {
        const existing = requireBindingRowSync(ctx, workspaceId, bindingId);
        ctx.db.delete(adeThreadBindings).where(eq(adeThreadBindings.id, bindingId)).run();
        emitBindingSync(ctx, workspaceId, existing, "del", nowIso());
      });
    }
  };
}
