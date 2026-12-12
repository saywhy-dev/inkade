import { and, asc, eq, inArray } from "drizzle-orm";
import {
  asSpaceId,
  createId,
  ID_PREFIXES,
  InkadeError,
  type EntityLinkReanchorStatus,
  type EntityLinkRecord,
  type EntityRef,
  type EntityType,
  type LinkId,
  type SpaceId,
  type SyncEntityType,
  type WorkspaceId,
} from "@inkade/core";
import { entityLinks, entityRoots } from "../../schema/sqlite.ts";
import type {
  CreateEntityLinkRepoInput,
  EntityLinkEdge,
  EntityLinkRepo,
  ListEntityLinksOptions,
  UpdateEntityLinkRepoInput,
} from "../ports/entity.port.ts";
import type { SyncChangeRecordInput } from "../ports/sync.port.ts";
import {
  nowIso,
  resolveSameSpacePendingLinksSync,
  syncOutgoingEntityLinksSync,
  syncToPromise,
  type SqliteRepoContext,
} from "./helpers/index.ts";
import { mapEntityLinkRow } from "./mappers/entities.ts";
import { buildSqlEntityScopePushdown, type EntityScopePushdownFilter } from "./scope-pushdown.ts";
import { recordSyncChangeSync } from "./sync-tracker.ts";

const LINK_SELECT_ALIASES = `
  el.id, el.workspace_id AS workspaceId, el.src_type AS srcType, el.src_id AS srcId,
  el.src_space_id AS srcSpaceId, el.dst_type AS dstType, el.dst_id AS dstId,
  el.dst_space_id AS dstSpaceId, el.dst_unresolved_key AS dstUnresolvedKey,
  el.relation_kind AS relationKind, el.anchor_json AS anchorJson,
  el.reanchor_status AS reanchorStatus, el.version,
  el.created_at AS createdAt, el.updated_at AS updatedAt
`;

function toSyncScopeRootType(entityType: EntityType): SyncEntityType | null {
  return entityType === "entity_property_index" ? null : entityType;
}

function appendDestinationScope(whereClauses: string[], params: Array<string | number>, scope: EntityScopePushdownFilter): void {
  const dstClauses: string[] = [];
  const dstParams: Array<string | number> = [];
  const ok = buildSqlEntityScopePushdown(
    dstClauses,
    dstParams,
    ["*"],
    { spaceId: scope.spaceId, spaceIds: scope.spaceIds, allowedEntityTypes: scope.allowedEntityTypes, tagAllowlist: scope.tagAllowlist },
    { workspaceIdExpr: "el.workspace_id", entityIdExpr: "el.dst_id", spaceIdCol: "el.dst_space_id", entityTypeCol: "el.dst_type" },
  );
  if (!ok) {
    whereClauses.push("el.dst_id IS NULL");
  } else if (dstClauses.length > 0) {
    whereClauses.push(`(el.dst_id IS NULL OR (${dstClauses.join(" AND ")}))`);
    params.push(...dstParams);
  }
}

export class SqliteEntityLinkRepo implements EntityLinkRepo {
  constructor(private readonly ctx: SqliteRepoContext) {}

  private emitLinkSync(
    workspaceId: WorkspaceId,
    op: "put" | "del",
    row: { readonly id: string; readonly srcType: EntityType; readonly srcId: string; readonly srcSpaceId: string; readonly relationKind: string },
    ts: string,
  ): void {
    const scopeRootType = toSyncScopeRootType(row.srcType);
    if (!scopeRootType) return;
    recordSyncChangeSync(
      this.ctx.sqlite,
      workspaceId,
      [{ entityType: "entity_link", entityId: row.id, op, scopeRootType, scopeRootId: row.srcId, spaceId: asSpaceId(row.srcSpaceId), entitySubtype: row.relationKind, occurredAt: ts }],
      ts,
    );
  }

  private lookupTargetSpaceId(workspaceId: WorkspaceId, entityType: EntityType, entityId: string | null | undefined): SpaceId | null {
    if (!entityId) return null;
    const root = this.ctx.db
      .select({ spaceId: entityRoots.spaceId })
      .from(entityRoots)
      .where(and(eq(entityRoots.workspaceId, workspaceId), eq(entityRoots.entityType, entityType), eq(entityRoots.entityId, entityId)))
      .get();
    return root?.spaceId ? asSpaceId(root.spaceId) : null;
  }

  private queryLinksWithScope(workspaceId: WorkspaceId, options: ListEntityLinksOptions): readonly EntityLinkRecord[] {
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

    if (scope) {
      const srcOk = buildSqlEntityScopePushdown(
        whereClauses,
        params,
        options.srcType ? [options.srcType] : (["*"] as const),
        scope,
        { workspaceIdExpr: "el.workspace_id", entityIdExpr: "el.src_id", spaceIdCol: "el.src_space_id", entityTypeCol: "el.src_type" },
      );
      if (!srcOk) return [];
      appendDestinationScope(whereClauses, params, scope);
    }

    const limit = Math.max(1, Math.min(options.limit ?? 200, 1000));
    params.push(limit);

    return this.ctx.sqlite
      .query<typeof entityLinks.$inferSelect, Array<string | number>>(
        `SELECT ${LINK_SELECT_ALIASES}
         FROM entity_links el
         INNER JOIN entity_roots er_src ON er_src.entity_type = el.src_type AND er_src.entity_id = el.src_id
         LEFT JOIN entity_roots er_dst ON er_dst.entity_type = el.dst_type AND er_dst.entity_id = el.dst_id
         WHERE ${whereClauses.join(" AND ")}
         ORDER BY el.updated_at DESC, el.id ASC LIMIT ?`,
      )
      .all(...params)
      .map(mapEntityLinkRow);
  }

  listLinks(workspaceId: WorkspaceId, options: ListEntityLinksOptions = {}): Promise<readonly EntityLinkRecord[]> {
    return syncToPromise(() => this.queryLinksWithScope(workspaceId, options));
  }

  listBacklinks(workspaceId: WorkspaceId, dstType: EntityType, dstId: string, scope?: EntityScopePushdownFilter): Promise<readonly EntityLinkRecord[]> {
    return syncToPromise(() => this.queryLinksWithScope(workspaceId, { dstType, dstId, includeUnresolved: false, scope, limit: 500 }));
  }

  listOutgoingLinks(workspaceId: WorkspaceId, srcType: EntityType, srcId: string): Promise<readonly EntityLinkRecord[]> {
    return syncToPromise(() =>
      this.ctx.db
        .select()
        .from(entityLinks)
        .where(and(eq(entityLinks.workspaceId, workspaceId), eq(entityLinks.srcType, srcType), eq(entityLinks.srcId, srcId)))
        .orderBy(asc(entityLinks.createdAt), asc(entityLinks.id))
        .all()
        .map(mapEntityLinkRow),
    );
  }

  listWorkspaceEdges(workspaceId: WorkspaceId, scope?: EntityScopePushdownFilter): Promise<readonly EntityLinkEdge[]> {
    return syncToPromise(() =>
      this.queryLinksWithScope(workspaceId, { includeUnresolved: false, scope, limit: 1000 })
        .filter((l): l is EntityLinkRecord & { dstId: string; dstSpaceId: SpaceId } => l.dstId !== null && l.dstSpaceId !== null)
        .map((l) => ({ srcType: l.srcType, srcId: l.srcId, srcSpaceId: l.srcSpaceId, dstType: l.dstType, dstId: l.dstId, dstSpaceId: l.dstSpaceId, relationKind: l.relationKind })),
    );
  }

  getLinkById(workspaceId: WorkspaceId, linkId: LinkId): Promise<EntityLinkRecord | null> {
    return syncToPromise(() => {
      const row = this.ctx.db.select().from(entityLinks).where(and(eq(entityLinks.workspaceId, workspaceId), eq(entityLinks.id, linkId))).get();
      return row ? mapEntityLinkRow(row) : null;
    });
  }

  /**
   * When sync/migration pushes an authoritative `wikilink` row with an explicit ID after
   * `document.create` already auto-extracted the same markdown wikilink with a fresh random ID,
   * replace that un-logged derived row 1-for-1 instead of creating duplicate graph/checksum rows.
   */
  private consumeDerivedWikilinkDuplicate(
    workspaceId: WorkspaceId,
    inserted: typeof entityLinks.$inferSelect,
  ): void {
    const key = inserted.dstUnresolvedKey?.trim().toLowerCase() ?? null;
    const dup = this.ctx.sqlite
      .query<
        { id: string },
        [string, string, string, string, string, string | null, string | null, string | null, string | null, string | null]
      >(
        `SELECT el.id
           FROM entity_links el
          WHERE el.workspace_id = ?
            AND el.src_type = ?
            AND el.src_id = ?
            AND el.dst_type = ?
            AND el.relation_kind = 'wikilink'
            AND el.id != ?
            AND (
              (? IS NOT NULL AND lower(COALESCE(el.dst_unresolved_key, '')) = ?)
              OR (? IS NULL AND el.dst_id = ?)
            )
            AND NOT EXISTS (
              SELECT 1 FROM sync_changelog sc
               WHERE sc.workspace_id = el.workspace_id
                 AND sc.entity_type = 'entity_link'
                 AND sc.entity_id = el.id
                 AND sc.op = 'put'
            )
          ORDER BY CASE WHEN COALESCE(el.anchor_json, '') = COALESCE(?, '') THEN 0 ELSE 1 END,
                   el.created_at ASC
          LIMIT 1`,
      )
      .get(
        workspaceId,
        inserted.srcType,
        inserted.srcId,
        inserted.dstType,
        inserted.id,
        key,
        key,
        key,
        inserted.dstId,
        inserted.anchorJson,
      );
    if (!dup) return;
    this.ctx.db
      .delete(entityLinks)
      .where(and(eq(entityLinks.workspaceId, workspaceId), eq(entityLinks.id, dup.id)))
      .run();
    this.ctx.sqlite
      .query("DELETE FROM sync_entity_checksums WHERE workspace_id = ? AND entity_type = 'entity_link' AND entity_id = ?")
      .run(workspaceId, dup.id);
  }

  createLink(workspaceId: WorkspaceId, input: CreateEntityLinkRepoInput): Promise<EntityLinkRecord> {
    return this.ctx.tx.runAtomic(() => {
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
        dstSpaceId: input.dstSpaceId !== undefined ? input.dstSpaceId : this.lookupTargetSpaceId(workspaceId, input.dstType, dstId),
        dstUnresolvedKey: input.dstUnresolvedKey ?? null,
        relationKind: input.relationKind ?? "relates_to",
        anchorJson: input.anchor ? JSON.stringify(input.anchor) : null,
        reanchorStatus: "anchored",
        version: 1,
        createdAt: ts,
        updatedAt: ts,
      };
      if (input.id && inserted.relationKind === "wikilink") {
        this.consumeDerivedWikilinkDuplicate(workspaceId, inserted);
      }
      this.ctx.db.insert(entityLinks).values(inserted).run();
      this.emitLinkSync(workspaceId, "put", inserted, ts);
      return mapEntityLinkRow(inserted);
    });
  }

  updateLink(workspaceId: WorkspaceId, linkId: LinkId, input: UpdateEntityLinkRepoInput): Promise<EntityLinkRecord> {
    return this.ctx.tx.runAtomic(() => {
      const existing = this.ctx.db.select().from(entityLinks).where(and(eq(entityLinks.workspaceId, workspaceId), eq(entityLinks.id, linkId))).get();
      if (!existing) throw new InkadeError("NOT_FOUND", `Entity link "${linkId}" not found`);
      if (input.expectedVersion !== undefined && existing.version !== input.expectedVersion) {
        throw new InkadeError("VERSION_CONFLICT", `Entity link "${linkId}" version mismatch: expected ${input.expectedVersion}, got ${existing.version}`);
      }

      const nextDstId = input.dstId !== undefined ? input.dstId : existing.dstId;
      const nextDstSpaceId =
        input.dstSpaceId !== undefined ? input.dstSpaceId : input.dstId !== undefined ? this.lookupTargetSpaceId(workspaceId, existing.dstType, nextDstId) : existing.dstSpaceId;
      const ts = nowIso();
      const updated = this.ctx.db
        .update(entityLinks)
        .set({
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
      this.emitLinkSync(workspaceId, "put", updated, ts);
      return mapEntityLinkRow(updated);
    });
  }

  deleteLink(workspaceId: WorkspaceId, linkId: LinkId): Promise<void> {
    return this.ctx.tx.runAtomic(() => {
      const existing = this.ctx.db.delete(entityLinks).where(and(eq(entityLinks.workspaceId, workspaceId), eq(entityLinks.id, linkId))).returning().get();
      if (!existing) throw new InkadeError("NOT_FOUND", `Entity link "${linkId}" not found`);
      this.emitLinkSync(workspaceId, "del", existing, nowIso());
    });
  }

  syncOutgoingEntityLinks(
    workspaceId: WorkspaceId,
    src: EntityRef,
    srcSpaceId: SpaceId,
    markdown: string,
    options?: { readonly allowCrossSpace?: boolean | undefined },
  ): Promise<void> {
    return this.ctx.tx.runAtomic(() => {
      const baseCond = and(eq(entityLinks.workspaceId, workspaceId), eq(entityLinks.srcType, src.entityType), eq(entityLinks.srcId, src.entityId), eq(entityLinks.relationKind, "wikilink"));
      const beforeRows = this.ctx.db.select({ id: entityLinks.id, srcSpaceId: entityLinks.srcSpaceId }).from(entityLinks).where(baseCond).all();

      syncOutgoingEntityLinksSync(this.ctx.sqlite, this.ctx.db, {
        workspaceId,
        srcType: src.entityType,
        srcId: src.entityId,
        srcSpaceId,
        relationKind: "wikilink",
        markdown,
        allowCrossSpace: options?.allowCrossSpace,
      });

      const afterRows = this.ctx.db.select({ id: entityLinks.id, srcSpaceId: entityLinks.srcSpaceId }).from(entityLinks).where(baseCond).all();
      const scopeRootType = toSyncScopeRootType(src.entityType);
      if (!scopeRootType) return;

      const ts = nowIso();
      const toEntry = (op: "put" | "del", row: { readonly id: string; readonly srcSpaceId: string }): SyncChangeRecordInput => ({
        entityType: "entity_link",
        entityId: row.id,
        op,
        scopeRootType,
        scopeRootId: src.entityId,
        spaceId: asSpaceId(row.srcSpaceId),
        entitySubtype: "wikilink",
        occurredAt: ts,
      });
      const entries = [...beforeRows.map((r) => toEntry("del", r)), ...afterRows.map((r) => toEntry("put", r))];
      if (entries.length > 0) recordSyncChangeSync(this.ctx.sqlite, workspaceId, entries, ts);
    });
  }

  resolveSameSpacePendingLinks(
    workspaceId: WorkspaceId,
    targetDoc: { readonly id: string; readonly spaceId: SpaceId; readonly slug: string; readonly title: string },
  ): Promise<readonly EntityLinkRecord[]> {
    return this.ctx.tx.runAtomic(() => {
      const updatedMeta = resolveSameSpacePendingLinksSync(this.ctx.sqlite, workspaceId, targetDoc);
      if (updatedMeta.length === 0) return [];
      const rows = this.ctx.db
        .select()
        .from(entityLinks)
        .where(and(eq(entityLinks.workspaceId, workspaceId), inArray(entityLinks.id, updatedMeta.map((i) => i.id))))
        .all();

      const ts = nowIso();
      const syncEntries: SyncChangeRecordInput[] = [];
      for (const item of updatedMeta) {
        const scopeRootType = toSyncScopeRootType(item.srcType);
        if (!scopeRootType) continue;
        syncEntries.push({ entityType: "entity_link", entityId: item.id, op: "put", scopeRootType, scopeRootId: item.srcId, spaceId: asSpaceId(item.srcSpaceId), occurredAt: ts });
      }
      if (syncEntries.length > 0) recordSyncChangeSync(this.ctx.sqlite, workspaceId, syncEntries, ts);
      return rows.map(mapEntityLinkRow);
    });
  }

  updateReanchorStatus(workspaceId: WorkspaceId, linkId: LinkId, status: EntityLinkReanchorStatus): Promise<EntityLinkRecord | null> {
    return this.ctx.tx.runAtomic(() => {
      const existing = this.ctx.db.select({ id: entityLinks.id, version: entityLinks.version }).from(entityLinks).where(and(eq(entityLinks.workspaceId, workspaceId), eq(entityLinks.id, linkId))).get();
      if (!existing) return null;
      const ts = nowIso();
      const updated = this.ctx.db
        .update(entityLinks)
        .set({ reanchorStatus: status, version: existing.version + 1, updatedAt: ts })
        .where(eq(entityLinks.id, linkId))
        .returning()
        .get();
      this.emitLinkSync(workspaceId, "put", updated, ts);
      return mapEntityLinkRow(updated);
    });
  }
}

export function createSqliteEntityLinkRepo(ctx: SqliteRepoContext): EntityLinkRepo {
  return new SqliteEntityLinkRepo(ctx);
}
