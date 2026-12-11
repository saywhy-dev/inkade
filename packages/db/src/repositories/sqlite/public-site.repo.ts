import { and, asc, desc, eq } from "drizzle-orm";
import {
  createId,
  ID_PREFIXES,
  InkadeError,
  slugifyTitle,
  type PublicSite,
  type PublicSiteId,
  type UpdatePublicSiteInput,
} from "@inkade/core";
import { publicSites } from "../../schema/sqlite.ts";
import type { CreatePublicSiteRecordInput, PublicSiteRepo } from "../ports/public-site.port.ts";
import { nowIso, syncToPromise, type SqliteRepoContext } from "./helpers/index.ts";
import { mapPublicSiteRow } from "./mappers/workspace.ts";

export class SqlitePublicSiteRepo implements PublicSiteRepo {
  constructor(private readonly ctx: SqliteRepoContext) {}

  listPublicSites(workspaceId: string): Promise<readonly PublicSite[]> {
    return syncToPromise(() => {
      const rows = this.ctx.db
        .select()
        .from(publicSites)
        .where(eq(publicSites.workspaceId, workspaceId))
        .orderBy(desc(publicSites.updatedAt), asc(publicSites.title))
        .all();
      return rows.map(mapPublicSiteRow);
    });
  }

  getPublicSiteById(
    workspaceId: string,
    siteId: PublicSiteId | string,
  ): Promise<PublicSite | null> {
    return syncToPromise(() => {
      const row = this.ctx.db
        .select()
        .from(publicSites)
        .where(and(eq(publicSites.workspaceId, workspaceId), eq(publicSites.id, siteId)))
        .get();
      return row ? mapPublicSiteRow(row) : null;
    });
  }

  getPublicSiteBySlug(slug: string): Promise<PublicSite | null> {
    return syncToPromise(() => {
      const normalizedSlug = slugifyTitle(slug) || slug.trim().toLowerCase();
      const row = this.ctx.db
        .select()
        .from(publicSites)
        .where(eq(publicSites.slug, normalizedSlug))
        .get();
      return row ? mapPublicSiteRow(row) : null;
    });
  }

  createPublicSite(
    workspaceId: string,
    input: CreatePublicSiteRecordInput,
    options?: { readonly id?: string | undefined },
  ): Promise<PublicSite> {
    return this.ctx.tx.runAtomic(() => {
      const existingBySlug = this.ctx.db
        .select({ id: publicSites.id })
        .from(publicSites)
        .where(eq(publicSites.slug, input.slug))
        .get();
      if (existingBySlug) {
        throw new InkadeError("CONFLICT", `Public site slug "${input.slug}" is already taken`);
      }
      const ts = nowIso();
      const row: typeof publicSites.$inferSelect = {
        id: options?.id ?? createId(ID_PREFIXES.publicSite),
        workspaceId,
        slug: input.slug,
        title: input.title,
        subtitle: input.subtitle ?? "",
        sourceType: input.sourceType,
        sourceId: input.sourceId,
        exposedFieldsJson: JSON.stringify(input.exposedFields ?? []),
        enableRss: input.enableRss ?? true,
        enabled: input.enabled ?? true,
        createdAt: ts,
        updatedAt: ts,
      };
      this.ctx.db.insert(publicSites).values(row).run();
      return mapPublicSiteRow(row);
    });
  }

  updatePublicSite(
    workspaceId: string,
    siteId: PublicSiteId | string,
    input: UpdatePublicSiteInput,
  ): Promise<PublicSite> {
    return this.ctx.tx.runAtomic(() => {
      const current = this.ctx.db
        .select()
        .from(publicSites)
        .where(and(eq(publicSites.workspaceId, workspaceId), eq(publicSites.id, siteId)))
        .get();
      if (!current) {
        throw new InkadeError("NOT_FOUND", `Public site "${siteId}" not found`);
      }

      const nextSlug = input.slug ?? current.slug;
      if (nextSlug !== current.slug) {
        const conflict = this.ctx.db
          .select({ id: publicSites.id })
          .from(publicSites)
          .where(eq(publicSites.slug, nextSlug))
          .get();
        if (conflict && conflict.id !== current.id) {
          throw new InkadeError("CONFLICT", `Public site slug "${nextSlug}" is already taken`);
        }
      }

      const ts = nowIso();
      const updatedRow: typeof publicSites.$inferSelect = {
        ...current,
        slug: nextSlug,
        title: input.title ?? current.title,
        subtitle: input.subtitle ?? current.subtitle,
        sourceType: input.sourceType ?? current.sourceType,
        sourceId: input.sourceId ?? current.sourceId,
        exposedFieldsJson:
          input.exposedFields !== undefined
            ? JSON.stringify(input.exposedFields)
            : current.exposedFieldsJson,
        enableRss: input.enableRss !== undefined ? input.enableRss : current.enableRss,
        enabled: input.enabled !== undefined ? input.enabled : current.enabled,
        updatedAt: ts,
      };

      this.ctx.db
        .update(publicSites)
        .set({
          slug: updatedRow.slug,
          title: updatedRow.title,
          subtitle: updatedRow.subtitle,
          sourceType: updatedRow.sourceType,
          sourceId: updatedRow.sourceId,
          exposedFieldsJson: updatedRow.exposedFieldsJson,
          enableRss: updatedRow.enableRss,
          enabled: updatedRow.enabled,
          updatedAt: updatedRow.updatedAt,
        })
        .where(and(eq(publicSites.workspaceId, workspaceId), eq(publicSites.id, siteId)))
        .run();

      return mapPublicSiteRow(updatedRow);
    });
  }

  deletePublicSite(workspaceId: string, siteId: PublicSiteId | string): Promise<void> {
    return this.ctx.tx.runAtomic(() => {
      const current = this.ctx.db
        .select({ id: publicSites.id })
        .from(publicSites)
        .where(and(eq(publicSites.workspaceId, workspaceId), eq(publicSites.id, siteId)))
        .get();
      if (!current) {
        throw new InkadeError("NOT_FOUND", `Public site "${siteId}" not found`);
      }
      this.ctx.db
        .delete(publicSites)
        .where(and(eq(publicSites.workspaceId, workspaceId), eq(publicSites.id, siteId)))
        .run();
    });
  }
}

export function createSqlitePublicSiteRepo(ctx: SqliteRepoContext): PublicSiteRepo {
  return new SqlitePublicSiteRepo(ctx);
}
