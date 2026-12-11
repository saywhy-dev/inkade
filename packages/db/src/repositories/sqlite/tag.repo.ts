import { and, eq } from "drizzle-orm";
import {
  tagMatchesHierarchyFilter,
  type EntityTypePattern,
  type WorkspaceId,
  type WorkspaceTagEntry,
  type WorkspaceTagMeta,
} from "@inkade/core";
import { workspaceTags } from "../../schema/sqlite.ts";
import type { SyncChangeRecordInput } from "../ports/sync.port.ts";
import type {
  TagRepo,
  WorkspaceTagDeleteResult,
  WorkspaceTagMetaPatchInput,
  WorkspaceTagMutationResult,
} from "../ports/tag.port.ts";
import { nowIso, syncToPromise, type SqliteRepoContext } from "./helpers/index.ts";
import { mapWorkspaceTagRow } from "./mappers/entities.ts";
import { buildSqlEntityScopePushdown, type EntityScopePushdownFilter } from "./scope-pushdown.ts";
import { recordSyncChangeSync } from "./sync-tracker.ts";
import { rewriteAllTagReferenceSitesSync } from "./tag-doc-mutation.ts";

const TAG_COUNT_FROM_SQL = `
  FROM entity_tags et
  INNER JOIN entity_roots er ON er.entity_type = et.entity_type AND er.entity_id = et.entity_id
  LEFT JOIN documents d ON et.entity_type = 'document' AND d.id = et.entity_id
`;

function tagAllowedByAllowlist(tagKey: string, allowlist?: readonly string[]): boolean {
  if (allowlist === undefined) return true;
  return allowlist.some((pattern) => tagMatchesHierarchyFilter(tagKey, pattern));
}

function defaultTagMeta(workspaceId: WorkspaceId, tagKey: string, ts: string): WorkspaceTagMeta {
  return { workspaceId, tagKey, displayName: tagKey, color: null, icon: null, description: "", createdAt: ts, updatedAt: ts };
}

function resolveMergedTagRow(
  workspaceId: WorkspaceId,
  sourceTag: string,
  targetTag: string,
  ts: string,
  existingTarget: typeof workspaceTags.$inferSelect | undefined,
  existingSource: typeof workspaceTags.$inferSelect | undefined,
  metaPatch?: WorkspaceTagMetaPatchInput,
): typeof workspaceTags.$inferSelect {
  const sameTagDisplay = sourceTag === targetTag ? existingSource?.displayName : undefined;
  return {
    workspaceId,
    tagKey: targetTag,
    displayName: metaPatch?.displayName ?? existingTarget?.displayName ?? sameTagDisplay ?? targetTag,
    color: metaPatch?.color !== undefined ? metaPatch.color : (existingTarget?.color ?? existingSource?.color ?? null),
    icon: metaPatch?.icon !== undefined ? metaPatch.icon : (existingTarget?.icon ?? existingSource?.icon ?? null),
    description: metaPatch?.description !== undefined ? metaPatch.description : (existingTarget?.description ?? existingSource?.description ?? ""),
    createdAt: existingTarget?.createdAt ?? existingSource?.createdAt ?? ts,
    updatedAt: ts,
  };
}

export class SqliteTagRepo implements TagRepo {
  constructor(private readonly ctx: SqliteRepoContext) {}

  private countTagEntitiesWhere(whereSql: string, params: readonly (string | number)[]): number {
    const row = this.ctx.sqlite
      .query<{ cnt: number }, Array<string | number>>(
        `SELECT COUNT(DISTINCT et.entity_type || ':' || et.entity_id) AS cnt ${TAG_COUNT_FROM_SQL} WHERE ${whereSql}`,
      )
      .get(...params);
    return Number(row?.cnt ?? 0);
  }

  private upsertTagMetaSync(
    workspaceId: WorkspaceId,
    tagKey: string,
    row: typeof workspaceTags.$inferSelect,
    ts: string,
  ): void {
    this.ctx.db
      .insert(workspaceTags)
      .values(row)
      .onConflictDoUpdate({
        target: [workspaceTags.workspaceId, workspaceTags.tagKey],
        set: { displayName: row.displayName, color: row.color, icon: row.icon, description: row.description, updatedAt: ts },
      })
      .run();
    void tagKey;
  }

  listTags(
    workspaceId: WorkspaceId,
    entityTypes: readonly EntityTypePattern[] = ["*"],
    filter?: EntityScopePushdownFilter,
  ): Promise<readonly WorkspaceTagEntry[]> {
    return syncToPromise(() => {
      const whereClauses: string[] = ["et.workspace_id = ?", "et.deleted_at IS NULL"];
      const params: Array<string | number> = [workspaceId];

      if (filter?.trashedOnly) whereClauses.push("er.trashed_at IS NOT NULL");
      else if (!filter?.includeTrashed) whereClauses.push("er.trashed_at IS NULL");
      if (!filter?.includeSystem) whereClauses.push("(d.id IS NULL OR d.visibility = 'user')");

      const scopeOk = buildSqlEntityScopePushdown(whereClauses, params, entityTypes, filter, {
        workspaceIdExpr: "et.workspace_id",
        entityIdExpr: "et.entity_id",
        spaceIdCol: "et.space_id",
        entityTypeCol: "et.entity_type",
      });
      if (!scopeOk) return [];

      const countRows = this.ctx.sqlite
        .query<{ tag_key: string; entity_count: number }, Array<string | number>>(
          `SELECT et.tag_key, COUNT(DISTINCT et.entity_type || ':' || et.entity_id) AS entity_count
           ${TAG_COUNT_FROM_SQL}
           WHERE ${whereClauses.join(" AND ")}
           GROUP BY et.tag_key`,
        )
        .all(...params);

      const countsByTag = new Map<string, number>();
      for (const row of countRows) {
        if (tagAllowedByAllowlist(row.tag_key, filter?.tagAllowlist)) countsByTag.set(row.tag_key, Number(row.entity_count));
      }

      const metaByTag = new Map<string, WorkspaceTagMeta>(
        this.ctx.db.select().from(workspaceTags).where(eq(workspaceTags.workspaceId, workspaceId)).all().map((row) => [row.tagKey, mapWorkspaceTagRow(row)]),
      );

      const restrictedByScope =
        filter?.spaceIds !== undefined ||
        filter?.spaceId !== undefined ||
        filter?.allowedEntityTypes !== undefined ||
        filter?.entitySubtypes !== undefined;

      const entries: WorkspaceTagEntry[] = [];
      const seen = new Set<string>();
      const fallbackTs = nowIso();

      for (const [tagKey, count] of countsByTag.entries()) {
        seen.add(tagKey);
        entries.push({ ...(metaByTag.get(tagKey) ?? defaultTagMeta(workspaceId, tagKey, fallbackTs)), count });
      }
      if (!restrictedByScope) {
        for (const [tagKey, meta] of metaByTag.entries()) {
          if (seen.has(tagKey) || !tagAllowedByAllowlist(tagKey, filter?.tagAllowlist)) continue;
          seen.add(tagKey);
          entries.push({ ...meta, count: 0 });
        }
      }

      entries.sort((a, b) => b.count - a.count || a.tagKey.localeCompare(b.tagKey));
      return entries;
    });
  }

  getTagMeta(workspaceId: WorkspaceId, tagKey: string): Promise<WorkspaceTagMeta | null> {
    return syncToPromise(() => {
      const row = this.ctx.db
        .select()
        .from(workspaceTags)
        .where(and(eq(workspaceTags.workspaceId, workspaceId), eq(workspaceTags.tagKey, tagKey)))
        .get();
      return row ? mapWorkspaceTagRow(row) : null;
    });
  }

  upsertTagMeta(workspaceId: WorkspaceId, tagKey: string, input: WorkspaceTagMetaPatchInput): Promise<WorkspaceTagMeta> {
    return this.ctx.tx.runAtomic(() => {
      const ts = nowIso();
      const existing = this.ctx.db
        .select()
        .from(workspaceTags)
        .where(and(eq(workspaceTags.workspaceId, workspaceId), eq(workspaceTags.tagKey, tagKey)))
        .get();
      const row = resolveMergedTagRow(workspaceId, tagKey, tagKey, ts, existing, existing, input);
      this.upsertTagMetaSync(workspaceId, tagKey, row, ts);
      recordSyncChangeSync(
        this.ctx.sqlite,
        workspaceId,
        [{ entityType: "workspace_tag", entityId: tagKey, op: "put", scopeRootType: "workspace_tag", scopeRootId: tagKey, occurredAt: ts }],
        ts,
      );
      return mapWorkspaceTagRow(row);
    });
  }

  countOutOfScopeTaggedEntities(
    workspaceId: WorkspaceId,
    tagKey: string,
    entityTypes: readonly EntityTypePattern[],
    filter: EntityScopePushdownFilter,
  ): Promise<number> {
    return syncToPromise(() => {
      const baseConds = [
        "et.workspace_id = ?",
        "et.tag_key = ?",
        "et.deleted_at IS NULL",
        "(d.id IS NULL OR d.visibility = 'user')",
      ];
      const totalCount = this.countTagEntitiesWhere(baseConds.join(" AND "), [workspaceId, tagKey]);
      if (totalCount === 0) return 0;

      const whereClauses = [...baseConds];
      const params: Array<string | number> = [workspaceId, tagKey];
      const scopeOk = buildSqlEntityScopePushdown(whereClauses, params, entityTypes, { ...filter, includeTrashed: true }, {
        workspaceIdExpr: "et.workspace_id",
        entityIdExpr: "et.entity_id",
        spaceIdCol: "et.space_id",
        entityTypeCol: "et.entity_type",
      });
      if (!scopeOk) return totalCount;
      const allowedCount = this.countTagEntitiesWhere(whereClauses.join(" AND "), params);
      return Math.max(0, totalCount - allowedCount);
    });
  }

  renameOrMergeTag(
    workspaceId: WorkspaceId,
    sourceTag: string,
    targetTag: string,
    metaPatch?: WorkspaceTagMetaPatchInput,
  ): Promise<WorkspaceTagMutationResult> {
    return this.ctx.tx.runAtomic(() => {
      const ts = nowIso();
      const syncEntries: SyncChangeRecordInput[] = [];
      const existingSource = this.ctx.db
        .select()
        .from(workspaceTags)
        .where(and(eq(workspaceTags.workspaceId, workspaceId), eq(workspaceTags.tagKey, sourceTag)))
        .get();
      const existingTarget =
        targetTag === sourceTag
          ? existingSource
          : this.ctx.db.select().from(workspaceTags).where(and(eq(workspaceTags.workspaceId, workspaceId), eq(workspaceTags.tagKey, targetTag))).get();

      const targetRow = resolveMergedTagRow(workspaceId, sourceTag, targetTag, ts, existingTarget, existingSource, metaPatch);
      this.upsertTagMetaSync(workspaceId, targetTag, targetRow, ts);

      if (targetTag !== sourceTag && existingSource) {
        this.ctx.db.delete(workspaceTags).where(and(eq(workspaceTags.workspaceId, workspaceId), eq(workspaceTags.tagKey, sourceTag))).run();
        syncEntries.push({ entityType: "workspace_tag", entityId: sourceTag, op: "del", scopeRootType: "workspace_tag", scopeRootId: sourceTag, occurredAt: ts });
      }
      syncEntries.push({ entityType: "workspace_tag", entityId: targetTag, op: "put", scopeRootType: "workspace_tag", scopeRootId: targetTag, occurredAt: ts });

      const rewriteResult =
        targetTag !== sourceTag
          ? rewriteAllTagReferenceSitesSync(this.ctx, workspaceId, sourceTag, targetTag, ts, syncEntries)
          : { affectedEntities: [], updatedSavedViewIds: [] };

      recordSyncChangeSync(this.ctx.sqlite, workspaceId, syncEntries, ts);
      const count = this.countTagEntitiesWhere(
        "et.workspace_id = ? AND et.tag_key = ? AND et.deleted_at IS NULL AND er.trashed_at IS NULL AND (d.id IS NULL OR d.visibility = 'user')",
        [workspaceId, targetTag],
      );
      return { tag: { ...mapWorkspaceTagRow(targetRow), count }, affectedEntities: rewriteResult.affectedEntities, updatedSavedViewIds: rewriteResult.updatedSavedViewIds };
    });
  }

  deleteTag(workspaceId: WorkspaceId, tagKey: string): Promise<WorkspaceTagDeleteResult> {
    return this.ctx.tx.runAtomic(() => {
      const ts = nowIso();
      const syncEntries: SyncChangeRecordInput[] = [];
      const existingMeta = this.ctx.db
        .select({ tagKey: workspaceTags.tagKey })
        .from(workspaceTags)
        .where(and(eq(workspaceTags.workspaceId, workspaceId), eq(workspaceTags.tagKey, tagKey)))
        .get();

      if (existingMeta) {
        this.ctx.db.delete(workspaceTags).where(and(eq(workspaceTags.workspaceId, workspaceId), eq(workspaceTags.tagKey, tagKey))).run();
        syncEntries.push({ entityType: "workspace_tag", entityId: tagKey, op: "del", scopeRootType: "workspace_tag", scopeRootId: tagKey, occurredAt: ts });
      }

      const { affectedEntities, updatedSavedViewIds } = rewriteAllTagReferenceSitesSync(this.ctx, workspaceId, tagKey, null, ts, syncEntries);
      if (syncEntries.length > 0) recordSyncChangeSync(this.ctx.sqlite, workspaceId, syncEntries, ts);

      return { deleted: Boolean(existingMeta) || affectedEntities.length > 0 || updatedSavedViewIds.length > 0, affectedEntities, updatedSavedViewIds };
    });
  }
}

export function createSqliteTagRepo(ctx: SqliteRepoContext): TagRepo {
  return new SqliteTagRepo(ctx);
}
