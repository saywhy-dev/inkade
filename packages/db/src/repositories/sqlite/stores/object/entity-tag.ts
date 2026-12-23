import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { CORE_ENTITY_TYPES, createId, ID_PREFIXES, InkadeError, normalizeTagKey, stripTagPrefix, type EntityRef, type EntityTagRecord, type OpenEntityType, type SpaceId, type WorkspaceId, SYNC_CHANGELOG_OPS } from "@inkade/core";
import { objects, entityTags } from "../../../../schema/sqlite.ts";
import type { ListEntityTagsOptions } from "../object.store.ts";
import { ensureEntityTagIndexedSync, loadTagsForEntitiesSync, replaceEntityTagsSync } from "./tag-helpers.ts";
import { nowIso, syncToPromise, type SqliteRepoContext } from "../../helpers/common.ts";
import { mapEntityTagRow } from "../../mappers/entities.ts";
import { buildTagScopePushdown, TAG_COUNT_FROM_SQL } from "../../helpers/tag-sql.ts";
import { lowerTagKeyExpr, lowerTagKeySql } from "../../helpers/query-index-expressions.ts";
import { recordSyncChangeSync } from "../../sync-tracker.ts";

function toSyncScopeRootType(entityType: OpenEntityType): OpenEntityType | null {
  return entityType === CORE_ENTITY_TYPES.byKey.EntityPropertyIndex ? null : entityType;
}

export function createEntityTagStore(ctx: SqliteRepoContext) {
  return {
    listTagsForEntity(
      workspaceId: WorkspaceId,
      entityType: OpenEntityType,
      entityId: string,
    ): Promise<readonly string[]> {
      return syncToPromise(
        () =>
          loadTagsForEntitiesSync(ctx.db, workspaceId, entityType, [entityId]).get(entityId) ??
          [],
      );
    },

    listEntityTags(
      workspaceId: WorkspaceId,
      options?: ListEntityTagsOptions,
    ): Promise<readonly EntityTagRecord[]> {
      return syncToPromise(() => {
        if (options?.allowedTrustTiers !== undefined) {
          if (options.allowedTrustTiers.length === 0) return [];
          const whereClauses = ["et.workspace_id = ?"];
          const params: Array<string | number> = [workspaceId];
          if (options.entityType) {
            whereClauses.push("et.entity_type = ?");
            params.push(options.entityType);
          }
          if (options.entityId) {
            whereClauses.push("et.entity_id = ?");
            params.push(options.entityId);
          }
          if (options.spaceId) {
            whereClauses.push("et.space_id = ?");
            params.push(options.spaceId);
          }
          if (options.tagKey) {
            const normalized = normalizeTagKey(options.tagKey);
            if (!normalized) return [];
            whereClauses.push(`${lowerTagKeyExpr("et")} = ?`);
            params.push(normalized);
          }
          if (!options.includeDeleted) {
            whereClauses.push("et.deleted_at IS NULL");
          }
          const scopeOk = buildTagScopePushdown(whereClauses, params, ["*"], {
            allowedTrustTiers: options.allowedTrustTiers,
          });
          if (!scopeOk) return [];
          return ctx.sqlite
            .query<typeof entityTags.$inferSelect, Array<string | number>>(
            `SELECT et.id AS id, et.workspace_id AS workspaceId, et.space_id AS spaceId,
                    et.entity_type AS entityType, et.entity_id AS entityId,
                    et.tag_key AS tagKey, et.created_at AS createdAt,
                    et.deleted_at AS deletedAt
             ${TAG_COUNT_FROM_SQL} WHERE ${whereClauses.join(" AND ")} ORDER BY et.rowid`,
            )
            .all(...params)
            .map(mapEntityTagRow);
        }

        const conditions = [eq(entityTags.workspaceId, workspaceId)];
        if (options?.entityType) conditions.push(eq(entityTags.entityType, options.entityType));
        if (options?.entityId) conditions.push(eq(entityTags.entityId, options.entityId));
        if (options?.spaceId) conditions.push(eq(entityTags.spaceId, options.spaceId));
        if (options?.tagKey) {
          const normalized = normalizeTagKey(options.tagKey);
          if (!normalized) return [];
          conditions.push(sql`${lowerTagKeySql()} = ${normalized}`);
        }
        if (!options?.includeDeleted) {
          conditions.push(isNull(entityTags.deletedAt));
        }
        return ctx.db
          .select()
          .from(entityTags)
          .where(and(...conditions))
        .orderBy(asc(sql`rowid`))
          .all()
          .map(mapEntityTagRow);
      });
    },

    replaceTagsForEntity(
      workspaceId: WorkspaceId,
      spaceId: SpaceId,
      target: EntityRef,
      tags: readonly string[],
    ): Promise<readonly string[]> {
      return ctx.tx.runAtomic(() =>
        replaceEntityTagsSync(ctx, {
          workspaceId,
          spaceId,
          entityType: target.entityType,
          entityId: target.entityId,
          tags,
        }),
      );
    },

    attachTag(
      workspaceId: WorkspaceId,
      spaceId: SpaceId,
      target: EntityRef,
      tagKey: string,
      options?: { readonly id?: EntityTagRecord["id"] | undefined },
    ): Promise<EntityTagRecord> {
      return ctx.tx.runAtomic(() => {
        const cleaned = stripTagPrefix(tagKey).trim();
        if (!cleaned) {
          throw new InkadeError("VALIDATION_ERROR", "Tag key must be a non-empty string");
        }

        const root = ctx.db
          .select({ trashedAt: objects.trashedAt })
          .from(objects)
          .where(
            and(
              eq(objects.workspaceId, workspaceId),
              eq(objects.typeId, target.entityType),
              eq(objects.id, target.entityId),
            ),
          )
          .get();
        if (!root || root.trashedAt !== null) {
          throw new InkadeError(
            "NOT_FOUND",
          `Target entity ${target.entityType}:${target.entityId} not found`,
          );
        }

        const existingRows = ctx.db
          .select()
          .from(entityTags)
          .where(
            and(
              eq(entityTags.workspaceId, workspaceId),
              eq(entityTags.entityType, target.entityType),
              eq(entityTags.entityId, target.entityId),
              isNull(entityTags.deletedAt),
            ),
          )
          .all();

        const lower = normalizeTagKey(cleaned);
        const existing = existingRows.find((row) => normalizeTagKey(row.tagKey) === lower);
        if (existing) {
          // A hit on an existing relationship must repair a missing/stale sync index.
          ensureEntityTagIndexedSync(ctx, workspaceId, existing, nowIso());
          return mapEntityTagRow(existing);
        }

        const ts = nowIso();
        const inserted: typeof entityTags.$inferSelect = {
          id: options?.id ?? createId(ID_PREFIXES.entityTag),
          workspaceId,
          spaceId,
          entityType: target.entityType,
          entityId: target.entityId,
          tagKey: cleaned,
          createdAt: ts,
          deletedAt: null,
        };
        ctx.db.insert(entityTags).values(inserted).run();

        const scopeRootType = toSyncScopeRootType(target.entityType);
        if (scopeRootType) {
          recordSyncChangeSync(
            ctx.sqlite,
            workspaceId,
            [
              {
                entityType: CORE_ENTITY_TYPES.byKey.EntityTag,
                entityId: inserted.id,
                op: SYNC_CHANGELOG_OPS.byKey.Put,
                scopeRootType,
                scopeRootId: target.entityId,
                spaceId,
                occurredAt: ts,
              },
            ],
            ts,
          );
        }

        return mapEntityTagRow(inserted);
      });
    },

    detachTag(
      workspaceId: WorkspaceId,
      target: EntityRef,
      tagKey: string,
    ): Promise<EntityTagRecord | null> {
      return ctx.tx.runAtomic(() => {
        const cleaned = stripTagPrefix(tagKey).trim();
        if (!cleaned) return null;
        const lower = normalizeTagKey(cleaned);
        const existingRows = ctx.db
          .select()
          .from(entityTags)
          .where(
            and(
              eq(entityTags.workspaceId, workspaceId),
              eq(entityTags.entityType, target.entityType),
              eq(entityTags.entityId, target.entityId),
              isNull(entityTags.deletedAt),
            ),
          )
          .all();

        const match = existingRows.find((row) => normalizeTagKey(row.tagKey) === lower);
        if (!match) return null;

        const ts = nowIso();
        const scopeRootType = toSyncScopeRootType(target.entityType);
        if (scopeRootType) {
          recordSyncChangeSync(
            ctx.sqlite,
            workspaceId,
            [
              {
                entityType: CORE_ENTITY_TYPES.byKey.EntityTag,
                entityId: match.id,
                op: SYNC_CHANGELOG_OPS.byKey.Del,
                scopeRootType,
                scopeRootId: target.entityId,
                spaceId: match.spaceId as SpaceId,
                occurredAt: ts,
              },
            ],
            ts,
          );
        }

        ctx.db
          .update(entityTags)
          .set({ deletedAt: ts })
          .where(eq(entityTags.id, match.id))
          .run();

        return mapEntityTagRow({ ...match, deletedAt: ts });
      });
    }
  };
}
