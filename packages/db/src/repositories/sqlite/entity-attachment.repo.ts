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
import { attachments, documentAssets, entityAttachments, entityRoots } from "../../schema/sqlite.ts";
import type {
  BindEntityAttachmentInput,
  EntityAttachmentRepo,
} from "../ports/entity.port.ts";
import type { SyncChangeRecordInput } from "../ports/sync.port.ts";
import { nowIso, syncToPromise, type SqliteRepoContext } from "./helpers/index.ts";
import { claimAttachmentRowSync } from "./attachment-claim.ts";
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

      // Atomic claim inside the binding transaction: a reclaimed attachment can never gain a new
      // live binding, and a live draft loses its lease the instant it becomes referenced (P0-06).
      claimAttachmentRowSync(this.ctx, workspaceId, input.attachmentId, nowIso());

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

      this.releaseClaimIfUnreferencedSync(workspaceId, attachmentId);

      return matching.map((row) => mapEntityAttachmentRow({ ...row, deletedAt: ts }));
    });
  }

  /**
   * Releases the attachment claim once the last live reference is gone, so an attachment the user
   * deliberately detached becomes reclaimable again instead of leaking storage forever.
   * A still-referenced attachment keeps its claim and therefore stays out of the orphan sweep.
   */
  private releaseClaimIfUnreferencedSync(workspaceId: WorkspaceId, attachmentId: AttachmentId): void {
    const liveBinding = this.ctx.db
      .select({ id: entityAttachments.id })
      .from(entityAttachments)
      .where(
        and(
          eq(entityAttachments.workspaceId, workspaceId),
          eq(entityAttachments.attachmentId, attachmentId),
          isNull(entityAttachments.deletedAt),
        ),
      )
      .get();
    if (liveBinding) return;
    const liveAsset = this.ctx.db
      .select({ id: documentAssets.id })
      .from(documentAssets)
      .where(and(eq(documentAssets.workspaceId, workspaceId), eq(documentAssets.attachmentId, attachmentId)))
      .get();
    if (liveAsset) return;
    this.ctx.db
      .update(attachments)
      .set({ claimedAt: null })
      .where(
        and(
          eq(attachments.workspaceId, workspaceId),
          eq(attachments.id, attachmentId),
          isNull(attachments.deletedAt),
        ),
      )
      .run();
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
