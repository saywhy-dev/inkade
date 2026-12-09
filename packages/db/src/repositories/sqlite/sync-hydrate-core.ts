import { and, eq, inArray } from "drizzle-orm";
import { asSpaceId, type SyncEntityType } from "@inkade/core";
import { documents, spaces, workspaces } from "../../schema/sqlite.ts";
import type { SyncHydratedEntityItem, SyncScopeFilter } from "../ports/sync.port.ts";
import {
  chunkIdsForInArray,
  loadTagsForDocumentsSync,
  type SqliteRepoContext,
} from "./helpers.ts";
import { mapSpaceRow, mapWorkspaceRow } from "./mappers/index.ts";
import {
  isEntitySpaceAllowed,
  loadAllowedDocMetaMap,
  type AllowedDocMetaMap,
  type ScopedDocumentMetaRow,
} from "./sync-hydrate-scope.ts";

/** Hydrated `syncSeq` lookup keyed by entity id, for one entity type. */
export type SyncSeqMap = Map<string, number>;

/** Immutable hydration context shared by every entity-family hydrator. */
export interface SyncHydrateContext {
  readonly ctx: SqliteRepoContext;
  readonly workspaceId: string;
  readonly scope: SyncScopeFilter;
}

/** Pending sync items as received from the pull request. */
export interface SyncHydrateItem {
  readonly entityType: SyncEntityType;
  readonly entityId: string;
  readonly syncSeq: number;
}

/** Loads the scope-relevant document columns for chunked id batches. */
function loadScopedDocumentRows(
  ctx: SqliteRepoContext,
  workspaceId: string,
  ids: readonly string[],
): readonly ScopedDocumentMetaRow[] {
  return chunkIdsForInArray(ids).flatMap((chunk) =>
    ctx.db
      .select({
        id: documents.id,
        spaceId: documents.spaceId,
        kind: documents.kind,
        visibility: documents.visibility,
        trashedAt: documents.trashedAt,
      })
      .from(documents)
      .where(and(eq(documents.workspaceId, workspaceId), inArray(documents.id, chunk)))
      .all(),
  );
}

/** Scope-aware document lookup shared by every document-dependent entity family. */
export function loadAllowedDocumentMeta(
  hydrate: SyncHydrateContext,
  docIds: readonly string[],
): AllowedDocMetaMap {
  return loadAllowedDocMetaMap(
    hydrate.ctx,
    hydrate.workspaceId,
    docIds,
    hydrate.scope,
    loadScopedDocumentRows,
    (ctx, ids) => loadTagsForDocumentsSync(ctx.db, ids),
  );
}

/** Chunks an id list and flattens each batch read. */
export function loadRowsByIds<T>(
  ids: readonly string[],
  read: (chunk: readonly string[]) => readonly T[],
): T[] {
  return chunkIdsForInArray(ids).flatMap((chunk) => read(chunk));
}

/** Builds the per-entity-type `syncSeq` maps that drive hydration ordering. */
export function groupItemsByEntityType(
  items: readonly SyncHydrateItem[],
): Map<SyncEntityType, SyncSeqMap> {
  const byType = new Map<SyncEntityType, SyncSeqMap>();
  for (const item of items) {
    const map = byType.get(item.entityType) ?? new Map<string, number>();
    map.set(item.entityId, item.syncSeq);
    byType.set(item.entityType, map);
  }
  return byType;
}

/** Hydrates the single workspace row (only when it is itself part of the change set). */
export function hydrateWorkspaceEntity(
  hydrate: SyncHydrateContext,
  wsMap: SyncSeqMap | undefined,
): SyncHydratedEntityItem[] {
  if (!wsMap?.has(hydrate.workspaceId)) return [];
  const row = hydrate.ctx.db
    .select()
    .from(workspaces)
    .where(eq(workspaces.id, hydrate.workspaceId))
    .get();
  if (!row) return [];
  return [
    {
      entityType: "workspace",
      entityId: row.id,
      syncSeq: wsMap.get(hydrate.workspaceId)!,
      spaceId: null,
      documentId: null,
      data: mapWorkspaceRow(row),
    },
  ];
}

/** Hydrates spaces that survive the Server-Enforced scope gate. */
export function hydrateSpaceEntities(
  hydrate: SyncHydrateContext,
  spaceMap: SyncSeqMap | undefined,
): SyncHydratedEntityItem[] {
  if (!spaceMap || spaceMap.size === 0) return [];
  const results: SyncHydratedEntityItem[] = [];
  for (const chunk of chunkIdsForInArray([...spaceMap.keys()])) {
    const rows = hydrate.ctx.db
      .select()
      .from(spaces)
      .where(and(eq(spaces.workspaceId, hydrate.workspaceId), inArray(spaces.id, chunk)))
      .all();
    for (const row of rows) {
      if (!isEntitySpaceAllowed(row.id, hydrate.scope)) continue;
      results.push({
        entityType: "space",
        entityId: row.id,
        syncSeq: spaceMap.get(row.id)!,
        spaceId: asSpaceId(row.id),
        documentId: null,
        data: mapSpaceRow(row),
      });
    }
  }
  return results;
}
