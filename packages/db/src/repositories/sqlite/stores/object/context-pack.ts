import { and, desc, eq } from "drizzle-orm";
import { asContextPackId, contextPackRulesSchema, createId, ID_PREFIXES, InkadeError, parseJsonWithSchema, slugifyContextPackName, type ContextPack, type ContextPackId, type CreateContextPackInput, type UpdateContextPackInput, type WorkspaceId, CORE_ENTITY_TYPES, SYNC_CHANGELOG_OPS } from "@inkade/core";
import { contextPacks } from "../../../../schema/sqlite.ts";
import { nowIso, syncToPromise, type SqliteRepoContext } from "../../helpers/common.ts";
import { mapContextPackRow } from "../../mappers/workspace.ts";
import { recordSyncChangeSync } from "../../sync-tracker.ts";

export function createContextPackStore(ctx: SqliteRepoContext) {
  return {
    listContextPacks(workspaceId: WorkspaceId): Promise<readonly ContextPack[]> {
      return syncToPromise(() =>
        ctx.db
          .select()
          .from(contextPacks)
          .where(eq(contextPacks.workspaceId, workspaceId))
          .orderBy(desc(contextPacks.updatedAt))
          .all()
          .map(mapContextPackRow),
      );
    },

    getContextPackById(
      workspaceId: WorkspaceId,
      packId: ContextPackId | string,
    ): Promise<ContextPack | null> {
      return syncToPromise(() => {
        const row = ctx.db
          .select()
          .from(contextPacks)
          .where(and(eq(contextPacks.workspaceId, workspaceId), eq(contextPacks.id, packId)))
          .get();
        return row ? mapContextPackRow(row) : null;
      });
    },

    getContextPackBySlug(workspaceId: WorkspaceId, slug: string): Promise<ContextPack | null> {
      return syncToPromise(() => {
        const row = ctx.db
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
    },

    createContextPack(
      workspaceId: WorkspaceId,
      input: CreateContextPackInput & { readonly slug: string },
      options?: { readonly id?: string | undefined },
    ): Promise<ContextPack> {
      return ctx.tx.runAtomic(() => {
        const cleanSlug = (input.slug || slugifyContextPackName(input.name)).trim().toLowerCase();
        const existing = ctx.db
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
        ctx.db.insert(contextPacks).values(row).run();
        recordSyncChangeSync(ctx.sqlite, workspaceId, [
          {
            entityType: CORE_ENTITY_TYPES.byKey.ContextPack,
            entityId: row.id,
            op: SYNC_CHANGELOG_OPS.byKey.Put,
            scopeRootType: CORE_ENTITY_TYPES.byKey.ContextPack,
            scopeRootId: row.id,
            occurredAt: ts,
          },
        ]);
        return mapContextPackRow(row);
      });
    },

    updateContextPack(
      workspaceId: WorkspaceId,
      packId: ContextPackId | string,
      input: UpdateContextPackInput,
    ): Promise<ContextPack> {
      return ctx.tx.runAtomic(() => {
        const existing = ctx.db
          .select()
          .from(contextPacks)
          .where(and(eq(contextPacks.workspaceId, workspaceId), eq(contextPacks.id, packId)))
          .get();
        if (!existing) {
        throw new InkadeError("NOT_FOUND", `Context pack "${packId}" not found`);
        }

        const nextSlug = input.slug !== undefined ? input.slug.trim().toLowerCase() : existing.slug;
        if (nextSlug !== existing.slug) {
          const collision = ctx.db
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
        ctx.db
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

        const updated = ctx.db
          .select()
          .from(contextPacks)
          .where(eq(contextPacks.id, existing.id))
          .get();
      if (!updated) throw new InkadeError("NOT_FOUND", `Context pack "${packId}" not found`);
        recordSyncChangeSync(ctx.sqlite, workspaceId, [
          {
            entityType: CORE_ENTITY_TYPES.byKey.ContextPack,
            entityId: updated.id,
            op: SYNC_CHANGELOG_OPS.byKey.Put,
            scopeRootType: CORE_ENTITY_TYPES.byKey.ContextPack,
            scopeRootId: updated.id,
            occurredAt: ts,
          },
        ]);
        return mapContextPackRow(updated);
      });
    },

    deleteContextPack(workspaceId: WorkspaceId, packId: ContextPackId | string): Promise<void> {
      return ctx.tx.runAtomic(() => {
        const existing = ctx.db
          .select({ id: contextPacks.id })
          .from(contextPacks)
          .where(and(eq(contextPacks.workspaceId, workspaceId), eq(contextPacks.id, packId)))
          .get();
      if (!existing) throw new InkadeError("NOT_FOUND", `Context pack "${packId}" not found`);
        ctx.db.delete(contextPacks).where(eq(contextPacks.id, existing.id)).run();
        recordSyncChangeSync(ctx.sqlite, workspaceId, [
          {
            entityType: CORE_ENTITY_TYPES.byKey.ContextPack,
            entityId: existing.id,
            op: SYNC_CHANGELOG_OPS.byKey.Del,
            scopeRootType: CORE_ENTITY_TYPES.byKey.ContextPack,
            scopeRootId: existing.id,
          },
        ]);
      });
    }
  };
}
