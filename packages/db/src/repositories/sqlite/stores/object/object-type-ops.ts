import { and, asc, eq, isNull } from "drizzle-orm";
import {
  InkadeError,
  isCustomEntityType,
  type ObjectCapability,
  type ObjectDefaultLayout,
  type ObjectTypeIcon,
  type ObjectTypeRecord,
  type OpenEntityType,
  type WorkspaceId,
  CORE_ENTITY_TYPES,
  SYNC_CHANGELOG_OPS,
} from "@inkade/core";
import { objectTypes } from "../../../../schema/sqlite.ts";
import { nowIso, syncToPromise, type SqliteRepoContext } from "../../helpers/common.ts";
import { mapObjectTypeRow } from "../../mappers/entities.ts";
import { recordSyncChangeSync } from "../../sync-tracker.ts";

export interface CreateObjectTypeRepoInput {
  readonly typeId: OpenEntityType;
  readonly name: string;
  readonly pluralName: string;
  readonly icon?: ObjectTypeIcon | null | undefined;
  readonly description?: string | undefined;
  readonly capabilities?: readonly ObjectCapability[] | undefined;
  readonly defaultLayout?: ObjectDefaultLayout | undefined;
  readonly allowAgentWrite?: boolean | undefined;
}

export interface UpdateObjectTypeRepoInput {
  readonly name?: string | undefined;
  readonly pluralName?: string | undefined;
  readonly icon?: ObjectTypeIcon | null | undefined;
  readonly description?: string | undefined;
  readonly capabilities?: readonly ObjectCapability[] | undefined;
  readonly defaultLayout?: ObjectDefaultLayout | undefined;
  readonly allowAgentWrite?: boolean | undefined;
  readonly expectedVersion?: number | undefined;
}

function requireCustomTypeId(typeId: OpenEntityType): void {
  if (!isCustomEntityType(typeId)) {
    throw new InkadeError("VALIDATION_ERROR", `Object type "${typeId}" is built-in and immutable`);
  }
}

/**
 * Governance-protected `object_types` registry. Built-in rows are immutable (D1); only
 * `custom:<slug>` types can be created/updated/soft-deleted, and deletion requires zero live
 * `objects` rows (enforced here AND by `fk_objects_object_type ON DELETE RESTRICT`).
 * Principal-level governance is enforced one layer up by `ObjectTypeService` (Wave 4).
 */
export function createObjectTypeOps(ctx: SqliteRepoContext) {
  const whereType = (workspaceId: WorkspaceId, typeId: OpenEntityType) =>
    and(eq(objectTypes.workspaceId, workspaceId), eq(objectTypes.typeId, typeId));

  return {
    listObjectTypes(
      workspaceId: WorkspaceId,
      options?: { readonly includeDeleted?: boolean | undefined },
    ): Promise<readonly ObjectTypeRecord[]> {
      return syncToPromise(() => {
        const conditions = [eq(objectTypes.workspaceId, workspaceId)];
        if (!options?.includeDeleted) conditions.push(isNull(objectTypes.deletedAt));
        return ctx.db
          .select()
          .from(objectTypes)
          .where(and(...conditions))
          .orderBy(asc(objectTypes.typeId))
          .all()
          .map(mapObjectTypeRow);
      });
    },

    getObjectType(
      workspaceId: WorkspaceId,
      typeId: OpenEntityType,
    ): Promise<ObjectTypeRecord | null> {
      return syncToPromise(() => {
        const row = ctx.db.select().from(objectTypes).where(whereType(workspaceId, typeId)).get();
        return row ? mapObjectTypeRow(row) : null;
      });
    },

    createObjectType(
      workspaceId: WorkspaceId,
      input: CreateObjectTypeRepoInput,
    ): Promise<ObjectTypeRecord> {
      return ctx.tx.runAtomic(() => {
        requireCustomTypeId(input.typeId);
        const existing = ctx.db.select().from(objectTypes).where(whereType(workspaceId, input.typeId)).get();
        if (existing) {
          throw new InkadeError("CONFLICT", `Object type "${input.typeId}" already exists`);
        }
        const ts = nowIso();
        const row: typeof objectTypes.$inferSelect = {
          workspaceId,
          typeId: input.typeId,
          name: input.name,
          pluralName: input.pluralName,
          icon: input.icon ?? "box",
          description: input.description ?? "",
          capabilitiesJson: JSON.stringify([...(input.capabilities ?? [])]),
          defaultLayout: input.defaultLayout ?? "table",
          builtIn: false,
          allowAgentWrite: input.allowAgentWrite ?? false,
          version: 1,
          createdAt: ts,
          updatedAt: ts,
          deletedAt: null,
        };
        ctx.db.insert(objectTypes).values(row).run();
        recordSyncChangeSync(
          ctx.sqlite,
          workspaceId,
          [
            {
              entityType: CORE_ENTITY_TYPES.byKey.ObjectType,
              entityId: row.typeId,
              op: SYNC_CHANGELOG_OPS.byKey.Put,
              scopeRootType: CORE_ENTITY_TYPES.byKey.ObjectType,
              scopeRootId: row.typeId,
              occurredAt: ts,
            },
          ],
          ts,
        );
        return mapObjectTypeRow(row);
      });
    },

    updateObjectType(
      workspaceId: WorkspaceId,
      typeId: OpenEntityType,
      input: UpdateObjectTypeRepoInput,
    ): Promise<ObjectTypeRecord> {
      return ctx.tx.runAtomic(() => {
        requireCustomTypeId(typeId);
        const existing = ctx.db.select().from(objectTypes).where(whereType(workspaceId, typeId)).get();
        if (!existing || existing.deletedAt !== null) {
          throw new InkadeError("NOT_FOUND", `Object type "${typeId}" not found`);
        }
        if (input.expectedVersion !== undefined && existing.version !== input.expectedVersion) {
          throw new InkadeError(
            "VERSION_CONFLICT",
            `Object type "${typeId}" version mismatch: expected ${input.expectedVersion}, got ${existing.version}`,
          );
        }
        const ts = nowIso();
        const updated = ctx.db
          .update(objectTypes)
          .set({
            ...(input.name !== undefined ? { name: input.name } : {}),
            ...(input.pluralName !== undefined ? { pluralName: input.pluralName } : {}),
            ...(input.icon !== undefined ? { icon: input.icon ?? "box" } : {}),
            ...(input.description !== undefined ? { description: input.description } : {}),
            ...(input.capabilities !== undefined
              ? { capabilitiesJson: JSON.stringify([...input.capabilities]) }
              : {}),
            ...(input.defaultLayout !== undefined ? { defaultLayout: input.defaultLayout } : {}),
            ...(input.allowAgentWrite !== undefined ? { allowAgentWrite: input.allowAgentWrite } : {}),
            version: existing.version + 1,
            updatedAt: ts,
          })
          .where(and(whereType(workspaceId, typeId), eq(objectTypes.version, existing.version)))
          .returning()
          .get();
        if (!updated) {
          throw new InkadeError("VERSION_CONFLICT", `Concurrent update on object type "${typeId}"`);
        }
        recordSyncChangeSync(
          ctx.sqlite,
          workspaceId,
          [
            {
              entityType: CORE_ENTITY_TYPES.byKey.ObjectType,
              entityId: updated.typeId,
              op: SYNC_CHANGELOG_OPS.byKey.Put,
              scopeRootType: CORE_ENTITY_TYPES.byKey.ObjectType,
              scopeRootId: updated.typeId,
              occurredAt: ts,
            },
          ],
          ts,
        );
        return mapObjectTypeRow(updated);
      });
    },

    softDeleteObjectType(
      workspaceId: WorkspaceId,
      typeId: OpenEntityType,
      expectedVersion?: number,
    ): Promise<boolean> {
      return ctx.tx.runAtomic(() => {
        requireCustomTypeId(typeId);
        const existing = ctx.db.select().from(objectTypes).where(whereType(workspaceId, typeId)).get();
        if (!existing || existing.deletedAt !== null) return false;
        if (expectedVersion !== undefined && existing.version !== expectedVersion) {
          throw new InkadeError(
            "VERSION_CONFLICT",
            `Object type "${typeId}" version mismatch: expected ${expectedVersion}, got ${existing.version}`,
          );
        }
        const liveObjects = ctx.sqlite
          .query<{ count: number }, [string, string]>(
            `SELECT COUNT(*) AS count FROM objects
             WHERE workspace_id = ? AND type_id = ? AND deleted_at IS NULL`,
          )
          .get(workspaceId, typeId);
        if ((liveObjects?.count ?? 0) > 0) {
          throw new InkadeError(
            "CONFLICT",
            `Cannot delete object type "${typeId}" while objects still reference it`,
          );
        }
        const ts = nowIso();
        ctx.db
          .update(objectTypes)
          .set({ deletedAt: ts, version: existing.version + 1, updatedAt: ts })
          .where(and(whereType(workspaceId, typeId), eq(objectTypes.version, existing.version)))
          .run();
        recordSyncChangeSync(
          ctx.sqlite,
          workspaceId,
          [
            {
              entityType: CORE_ENTITY_TYPES.byKey.ObjectType,
              entityId: typeId,
              op: SYNC_CHANGELOG_OPS.byKey.Del,
              scopeRootType: CORE_ENTITY_TYPES.byKey.ObjectType,
              scopeRootId: typeId,
              occurredAt: ts,
            },
          ],
          ts,
        );
        return true;
      });
    },

    countLiveObjectsByType(workspaceId: WorkspaceId, typeId: OpenEntityType): Promise<number> {
      return syncToPromise(() => {
        const row = ctx.sqlite
          .query<{ count: number }, [string, string]>(
            `SELECT COUNT(*) AS count FROM objects
             WHERE workspace_id = ? AND type_id = ? AND deleted_at IS NULL`,
          )
          .get(workspaceId, typeId);
        return Number(row?.count ?? 0);
      });
    },
  };
}
