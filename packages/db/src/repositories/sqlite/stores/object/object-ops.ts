import { and, asc, desc, eq, isNull, lt, or, sql, type SQL } from "drizzle-orm";
import {
  asAttachmentId,
  asSpaceId,
  asWorkspaceId,
  createId,
  DOCUMENT_VISIBILITIES,
  ID_PREFIXES,
  InkadeError,
  isCustomEntityType,
  jsonRecordSchema,
  normalizeTagKey,
  parseJsonWithSchema,
  sanitizeObjectDataJson,
  SYNC_CHANGELOG_OPS,
  type ContentTrustTier,
  type DocumentVisibility,
  type EntityTypePattern,
  type ObjectRecord,
  type OpenEntityType,
  type SpaceId,
  type WorkspaceId,
} from "@inkade/core";
import { blobs, entityPropertyIndex, objectTypes, objects, spaces } from "../../../../schema/sqlite.ts";
import { claimAttachmentRowSync } from "../../attachment-claim.ts";
import {
  assertStrictIsoTimestamp,
  toSqlLikePattern,
  type SqliteRepoContext,
} from "../../helpers/common.ts";
import {
  deleteEntitySearchIndexSync,
  migrateEntitySpaceSync,
  nowIso,
  syncToPromise,
  upsertSearchIndexAndFtsSync,
} from "../../helpers/index.ts";
import { mapObjectRow } from "../../mappers/entities.ts";
import { buildEntityScopeConditions, type EntityScopePushdownFilter } from "../../scope-pushdown.ts";
import { indexCustomObjectPropertiesSync } from "./entity-property.ts";
import { deleteScopeRootChildChecksumsSync, recordSyncChangeSync } from "../../sync-tracker.ts";

export interface CreateObjectRepoInput {
  readonly id?: string | undefined;
  readonly typeId: OpenEntityType;
  readonly spaceId?: SpaceId | null | undefined;
  readonly parentId?: string | null | undefined;
  readonly title: string;
  readonly summary?: string | undefined;
  readonly icon?: string | null | undefined;
  readonly coverBlobId?: string | null | undefined;
  readonly trustTier?: ContentTrustTier | undefined;
  readonly visibility?: DocumentVisibility | undefined;
  readonly data?: Record<string, unknown> | undefined;
}

export interface UpdateObjectRepoInput {
  readonly spaceId?: SpaceId | null | undefined;
  readonly parentId?: string | null | undefined;
  readonly title?: string | undefined;
  readonly summary?: string | undefined;
  readonly icon?: string | null | undefined;
  readonly coverBlobId?: string | null | undefined;
  readonly trustTier?: ContentTrustTier | undefined;
  readonly visibility?: DocumentVisibility | undefined;
  readonly data?: Record<string, unknown> | undefined;
  readonly expectedVersion?: number | undefined;
}

export interface ListObjectsOptions {
  readonly typeId?: OpenEntityType | undefined;
  readonly spaceId?: SpaceId | undefined;
  readonly parentId?: string | undefined;
  readonly tags?: readonly string[] | undefined;
  readonly q?: string | undefined;
  readonly includeTrashed?: boolean | undefined;
  readonly includeSystem?: boolean | undefined;
  readonly visibility?: DocumentVisibility | undefined;
  readonly scope?: EntityScopePushdownFilter | undefined;
  readonly limit?: number | undefined;
  readonly cursor?: string | undefined;
}

export interface ListObjectsPage {
  readonly objects: readonly ObjectRecord[];
  readonly nextCursor: string | null;
}

type ObjectRow = typeof objects.$inferSelect;

/** Nine polymorphic satellite tables pointing at `objects(type_id, id)` (D2). */
const SATELLITE_COLUMNS: ReadonlyArray<readonly [string, string, string]> = [
  ["entity_tags", "entity_type", "entity_id"],
  ["entity_comments", "target_type", "target_id"],
  ["entity_links", "src_type", "src_id"],
  ["entity_property_index", "entity_type", "entity_id"],
  ["entity_chunks", "entity_type", "entity_id"],
  ["search_index", "entity_type", "entity_id"],
  ["object_blobs", "object_type", "object_id"],
  ["ade_thread_bindings", "target_type", "target_id"],
  ["thread_wake_events", "target_type", "target_id"],
];

function encodeObjectCursor(row: ObjectRow): string {
  return Buffer.from(JSON.stringify({ updatedAt: row.updatedAt, id: row.id }), "utf8").toString("base64url");
}

function decodeObjectCursor(raw: string): { readonly updatedAt: string; readonly id: string } {
  try {
    const parsed: unknown = JSON.parse(Buffer.from(raw, "base64url").toString("utf8"));
    if (
      typeof parsed !== "object" || parsed === null ||
      typeof (parsed as { updatedAt?: unknown }).updatedAt !== "string" ||
      typeof (parsed as { id?: unknown }).id !== "string"
    ) {
      throw new InkadeError("VALIDATION_ERROR", "Invalid object cursor");
    }
    return { updatedAt: (parsed as { updatedAt: string }).updatedAt, id: (parsed as { id: string }).id };
  } catch (err) {
    if (err instanceof InkadeError) throw err;
    throw new InkadeError("VALIDATION_ERROR", "Invalid object cursor", {
      cause: err instanceof Error ? err.message : String(err),
    });
  }
}

/** Resolves the object type's capability flags; custom objects are the only writable kind here. */
function requireWritableCustomType(
  ctx: SqliteRepoContext,
  workspaceId: WorkspaceId,
  typeId: OpenEntityType,
): { readonly capabilities: readonly string[] } {
  if (!isCustomEntityType(typeId)) {
    throw new InkadeError(
      "VALIDATION_ERROR",
      `Generic object writes are not allowed for built-in type "${typeId}"; use its dedicated service`,
    );
  }
  const row = ctx.db
    .select({ capabilitiesJson: objectTypes.capabilitiesJson, deletedAt: objectTypes.deletedAt })
    .from(objectTypes)
    .where(and(eq(objectTypes.workspaceId, workspaceId), eq(objectTypes.typeId, typeId)))
    .get();
  if (!row || row.deletedAt !== null) {
    throw new InkadeError("NOT_FOUND", `Object type "${typeId}" not found`);
  }
  let capabilities: unknown;
  try {
    capabilities = JSON.parse(row.capabilitiesJson);
  } catch {
    capabilities = [];
  }
  return {
    capabilities: Array.isArray(capabilities)
      ? capabilities.filter((cap): cap is string => typeof cap === "string")
      : [],
  };
}

/** Applies the same 6-mouth SQL pushdown used by every other read surface before returning a row. */
function findScopedObjectRow(
  ctx: SqliteRepoContext,
  workspaceId: WorkspaceId,
  objectId: string,
  scope: EntityScopePushdownFilter | undefined,
): ObjectRow | undefined {
  const conditions: SQL[] = [
    eq(objects.workspaceId, workspaceId),
    eq(objects.id, objectId),
    isNull(objects.deletedAt),
  ];
  const effectiveVisibility = scope?.visibility ?? (scope?.includeSystem ? undefined : "user");
  if (effectiveVisibility) conditions.push(eq(objects.visibility, effectiveVisibility));
  const scopeConditions = buildEntityScopeConditions(
    workspaceId,
    ["custom:*"],
    { ...scope, visibility: effectiveVisibility, includeTrashed: true },
    {
      workspaceCol: objects.workspaceId,
      entityTypeCol: objects.typeId,
      entityIdCol: objects.id,
      spaceIdCol: objects.spaceId,
      trashedAtCol: objects.trashedAt,
      visibilityCol: objects.visibility,
      trustTierCol: objects.trustTier,
      includeWorkspacePredicate: false,
    },
  );
  if (!scopeConditions) return undefined;
  conditions.push(...scopeConditions);
  return ctx.db.select().from(objects).where(and(...conditions)).get();
}

function assertCoverBlobLive(ctx: SqliteRepoContext, workspaceId: WorkspaceId, coverBlobId: string): void {
  claimAttachmentRowSync(ctx, workspaceId, asAttachmentId(coverBlobId));
}

function assertSpaceInWorkspaceSync(ctx: SqliteRepoContext, workspaceId: WorkspaceId, spaceId: string): void {
  const space = ctx.db
    .select({ id: spaces.id })
    .from(spaces)
    .where(and(eq(spaces.workspaceId, workspaceId), eq(spaces.id, spaceId)))
    .get();
  if (!space) throw new InkadeError("NOT_FOUND", `Space "${spaceId}" not found`);
}

function syncCustomIndexes(
  ctx: SqliteRepoContext,
  row: ObjectRow,
  capabilities: readonly string[],
): void {
  if (!row.spaceId) {
    deleteEntitySearchIndexSync(ctx.sqlite, row.typeId, row.id);
    ctx.db
      .delete(entityPropertyIndex)
      .where(
        and(
          eq(entityPropertyIndex.workspaceId, row.workspaceId),
          eq(entityPropertyIndex.entityType, row.typeId),
          eq(entityPropertyIndex.entityId, row.id),
        ),
      )
      .run();
    return;
  }
  if (capabilities.includes("customProperties")) {
    indexCustomObjectPropertiesSync(
      ctx,
      asWorkspaceId(row.workspaceId),
      asSpaceId(row.spaceId),
      row.typeId,
      row.id,
      parseJsonWithSchema(row.dataJson, jsonRecordSchema, {}),
      row.updatedAt,
    );
  }
  const searchable = capabilities.includes("search") && row.visibility === DOCUMENT_VISIBILITIES.byKey.User && row.trashedAt === null;
  if (!searchable) {
    deleteEntitySearchIndexSync(ctx.sqlite, row.typeId, row.id);
    return;
  }
  upsertSearchIndexAndFtsSync(ctx.sqlite, {
    entityKey: `obj:${row.id}`,
    workspaceId: row.workspaceId,
    entityType: row.typeId,
    entitySubtype: row.typeId,
    entityId: row.id,
    scopeRootId: row.id,
    spaceId: row.spaceId,
    trustTier: row.trustTier,
    trashedAt: row.trashedAt,
    updatedAt: row.updatedAt,
    title: row.title,
    body: `${row.summary}\n${row.dataJson}`,
  });
}

/** Removes all derived index & satellite artifacts on hard delete while keeping the `del` changelog. */
function clearCustomSyncArtifacts(ctx: SqliteRepoContext, row: ObjectRow): void {
  ctx.sqlite
    .query(
      "DELETE FROM chunk_embeddings WHERE chunk_id IN (SELECT id FROM entity_chunks WHERE entity_type = ? AND entity_id = ?)",
    )
    .run(row.typeId, row.id);
  for (const [table, typeCol, idCol] of SATELLITE_COLUMNS) {
    ctx.sqlite
      .query(`DELETE FROM ${table} WHERE ${typeCol} = ? AND ${idCol} = ?`)
      .run(row.typeId, row.id);
  }
  ctx.sqlite
    .query("DELETE FROM entity_links WHERE workspace_id = ? AND dst_type = ? AND dst_id = ?")
    .run(row.workspaceId, row.typeId, row.id);
  deleteEntitySearchIndexSync(ctx.sqlite, row.typeId, row.id);
  ctx.sqlite
    .query(
      `DELETE FROM sync_entity_checksums WHERE workspace_id = ? AND (entity_id = ? OR scope_root_id = ?)`,
    )
    .run(row.workspaceId, row.id, row.id);
}

/**
 * Full lifecycle of `custom:*` objects. Built-in specialized types are rejected here so a generic
 * writer can never bypass their domain commands (D0). Every mutation runs inside `ctx.tx` and
 * keeps `entity_property_index` / `search_index` / FTS5 consistent with the authoritative header.
 */
export function createObjectOps(ctx: SqliteRepoContext) {
  return {
    createObject(
      workspaceId: WorkspaceId,
      input: CreateObjectRepoInput,
      _options?: { readonly scope?: EntityScopePushdownFilter | undefined },
    ): Promise<ObjectRecord> {
      return ctx.tx.runAtomic(() => {
        const { capabilities } = requireWritableCustomType(ctx, workspaceId, input.typeId);
        const id = input.id ?? createId(ID_PREFIXES.object);
        if (!id.startsWith(`${ID_PREFIXES.object}_`)) {
          throw new InkadeError("VALIDATION_ERROR", `Object id must start with "${ID_PREFIXES.object}_"`);
        }
        if (ctx.db.select({ id: objects.id }).from(objects).where(eq(objects.id, id)).get()) {
          throw new InkadeError("CONFLICT", `Object "${id}" already exists`);
        }
        if (input.spaceId) assertSpaceInWorkspaceSync(ctx, workspaceId, input.spaceId);
        if (input.coverBlobId) assertCoverBlobLive(ctx, workspaceId, input.coverBlobId);
        const data = sanitizeObjectDataJson(input.data ?? {});
        const ts = nowIso();
        const row: ObjectRow = {
          id,
          typeId: input.typeId,
          workspaceId,
          spaceId: input.spaceId ?? null,
          parentId: input.parentId ?? null,
          title: input.title,
          summary: input.summary ?? "",
          icon: input.icon ?? null,
          coverBlobId: input.coverBlobId ?? null,
          trustTier: input.trustTier ?? "owner_authored",
          visibility: input.visibility ?? "user",
          dataJson: JSON.stringify(data),
          ownerAttestedAt: null,
          ownerAttestedBy: null,
          ownerAttestedHash: null,
          version: 1,
          syncSeq: 0,
          trashedAt: null,
          deletedAt: null,
          createdAt: ts,
          updatedAt: ts,
        };
        ctx.db.insert(objects).values(row).run();
        syncCustomIndexes(ctx, row, capabilities);
        recordSyncChangeSync(
          ctx.sqlite,
          workspaceId,
          [
            {
              entityType: row.typeId,
              entityId: row.id,
              op: SYNC_CHANGELOG_OPS.byKey.Put,
              scopeRootType: row.typeId,
              scopeRootId: row.id,
              spaceId: row.spaceId ? asSpaceId(row.spaceId) : null,
              visibility: row.visibility,
              occurredAt: ts,
            },
          ],
          ts,
        );
        return mapObjectRow(row);
      });
    },

    objectIdExists(objectId: string): Promise<boolean> {
      return syncToPromise(() =>
        Boolean(ctx.db.select({ id: objects.id }).from(objects).where(eq(objects.id, objectId)).get()),
      );
    },

    getObjectById(
      workspaceId: WorkspaceId,
      objectId: string,
      options?: { readonly scope?: EntityScopePushdownFilter | undefined },
    ): Promise<ObjectRecord | null> {
      return syncToPromise(() => {
        const row = findScopedObjectRow(ctx, workspaceId, objectId, options?.scope);
        return row ? mapObjectRow(row) : null;
      });
    },

    listObjects(
      workspaceId: WorkspaceId,
      options: ListObjectsOptions = {},
    ): Promise<ListObjectsPage> {
      return syncToPromise(() => {
        const scopeTypes: readonly EntityTypePattern[] = options.typeId
          ? [options.typeId]
          : options.includeSystem
            ? ["*"]
            : ["custom:*"];
        const scopeConditions = buildEntityScopeConditions(
          workspaceId,
          scopeTypes,
          {
            ...options.scope,
            ...(options.spaceId ? { spaceId: options.spaceId } : {}),
            ...(options.visibility
              ? { visibility: options.visibility }
              : options.includeSystem
                ? {}
                : { visibility: "user" as const }),
            includeTrashed: options.includeTrashed,
            includeSystem: options.includeSystem,
          },
          {
            workspaceCol: objects.workspaceId,
            entityTypeCol: objects.typeId,
            entityIdCol: objects.id,
            spaceIdCol: objects.spaceId,
            trashedAtCol: objects.trashedAt,
            visibilityCol: objects.visibility,
            trustTierCol: objects.trustTier,
          },
        );
        if (!scopeConditions) return { objects: [], nextCursor: null };
        const conditions: SQL[] = [...scopeConditions, isNull(objects.deletedAt)];
        if (!options.includeSystem) {
          conditions.push(eq(objects.visibility, options.visibility ?? "user"));
        }
        if (options.typeId) conditions.push(eq(objects.typeId, options.typeId));
        else if (!options.includeSystem) {
          conditions.push(sql`${objects.typeId} >= 'custom:'`, sql`${objects.typeId} < 'custom;'`);
        }
        if (options.parentId) conditions.push(eq(objects.parentId, options.parentId));
        if (options.tags && options.tags.length > 0) {
          for (const rawTag of options.tags) {
            const cleaned = normalizeTagKey(rawTag);
            if (!cleaned) continue;
            conditions.push(
              sql`EXISTS (
                SELECT 1 FROM entity_tags et
                WHERE et.workspace_id = ${objects.workspaceId}
                  AND et.entity_type = ${objects.typeId}
                  AND et.entity_id = ${objects.id}
                  AND et.deleted_at IS NULL
                  AND LOWER(et.tag_key) = ${cleaned}
              )`,
            );
          }
        }
        const trimmedQuery = options.q?.trim();
        if (trimmedQuery) {
          const pattern = toSqlLikePattern(trimmedQuery);
          conditions.push(
            sql`(${objects.title} LIKE ${pattern} ESCAPE '\\' OR ${objects.summary} LIKE ${pattern} ESCAPE '\\' OR EXISTS (SELECT 1 FROM entity_tags et WHERE et.workspace_id = ${objects.workspaceId} AND et.entity_type = ${objects.typeId} AND et.entity_id = ${objects.id} AND et.deleted_at IS NULL AND et.tag_key LIKE ${pattern} ESCAPE '\\'))`,
          );
        }
        if (options.cursor) {
          const cursor = decodeObjectCursor(options.cursor);
          conditions.push(
            or(
              lt(objects.updatedAt, cursor.updatedAt),
              and(eq(objects.updatedAt, cursor.updatedAt), sql`${objects.id} > ${cursor.id}`),
            )!,
          );
        }
        const limit = Math.max(1, Math.min(options.limit ?? 50, 500));
        const rows = ctx.db
          .select()
          .from(objects)
          .where(and(...conditions))
          .orderBy(desc(objects.updatedAt), asc(objects.id))
          .limit(limit + 1)
          .all();
        const hasMore = rows.length > limit;
        const pageRows = hasMore ? rows.slice(0, limit) : rows;
        const last = pageRows[pageRows.length - 1];
        return {
          objects: pageRows.map(mapObjectRow),
          nextCursor: hasMore && last ? encodeObjectCursor(last) : null,
        };
      });
    },

    updateObject(
      workspaceId: WorkspaceId,
      objectId: string,
      input: UpdateObjectRepoInput,
      options?: { readonly scope?: EntityScopePushdownFilter | undefined },
    ): Promise<ObjectRecord> {
      return ctx.tx.runAtomic(() => {
        const row = findScopedObjectRow(ctx, workspaceId, objectId, options?.scope);
        if (!row) throw new InkadeError("NOT_FOUND", `Object "${objectId}" not found`);
        if (input.expectedVersion !== undefined && row.version !== input.expectedVersion) {
          throw new InkadeError(
            "VERSION_CONFLICT",
            `Object "${objectId}" version mismatch: expected ${input.expectedVersion}, got ${row.version}`,
          );
        }
        const { capabilities } = requireWritableCustomType(ctx, workspaceId, row.typeId);
        if (input.spaceId) assertSpaceInWorkspaceSync(ctx, workspaceId, input.spaceId);
        if (input.coverBlobId) assertCoverBlobLive(ctx, workspaceId, input.coverBlobId);
        const data = input.data === undefined ? undefined : sanitizeObjectDataJson(input.data);
        const contentChanged =
          (input.title !== undefined && input.title !== row.title) ||
          (input.summary !== undefined && input.summary !== row.summary) ||
          (data !== undefined && JSON.stringify(data) !== row.dataJson);
        const patch: Partial<typeof objects.$inferInsert> = {
          ...(input.spaceId !== undefined ? { spaceId: input.spaceId } : {}),
          ...(input.parentId !== undefined ? { parentId: input.parentId } : {}),
          ...(input.title !== undefined ? { title: input.title } : {}),
          ...(input.summary !== undefined ? { summary: input.summary } : {}),
          ...(input.icon !== undefined ? { icon: input.icon } : {}),
          ...(input.coverBlobId !== undefined ? { coverBlobId: input.coverBlobId } : {}),
          ...(input.trustTier !== undefined ? { trustTier: input.trustTier } : {}),
          ...(input.visibility !== undefined ? { visibility: input.visibility } : {}),
          ...(data !== undefined ? { dataJson: JSON.stringify(data) } : {}),
          ...(contentChanged
            ? { ownerAttestedAt: null, ownerAttestedBy: null, ownerAttestedHash: null }
            : {}),
          version: row.version + 1,
          updatedAt: nowIso(),
        };
        const updated = ctx.db
          .update(objects)
          .set(patch)
          .where(and(eq(objects.workspaceId, workspaceId), eq(objects.id, objectId), eq(objects.version, row.version)))
          .returning()
          .get();
        if (!updated) throw new InkadeError("VERSION_CONFLICT", `Concurrent update on object "${objectId}"`);
        syncCustomIndexes(ctx, updated, capabilities);
        const visibilityTransition =
          row.visibility === DOCUMENT_VISIBILITIES.byKey.User && updated.visibility === DOCUMENT_VISIBILITIES.byKey.SystemHidden ? "del" : "put";
        if (visibilityTransition === SYNC_CHANGELOG_OPS.byKey.Del || updated.visibility === DOCUMENT_VISIBILITIES.byKey.User) {
          recordSyncChangeSync(
            ctx.sqlite,
            workspaceId,
            [
              {
                entityType: updated.typeId,
                entityId: updated.id,
                op: visibilityTransition,
                scopeRootType: updated.typeId,
                scopeRootId: updated.id,
                spaceId: updated.spaceId ? asSpaceId(updated.spaceId) : null,
                ...(row.spaceId && row.spaceId !== updated.spaceId
                  ? { prevSpaceId: asSpaceId(row.spaceId) }
                  : {}),
                visibility: updated.visibility,
                occurredAt: updated.updatedAt,
              },
            ],
            updated.updatedAt,
          );
          if (visibilityTransition === SYNC_CHANGELOG_OPS.byKey.Put && updated.spaceId && row.spaceId !== updated.spaceId) {
            migrateEntitySpaceSync(
              ctx,
              workspaceId,
              updated.typeId,
              [updated.id],
              asSpaceId(updated.spaceId),
              updated.updatedAt,
            );
          }
        }
        return mapObjectRow(updated);
      });
    },

    trashObject(
      workspaceId: WorkspaceId,
      objectId: string,
      options?: { readonly scope?: EntityScopePushdownFilter | undefined },
    ): Promise<ObjectRecord> {
      return ctx.tx.runAtomic(() => {
        const row = findScopedObjectRow(ctx, workspaceId, objectId, options?.scope);
        if (!row) throw new InkadeError("NOT_FOUND", `Object "${objectId}" not found`);
        requireWritableCustomType(ctx, workspaceId, row.typeId);
        const ts = nowIso();
        const updated = ctx.db
          .update(objects)
          .set({ trashedAt: ts, version: row.version + 1, updatedAt: ts })
          .where(and(eq(objects.workspaceId, workspaceId), eq(objects.id, objectId), eq(objects.version, row.version)))
          .returning()
          .get();
        if (!updated) throw new InkadeError("VERSION_CONFLICT", `Concurrent update on object "${objectId}"`);
        // Trash keeps `deleted_at IS NULL` so binaries remain GC-protected, but drops FTS visibility.
        deleteEntitySearchIndexSync(ctx.sqlite, row.typeId, objectId);
        if (updated.visibility === DOCUMENT_VISIBILITIES.byKey.User) {
          recordSyncChangeSync(
            ctx.sqlite,
            workspaceId,
            [
              {
                entityType: updated.typeId,
                entityId: updated.id,
                op: SYNC_CHANGELOG_OPS.byKey.Put,
                scopeRootType: updated.typeId,
                scopeRootId: updated.id,
                spaceId: updated.spaceId ? asSpaceId(updated.spaceId) : null,
                visibility: updated.visibility,
                occurredAt: ts,
              },
            ],
            ts,
          );
        }
        return mapObjectRow(updated);
      });
    },

    restoreObject(
      workspaceId: WorkspaceId,
      objectId: string,
      options?: { readonly scope?: EntityScopePushdownFilter | undefined },
    ): Promise<ObjectRecord> {
      return ctx.tx.runAtomic(() => {
        const row = findScopedObjectRow(ctx, workspaceId, objectId, options?.scope);
        if (!row) throw new InkadeError("NOT_FOUND", `Object "${objectId}" not found`);
        const { capabilities } = requireWritableCustomType(ctx, workspaceId, row.typeId);
        let coverBlobId = row.coverBlobId;
        if (coverBlobId) {
          const blob = ctx.db
            .select({ id: blobs.id })
            .from(blobs)
            .where(and(eq(blobs.workspaceId, workspaceId), eq(blobs.id, coverBlobId), isNull(blobs.deletedAt)))
            .get();
          if (!blob) coverBlobId = null;
          else claimAttachmentRowSync(ctx, workspaceId, asAttachmentId(coverBlobId));
        }
        const ts = nowIso();
        const updated = ctx.db
          .update(objects)
          .set({ trashedAt: null, coverBlobId, version: row.version + 1, updatedAt: ts })
          .where(and(eq(objects.workspaceId, workspaceId), eq(objects.id, objectId), eq(objects.version, row.version)))
          .returning()
          .get();
        if (!updated) throw new InkadeError("VERSION_CONFLICT", `Concurrent update on object "${objectId}"`);
        syncCustomIndexes(ctx, updated, capabilities);
        if (updated.visibility === DOCUMENT_VISIBILITIES.byKey.User) {
          recordSyncChangeSync(
            ctx.sqlite,
            workspaceId,
            [
              {
                entityType: updated.typeId,
                entityId: updated.id,
                op: SYNC_CHANGELOG_OPS.byKey.Put,
                scopeRootType: updated.typeId,
                scopeRootId: updated.id,
                spaceId: updated.spaceId ? asSpaceId(updated.spaceId) : null,
                visibility: updated.visibility,
                occurredAt: ts,
              },
            ],
            ts,
          );
        }
        return mapObjectRow(updated);
      });
    },

    /** Restores imported object timestamps under workspace + id + type_id with strict ISO checks. */
    restoreImportedObjectTimestamps(
      workspaceId: WorkspaceId,
      objectId: string,
      typeId: OpenEntityType,
      createdAt: string,
      updatedAt: string,
    ): Promise<void> {
      assertStrictIsoTimestamp(createdAt, "createdAt");
      assertStrictIsoTimestamp(updatedAt, "updatedAt");
      return ctx.tx.runAtomic(() => {
        const result = ctx.sqlite
          .query(
            "UPDATE objects SET created_at = ?, updated_at = ? WHERE workspace_id = ? AND id = ? AND type_id = ?",
          )
          .run(createdAt, updatedAt, workspaceId, objectId, typeId);
        if (result.changes !== 1) {
          throw new InkadeError(
            "NOT_FOUND",
            `Imported object "${objectId}" was not found`,
          );
        }
      });
    },

    hardDeleteObject(
      workspaceId: WorkspaceId,
      objectId: string,
      options?: { readonly scope?: EntityScopePushdownFilter | undefined },
    ): Promise<boolean> {
      return ctx.tx.runAtomic(() => {
        const row = findScopedObjectRow(ctx, workspaceId, objectId, options?.scope);
        if (!row) return false;
        requireWritableCustomType(ctx, workspaceId, row.typeId);
        const ts = nowIso();
        recordSyncChangeSync(
          ctx.sqlite,
          workspaceId,
          [
            {
              entityType: row.typeId,
              entityId: row.id,
              op: SYNC_CHANGELOG_OPS.byKey.Del,
              scopeRootType: row.typeId,
              scopeRootId: row.id,
              spaceId: row.spaceId ? asSpaceId(row.spaceId) : null,
              visibility: row.visibility,
              occurredAt: ts,
            },
          ],
          ts,
        );
        deleteScopeRootChildChecksumsSync(ctx.sqlite, workspaceId, row.typeId, row.id);
        clearCustomSyncArtifacts(ctx, row);
        ctx.db.delete(objects).where(and(eq(objects.workspaceId, workspaceId), eq(objects.id, objectId))).run();
        const violations = ctx.sqlite.query("PRAGMA foreign_key_check").all();
        if (violations.length > 0) {
          throw new InkadeError(
            "CONFLICT",
            `Hard delete of object "${objectId}" left ${violations.length} foreign-key violations`,
          );
        }
        return true;
      });
    },

    countLiveObjectsByCustomType(workspaceId: WorkspaceId, typeId: OpenEntityType): Promise<number> {
      return syncToPromise(() => {
        if (!isCustomEntityType(typeId)) return 0;
        const row = ctx.sqlite
          .query<{ count: number }, [string, string]>(
            `SELECT COUNT(*) AS count FROM objects WHERE workspace_id = ? AND type_id = ? AND deleted_at IS NULL`,
          )
          .get(workspaceId, typeId);
        return Number(row?.count ?? 0);
      });
    },
  };
}
