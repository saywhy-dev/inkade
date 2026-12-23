import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import {
  CORE_ENTITY_TYPES,
  createId,
  deduplicateTags,
  ID_PREFIXES,
  normalizeTagKey,
  type OpenEntityType,
  type SpaceId,
  type SyncChangelogOp,
  type SyncEntityType,
} from "@inkade/core";
import { entityTags } from "../../../../schema/sqlite.ts";
import type { SyncChangeRecordInput } from "../sync-audit/types.ts";
import { chunkIdsForInArray, nowIso, type SqliteRepoContext } from "../../helpers/common.ts";
import { recordSyncChangeSync } from "../../sync-tracker.ts";

export function loadTagsForEntitiesSync(
  db: SqliteRepoContext["db"],
  workspaceId: string,
  entityType: OpenEntityType,
  entityIds: readonly string[],
): Map<string, string[]> {
  const map = new Map<string, string[]>();
  if (entityIds.length === 0) return map;

  const rows = chunkIdsForInArray([...new Set(entityIds)]).flatMap((chunk) =>
    db
      .select()
      .from(entityTags)
      .where(
        and(
          eq(entityTags.workspaceId, workspaceId),
          eq(entityTags.entityType, entityType),
          isNull(entityTags.deletedAt),
          inArray(entityTags.entityId, chunk),
        ),
      )
      .orderBy(asc(sql`rowid`))
      .all(),
  );

  for (const row of rows) {
    const list = map.get(row.entityId);
    if (list) list.push(row.tagKey);
    else map.set(row.entityId, [row.tagKey]);
  }
  return map;
}

export interface MutateEntityTagsParams {
  readonly workspaceId: string;
  readonly spaceId: string;
  readonly entityType: OpenEntityType;
  readonly entityId: string;
  readonly tags: readonly string[];
}

type IndexableTagRow = {
  readonly id: string;
  readonly spaceId: string;
  readonly entityType: OpenEntityType;
  readonly entityId: string;
};

/** `entity_property_index` has no first-class sync scope root; every other entity does. */
function toTagSyncScopeRootType(entityType: OpenEntityType): SyncEntityType | null {
  return entityType === CORE_ENTITY_TYPES.byKey.EntityPropertyIndex ? null : entityType as SyncEntityType;
}

function toSyncEntry(
  row: IndexableTagRow,
  op: SyncChangelogOp,
  ts: string,
): SyncChangeRecordInput | null {
  const scopeRootType = toTagSyncScopeRootType(row.entityType);
  if (!scopeRootType) return null;
  return {
    entityType: CORE_ENTITY_TYPES.byKey.EntityTag,
    entityId: row.id,
    op,
    scopeRootType,
    scopeRootId: row.entityId,
    spaceId: row.spaceId as SpaceId,
    occurredAt: ts,
  };
}

function isIndexed(sqlite: SqliteRepoContext["sqlite"], workspaceId: string, entityId: string): boolean {
  const checksum = sqlite
    .query<{ entity_id: string }, [string, string]>(
      `SELECT entity_id FROM sync_entity_checksums
       WHERE workspace_id = ? AND entity_type = 'entity_tag' AND entity_id = ?`,
    )
    .get(workspaceId, entityId);
  const changelog = sqlite
    .query<{ entity_id: string }, [string, string]>(
      `SELECT entity_id FROM sync_changelog
       WHERE workspace_id = ? AND entity_type = 'entity_tag' AND entity_id = ?`,
    )
    .get(workspaceId, entityId);
  return Boolean(checksum && changelog);
}

/**
 * Repairs a missing/stale sync index for an already-persisted `entity_tags` row.
 * Must be called inside the active transaction so the relationship and its index commit together.
 */
export function ensureEntityTagIndexedSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
  row: IndexableTagRow,
  ts: string = nowIso(),
): boolean {
  if (isIndexed(ctx.sqlite, workspaceId, row.id)) return false;
  const entry = toSyncEntry(row, "put", ts);
  if (!entry) return false;
  recordSyncChangeSync(ctx.sqlite, workspaceId, [entry], ts);
  return true;
}

/**
 * Single transactional entry point for every `entity_tags` insert/update/soft-delete.
 *
 * The relationship write, `sync_changelog` row and `sync_entity_checksums` row are emitted in the
 * same SQLite transaction. A hit on an existing row also verifies its index and repairs drift
 * instead of silently returning. Any thrown error rolls the whole unit back with no half index.
 */
export function replaceEntityTagsSync(
  ctx: SqliteRepoContext,
  params: MutateEntityTagsParams,
): string[] {
  return ctx.tx.runSyncAtomic(() => {
    const ts = nowIso();
    const targetTags = deduplicateTags(params.tags);
    const desiredByLower = new Map<string, string>();
    for (const tag of targetTags) {
      desiredByLower.set(normalizeTagKey(tag), tag);
    }

    const existingRows = ctx.db
      .select()
      .from(entityTags)
      .where(
        and(
          eq(entityTags.workspaceId, params.workspaceId),
          eq(entityTags.entityType, params.entityType),
          eq(entityTags.entityId, params.entityId),
          isNull(entityTags.deletedAt),
        ),
      )
      .all();

    const keptLower = new Set<string>();
    const syncEntries: SyncChangeRecordInput[] = [];

    for (const row of existingRows) {
      const lower = normalizeTagKey(row.tagKey);
      const desired = desiredByLower.get(lower);
      if (!desired) {
        ctx.db
          .update(entityTags)
          .set({ deletedAt: ts })
          .where(eq(entityTags.id, row.id))
          .run();
        // The parent document/task changelog carries cumulative `prev_tags_json`, which is the
        // authoritative signal for tag-scope revocation. A standalone entity_tag `del` here would
        // leak a phantom tombstone to restricted tokens on the next delta page, so only clear the
        // standalone checksum. Explicit unbind/detach/rename paths still emit their own `del`.
        ctx.sqlite
          .query(
            `DELETE FROM sync_entity_checksums
             WHERE workspace_id = ? AND entity_type = 'entity_tag' AND entity_id = ?`,
          )
          .run(params.workspaceId, row.id);
        continue;
      }
      keptLower.add(lower);
      if (row.spaceId !== params.spaceId || row.tagKey !== desired) {
        ctx.db
          .update(entityTags)
          .set({ spaceId: params.spaceId, tagKey: desired })
          .where(eq(entityTags.id, row.id))
          .run();
      }
      // Existing row hits must repair a missing/stale index instead of returning silently.
      if (!isIndexed(ctx.sqlite, params.workspaceId, row.id)) {
        const put = toSyncEntry({ ...row, spaceId: params.spaceId }, "put", ts);
        if (put) syncEntries.push(put);
      }
    }

    const toInsert = targetTags.filter((tag) => !keptLower.has(normalizeTagKey(tag)));
    if (toInsert.length > 0) {
      const insertedRows = toInsert.map((tagKey) => ({
        id: createId(ID_PREFIXES.entityTag),
        workspaceId: params.workspaceId,
        spaceId: params.spaceId,
        entityType: params.entityType,
        entityId: params.entityId,
        tagKey,
        createdAt: ts,
        deletedAt: null,
      }));
      ctx.db.insert(entityTags).values(insertedRows).run();
      for (const row of insertedRows) {
        const put = toSyncEntry(row, "put", ts);
        if (put) syncEntries.push(put);
      }
    }

    if (syncEntries.length > 0) {
      recordSyncChangeSync(ctx.sqlite, params.workspaceId, syncEntries, ts);
    }
    return targetTags;
  });
}

export function addEntityTagsSync(
  ctx: SqliteRepoContext,
  params: MutateEntityTagsParams,
): string[] {
  const existing =
    loadTagsForEntitiesSync(ctx.db, params.workspaceId, params.entityType, [params.entityId]).get(
      params.entityId,
    ) ?? [];
  const merged = deduplicateTags([...existing, ...params.tags]);
  return replaceEntityTagsSync(ctx, { ...params, tags: merged });
}
