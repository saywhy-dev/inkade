import { and, asc, eq, isNull, sql } from "drizzle-orm";
import {
  createId,
  ID_PREFIXES,
  InkadeError,
  normalizeTagKey,
  stripTagPrefix,
  type EntityRef,
  type EntityTagRecord,
  type EntityType,
  type SpaceId,
  type SyncEntityType,
  type WorkspaceId,
} from "@inkade/core";
import { entityRoots, entityTags } from "../../schema/sqlite.ts";
import type {
  EntityTagRepo,
  ListEntityTagsOptions,
} from "../ports/entity.port.ts";
import type { SyncChangeRecordInput } from "../ports/sync.port.ts";
import {
  loadTagsForEntitiesSync,
  nowIso,
  replaceEntityTagsSync,
  syncToPromise,
  type SqliteRepoContext,
} from "./helpers/index.ts";
import { mapEntityTagRow } from "./mappers/entities.ts";
import { recordSyncChangeSync } from "./sync-tracker.ts";

function toSyncScopeRootType(entityType: EntityType): SyncEntityType | null {
  return entityType === "entity_property_index" ? null : entityType;
}

export class SqliteEntityTagRepo implements EntityTagRepo {
  constructor(private readonly ctx: SqliteRepoContext) {}

  listTagsForEntity(
    workspaceId: WorkspaceId,
    entityType: EntityType,
    entityId: string,
  ): Promise<readonly string[]> {
    return syncToPromise(
      () =>
        loadTagsForEntitiesSync(this.ctx.db, workspaceId, entityType, [entityId]).get(entityId) ??
        [],
    );
  }

  listEntityTags(
    workspaceId: WorkspaceId,
    options?: ListEntityTagsOptions,
  ): Promise<readonly EntityTagRecord[]> {
    return syncToPromise(() => {
      const conditions = [eq(entityTags.workspaceId, workspaceId)];
      if (options?.entityType) conditions.push(eq(entityTags.entityType, options.entityType));
      if (options?.entityId) conditions.push(eq(entityTags.entityId, options.entityId));
      if (options?.spaceId) conditions.push(eq(entityTags.spaceId, options.spaceId));
      if (options?.tagKey) {
        const normalized = stripTagPrefix(options.tagKey).trim();
        conditions.push(eq(entityTags.tagKey, normalized));
      }
      if (!options?.includeDeleted) {
        conditions.push(isNull(entityTags.deletedAt));
      }
      return this.ctx.db
        .select()
        .from(entityTags)
        .where(and(...conditions))
        .orderBy(asc(sql`rowid`))
        .all()
        .map(mapEntityTagRow);
    });
  }

  replaceTagsForEntity(
    workspaceId: WorkspaceId,
    spaceId: SpaceId,
    target: EntityRef,
    tags: readonly string[],
  ): Promise<readonly string[]> {
    return this.ctx.tx.runAtomic(() => {
      const ts = nowIso();
      const beforeRows = this.ctx.db
        .select({ id: entityTags.id, tagKey: entityTags.tagKey, spaceId: entityTags.spaceId })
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

      const nextTags = replaceEntityTagsSync(this.ctx.db, {
        workspaceId,
        spaceId,
        entityType: target.entityType,
        entityId: target.entityId,
        tags,
      });

      const afterRows = this.ctx.db
        .select({ id: entityTags.id, tagKey: entityTags.tagKey, spaceId: entityTags.spaceId })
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

      const scopeRootType = toSyncScopeRootType(target.entityType);
      if (scopeRootType) {
        const afterIds = new Set(afterRows.map((row) => row.id));
        const syncEntries: SyncChangeRecordInput[] = [];
        for (const prev of beforeRows) {
          if (!afterIds.has(prev.id)) {
            syncEntries.push({
              entityType: "entity_tag",
              entityId: prev.id,
              op: "del",
              scopeRootType,
              scopeRootId: target.entityId,
              spaceId: prev.spaceId as SpaceId,
              occurredAt: ts,
            });
          }
        }
        for (const row of afterRows) {
          syncEntries.push({
            entityType: "entity_tag",
            entityId: row.id,
            op: "put",
            scopeRootType,
            scopeRootId: target.entityId,
            spaceId: row.spaceId as SpaceId,
            occurredAt: ts,
          });
        }
        if (syncEntries.length > 0) {
          recordSyncChangeSync(this.ctx.sqlite, workspaceId, syncEntries, ts);
        }
      }

      return nextTags;
    });
  }

  attachTag(
    workspaceId: WorkspaceId,
    spaceId: SpaceId,
    target: EntityRef,
    tagKey: string,
    options?: { readonly id?: EntityTagRecord["id"] | undefined },
  ): Promise<EntityTagRecord> {
    return this.ctx.tx.runAtomic(() => {
      const cleaned = stripTagPrefix(tagKey).trim();
      if (!cleaned) {
        throw new InkadeError("VALIDATION_ERROR", "Tag key must be a non-empty string");
      }

      const root = this.ctx.db
        .select({ trashedAt: entityRoots.trashedAt })
        .from(entityRoots)
        .where(
          and(
            eq(entityRoots.workspaceId, workspaceId),
            eq(entityRoots.entityType, target.entityType),
            eq(entityRoots.entityId, target.entityId),
          ),
        )
        .get();
      if (!root || root.trashedAt !== null) {
        throw new InkadeError(
          "NOT_FOUND",
          `Target entity ${target.entityType}:${target.entityId} not found`,
        );
      }

      const existingRows = this.ctx.db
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
      this.ctx.db.insert(entityTags).values(inserted).run();

      const scopeRootType = toSyncScopeRootType(target.entityType);
      if (scopeRootType) {
        recordSyncChangeSync(
          this.ctx.sqlite,
          workspaceId,
          [
            {
              entityType: "entity_tag",
              entityId: inserted.id,
              op: "put",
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
  }

  detachTag(
    workspaceId: WorkspaceId,
    target: EntityRef,
    tagKey: string,
  ): Promise<EntityTagRecord | null> {
    return this.ctx.tx.runAtomic(() => {
      const cleaned = stripTagPrefix(tagKey).trim();
      if (!cleaned) return null;
      const lower = normalizeTagKey(cleaned);
      const existingRows = this.ctx.db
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
          this.ctx.sqlite,
          workspaceId,
          [
            {
              entityType: "entity_tag",
              entityId: match.id,
              op: "del",
              scopeRootType,
              scopeRootId: target.entityId,
              spaceId: match.spaceId as SpaceId,
              occurredAt: ts,
            },
          ],
          ts,
        );
      }

      this.ctx.db
        .update(entityTags)
        .set({ deletedAt: ts })
        .where(eq(entityTags.id, match.id))
        .run();

      return mapEntityTagRow({ ...match, deletedAt: ts });
    });
  }
}

export function createSqliteEntityTagRepo(ctx: SqliteRepoContext): EntityTagRepo {
  return new SqliteEntityTagRepo(ctx);
}
