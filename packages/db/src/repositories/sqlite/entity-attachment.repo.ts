import { and, asc, eq, isNull } from "drizzle-orm";
import {
  asSpaceId,
  createId,
  ID_PREFIXES,
  InkadeError,
  type AttachmentId,
  type AttachmentRecord,
  type EntityAttachmentRecord,
  type EntityAttachmentRole,
  type EntityRef,
  type EntityType,
  type SyncEntityType,
  type WorkspaceId,
} from "@inkade/core";
import { attachments, entityAttachments, entityRoots } from "../../schema/sqlite.ts";
import type {
  BindEntityAttachmentInput,
  EntityAttachmentRepo,
} from "../ports/entity.port.ts";
import type { SyncChangeRecordInput } from "../ports/sync.port.ts";
import { nowIso, syncToPromise, type SqliteRepoContext } from "./helpers/index.ts";
import { mapAttachmentRow, mapEntityAttachmentRow } from "./mappers/entities.ts";
import { recordSyncChangeSync } from "./sync-tracker.ts";

function toSyncScopeRootType(entityType: EntityType): SyncEntityType | null {
  return entityType === "entity_property_index" ? null : entityType;
}

export class SqliteEntityAttachmentRepo implements EntityAttachmentRepo {
  constructor(private readonly ctx: SqliteRepoContext) {}

  bindEntityAttachment(
    workspaceId: WorkspaceId,
    input: BindEntityAttachmentInput,
  ): Promise<EntityAttachmentRecord> {
    return this.ctx.tx.runAtomic(() => {
      const root = this.ctx.db
        .select({ trashedAt: entityRoots.trashedAt })
        .from(entityRoots)
        .where(
          and(
            eq(entityRoots.workspaceId, workspaceId),
            eq(entityRoots.entityType, input.entityType),
            eq(entityRoots.entityId, input.entityId),
          ),
        )
        .get();
      if (!root || root.trashedAt !== null) {
        throw new InkadeError(
          "NOT_FOUND",
          `Target entity ${input.entityType}:${input.entityId} not found`,
        );
      }

      const att = this.ctx.db
        .select({ id: attachments.id })
        .from(attachments)
        .where(and(eq(attachments.workspaceId, workspaceId), eq(attachments.id, input.attachmentId)))
        .get();
      if (!att) {
        throw new InkadeError("NOT_FOUND", `Attachment "${input.attachmentId}" not found`);
      }

      const existing = this.ctx.db
        .select()
        .from(entityAttachments)
        .where(
          and(
            eq(entityAttachments.workspaceId, workspaceId),
            eq(entityAttachments.entityType, input.entityType),
            eq(entityAttachments.entityId, input.entityId),
            eq(entityAttachments.attachmentId, input.attachmentId),
            eq(entityAttachments.role, input.role),
            isNull(entityAttachments.deletedAt),
          ),
        )
        .get();
      if (existing) {
        if (existing.spaceId !== input.spaceId) {
          this.ctx.db
            .update(entityAttachments)
            .set({ spaceId: input.spaceId })
            .where(eq(entityAttachments.id, existing.id))
            .run();
          return mapEntityAttachmentRow({ ...existing, spaceId: input.spaceId });
        }
        return mapEntityAttachmentRow(existing);
      }

      const ts = nowIso();
      const inserted: typeof entityAttachments.$inferSelect = {
        id: input.id ?? createId(ID_PREFIXES.entityAttachment),
        workspaceId,
        spaceId: input.spaceId,
        entityType: input.entityType,
        entityId: input.entityId,
        attachmentId: input.attachmentId,
        role: input.role,
        createdAt: ts,
        deletedAt: null,
      };
      this.ctx.db.insert(entityAttachments).values(inserted).run();

      const scopeRootType = toSyncScopeRootType(input.entityType);
      if (scopeRootType) {
        recordSyncChangeSync(
          this.ctx.sqlite,
          workspaceId,
          [
            {
              entityType: "entity_attachment",
              entityId: inserted.id,
              op: "put",
              scopeRootType,
              scopeRootId: input.entityId,
              spaceId: input.spaceId,
              entitySubtype: inserted.role,
              occurredAt: ts,
            },
          ],
          ts,
        );
      }

      return mapEntityAttachmentRow(inserted);
    });
  }

  unbindEntityAttachment(
    workspaceId: WorkspaceId,
    attachmentId: AttachmentId,
    target: EntityRef,
    role?: EntityAttachmentRole,
  ): Promise<readonly EntityAttachmentRecord[]> {
    return this.ctx.tx.runAtomic(() => {
      const conditions = [
        eq(entityAttachments.workspaceId, workspaceId),
        eq(entityAttachments.attachmentId, attachmentId),
        eq(entityAttachments.entityType, target.entityType),
        eq(entityAttachments.entityId, target.entityId),
        isNull(entityAttachments.deletedAt),
      ];
      if (role !== undefined) {
        conditions.push(eq(entityAttachments.role, role));
      }

      const matching = this.ctx.db
        .select()
        .from(entityAttachments)
        .where(and(...conditions))
        .all();
      if (matching.length === 0) return [];

      const ts = nowIso();
      this.ctx.db
        .update(entityAttachments)
        .set({ deletedAt: ts })
        .where(and(...conditions))
        .run();

      const scopeRootType = toSyncScopeRootType(target.entityType);
      if (scopeRootType) {
        const entries: SyncChangeRecordInput[] = matching.map((row) => ({
          entityType: "entity_attachment",
          entityId: row.id,
          op: "del",
          scopeRootType,
          scopeRootId: target.entityId,
          spaceId: asSpaceId(row.spaceId),
          entitySubtype: row.role,
          occurredAt: ts,
        }));
        recordSyncChangeSync(this.ctx.sqlite, workspaceId, entries, ts);
      }

      return matching.map((row) => mapEntityAttachmentRow({ ...row, deletedAt: ts }));
    });
  }

  listBindingsForEntity(
    workspaceId: WorkspaceId,
    target: EntityRef,
  ): Promise<readonly EntityAttachmentRecord[]> {
    return syncToPromise(() =>
      this.ctx.db
        .select()
        .from(entityAttachments)
        .where(
          and(
            eq(entityAttachments.workspaceId, workspaceId),
            eq(entityAttachments.entityType, target.entityType),
            eq(entityAttachments.entityId, target.entityId),
            isNull(entityAttachments.deletedAt),
          ),
        )
        .orderBy(asc(entityAttachments.createdAt), asc(entityAttachments.id))
        .all()
        .map(mapEntityAttachmentRow),
    );
  }

  listBindingsForAttachment(
    workspaceId: WorkspaceId,
    attachmentId: AttachmentId,
    options?: { readonly includeDeleted?: boolean | undefined },
  ): Promise<readonly EntityAttachmentRecord[]> {
    return syncToPromise(() => {
      const conditions = [
        eq(entityAttachments.workspaceId, workspaceId),
        eq(entityAttachments.attachmentId, attachmentId),
      ];
      if (!options?.includeDeleted) {
        conditions.push(isNull(entityAttachments.deletedAt));
      }
      return this.ctx.db
        .select()
        .from(entityAttachments)
        .where(and(...conditions))
        .orderBy(asc(entityAttachments.createdAt), asc(entityAttachments.id))
        .all()
        .map(mapEntityAttachmentRow);
    });
  }

  listAttachmentsByEntity(
    workspaceId: WorkspaceId,
    target: EntityRef,
  ): Promise<readonly AttachmentRecord[]> {
    return syncToPromise(() => {
      const rows = this.ctx.db
        .select({ attachment: attachments })
        .from(entityAttachments)
        .innerJoin(attachments, eq(attachments.id, entityAttachments.attachmentId))
        .where(
          and(
            eq(entityAttachments.workspaceId, workspaceId),
            eq(entityAttachments.entityType, target.entityType),
            eq(entityAttachments.entityId, target.entityId),
            isNull(entityAttachments.deletedAt),
          ),
        )
        .orderBy(asc(entityAttachments.createdAt), asc(attachments.id))
        .all();
      return rows.map((r) => mapAttachmentRow(r.attachment));
    });
  }
}

export function createSqliteEntityAttachmentRepo(ctx: SqliteRepoContext): EntityAttachmentRepo {
  return new SqliteEntityAttachmentRepo(ctx);
}
