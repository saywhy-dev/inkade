import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import {
  createId,
  deduplicateTags,
  ID_PREFIXES,
  normalizeTagKey,
  type EntityType,
} from "@inkade/core";
import type { InkadeSqliteDb } from "../../../client.ts";
import { entityTags } from "../../../schema/sqlite.ts";
import { chunkIdsForInArray, nowIso } from "./common.ts";

export function loadTagsForEntitiesSync(
  db: InkadeSqliteDb,
  workspaceId: string,
  entityType: EntityType,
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
  readonly entityType: EntityType;
  readonly entityId: string;
  readonly tags: readonly string[];
}

export function replaceEntityTagsSync(
  db: InkadeSqliteDb,
  params: MutateEntityTagsParams,
): string[] {
  const targetTags = deduplicateTags(params.tags);
  const desiredByLower = new Map<string, string>();
  for (const tag of targetTags) {
    desiredByLower.set(normalizeTagKey(tag), tag);
  }

  const ts = nowIso();
  const existingRows = db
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
  for (const row of existingRows) {
    const lower = normalizeTagKey(row.tagKey);
    const desired = desiredByLower.get(lower);
    if (!desired) {
      db.update(entityTags)
        .set({ deletedAt: ts })
        .where(eq(entityTags.id, row.id))
        .run();
      continue;
    }
    keptLower.add(lower);
    if (row.spaceId !== params.spaceId || row.tagKey !== desired) {
      db.update(entityTags)
        .set({ spaceId: params.spaceId, tagKey: desired })
        .where(eq(entityTags.id, row.id))
        .run();
    }
  }

  const toInsert = targetTags.filter((tag) => !keptLower.has(normalizeTagKey(tag)));
  if (toInsert.length > 0) {
    db.insert(entityTags)
      .values(
        toInsert.map((tagKey) => ({
          id: createId(ID_PREFIXES.entityTag),
          workspaceId: params.workspaceId,
          spaceId: params.spaceId,
          entityType: params.entityType,
          entityId: params.entityId,
          tagKey,
          createdAt: ts,
          deletedAt: null,
        })),
      )
      .run();
  }

  return targetTags;
}

export function addEntityTagsSync(
  db: InkadeSqliteDb,
  params: MutateEntityTagsParams,
): string[] {
  const existing = loadTagsForEntitiesSync(db, params.workspaceId, params.entityType, [
    params.entityId,
  ]).get(params.entityId) ?? [];
  const merged = deduplicateTags([...existing, ...params.tags]);
  return replaceEntityTagsSync(db, {
    ...params,
    tags: merged,
  });
}
