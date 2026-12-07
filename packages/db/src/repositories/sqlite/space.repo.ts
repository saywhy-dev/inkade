import { and, asc, eq, isNull } from "drizzle-orm";
import {
  createId,
  ID_PREFIXES,
  InkadeError,
  slugifyTitle,
  type CreateSpaceInput,
  type Space,
  type UpdateSpaceInput,
} from "@inkade/core";
import { documents, spaces } from "../../schema/sqlite.ts";
import type { ListSpacesOptions, SpaceRepo } from "../ports/space.port.ts";
import { nowIso, syncToPromise, type SqliteRepoContext } from "./helpers.ts";
import { mapSpaceRow } from "./mappers/index.ts";
import { recordSyncChangeSync } from "./sync-tracker.ts";

export class SqliteSpaceRepo implements SpaceRepo {
  constructor(private readonly ctx: SqliteRepoContext) {}

  private assertNoSpaceCycleSync(
    workspaceId: string,
    spaceId: string,
    newParentId: string | null,
  ): void {
    if (newParentId === null) return;
    if (newParentId === spaceId) {
      throw new InkadeError("INVALID_PARENT_CYCLE", "A space cannot be its own parent");
    }

    const allRows = this.ctx.db
      .select({ id: spaces.id, parentId: spaces.parentId })
      .from(spaces)
      .where(eq(spaces.workspaceId, workspaceId))
      .all();

    const parentMap = new Map<string, string | null>(allRows.map((r) => [r.id, r.parentId]));
    if (!parentMap.has(newParentId)) {
      throw new InkadeError("NOT_FOUND", `Parent space "${newParentId}" not found`);
    }

    const visited = new Set<string>([spaceId]);
    let cursor: string | null = newParentId;
    while (cursor !== null) {
      if (visited.has(cursor)) {
        throw new InkadeError(
          "INVALID_PARENT_CYCLE",
          `Setting parent "${newParentId}" creates a cycle under space "${spaceId}"`,
        );
      }
      visited.add(cursor);
      cursor = parentMap.get(cursor) ?? null;
    }
  }

  listSpaces(workspaceId: string, options?: ListSpacesOptions): Promise<readonly Space[]> {
    return syncToPromise(() => {
      const conditions = [eq(spaces.workspaceId, workspaceId)];
      if (!options?.includeArchived) {
        conditions.push(isNull(spaces.archivedAt));
      }
      const rows = this.ctx.db
        .select()
        .from(spaces)
        .where(and(...conditions))
        .orderBy(asc(spaces.sortOrder), asc(spaces.createdAt))
        .all();
      return rows.map(mapSpaceRow);
    });
  }

  getSpaceById(workspaceId: string, spaceId: string): Promise<Space | null> {
    return syncToPromise(() => {
      const row = this.ctx.db
        .select()
        .from(spaces)
        .where(and(eq(spaces.workspaceId, workspaceId), eq(spaces.id, spaceId)))
        .get();
      return row ? mapSpaceRow(row) : null;
    });
  }

  createSpace(
    workspaceId: string,
    input: CreateSpaceInput,
    options?: { readonly id?: string | undefined },
  ): Promise<Space> {
    return this.ctx.tx.runAtomic(() => {
      const parentId = input.parentId ?? null;
      if (parentId !== null) {
        const parent = this.ctx.db
          .select({ id: spaces.id })
          .from(spaces)
          .where(and(eq(spaces.workspaceId, workspaceId), eq(spaces.id, parentId)))
          .get();
        if (!parent) {
          throw new InkadeError("NOT_FOUND", `Parent space "${parentId}" not found`);
        }
      }

      const ts = nowIso();
      const baseSlug = slugifyTitle(input.slug ?? input.name);
      let slug = baseSlug;
      let counter = 2;
      while (
        this.ctx.db
          .select({ id: spaces.id })
          .from(spaces)
          .where(and(eq(spaces.workspaceId, workspaceId), eq(spaces.slug, slug)))
          .get()
      ) {
        slug = `${baseSlug}-${counter}`;
        counter++;
      }

      const row: typeof spaces.$inferSelect = {
        id: options?.id ?? createId(ID_PREFIXES.space),
        workspaceId,
        parentId,
        slug,
        name: input.name,
        icon: input.icon ?? null,
        color: input.color ?? null,
        defaultKind: input.defaultKind ?? null,
        sortOrder: input.sortOrder ?? 0,
        archivedAt: null,
        createdAt: ts,
        updatedAt: ts,
      };
      this.ctx.db.insert(spaces).values(row).run();
      recordSyncChangeSync(this.ctx.sqlite, workspaceId, [
        { entityType: "space", entityId: row.id, op: "put", spaceId: row.id, occurredAt: ts },
      ]);
      return mapSpaceRow(row);
    });
  }

  updateSpace(workspaceId: string, spaceId: string, input: UpdateSpaceInput): Promise<Space> {
    return this.ctx.tx.runAtomic(() => {
      const current = this.ctx.db
        .select()
        .from(spaces)
        .where(and(eq(spaces.workspaceId, workspaceId), eq(spaces.id, spaceId)))
        .get();
      if (!current) {
        throw new InkadeError("NOT_FOUND", `Space "${spaceId}" not found`);
      }

      if (input.parentId !== undefined) {
        this.assertNoSpaceCycleSync(workspaceId, spaceId, input.parentId);
      }

      if (input.slug !== undefined && input.slug !== current.slug) {
        const conflict = this.ctx.db
          .select({ id: spaces.id })
          .from(spaces)
          .where(and(eq(spaces.workspaceId, workspaceId), eq(spaces.slug, input.slug)))
          .get();
        if (conflict && conflict.id !== spaceId) {
          throw new InkadeError("CONFLICT", `Space slug "${input.slug}" already exists`);
        }
      }

      const updated: typeof spaces.$inferSelect = {
        ...current,
        parentId: input.parentId !== undefined ? input.parentId : current.parentId,
        name: input.name ?? current.name,
        slug: input.slug ?? current.slug,
        icon: input.icon !== undefined ? input.icon : current.icon,
        color: input.color !== undefined ? input.color : current.color,
        defaultKind: input.defaultKind !== undefined ? input.defaultKind : current.defaultKind,
        sortOrder: input.sortOrder ?? current.sortOrder,
        updatedAt: nowIso(),
      };

      this.ctx.db
        .update(spaces)
        .set({
          parentId: updated.parentId,
          name: updated.name,
          slug: updated.slug,
          icon: updated.icon,
          color: updated.color,
          defaultKind: updated.defaultKind,
          sortOrder: updated.sortOrder,
          updatedAt: updated.updatedAt,
        })
        .where(and(eq(spaces.workspaceId, workspaceId), eq(spaces.id, spaceId)))
        .run();

      recordSyncChangeSync(this.ctx.sqlite, workspaceId, [
        {
          entityType: "space",
          entityId: updated.id,
          op: "put",
          spaceId: updated.id,
          occurredAt: updated.updatedAt,
        },
      ]);

      return mapSpaceRow(updated);
    });
  }

  archiveSpace(workspaceId: string, spaceId: string): Promise<Space> {
    return this.ctx.tx.runAtomic(() => {
      const current = this.ctx.db
        .select()
        .from(spaces)
        .where(and(eq(spaces.workspaceId, workspaceId), eq(spaces.id, spaceId)))
        .get();
      if (!current) {
        throw new InkadeError("NOT_FOUND", `Space "${spaceId}" not found`);
      }
      const ts = nowIso();
      this.ctx.db
        .update(spaces)
        .set({ archivedAt: ts, updatedAt: ts })
        .where(and(eq(spaces.workspaceId, workspaceId), eq(spaces.id, spaceId)))
        .run();
      recordSyncChangeSync(this.ctx.sqlite, workspaceId, [
        { entityType: "space", entityId: spaceId, op: "put", spaceId, occurredAt: ts },
      ]);
      return mapSpaceRow({ ...current, archivedAt: ts, updatedAt: ts });
    });
  }

  deleteSpaceIfEmpty(workspaceId: string, spaceId: string): Promise<boolean> {
    return this.ctx.tx.runAtomic(() => {
      const existing = this.ctx.db
        .select({ id: spaces.id })
        .from(spaces)
        .where(and(eq(spaces.workspaceId, workspaceId), eq(spaces.id, spaceId)))
        .get();
      if (!existing) return false;
      const hasDocs = this.ctx.db
        .select({ id: documents.id })
        .from(documents)
        .where(and(eq(documents.workspaceId, workspaceId), eq(documents.spaceId, spaceId)))
        .get();
      if (hasDocs) return false;
      const hasChildSpaces = this.ctx.db
        .select({ id: spaces.id })
        .from(spaces)
        .where(and(eq(spaces.workspaceId, workspaceId), eq(spaces.parentId, spaceId)))
        .get();
      if (hasChildSpaces) return false;
      this.ctx.db
        .delete(spaces)
        .where(and(eq(spaces.workspaceId, workspaceId), eq(spaces.id, spaceId)))
        .run();
      recordSyncChangeSync(this.ctx.sqlite, workspaceId, [
        { entityType: "space", entityId: spaceId, op: "del", spaceId },
      ]);
      return true;
    });
  }
}
