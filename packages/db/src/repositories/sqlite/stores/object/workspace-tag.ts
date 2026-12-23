import { and, eq, sql } from "drizzle-orm";
import { normalizeTagKey, type EntityTypePattern, type WorkspaceId, type WorkspaceTagEntry, type WorkspaceTagMeta, CORE_ENTITY_TYPES, SYNC_CHANGELOG_OPS } from "@inkade/core";
import { workspaceTags } from "../../../../schema/sqlite.ts";
import type { WorkspaceTagDeleteResult, WorkspaceTagMetaPatchInput, WorkspaceTagMutationResult } from "../object.store.ts";
import type { SyncChangeRecordInput } from "../sync-audit/types.ts";
import { nowIso, syncToPromise, type SqliteRepoContext } from "../../helpers/common.ts";
import { buildTagScopePushdown, TAG_COUNT_FROM_SQL, TAG_USER_VISIBILITY_SQL } from "../../helpers/tag-sql.ts";
import { lowerTagKeyExpr, lowerTagKeySql } from "../../helpers/query-index-expressions.ts";
import { mapWorkspaceTagRow } from "../../mappers/entities.ts";
import { buildSqlEntityScopePushdown, type EntityScopePushdownFilter } from "../../scope-pushdown.ts";
import { recordSyncChangeSync } from "../../sync-tracker.ts";
import {
  listMatchingCustomObjectTagIdsSync,
  rewriteAllTagReferenceSitesSync,
} from "./tag-doc-mutation.ts";

function tagAllowedByAllowlist(tagKey: string, allowlist?: readonly string[]): boolean {
  if (allowlist === undefined) return true;
  const normalizedKey = normalizeTagKey(tagKey);
  return allowlist.some((pattern) => normalizeTagKey(pattern) === normalizedKey);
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

function countOutOfScopeCustomObjectsSync(
  ctx: SqliteRepoContext,
  workspaceId: WorkspaceId,
  normalizedKey: string,
  entityTypes: readonly EntityTypePattern[],
  filter: EntityScopePushdownFilter,
): number {
  const customIds = listMatchingCustomObjectTagIdsSync(ctx, workspaceId, normalizedKey);
  if (customIds.length === 0) return 0;

  let allowedCustomCount = 0;
  for (let offset = 0; offset < customIds.length; offset += 400) {
    const chunk = customIds.slice(offset, offset + 400);
    const placeholders = chunk.map(() => "?").join(", ");
    const customWhere = [
      "er.workspace_id = ?",
      "er.deleted_at IS NULL",
      "er.visibility = 'user'",
      `er.id IN (${placeholders})`,
    ];
    const customParams: Array<string | number> = [workspaceId, ...chunk];
    const customScopeOk = buildSqlEntityScopePushdown(
      customWhere,
      customParams,
      entityTypes,
      { ...filter, includeTrashed: true },
      {
        workspaceIdExpr: "er.workspace_id",
        entityIdExpr: "er.id",
        spaceIdCol: "er.space_id",
        entityTypeCol: "er.type_id",
        trustTierCol: "er.trust_tier",
      },
    );
    if (!customScopeOk) {
      return customIds.length;
    }
    const row = ctx.sqlite
      .query<{ cnt: number }, (string | number)[]>(
        `SELECT COUNT(*) AS cnt FROM objects er WHERE ${customWhere.join(" AND ")}`,
      )
      .get(...customParams);
    allowedCustomCount += Number(row?.cnt ?? 0);
  }
  return Math.max(0, customIds.length - allowedCustomCount);
}

export function createWorkspaceTagStore(ctx: SqliteRepoContext) {
  return {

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
        if (!filter?.includeSystem) whereClauses.push(TAG_USER_VISIBILITY_SQL);

        const scopeOk = buildTagScopePushdown(whereClauses, params, entityTypes, filter);
        if (!scopeOk) return [];

        const countRows = ctx.sqlite
          .query<{ tag_key: string; entity_count: number }, Array<string | number>>(
          `SELECT MIN(et.tag_key) AS tag_key, COUNT(DISTINCT et.entity_type || ':' || et.entity_id) AS entity_count
           ${TAG_COUNT_FROM_SQL}
           WHERE ${whereClauses.join(" AND ")}
           GROUP BY ${lowerTagKeyExpr("et")}`,
          )
          .all(...params);

        const countsByKey = new Map<string, { readonly displayKey: string; readonly count: number }>();
        for (const row of countRows) {
          if (tagAllowedByAllowlist(row.tag_key, filter?.tagAllowlist)) {
            countsByKey.set(normalizeTagKey(row.tag_key), {
              displayKey: row.tag_key,
              count: Number(row.entity_count),
            });
          }
        }

        const metaByKey = new Map<string, WorkspaceTagMeta>(
          ctx.db
            .select()
            .from(workspaceTags)
            .where(eq(workspaceTags.workspaceId, workspaceId))
            .all()
            .map((row) => [normalizeTagKey(row.tagKey), mapWorkspaceTagRow(row)]),
        );

        const restrictedByScope =
          filter?.spaceIds !== undefined ||
          filter?.spaceId !== undefined ||
          filter?.allowedEntityTypes !== undefined ||
          filter?.entitySubtypes !== undefined ||
          filter?.allowedTrustTiers !== undefined;

        const entries: WorkspaceTagEntry[] = [];
        const seenKeys = new Set<string>();
        const fallbackTs = nowIso();

        for (const [normKey, { displayKey, count }] of countsByKey.entries()) {
          seenKeys.add(normKey);
          const meta = metaByKey.get(normKey);
          entries.push({ ...(meta ?? defaultTagMeta(workspaceId, displayKey, fallbackTs)), count });
        }
        if (!restrictedByScope) {
          for (const [normKey, meta] of metaByKey.entries()) {
            if (seenKeys.has(normKey) || !tagAllowedByAllowlist(meta.tagKey, filter?.tagAllowlist)) continue;
            seenKeys.add(normKey);
            entries.push({ ...meta, count: 0 });
          }
        }

        entries.sort((a, b) => b.count - a.count || a.tagKey.localeCompare(b.tagKey));
        return entries;
      });
    },

    getTagMeta(workspaceId: WorkspaceId, tagKey: string): Promise<WorkspaceTagMeta | null> {
      return syncToPromise(() => {
        const key = normalizeTagKey(tagKey);
        if (!key) return null;
        const row = ctx.db
          .select()
          .from(workspaceTags)
          .where(and(eq(workspaceTags.workspaceId, workspaceId), sql`${lowerTagKeySql()} = ${key}`))
          .get();
        return row ? mapWorkspaceTagRow(row) : null;
      });
    },

    upsertTagMeta(workspaceId: WorkspaceId, tagKey: string, input: WorkspaceTagMetaPatchInput): Promise<WorkspaceTagMeta> {
      return ctx.tx.runAtomic(() => {
        const ts = nowIso();
        const key = normalizeTagKey(tagKey);
        const existing = key
          ? ctx.db
              .select()
              .from(workspaceTags)
              .where(and(eq(workspaceTags.workspaceId, workspaceId), sql`${lowerTagKeySql()} = ${key}`))
              .get()
          : undefined;
        const storedTagKey = existing?.tagKey ?? tagKey;
        const row = resolveMergedTagRow(workspaceId, storedTagKey, storedTagKey, ts, existing, existing, input);
        upsertTagMetaSync(ctx, workspaceId, storedTagKey, row, ts);
        recordSyncChangeSync(
          ctx.sqlite,
          workspaceId,
          [{ entityType: CORE_ENTITY_TYPES.byKey.WorkspaceTag, entityId: storedTagKey, op: SYNC_CHANGELOG_OPS.byKey.Put, scopeRootType: CORE_ENTITY_TYPES.byKey.WorkspaceTag, scopeRootId: storedTagKey, occurredAt: ts }],
          ts,
        );
        return mapWorkspaceTagRow(row);
      });
    },

    countOutOfScopeTaggedEntities(
      workspaceId: WorkspaceId,
      tagKey: string,
      entityTypes: readonly EntityTypePattern[],
      filter: EntityScopePushdownFilter,
    ): Promise<number> {
      return syncToPromise(() => {
        const normalizedKey = normalizeTagKey(tagKey);
        if (!normalizedKey) return 0;
        const baseConds = [
          "et.workspace_id = ?",
          `${lowerTagKeyExpr("et")} = ?`,
          "et.deleted_at IS NULL",
          TAG_USER_VISIBILITY_SQL,
        ];
        const totalCount = countTagEntitiesWhere(ctx, baseConds.join(" AND "), [workspaceId, normalizedKey]);
        let outOfScopeEntityTags = 0;
        if (totalCount > 0) {
          const whereClauses = [...baseConds];
          const params: Array<string | number> = [workspaceId, normalizedKey];
          const scopeOk = buildTagScopePushdown(whereClauses, params, entityTypes, {
            ...filter,
            includeTrashed: true,
          });
          outOfScopeEntityTags = scopeOk
            ? Math.max(0, totalCount - countTagEntitiesWhere(ctx, whereClauses.join(" AND "), params))
            : totalCount;
        }

        const outOfScopeCustomObjects = countOutOfScopeCustomObjectsSync(
          ctx,
          workspaceId,
          normalizedKey,
          entityTypes,
          filter,
        );
        return outOfScopeEntityTags + outOfScopeCustomObjects;
      });
    },

    renameOrMergeTag(
      workspaceId: WorkspaceId,
      sourceTag: string,
      targetTag: string,
      metaPatch?: WorkspaceTagMetaPatchInput,
    ): Promise<WorkspaceTagMutationResult> {
      return ctx.tx.runAtomic(() => {
        const ts = nowIso();
        const sourceKey = normalizeTagKey(sourceTag);
        const targetKey = normalizeTagKey(targetTag);
        const syncEntries: SyncChangeRecordInput[] = [];
        const existingSourceRows = sourceKey
          ? ctx.db
              .select()
              .from(workspaceTags)
              .where(and(eq(workspaceTags.workspaceId, workspaceId), sql`${lowerTagKeySql()} = ${sourceKey}`))
              .all()
          : [];
        const existingSource = existingSourceRows.find((r) => r.tagKey === sourceTag) ?? existingSourceRows[0];
        let existingTarget: typeof workspaceTags.$inferSelect | undefined;
        if (targetKey === sourceKey) {
          existingTarget = existingSourceRows.find((r) => r.tagKey === targetTag) ?? existingSource;
        } else if (targetKey) {
          existingTarget = ctx.db
            .select()
            .from(workspaceTags)
            .where(and(eq(workspaceTags.workspaceId, workspaceId), sql`${lowerTagKeySql()} = ${targetKey}`))
            .get();
        }

        const targetRow = resolveMergedTagRow(workspaceId, sourceTag, targetTag, ts, existingTarget, existingSource, metaPatch);
        upsertTagMetaSync(ctx, workspaceId, targetTag, targetRow, ts);

        for (const srcRow of existingSourceRows) {
          if (srcRow.tagKey === targetTag) continue;
          ctx.db
            .delete(workspaceTags)
            .where(and(eq(workspaceTags.workspaceId, workspaceId), eq(workspaceTags.tagKey, srcRow.tagKey)))
            .run();
          syncEntries.push({ entityType: CORE_ENTITY_TYPES.byKey.WorkspaceTag, entityId: srcRow.tagKey, op: SYNC_CHANGELOG_OPS.byKey.Del, scopeRootType: CORE_ENTITY_TYPES.byKey.WorkspaceTag, scopeRootId: srcRow.tagKey, occurredAt: ts });
        }
        syncEntries.push({ entityType: CORE_ENTITY_TYPES.byKey.WorkspaceTag, entityId: targetTag, op: SYNC_CHANGELOG_OPS.byKey.Put, scopeRootType: CORE_ENTITY_TYPES.byKey.WorkspaceTag, scopeRootId: targetTag, occurredAt: ts });

        const rewriteResult =
          targetTag !== sourceTag || existingSourceRows.some((r) => r.tagKey !== targetTag)
            ? rewriteAllTagReferenceSitesSync(ctx, workspaceId, sourceTag, targetTag, ts, syncEntries)
            : { affectedEntities: [], updatedSavedViewIds: [] };

        recordSyncChangeSync(ctx.sqlite, workspaceId, syncEntries, ts);
        const count = countTagEntitiesWhere(ctx, 
        `et.workspace_id = ? AND ${lowerTagKeyExpr("et")} = ? AND et.deleted_at IS NULL AND er.trashed_at IS NULL AND ${TAG_USER_VISIBILITY_SQL}`,
          [workspaceId, targetKey],
        );
        return { tag: { ...mapWorkspaceTagRow(targetRow), count }, affectedEntities: rewriteResult.affectedEntities, updatedSavedViewIds: rewriteResult.updatedSavedViewIds };
      });
    },

    deleteTag(workspaceId: WorkspaceId, tagKey: string): Promise<WorkspaceTagDeleteResult> {
      return ctx.tx.runAtomic(() => {
        const ts = nowIso();
        const key = normalizeTagKey(tagKey);
        const syncEntries: SyncChangeRecordInput[] = [];
        const existingMetas = key
          ? ctx.db
              .select({ tagKey: workspaceTags.tagKey })
              .from(workspaceTags)
              .where(and(eq(workspaceTags.workspaceId, workspaceId), sql`${lowerTagKeySql()} = ${key}`))
              .all()
          : [];

        for (const existingMeta of existingMetas) {
          ctx.db.delete(workspaceTags).where(and(eq(workspaceTags.workspaceId, workspaceId), eq(workspaceTags.tagKey, existingMeta.tagKey))).run();
          syncEntries.push({ entityType: CORE_ENTITY_TYPES.byKey.WorkspaceTag, entityId: existingMeta.tagKey, op: SYNC_CHANGELOG_OPS.byKey.Del, scopeRootType: CORE_ENTITY_TYPES.byKey.WorkspaceTag, scopeRootId: existingMeta.tagKey, occurredAt: ts });
        }

        const { affectedEntities, updatedSavedViewIds } = rewriteAllTagReferenceSitesSync(ctx, workspaceId, tagKey, null, ts, syncEntries);
        if (syncEntries.length > 0) recordSyncChangeSync(ctx.sqlite, workspaceId, syncEntries, ts);

        return { deleted: existingMetas.length > 0 || affectedEntities.length > 0 || updatedSavedViewIds.length > 0, affectedEntities, updatedSavedViewIds };
      });
    }
  };
}


function countTagEntitiesWhere(ctx: SqliteRepoContext, whereSql: string, params: readonly (string | number)[]): number {
  const row = ctx.sqlite
    .query<{ cnt: number }, Array<string | number>>(
      `SELECT COUNT(DISTINCT et.entity_type || ':' || et.entity_id) AS cnt ${TAG_COUNT_FROM_SQL} WHERE ${whereSql}`,
    )
    .get(...params);
  return Number(row?.cnt ?? 0);
}

function upsertTagMetaSync(
  ctx: SqliteRepoContext,
  workspaceId: WorkspaceId,
  tagKey: string,
  row: typeof workspaceTags.$inferSelect,
  ts: string,
): void {
  ctx.db
    .insert(workspaceTags)
    .values(row)
    .onConflictDoUpdate({
      target: [workspaceTags.workspaceId, workspaceTags.tagKey],
      set: { displayName: row.displayName, color: row.color, icon: row.icon, description: row.description, updatedAt: ts },
    })
    .run();
  void tagKey;
}
