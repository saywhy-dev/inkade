import { and, eq } from "drizzle-orm";
import {
  asWorkspaceId,
  type AttachmentId,
  type ContentTrustTier,
  type DocumentVisibility,
  type OpenEntityType,
  type SpaceId,
  type WorkspaceId,
} from "@inkade/core";
import type { InkadeSqliteDb } from "../../../client.ts";
import { objects } from "../../../schema/sqlite.ts";
import { nowIso, syncToPromise, type SqliteRepoContext } from "./common.ts";
import { seedBuiltInObjectTypesSync } from "./object-types-seed.ts";

/**
 * The single authority for the `objects` header (D0 field-ownership matrix).
 *
 * Every specialized row (`documents` / `outline_nodes` / `tasks` / `projects`) references
 * `objects(id) ON DELETE CASCADE`, so `upsertObjectRootSync` MUST run first inside the same
 * `withTx`. Overlapping columns on specialized tables are same-transaction projections; this
 * module is their only writer.
 */

export interface EntityRootRecord {
  readonly entityType: OpenEntityType;
  readonly entityId: string;
  readonly workspaceId: WorkspaceId;
  readonly spaceId: SpaceId | null;
  readonly trashedAt: string | null;
}

export interface RegisterObjectRootInput {
  readonly entityType: OpenEntityType;
  readonly entityId: string;
  readonly workspaceId: WorkspaceId;
  readonly spaceId: SpaceId | null;
  readonly trashedAt?: string | null | undefined;
  readonly title?: string | null | undefined;
  readonly summary?: string | null | undefined;
  readonly icon?: string | null | undefined;
  readonly trustTier?: ContentTrustTier | null | undefined;
  readonly visibility?: DocumentVisibility | null | undefined;
  readonly ownerAttestedAt?: string | null | undefined;
  readonly ownerAttestedBy?: string | null | undefined;
  readonly ownerAttestedHash?: string | null | undefined;
  readonly version?: number | undefined;
  readonly createdAt?: string | undefined;
  readonly updatedAt?: string | undefined;
}

export interface ObjectRootHeaderPatch {
  readonly title?: string | null | undefined;
  readonly summary?: string | null | undefined;
  readonly icon?: string | null | undefined;
  readonly trustTier?: ContentTrustTier | null | undefined;
  readonly visibility?: DocumentVisibility | null | undefined;
  readonly ownerAttestedAt?: string | null | undefined;
  readonly ownerAttestedBy?: string | null | undefined;
  readonly ownerAttestedHash?: string | null | undefined;
  readonly coverBlobId?: AttachmentId | null | undefined;
  readonly dataJson?: string | undefined;
  readonly version?: number | undefined;
  readonly versionIncrement?: boolean | undefined;
}

export interface SyncObjectRootTrashOptions {
  readonly updatedAt?: string | undefined;
  readonly version?: number | undefined;
}

/** Backwards-compatible input name used by every former entity-root caller. */
export type RegisterEntityRootInput = RegisterObjectRootInput;

function rootWhere(
  db: InkadeSqliteDb,
  workspaceId: WorkspaceId,
  entityType: OpenEntityType,
  entityId: string,
) {
  return and(
    eq(objects.workspaceId, workspaceId),
    eq(objects.typeId, entityType),
    eq(objects.id, entityId),
  );
}

/**
 * Seeds the 26 built-in object types, then inserts (or refreshes) the `objects` header.
 * Re-registering an existing root never erases a presentation header unless explicitly supplied.
 */
export function upsertObjectRootSync(db: InkadeSqliteDb, input: RegisterObjectRootInput): void {
  const ts = input.updatedAt ?? nowIso();
  seedBuiltInObjectTypesSync(db, input.workspaceId, ts);
  const existing = db
    .select({ createdAt: objects.createdAt })
    .from(objects)
    .where(rootWhere(db, input.workspaceId, input.entityType, input.entityId))
    .get();
  const values = {
    id: input.entityId,
    typeId: input.entityType,
    workspaceId: input.workspaceId,
    spaceId: input.spaceId,
    title: input.title ?? "",
    summary: input.summary ?? "",
    icon: input.icon ?? null,
    trustTier: input.trustTier ?? "owner_authored",
    visibility: input.visibility ?? "user",
    ownerAttestedAt: input.ownerAttestedAt ?? null,
    ownerAttestedBy: input.ownerAttestedBy ?? null,
    ownerAttestedHash: input.ownerAttestedHash ?? null,
    ...(input.version !== undefined ? { version: input.version } : {}),
    trashedAt: input.trashedAt ?? null,
    createdAt: input.createdAt ?? existing?.createdAt ?? ts,
    updatedAt: ts,
  };
  if (existing) {
    db.update(objects)
      .set({
        workspaceId: values.workspaceId,
        spaceId: values.spaceId,
        trashedAt: values.trashedAt,
        ...(input.title !== undefined ? { title: input.title ?? "" } : {}),
        ...(input.summary !== undefined ? { summary: input.summary ?? "" } : {}),
        ...(input.icon !== undefined ? { icon: input.icon } : {}),
        ...(input.trustTier !== undefined ? { trustTier: input.trustTier ?? "owner_authored" } : {}),
        ...(input.visibility !== undefined ? { visibility: input.visibility ?? "user" } : {}),
        ...(input.ownerAttestedAt !== undefined ? { ownerAttestedAt: input.ownerAttestedAt } : {}),
        ...(input.ownerAttestedBy !== undefined ? { ownerAttestedBy: input.ownerAttestedBy } : {}),
        ...(input.ownerAttestedHash !== undefined ? { ownerAttestedHash: input.ownerAttestedHash } : {}),
        ...(input.version !== undefined ? { version: input.version } : {}),
        updatedAt: ts,
      })
      .where(rootWhere(db, input.workspaceId, input.entityType, input.entityId))
      .run();
    return;
  }
  db.insert(objects).values(values).run();
}

/** Atomically mirrors a specialized table's `space_id` into the authoritative header. */
function updateObjectRootSpaceSync(
  db: InkadeSqliteDb,
  workspaceId: WorkspaceId,
  entityType: OpenEntityType,
  entityId: string,
  spaceId: SpaceId | null,
): void {
  db.update(objects)
    .set({ spaceId, updatedAt: nowIso() })
    .where(rootWhere(db, workspaceId, entityType, entityId))
    .run();
}

/**
 * Mirrors trash state. Trash sets `trashedAt` while keeping `deletedAt IS NULL`, which is the
 * D0/D5 GC protection for recoverable objects.
 */
export function syncObjectRootTrashStateSync(
  db: InkadeSqliteDb,
  workspaceId: WorkspaceId,
  entityType: OpenEntityType,
  entityId: string,
  trashedAt: string | null,
  deletedAt?: string | null,
  options?: SyncObjectRootTrashOptions,
): void {
  let nextVersion: number | undefined;
  if (options?.version !== undefined) {
    nextVersion = options.version;
  } else if (deletedAt !== undefined && deletedAt !== null) {
    nextVersion = 1;
  }
  db.update(objects)
    .set({
      trashedAt,
      ...(deletedAt !== undefined ? { deletedAt } : {}),
      updatedAt: options?.updatedAt ?? nowIso(),
      ...(nextVersion !== undefined ? { version: nextVersion } : {}),
    })
    .where(rootWhere(db, workspaceId, entityType, entityId))
    .run();
}

/** Mirrors presentation header + trust fields into `objects` from a dedicated domain writer. */
export function syncObjectRootTitleTrustSync(
  db: InkadeSqliteDb,
  workspaceId: WorkspaceId,
  entityType: OpenEntityType,
  entityId: string,
  patch: ObjectRootHeaderPatch,
  occurredAt?: string,
): void {
  const ts = occurredAt ?? nowIso();
  const changes: Record<string, unknown> = { updatedAt: ts };
  for (const key of [
    "title",
    "summary",
    "icon",
    "trustTier",
    "visibility",
    "ownerAttestedAt",
    "ownerAttestedBy",
    "ownerAttestedHash",
    "coverBlobId",
    "dataJson",
  ] as const) {
    if (patch[key] !== undefined) changes[key] = patch[key];
  }
  if (patch.version !== undefined) {
    changes.version = patch.version;
  } else if (patch.versionIncrement) {
    const row = db.select({ version: objects.version }).from(objects).where(rootWhere(db, workspaceId, entityType, entityId)).get();
    changes.version = (row?.version ?? 1) + 1;
  }
  db.update(objects).set(changes).where(rootWhere(db, workspaceId, entityType, entityId)).run();
}

/** Removes a root header. All polymorphic satellite rows cascade via `(type_id, id)`. */
export function deleteObjectRootSync(
  db: InkadeSqliteDb,
  workspaceId: WorkspaceId,
  entityType: OpenEntityType,
  entityId: string,
): void {
  db.delete(objects).where(rootWhere(db, workspaceId, entityType, entityId)).run();
}

function mapRootRow(row: typeof objects.$inferSelect): EntityRootRecord {
  return {
    entityType: row.typeId,
    entityId: row.id,
    workspaceId: asWorkspaceId(row.workspaceId),
    spaceId: row.spaceId as SpaceId | null,
    trashedAt: row.trashedAt,
  };
}

/** Legacy `object` store facade: all operations delegate to the canonical header helpers. */
export function createEntityRootStore(ctx: SqliteRepoContext) {
  return {
    get(
      workspaceId: WorkspaceId,
      entityType: OpenEntityType,
      entityId: string,
    ): Promise<EntityRootRecord | null> {
      return syncToPromise(() => {
        const row = ctx.db.select().from(objects).where(rootWhere(ctx.db, workspaceId, entityType, entityId)).get();
        return row ? mapRootRow(row) : null;
      });
    },
    register(input: RegisterObjectRootInput): Promise<void> {
      return syncToPromise(() => upsertObjectRootSync(ctx.db, input));
    },
    updateSpace(
      workspaceId: WorkspaceId,
      entityType: OpenEntityType,
      entityId: string,
      spaceId: SpaceId | null,
    ): Promise<void> {
      return syncToPromise(() => updateObjectRootSpaceSync(ctx.db, workspaceId, entityType, entityId, spaceId));
    },
    markTrashed(
      workspaceId: WorkspaceId,
      entityType: OpenEntityType,
      entityId: string,
      trashedAt: string | null,
    ): Promise<void> {
      return syncToPromise(() => syncObjectRootTrashStateSync(ctx.db, workspaceId, entityType, entityId, trashedAt));
    },
    delete(workspaceId: WorkspaceId, entityType: OpenEntityType, entityId: string): Promise<void> {
      return syncToPromise(() => deleteObjectRootSync(ctx.db, workspaceId, entityType, entityId));
    },
  };
}
