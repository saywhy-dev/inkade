import { and, asc, eq, inArray, isNull, notInArray, or } from "drizzle-orm";
import { reconcileInlineBlobRefsSync } from "../../helpers/inline-blob-refs.ts";
import {
  asSpaceId,
  CORE_ENTITY_TYPES,
  createId,
  ID_PREFIXES,
  InkadeError,
  OBJECT_BLOB_SOURCES,
  type AttachmentId,
  type AttachmentRecord,
  type EntityAttachmentRecord,
  type EntityRef,
  type ObjectBlobRecord,
  type ObjectBlobRole,
  type ObjectBlobSource,
  type OpenEntityType,
  type SyncChangelogOp,
  type WorkspaceId,
} from "@inkade/core";
import { blobs, entityComments, objectBlobs, objects } from "../../../../schema/sqlite.ts";
import { claimAttachmentRowSync } from "../../attachment-claim.ts";
import { clearCoverBlobSync } from "./attachment-ops.ts";
import {
  loadExtractedTextDerivativeMapSync,
  nowIso,
  syncToPromise,
  type SqliteRepoContext,
} from "../../helpers/index.ts";
import { mapAttachmentRow, mapObjectBlobRow } from "../../mappers/entities.ts";
import { recordSyncChangeSync } from "../../sync-tracker.ts";
import type {
  BindEntityAttachmentInput,
  BindObjectBlobStoreInput,
  ReconcileInlineBlobRefsInput,
  ReconcileInlineBlobRefsResult,
} from "../blob.store.ts";

type ObjectBlobRow = typeof objectBlobs.$inferSelect;

function toSyncScopeRootType(entityType: OpenEntityType): OpenEntityType | null {
  return entityType === CORE_ENTITY_TYPES.byKey.EntityPropertyIndex ? null : entityType;
}

/** Resolves comment inline refs onto their parent object (D5), keeping one authoritative FK. */
function resolveBindingTarget(
  ctx: SqliteRepoContext,
  workspaceId: WorkspaceId,
  entityType: OpenEntityType,
  entityId: string,
  source: ObjectBlobSource,
  sourceRefId: string,
): { objectType: OpenEntityType; objectId: string; sourceRefId: string } {
  if (entityType !== CORE_ENTITY_TYPES.byKey.EntityComment) {
    return { objectType: entityType, objectId: entityId, sourceRefId };
  }
  const comment = ctx.db
    .select({ targetType: entityComments.targetType, targetId: entityComments.targetId })
    .from(entityComments)
    .where(and(eq(entityComments.workspaceId, workspaceId), eq(entityComments.id, entityId)))
    .get();
  if (!comment) {
    throw new InkadeError("NOT_FOUND", `Entity comment "${entityId}" not found`);
  }
  return {
    objectType: comment.targetType,
    objectId: comment.targetId,
    sourceRefId: source === OBJECT_BLOB_SOURCES.byKey.InlineRef && sourceRefId === "" ? entityId : sourceRefId,
  };
}

function assertLiveObjectRoot(ctx: SqliteRepoContext, workspaceId: WorkspaceId, objectType: OpenEntityType, objectId: string): void {
  const root = ctx.db
    .select({ deletedAt: objects.deletedAt, trashedAt: objects.trashedAt })
    .from(objects)
    .where(and(eq(objects.workspaceId, workspaceId), eq(objects.typeId, objectType), eq(objects.id, objectId)))
    .get();
  if (!root || root.deletedAt !== null || root.trashedAt !== null) {
    throw new InkadeError("NOT_FOUND", `Target entity ${objectType}:${objectId} not found`);
  }
}

/** Read projection compatible with the pre-V3.2 `EntityAttachmentRecord`. */
function mapLegacyBindingRow(row: ObjectBlobRow): EntityAttachmentRecord {
  return {
    id: row.id as EntityAttachmentRecord["id"],
    workspaceId: row.workspaceId as EntityAttachmentRecord["workspaceId"],
    // Workspace-level objects have no space; the legacy DTO still requires a branded id.
    spaceId: asSpaceId(row.spaceId || "workspace"),
    entityType: row.objectType,
    entityId: row.objectId,
    attachmentId: row.blobId as EntityAttachmentRecord["attachmentId"],
    role: row.role,
    createdAt: row.createdAt,
    deletedAt: row.deletedAt,
  };
}

function emitBindingChange(
  ctx: SqliteRepoContext,
  workspaceId: WorkspaceId,
  row: ObjectBlobRow,
  op: SyncChangelogOp,
  ts: string,
): void {
  const scopeRootType = toSyncScopeRootType(row.objectType);
  if (!scopeRootType) return;
  recordSyncChangeSync(ctx.sqlite, workspaceId, [{
    entityType: CORE_ENTITY_TYPES.byKey.ObjectBlob,
    entityId: row.id,
    op,
    scopeRootType,
    scopeRootId: row.objectId,
    spaceId: row.spaceId ? asSpaceId(row.spaceId) : null,
    entitySubtype: row.role,
    occurredAt: ts,
  }], ts);
}

/** Inserts one binding inside the caller's transaction; used by both explicit and inline paths. */
function insertObjectBlobSync(
  ctx: SqliteRepoContext,
  workspaceId: WorkspaceId,
  input: {
    readonly id?: string | undefined;
    readonly spaceId: string | null;
    readonly objectType: OpenEntityType;
    readonly objectId: string;
    readonly blobId: AttachmentId;
    readonly role: ObjectBlobRole;
    readonly source: ObjectBlobSource;
    readonly sourceRefId: string;
  },
): ObjectBlobRow {
  const ts = nowIso();
  const row: ObjectBlobRow = {
    id: input.id ?? createId(ID_PREFIXES.entityAttachment),
    workspaceId,
    spaceId: input.spaceId,
    objectType: input.objectType,
    objectId: input.objectId,
    blobId: input.blobId,
    role: input.role,
    source: input.source,
    sourceRefId: input.sourceRefId,
    createdAt: ts,
    deletedAt: null,
  };
  ctx.db.insert(objectBlobs).values(row).run();
  emitBindingChange(ctx, workspaceId, row, "put", ts);
  return row;
}

export function createEntityAttachmentOps(ctx: SqliteRepoContext) {
  return {

  bindEntityAttachment(
    workspaceId: WorkspaceId,
    input: BindEntityAttachmentInput,
  ): Promise<EntityAttachmentRecord> {
    return ctx.tx.runAtomic(() => {
      const target = resolveBindingTarget(ctx, workspaceId, input.entityType, input.entityId, "explicit", "");
      assertLiveObjectRoot(ctx, workspaceId, target.objectType, target.objectId);
      claimAttachmentRowSync(ctx, workspaceId, input.attachmentId);

      const existing = ctx.db.select().from(objectBlobs).where(and(
        eq(objectBlobs.workspaceId, workspaceId),
        eq(objectBlobs.objectType, target.objectType),
        eq(objectBlobs.objectId, target.objectId),
        eq(objectBlobs.blobId, input.attachmentId),
        eq(objectBlobs.role, input.role),
        eq(objectBlobs.source, "explicit"),
        isNull(objectBlobs.deletedAt),
      )).get();
      if (existing) {
        if (existing.spaceId !== input.spaceId) {
          const ts = nowIso();
          ctx.db.update(objectBlobs).set({ spaceId: input.spaceId }).where(eq(objectBlobs.id, existing.id)).run();
          emitBindingChange(ctx, workspaceId, { ...existing, spaceId: input.spaceId }, "put", ts);
          return mapLegacyBindingRow({ ...existing, spaceId: input.spaceId });
        }
        return mapLegacyBindingRow(existing);
      }
      return mapLegacyBindingRow(insertObjectBlobSync(ctx, workspaceId, {
        id: input.id, spaceId: input.spaceId, objectType: target.objectType, objectId: target.objectId,
        blobId: input.attachmentId, role: input.role, source: OBJECT_BLOB_SOURCES.byKey.Explicit, sourceRefId: "",
      }));
    });
  },

  bindObjectBlob(workspaceId: WorkspaceId, input: BindObjectBlobStoreInput): Promise<ObjectBlobRecord> {
    return ctx.tx.runAtomic(() => {
      const source: ObjectBlobSource = input.source ?? "explicit";
      const target = resolveBindingTarget(ctx, workspaceId, input.objectType, input.objectId, source, input.sourceRefId ?? "");
      assertLiveObjectRoot(ctx, workspaceId, target.objectType, target.objectId);
      claimAttachmentRowSync(ctx, workspaceId, input.blobId);
      const row = insertObjectBlobSync(ctx, workspaceId, {
        id: input.id, spaceId: input.spaceId ?? null, objectType: target.objectType, objectId: target.objectId,
        blobId: input.blobId, role: input.role ?? "attachment", source, sourceRefId: target.sourceRefId,
      });
      return mapObjectBlobRow(row);
    });
  },

  unbindEntityAttachment(
    workspaceId: WorkspaceId,
    attachmentId: AttachmentId,
    target: EntityRef,
    role?: ObjectBlobRole,
  ): Promise<readonly EntityAttachmentRecord[]> {
    return ctx.tx.runAtomic(() => {
      const resolved = resolveBindingTarget(ctx, workspaceId, target.entityType, target.entityId, "explicit", "");
      const conditions = [
        eq(objectBlobs.workspaceId, workspaceId),
        eq(objectBlobs.blobId, attachmentId),
        eq(objectBlobs.objectType, resolved.objectType),
        eq(objectBlobs.objectId, resolved.objectId),
        eq(objectBlobs.source, "explicit"),
        isNull(objectBlobs.deletedAt),
      ];
      if (role !== undefined) conditions.push(eq(objectBlobs.role, role));
      const matching = ctx.db.select().from(objectBlobs).where(and(...conditions)).all();
      if (matching.length === 0) return [];
      const ts = nowIso();
      ctx.db.update(objectBlobs).set({ deletedAt: ts }).where(and(...conditions)).run();
      for (const row of matching) emitBindingChange(ctx, workspaceId, row, "del", ts);
      return matching.map((row) => mapLegacyBindingRow({ ...row, deletedAt: ts }));
    });
  },

  /** Soft-unbinds object_blobs, optionally restricted to a comment's `source_ref_id`. */
  unbindObjectBlobs(
    workspaceId: WorkspaceId,
    objectType: OpenEntityType,
    objectId: string,
    options?: {
      readonly blobId?: AttachmentId | undefined;
      readonly source?: ObjectBlobSource | undefined;
      readonly sourceRefId?: string | undefined;
      readonly role?: ObjectBlobRole | undefined;
    },
  ): Promise<readonly ObjectBlobRecord[]> {
    return ctx.tx.runAtomic(() => {
      const conditions = [
        eq(objectBlobs.workspaceId, workspaceId),
        eq(objectBlobs.objectType, objectType),
        eq(objectBlobs.objectId, objectId),
        isNull(objectBlobs.deletedAt),
      ];
      if (options?.blobId) conditions.push(eq(objectBlobs.blobId, options.blobId));
      if (options?.source) conditions.push(eq(objectBlobs.source, options.source));
      if (options?.sourceRefId !== undefined) conditions.push(eq(objectBlobs.sourceRefId, options.sourceRefId));
      if (options?.role) conditions.push(eq(objectBlobs.role, options.role));
      const matching = ctx.db.select().from(objectBlobs).where(and(...conditions)).all();
      if (matching.length === 0) return [];
      const ts = nowIso();
      ctx.db.update(objectBlobs).set({ deletedAt: ts }).where(and(...conditions)).run();
      for (const row of matching) emitBindingChange(ctx, workspaceId, row, "del", ts);
      return matching.map((row) => mapObjectBlobRow({ ...row, deletedAt: ts }));
    });
  },

  listBindingsForEntity(workspaceId: WorkspaceId, target: EntityRef): Promise<readonly EntityAttachmentRecord[]> {
    return syncToPromise(() => {
      const resolved = resolveBindingTarget(ctx, workspaceId, target.entityType, target.entityId, "explicit", "");
      return ctx.db.select().from(objectBlobs).where(and(
        eq(objectBlobs.workspaceId, workspaceId),
        eq(objectBlobs.objectType, resolved.objectType),
        eq(objectBlobs.objectId, resolved.objectId),
        isNull(objectBlobs.deletedAt),
      )).orderBy(asc(objectBlobs.createdAt), asc(objectBlobs.id)).all().map(mapLegacyBindingRow);
    });
  },

  listBindingsForAttachment(
    workspaceId: WorkspaceId,
    attachmentId: AttachmentId,
    options?: { readonly includeDeleted?: boolean | undefined },
  ): Promise<readonly EntityAttachmentRecord[]> {
    return syncToPromise(() => {
      const conditions = [eq(objectBlobs.workspaceId, workspaceId), eq(objectBlobs.blobId, attachmentId)];
      if (!options?.includeDeleted) conditions.push(isNull(objectBlobs.deletedAt));
      return ctx.db.select().from(objectBlobs).where(and(...conditions))
        .orderBy(asc(objectBlobs.createdAt), asc(objectBlobs.id)).all().map(mapLegacyBindingRow);
    });
  },

  listObjectBlobs(
    workspaceId: WorkspaceId,
    objectType: OpenEntityType,
    objectId: string,
    options?: {
      readonly includeDeleted?: boolean | undefined;
      readonly sourceRefId?: string | undefined;
      readonly excludeSourceRefIds?: readonly string[] | undefined;
      readonly source?: ObjectBlobSource | undefined;
    },
  ): Promise<readonly ObjectBlobRecord[]> {
    return syncToPromise(() => {
      const conditions = [
        eq(objectBlobs.workspaceId, workspaceId),
        eq(objectBlobs.objectType, objectType),
        eq(objectBlobs.objectId, objectId),
      ];
      if (!options?.includeDeleted) conditions.push(isNull(objectBlobs.deletedAt));
      if (options?.sourceRefId !== undefined) conditions.push(eq(objectBlobs.sourceRefId, options.sourceRefId));
      if (options?.excludeSourceRefIds && options.excludeSourceRefIds.length > 0) {
        conditions.push(
          or(
            isNull(objectBlobs.sourceRefId),
            eq(objectBlobs.sourceRefId, ""),
            notInArraySafe(objectBlobs.sourceRefId, [...options.excludeSourceRefIds]),
          )!,
        );
      }
      if (options?.source) conditions.push(eq(objectBlobs.source, options.source));
      return ctx.db.select().from(objectBlobs).where(and(...conditions))
        .orderBy(asc(objectBlobs.createdAt), asc(objectBlobs.id)).all().map(mapObjectBlobRow);
    });
  },

  listObjectBlobsByBlob(workspaceId: WorkspaceId, blobId: AttachmentId): Promise<readonly ObjectBlobRecord[]> {
    return syncToPromise(() =>
      ctx.db.select().from(objectBlobs)
        .where(and(eq(objectBlobs.workspaceId, workspaceId), eq(objectBlobs.blobId, blobId), isNull(objectBlobs.deletedAt)))
        .orderBy(asc(objectBlobs.createdAt))
        .all()
        .map(mapObjectBlobRow),
    );
  },

  listAttachmentsByEntity(workspaceId: WorkspaceId, target: EntityRef): Promise<readonly AttachmentRecord[]> {
    return syncToPromise(() => {
      const resolved = resolveBindingTarget(ctx, workspaceId, target.entityType, target.entityId, "explicit", "");
      const rows = ctx.db.select({ blob: blobs }).from(objectBlobs)
        .innerJoin(blobs, eq(blobs.id, objectBlobs.blobId))
        .where(and(
          eq(objectBlobs.workspaceId, workspaceId),
          eq(objectBlobs.objectType, resolved.objectType),
          eq(objectBlobs.objectId, resolved.objectId),
          isNull(objectBlobs.deletedAt),
        ))
        .orderBy(asc(objectBlobs.createdAt), asc(blobs.id))
        .all();
      const derivatives = loadExtractedTextDerivativeMapSync(
        ctx.db,
        workspaceId,
        rows.map((row) => row.blob.id),
      );
      const seen = new Set<string>();
      const attachments: AttachmentRecord[] = [];
      for (const row of rows) {
        if (seen.has(row.blob.id)) continue;
        seen.add(row.blob.id);
        attachments.push(mapAttachmentRow(row.blob, derivatives.get(row.blob.id) ?? null));
      }
      return attachments;
    });
  },

  /** Nulls a tombstoned cover on every live object (D4); a live cover is left untouched. */
  clearTombstonedCoverBlob(workspaceId: WorkspaceId, coverBlobId: AttachmentId): boolean {
    return ctx.tx.runSyncAtomic(() => {
      const blob = ctx.db
        .select({ deletedAt: blobs.deletedAt })
        .from(blobs)
        .where(and(eq(blobs.workspaceId, workspaceId), eq(blobs.id, coverBlobId)))
        .get();
      if (!blob || blob.deletedAt === null) return false;
      clearCoverBlobSync(ctx, workspaceId, [coverBlobId], nowIso());
      return true;
    });
  },

  /** Authoritative in-transaction `inline_ref` reconciler (D5); never touches `explicit` rows. */
  reconcileInlineBlobRefs(input: ReconcileInlineBlobRefsInput): ReconcileInlineBlobRefsResult {
    return ctx.tx.runSyncAtomic(() => reconcileInlineBlobRefsSync(ctx, {
      workspaceId: input.workspaceId,
      objectType: input.objectType,
      objectId: input.objectId,
      authorizedBlobIds: input.authorizedBlobIds,
      ...(input.sourceRefId !== undefined ? { sourceRefId: input.sourceRefId } : {}),
      ...(input.role !== undefined ? { role: input.role } : {}),
      ...(input.spaceId !== undefined ? { spaceId: input.spaceId } : {}),
      ...(input.callerActorKey !== undefined ? { callerActorKey: input.callerActorKey } : {}),
      ...(input.hasBlobMarker !== undefined ? { hasBlobMarker: input.hasBlobMarker } : {}),
      ...(input.occurredAt !== undefined ? { occurredAt: input.occurredAt } : {}),
    }));
  },

  listObjectBlobsByBlobIds(workspaceId: WorkspaceId, blobIds: readonly AttachmentId[]): Promise<readonly ObjectBlobRecord[]> {
    return syncToPromise(() => {
      if (blobIds.length === 0) return [];
      return ctx.db.select().from(objectBlobs)
        .where(and(eq(objectBlobs.workspaceId, workspaceId), inArray(objectBlobs.blobId, [...blobIds]), isNull(objectBlobs.deletedAt)))
        .all()
        .map(mapObjectBlobRow);
    });
  },

  listCoverRefsForBlob(workspaceId: WorkspaceId, blobId: AttachmentId): Promise<readonly EntityRef[]> {
    return syncToPromise(() =>
      ctx.db
        .select({ entityType: objects.typeId, entityId: objects.id })
        .from(objects)
        .where(and(eq(objects.workspaceId, workspaceId), eq(objects.coverBlobId, blobId), isNull(objects.deletedAt)))
        .all(),
    );
  },
  };
}

/** `notInArray` guarded for an empty list (an empty exclusion must match everything). */
function notInArraySafe(column: typeof objectBlobs.sourceRefId, values: readonly string[]) {
  return values.length === 0 ? undefined : notInArray(column, [...values]);
}

