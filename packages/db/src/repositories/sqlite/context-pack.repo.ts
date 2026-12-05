import { and, desc, eq } from "drizzle-orm";
import {
  asContextPackId,
  asDocumentId,
  asWorkspaceId,
  contextPackRulesSchema,
  createId,
  ID_PREFIXES,
  InkadeError,
  parseJsonWithSchema,
  slugifyContextPackName,
  type ContextPack,
  type ContextPackId,
  type CreateContextPackInput,
  type DocumentId,
  type UpdateContextPackInput,
} from "@inkade/core";
import { contextPacks } from "../../schema/sqlite.ts";
import type { ContextPackRepo } from "../ports/context-pack.port.ts";
import { nowIso, syncToPromise, type SqliteRepoContext } from "./helpers.ts";

function parseDocIdListJson(raw: string | null | undefined): DocumentId[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const out: DocumentId[] = [];
    for (const item of parsed) {
      if (typeof item === "string" && item.trim().length > 0) {
        out.push(asDocumentId(item));
      }
    }
    return out;
  } catch {
    return [];
  }
}

function mapContextPackRow(row: typeof contextPacks.$inferSelect): ContextPack {
  const parsedRules = parseJsonWithSchema(row.rulesJson, contextPackRulesSchema, {
    excludeSystem: true,
  });
  const colSummaryOnly = parseDocIdListJson(row.summaryOnlyDocIdsJson);
  const colExcluded = parseDocIdListJson(row.excludedDocIdsJson);
  const summaryOnlyDocIds =
    colSummaryOnly.length > 0 ? colSummaryOnly : (parsedRules.summaryOnlyDocIds ?? []);
  const excludedDocIds =
    colExcluded.length > 0 ? colExcluded : (parsedRules.excludedDocIds ?? []);
  const rules = {
    ...parsedRules,
    ...(summaryOnlyDocIds.length > 0 ? { summaryOnlyDocIds } : {}),
    ...(excludedDocIds.length > 0 ? { excludedDocIds } : {}),
  };
  return {
    id: asContextPackId(row.id),
    workspaceId: asWorkspaceId(row.workspaceId),
    slug: row.slug,
    name: row.name,
    description: row.description,
    rules,
    maxTokens: row.maxTokens,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export class SqliteContextPackRepo implements ContextPackRepo {
  constructor(private readonly ctx: SqliteRepoContext) {}

  listContextPacks(workspaceId: string): Promise<readonly ContextPack[]> {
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
    workspaceId: string,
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

  getContextPackBySlug(workspaceId: string, slug: string): Promise<ContextPack | null> {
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
    workspaceId: string,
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
      const row = {
        id,
        workspaceId,
        slug: cleanSlug,
        name: input.name.trim(),
        description: (input.description ?? "").trim(),
        rulesJson: JSON.stringify(rules),
        summaryOnlyDocIdsJson: JSON.stringify(rules.summaryOnlyDocIds ?? []),
        excludedDocIdsJson: JSON.stringify(rules.excludedDocIds ?? []),
        maxTokens: input.maxTokens ?? 12000,
        createdAt: ts,
        updatedAt: ts,
      };
      this.ctx.db.insert(contextPacks).values(row).run();
      return mapContextPackRow(row);
    });
  }

  updateContextPack(
    workspaceId: string,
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
          : parseJsonWithSchema(existing.rulesJson, contextPackRulesSchema, {
              excludeSystem: true,
            });
      const ts = nowIso();
      this.ctx.db
        .update(contextPacks)
        .set({
          slug: nextSlug,
          name: input.name !== undefined ? input.name.trim() : existing.name,
          description: input.description !== undefined ? input.description.trim() : existing.description,
          rulesJson: JSON.stringify(nextRules),
          summaryOnlyDocIdsJson: JSON.stringify(nextRules.summaryOnlyDocIds ?? []),
          excludedDocIdsJson: JSON.stringify(nextRules.excludedDocIds ?? []),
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
      if (!updated) {
        throw new InkadeError("NOT_FOUND", `Context pack "${packId}" not found`);
      }
      return mapContextPackRow(updated);
    });
  }

  deleteContextPack(workspaceId: string, packId: ContextPackId | string): Promise<void> {
    return this.ctx.tx.runAtomic(() => {
      const existing = this.ctx.db
        .select({ id: contextPacks.id })
        .from(contextPacks)
        .where(and(eq(contextPacks.workspaceId, workspaceId), eq(contextPacks.id, packId)))
        .get();
      if (!existing) {
        throw new InkadeError("NOT_FOUND", `Context pack "${packId}" not found`);
      }
      this.ctx.db.delete(contextPacks).where(eq(contextPacks.id, existing.id)).run();
    });
  }
}
