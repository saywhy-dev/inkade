import { and, asc, eq, inArray } from "drizzle-orm";
import { asSpaceId, CORE_ENTITY_TYPES, createId, ID_PREFIXES, InkadeError, type EntityLinkReanchorStatus, type EntityLinkRecord, type EntityRef, type LinkId, type OpenEntityType, type SpaceId, type SyncChangelogOp, type WorkspaceId, ENTITY_LINK_REANCHOR_STATUSES, ENTITY_LINK_RELATION_KINDS, SYNC_CHANGELOG_OPS } from "@inkade/core";
import { entityLinks, objects } from "../../../../schema/sqlite.ts";
import type { CreateEntityLinkRepoInput, EntityLinkEdge, ListEntityLinksOptions, UpdateEntityLinkRepoInput } from "../object.store.ts";
import type { SyncChangeRecordInput } from "../sync-audit/types.ts";
import { nowIso, syncToPromise, type SqliteRepoContext } from "../../helpers/common.ts";
import { resolveSameSpacePendingLinksSync, syncOutgoingEntityLinksSync } from "../../helpers/links.ts";
import { mapEntityLinkRow } from "../../mappers/entities.ts";
import { buildSqlEntityScopePushdown, type EntityScopePushdownFilter } from "../../scope-pushdown.ts";
import { recordSyncChangeSync } from "../../sync-tracker.ts";

const LINK_SELECT_ALIASES = `
  el.id, el.workspace_id AS workspaceId, el.src_type AS srcType, el.src_id AS srcId,
  el.src_space_id AS srcSpaceId, el.dst_type AS dstType, el.dst_id AS dstId,
  el.dst_space_id AS dstSpaceId, el.dst_unresolved_key AS dstUnresolvedKey,
  el.relation_kind AS relationKind, el.anchor_json AS anchorJson,
  el.reanchor_status AS reanchorStatus, el.version,
  el.created_at AS createdAt, el.updated_at AS updatedAt
`;

function toSyncScopeRootType(entityType: OpenEntityType): OpenEntityType | null {
  return entityType === CORE_ENTITY_TYPES.byKey.EntityPropertyIndex ? null : entityType;
}

function appendDestinationScope(whereClauses: string[], params: Array<string | number>, scope: EntityScopePushdownFilter): void {
  const dstClauses: string[] = [];
  const dstParams: Array<string | number> = [];
  const ok = buildSqlEntityScopePushdown(
    dstClauses,
    dstParams,
    ["*"],
    { spaceId: scope.spaceId, spaceIds: scope.spaceIds, allowedEntityTypes: scope.allowedEntityTypes, tagAllowlist: scope.tagAllowlist, allowedTrustTiers: scope.allowedTrustTiers, includeSystem: scope.includeSystem, visibility: scope.visibility },
    { workspaceIdExpr: "el.workspace_id", entityIdExpr: "el.dst_id", spaceIdCol: "el.dst_space_id", entityTypeCol: "el.dst_type", trustTierCol: "er_dst.trust_tier", visibilityCol: "er_dst.visibility" },
  );
  if (!ok) {
    whereClauses.push("el.dst_id IS NULL");
  } else if (dstClauses.length > 0) {
    whereClauses.push(`(el.dst_id IS NULL OR (${dstClauses.join(" AND ")}))`);
    params.push(...dstParams);
  }
}

export function createEntityLinkStore(ctx: SqliteRepoContext) {
  return {

    listLinks(workspaceId: WorkspaceId, options: ListEntityLinksOptions = {}): Promise<readonly EntityLinkRecord[]> {
      return syncToPromise(() => queryLinksWithScope(ctx, workspaceId, options));
    },

    listBacklinks(workspaceId: WorkspaceId, dstType: OpenEntityType, dstId: string, scope?: EntityScopePushdownFilter): Promise<readonly EntityLinkRecord[]> {
      return syncToPromise(() => queryLinksWithScope(ctx, workspaceId, { dstType, dstId, includeUnresolved: false, scope, limit: 500 }));
    },

    listOutgoingLinks(workspaceId: WorkspaceId, srcType: OpenEntityType, srcId: string): Promise<readonly EntityLinkRecord[]> {
      return syncToPromise(() =>
        ctx.db
          .select()
          .from(entityLinks)
          .where(and(eq(entityLinks.workspaceId, workspaceId), eq(entityLinks.srcType, srcType), eq(entityLinks.srcId, srcId)))
          .orderBy(asc(entityLinks.createdAt), asc(entityLinks.id))
          .all()
          .map(mapEntityLinkRow),
      );
    },

    listWorkspaceEdges(workspaceId: WorkspaceId, scope?: EntityScopePushdownFilter): Promise<readonly EntityLinkEdge[]> {
      return syncToPromise(() =>
        queryLinksWithScope(ctx, workspaceId, { includeUnresolved: false, scope, limit: 1000 })
          .filter((l): l is EntityLinkRecord & { dstId: string; dstSpaceId: SpaceId } => l.dstId !== null && l.dstSpaceId !== null)
          .map((l) => ({ srcType: l.srcType, srcId: l.srcId, srcSpaceId: l.srcSpaceId, dstType: l.dstType, dstId: l.dstId, dstSpaceId: l.dstSpaceId, relationKind: l.relationKind, anchor: l.anchor })),
      );
    },

    getLinkById(workspaceId: WorkspaceId, linkId: LinkId): Promise<EntityLinkRecord | null> {
      return syncToPromise(() => {
        const row = ctx.db.select().from(entityLinks).where(and(eq(entityLinks.workspaceId, workspaceId), eq(entityLinks.id, linkId))).get();
        return row ? mapEntityLinkRow(row) : null;
      });
    },

    createLink(workspaceId: WorkspaceId, input: CreateEntityLinkRepoInput): Promise<EntityLinkRecord> {
      return ctx.tx.runAtomic(() => {
        const ts = nowIso();
        const dstId = input.dstId ?? null;
        const inserted: typeof entityLinks.$inferSelect = {
          id: input.id ?? createId(ID_PREFIXES.link),
          workspaceId,
          srcType: input.srcType,
          srcId: input.srcId,
          srcSpaceId: input.srcSpaceId,
          dstType: input.dstType,
          dstId,
          dstSpaceId: input.dstSpaceId !== undefined ? input.dstSpaceId : lookupTargetSpaceId(ctx, workspaceId, input.dstType, dstId),
          dstUnresolvedKey: input.dstUnresolvedKey ?? null,
          relationKind: input.relationKind ?? "relates_to",
          anchorJson: input.anchor ? JSON.stringify(input.anchor) : null,
          reanchorStatus: ENTITY_LINK_REANCHOR_STATUSES.byKey.Anchored,
          version: 1,
          createdAt: ts,
          updatedAt: ts,
        };
        ctx.db.insert(entityLinks).values(inserted).run();
        emitLinkSync(ctx, workspaceId, "put", { ...inserted, dstType: inserted.dstType }, ts);
        return mapEntityLinkRow(inserted);
      });
    },

    updateLink(workspaceId: WorkspaceId, linkId: LinkId, input: UpdateEntityLinkRepoInput): Promise<EntityLinkRecord> {
      return ctx.tx.runAtomic(() => {
        const existing = ctx.db.select().from(entityLinks).where(and(eq(entityLinks.workspaceId, workspaceId), eq(entityLinks.id, linkId))).get();
      if (!existing) throw new InkadeError("NOT_FOUND", `Entity link "${linkId}" not found`);
        if (input.expectedVersion !== undefined && existing.version !== input.expectedVersion) {
        throw new InkadeError("VERSION_CONFLICT", `Entity link "${linkId}" version mismatch: expected ${input.expectedVersion}, got ${existing.version}`);
        }

        const nextDstId = input.dstId !== undefined ? input.dstId : existing.dstId;
        const nextDstType = input.dstType ?? existing.dstType;
        const nextDstSpaceId =
          input.dstSpaceId !== undefined
            ? input.dstSpaceId
            : input.dstId !== undefined || input.dstType !== undefined
              ? lookupTargetSpaceId(ctx, workspaceId, nextDstType, nextDstId)
              : existing.dstSpaceId;
        const ts = nowIso();
        const updated = ctx.db
          .update(entityLinks)
          .set({
            dstType: nextDstType,
            dstId: nextDstId,
            dstSpaceId: nextDstSpaceId,
            dstUnresolvedKey: input.dstUnresolvedKey !== undefined ? input.dstUnresolvedKey : existing.dstUnresolvedKey,
            relationKind: input.relationKind ?? existing.relationKind,
            anchorJson: input.anchor === undefined ? existing.anchorJson : input.anchor ? JSON.stringify(input.anchor) : null,
            reanchorStatus: input.reanchorStatus ?? existing.reanchorStatus,
            version: existing.version + 1,
            updatedAt: ts,
          })
          .where(and(eq(entityLinks.workspaceId, workspaceId), eq(entityLinks.id, linkId), eq(entityLinks.version, existing.version)))
          .returning()
          .get();
      if (!updated) throw new InkadeError("VERSION_CONFLICT", `Concurrent update conflict on link "${linkId}"`);
        emitLinkSync(ctx, workspaceId, "put", { ...updated, dstType: updated.dstType }, ts);
        return mapEntityLinkRow(updated);
      });
    },

    deleteLink(workspaceId: WorkspaceId, linkId: LinkId): Promise<void> {
      return ctx.tx.runAtomic(() => {
        const existing = ctx.db.delete(entityLinks).where(and(eq(entityLinks.workspaceId, workspaceId), eq(entityLinks.id, linkId))).returning().get();
      if (!existing) throw new InkadeError("NOT_FOUND", `Entity link "${linkId}" not found`);
        emitLinkSync(ctx, workspaceId, "del", { ...existing, dstType: existing.dstType }, nowIso());
      });
    },

    syncOutgoingEntityLinks(
      workspaceId: WorkspaceId,
      src: EntityRef,
      srcSpaceId: SpaceId,
      markdown: string,
      options?: { readonly allowCrossSpace?: boolean | undefined },
    ): Promise<void> {
      return ctx.tx.runAtomic(() => {
        const baseCond = and(eq(entityLinks.workspaceId, workspaceId), eq(entityLinks.srcType, src.entityType), eq(entityLinks.srcId, src.entityId), eq(entityLinks.relationKind, "wikilink"));
        const beforeRows = ctx.db
          .select({ id: entityLinks.id, srcSpaceId: entityLinks.srcSpaceId, version: entityLinks.version })
          .from(entityLinks)
          .where(baseCond)
          .all();

        syncOutgoingEntityLinksSync(ctx.sqlite, ctx.db, {
          workspaceId,
          srcType: src.entityType,
          srcId: src.entityId,
          srcSpaceId,
          relationKind: ENTITY_LINK_RELATION_KINDS.byKey.Wikilink,
          markdown,
          allowCrossSpace: options?.allowCrossSpace,
        });

        const afterRows = ctx.db
          .select({ id: entityLinks.id, srcSpaceId: entityLinks.srcSpaceId, version: entityLinks.version })
          .from(entityLinks)
          .where(baseCond)
          .all();
        const scopeRootType = toSyncScopeRootType(src.entityType);
        if (!scopeRootType) return;

        const ts = nowIso();
        const toEntry = (op: SyncChangelogOp, row: { readonly id: string; readonly srcSpaceId: string }): SyncChangeRecordInput => ({
          entityType: CORE_ENTITY_TYPES.byKey.EntityLink,
          entityId: row.id,
          op,
          scopeRootType,
          scopeRootId: src.entityId,
          spaceId: asSpaceId(row.srcSpaceId),
          entitySubtype: "wikilink",
          occurredAt: ts,
        });
        const beforeById = new Map(beforeRows.map((row) => [row.id, row] as const));
        const afterById = new Map(afterRows.map((row) => [row.id, row] as const));
        const entries: SyncChangeRecordInput[] = [];
        for (const row of beforeRows) {
          if (!afterById.has(row.id)) entries.push(toEntry("del", row));
        }
        for (const row of afterRows) {
          const before = beforeById.get(row.id);
          if (!before || before.version !== row.version || before.srcSpaceId !== row.srcSpaceId) {
            entries.push(toEntry("put", row));
          }
        }
        if (entries.length > 0) recordSyncChangeSync(ctx.sqlite, workspaceId, entries, ts);
      });
    },

    resolveSameSpacePendingLinks(
      workspaceId: WorkspaceId,
      targetDoc: { readonly id: string; readonly spaceId: SpaceId; readonly slug: string; readonly title: string },
    ): Promise<readonly EntityLinkRecord[]> {
      return ctx.tx.runAtomic(() => {
        const updatedMeta = resolveSameSpacePendingLinksSync(ctx.sqlite, workspaceId, targetDoc);
        if (updatedMeta.length === 0) return [];
        const rows = ctx.db
          .select()
          .from(entityLinks)
          .where(and(eq(entityLinks.workspaceId, workspaceId), inArray(entityLinks.id, updatedMeta.map((i) => i.id))))
          .all();

        const ts = nowIso();
        const syncEntries: SyncChangeRecordInput[] = [];
        for (const item of updatedMeta) {
          const scopeRootType = toSyncScopeRootType(item.srcType);
          if (!scopeRootType) continue;
          syncEntries.push({ entityType: CORE_ENTITY_TYPES.byKey.EntityLink, entityId: item.id, op: SYNC_CHANGELOG_OPS.byKey.Put, scopeRootType, scopeRootId: item.srcId, spaceId: asSpaceId(item.srcSpaceId), occurredAt: ts });
        }
        if (syncEntries.length > 0) recordSyncChangeSync(ctx.sqlite, workspaceId, syncEntries, ts);
        return rows.map(mapEntityLinkRow);
      });
    },

    updateReanchorStatus(workspaceId: WorkspaceId, linkId: LinkId, status: EntityLinkReanchorStatus): Promise<EntityLinkRecord | null> {
      return ctx.tx.runAtomic(() => {
        const existing = ctx.db.select({ id: entityLinks.id, version: entityLinks.version }).from(entityLinks).where(and(eq(entityLinks.workspaceId, workspaceId), eq(entityLinks.id, linkId))).get();
        if (!existing) return null;
        const ts = nowIso();
        const updated = ctx.db
          .update(entityLinks)
          .set({ reanchorStatus: status, version: existing.version + 1, updatedAt: ts })
          .where(eq(entityLinks.id, linkId))
          .returning()
          .get();
        emitLinkSync(ctx, workspaceId, "put", { ...updated, dstType: updated.dstType }, ts);
        return mapEntityLinkRow(updated);
      });
    }
  };
}


function emitLinkSync(
  ctx: SqliteRepoContext,
  workspaceId: WorkspaceId,
  op: SyncChangelogOp,
  row: { readonly id: string; readonly srcType: OpenEntityType; readonly srcId: string; readonly srcSpaceId: string; readonly relationKind: string; readonly dstType?: OpenEntityType | undefined },
  ts: string,
): void {
  const scopeRootType = toSyncScopeRootType(row.srcType);
  if (!scopeRootType) return;
  recordSyncChangeSync(
    ctx.sqlite,
    workspaceId,
    [{ entityType: CORE_ENTITY_TYPES.byKey.EntityLink, entityId: row.id, op, scopeRootType, scopeRootId: row.srcId, spaceId: asSpaceId(row.srcSpaceId), entitySubtype: row.relationKind, occurredAt: ts }],
    ts,
);
}

function lookupTargetSpaceId(ctx: SqliteRepoContext, workspaceId: WorkspaceId, entityType: OpenEntityType, entityId: string | null | undefined): SpaceId | null {
  if (!entityId) return null;
  const root = ctx.db
    .select({ spaceId: objects.spaceId })
    .from(objects)
    .where(and(eq(objects.workspaceId, workspaceId), eq(objects.typeId, entityType), eq(objects.id, entityId)))
    .get();
  return root?.spaceId ? asSpaceId(root.spaceId) : null;
}

function queryLinksWithScope(ctx: SqliteRepoContext, workspaceId: WorkspaceId, options: ListEntityLinksOptions): readonly EntityLinkRecord[] {
  const scope = options.scope;
  const whereClauses: string[] = ["el.workspace_id = ?"];
  const params: Array<string | number> = [workspaceId];

  if (scope?.trashedOnly) whereClauses.push("er_src.trashed_at IS NOT NULL");
  else if (scope?.includeTrashed !== true) whereClauses.push("er_src.trashed_at IS NULL", "(el.dst_id IS NULL OR er_dst.trashed_at IS NULL)");

  const eqFilters: Array<readonly [string, string | undefined]> = [
    ["el.src_type = ?", options.srcType],
    ["el.src_id = ?", options.srcId],
    ["el.dst_type = ?", options.dstType],
    ["el.dst_id = ?", options.dstId],
    ["el.relation_kind = ?", options.relationKind],
  ];
  for (const [sqlCond, val] of eqFilters) {
    if (val) {
      whereClauses.push(sqlCond);
      params.push(val);
    }
  }
  if (options.includeUnresolved === false) whereClauses.push("el.dst_id IS NOT NULL");
  if (options.before) {
    whereClauses.push("(el.updated_at < ? OR (el.updated_at = ? AND el.id > ?))");
    params.push(options.before.updatedAt, options.before.updatedAt, options.before.id);
  }

  if (scope) {
    const srcOk = buildSqlEntityScopePushdown(
      whereClauses,
      params,
      options.srcType ? [options.srcType] : (["*"] as const),
      scope,
      { workspaceIdExpr: "el.workspace_id", entityIdExpr: "el.src_id", spaceIdCol: "el.src_space_id", entityTypeCol: "el.src_type", trustTierCol: "er_src.trust_tier", visibilityCol: "er_src.visibility" },
    );
    if (!srcOk) return [];
    appendDestinationScope(whereClauses, params, scope);
  }

  const limit = Math.max(1, Math.min(options.limit ?? 200, 1000));
  params.push(limit);

  return ctx.sqlite
    .query<typeof entityLinks.$inferSelect, Array<string | number>>(
      `SELECT ${LINK_SELECT_ALIASES}
       FROM entity_links el
       INNER JOIN objects er_src ON er_src.type_id = el.src_type AND er_src.id = el.src_id
       LEFT JOIN objects er_dst ON er_dst.type_id = el.dst_type AND er_dst.id = el.dst_id
       WHERE ${whereClauses.join(" AND ")}
       ORDER BY el.updated_at DESC, el.id ASC LIMIT ?`,
    )
    .all(...params)
    .map(mapEntityLinkRow);
}
