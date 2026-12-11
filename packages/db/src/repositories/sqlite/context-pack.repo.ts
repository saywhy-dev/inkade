import { and, desc, eq } from "drizzle-orm";
import {
  asContextPackId,
  contextPackRulesSchema,
  createId,
  ID_PREFIXES,
  InkadeError,
  parseJsonWithSchema,
  slugifyContextPackName,
  type ContextPack,
  type ContextPackId,
  type CreateContextPackInput,
  type UpdateContextPackInput,
  type WorkspaceId,
} from "@inkade/core";
import { contextPacks } from "../../schema/sqlite.ts";
import type { ContextPackRepo } from "../ports/context-pack.port.ts";
import { nowIso, syncToPromise, type SqliteRepoContext } from "./helpers/index.ts";
import { mapContextPackRow } from "./mappers/workspace.ts";
import { recordSyncChangeSync } from "./sync-tracker.ts";

export class SqliteContextPackRepo implements ContextPackRepo {
  constructor(private readonly ctx: SqliteRepoContext) {}

  listContextPacks(workspaceId: WorkspaceId): Promise<readonly ContextPack[]> {
    return syncToPromise(() =>
      this.ctx.db
        .select()
        .from(contextPacks)
        .where(eq(contextPacks.workspaceId, workspaceId))
        .orderBy(desc(contextPacks.updatedAt))
        .all()
        .map(mapContextPackRow),
    );
  }

  getContextPackById(
    workspaceId: WorkspaceId,
    packId: ContextPackId | string,
  ): Promise<ContextPack | null> {
    return syncToPromise(() => {
      const row = this.ctx.db
        .select()
        .from(contextPacks)
        .where(and(eq(contextPacks.workspaceId, workspaceId), eq(contextPacks.id, packId)))
        .get();
      return row ? mapContextPackRow(row) : null;
    });
  }

  getContextPackBySlug(workspaceId: WorkspaceId, slug: string): Promise<ContextPack | null> {
    return syncToPromise(() => {
      const row = this.ctx.db
        .select()
        .from(contextPacks)
        .where(
          and(
            eq(contextPacks.workspaceId, workspaceId),
            eq(contextPacks.slug, slug.trim().toLowerCase()),
          ),
        )
        .get();
      return row ? mapContextPackRow(row) : null;
    });
  }

  createContextPack(
    workspaceId: WorkspaceId,
    input: CreateContextPackInput & { readonly slug: string },
    options?: { readonly id?: string | undefined },
  ): Promise<ContextPack> {
    return this.ctx.tx.runAtomic(() => {
      const cleanSlug = (input.slug || slugifyContextPackName(input.name)).trim().toLowerCase();
      const existing = this.ctx.db
        .select({ id: contextPacks.id })
        .from(contextPacks)
        .where(and(eq(contextPacks.workspaceId, workspaceId), eq(contextPacks.slug, cleanSlug)))
        .get();
      if (existing) {
        throw new InkadeError("CONFLICT", `Context pack slug "${cleanSlug}" already exists`);
      }

      const id = options?.id ? asContextPackId(options.id) : createId(ID_PREFIXES.contextPack);
      const ts = nowIso();
      const rules = contextPackRulesSchema.parse(input.rules ?? {});
      const row: typeof contextPacks.$inferSelect = {
        id,
        workspaceId,
        slug: cleanSlug,
        name: input.name.trim(),
        description: (input.description ?? "").trim(),
        rulesJson: JSON.stringify(rules),
        maxTokens: input.maxTokens ?? 12000,
        createdAt: ts,
        updatedAt: ts,
      };
      this.ctx.db.insert(contextPacks).values(row).run();
      recordSyncChangeSync(this.ctx.sqlite, workspaceId, [
        {
          entityType: "context_pack",
          entityId: row.id,
          op: "put",
          scopeRootType: "context_pack",
          scopeRootId: row.id,
          occurredAt: ts,
        },
      ]);
      return mapContextPackRow(row);
    });
  }

  updateContextPack(
    workspaceId: WorkspaceId,
    packId: ContextPackId | string,
    input: UpdateContextPackInput,
  ): Promise<ContextPack> {
    return this.ctx.tx.runAtomic(() => {
      const existing = this.ctx.db
        .select()
        .from(contextPacks)
        .where(and(eq(contextPacks.workspaceId, workspaceId), eq(contextPacks.id, packId)))
        .get();
      if (!existing) {
        throw new InkadeError("NOT_FOUND", `Context pack "${packId}" not found`);
      }

      const nextSlug = input.slug !== undefined ? input.slug.trim().toLowerCase() : existing.slug;
      if (nextSlug !== existing.slug) {
        const collision = this.ctx.db
          .select({ id: contextPacks.id })
          .from(contextPacks)
          .where(and(eq(contextPacks.workspaceId, workspaceId), eq(contextPacks.slug, nextSlug)))
          .get();
        if (collision) {
          throw new InkadeError("CONFLICT", `Context pack slug "${nextSlug}" already exists`);
        }
      }

      const nextRules =
        input.rules !== undefined
          ? contextPackRulesSchema.parse(input.rules)
          : parseJsonWithSchema(existing.rulesJson, contextPackRulesSchema, contextPackRulesSchema.parse({}));
      const ts = nowIso();
      this.ctx.db
        .update(contextPacks)
        .set({
          slug: nextSlug,
          name: input.name !== undefined ? input.name.trim() : existing.name,
          description:
            input.description !== undefined ? input.description.trim() : existing.description,
          rulesJson: JSON.stringify(nextRules),
          maxTokens: input.maxTokens ?? existing.maxTokens,
          updatedAt: ts,
        })
        .where(eq(contextPacks.id, existing.id))
        .run();

      const updated = this.ctx.db
        .select()
        .from(contextPacks)
        .where(eq(contextPacks.id, existing.id))
        .get();
      if (!updated) throw new InkadeError("NOT_FOUND", `Context pack "${packId}" not found`);
      recordSyncChangeSync(this.ctx.sqlite, workspaceId, [
        {
          entityType: "context_pack",
          entityId: updated.id,
          op: "put",
          scopeRootType: "context_pack",
          scopeRootId: updated.id,
          occurredAt: ts,
        },
      ]);
      return mapContextPackRow(updated);
    });
  }

  deleteContextPack(workspaceId: WorkspaceId, packId: ContextPackId | string): Promise<void> {
    return this.ctx.tx.runAtomic(() => {
      const existing = this.ctx.db
        .select({ id: contextPacks.id })
        .from(contextPacks)
        .where(and(eq(contextPacks.workspaceId, workspaceId), eq(contextPacks.id, packId)))
        .get();
      if (!existing) throw new InkadeError("NOT_FOUND", `Context pack "${packId}" not found`);
      this.ctx.db.delete(contextPacks).where(eq(contextPacks.id, existing.id)).run();
      recordSyncChangeSync(this.ctx.sqlite, workspaceId, [
        {
          entityType: "context_pack",
          entityId: existing.id,
          op: "del",
          scopeRootType: "context_pack",
          scopeRootId: existing.id,
        },
      ]);
    });
  }
}

export function createSqliteContextPackRepo(ctx: SqliteRepoContext): ContextPackRepo {
  return new SqliteContextPackRepo(ctx);
}
