import { and, desc, eq, isNull } from "drizzle-orm";
import {
  createId,
  ID_PREFIXES,
  InkadeError,
  type ShareLink,
  type ShareLinkId,
} from "@inkade/core";
import { documents, shareLinks } from "../../schema/sqlite.ts";
import type { CreateShareLinkRecordInput, ShareRepo } from "../ports/share.port.ts";
import { nowIso, syncToPromise, type SqliteRepoContext } from "./helpers/index.ts";
import { mapShareLinkRow } from "./mappers/workspace.ts";

export class SqliteShareRepo implements ShareRepo {
  constructor(private readonly ctx: SqliteRepoContext) {}

  listShareLinks(workspaceId: string, documentId?: string): Promise<readonly ShareLink[]> {
    return syncToPromise(() => {
      const conditions = [eq(shareLinks.workspaceId, workspaceId)];
      if (documentId) {
        conditions.push(eq(shareLinks.documentId, documentId));
      }
      const rows = this.ctx.db
        .select()
        .from(shareLinks)
        .where(and(...conditions))
        .orderBy(desc(shareLinks.createdAt))
        .all();
      return rows.map(mapShareLinkRow);
    });
  }

  getShareLinkById(
    workspaceId: string,
    shareLinkId: ShareLinkId | string,
  ): Promise<ShareLink | null> {
    return syncToPromise(() => {
      const row = this.ctx.db
        .select()
        .from(shareLinks)
        .where(and(eq(shareLinks.workspaceId, workspaceId), eq(shareLinks.id, shareLinkId)))
        .get();
      return row ? mapShareLinkRow(row) : null;
    });
  }

  getShareLinkByToken(token: string): Promise<ShareLink | null> {
    return syncToPromise(() => {
      const row = this.ctx.db.select().from(shareLinks).where(eq(shareLinks.token, token)).get();
      return row ? mapShareLinkRow(row) : null;
    });
  }

  createShareLink(
    workspaceId: string,
    input: CreateShareLinkRecordInput,
    options?: { readonly id?: string | undefined },
  ): Promise<ShareLink> {
    return this.ctx.tx.runAtomic(() => {
      const doc = this.ctx.db
        .select({ id: documents.id })
        .from(documents)
        .where(and(eq(documents.workspaceId, workspaceId), eq(documents.id, input.documentId)))
        .get();
      if (!doc) {
        throw new InkadeError("NOT_FOUND", `Document "${input.documentId}" not found`);
      }

      const id = options?.id ?? createId(ID_PREFIXES.shareLink);
      const ts = nowIso();
      const row: typeof shareLinks.$inferSelect = {
        id,
        workspaceId,
        documentId: input.documentId,
        token: input.token,
        expiresAt: input.expiresAt ?? null,
        revokedAt: null,
        createdAt: ts,
      };
      this.ctx.db.insert(shareLinks).values(row).run();
      return mapShareLinkRow(row);
    });
  }

  revokeShareLink(workspaceId: string, shareLinkId: ShareLinkId | string): Promise<ShareLink> {
    return this.ctx.tx.runAtomic(() => {
      const current = this.ctx.db
        .select()
        .from(shareLinks)
        .where(and(eq(shareLinks.workspaceId, workspaceId), eq(shareLinks.id, shareLinkId)))
        .get();
      if (!current) {
        throw new InkadeError("NOT_FOUND", `Share link "${shareLinkId}" not found`);
      }
      const ts = current.revokedAt ?? nowIso();
      this.ctx.db
        .update(shareLinks)
        .set({ revokedAt: ts })
        .where(eq(shareLinks.id, shareLinkId))
        .run();
      return mapShareLinkRow({ ...current, revokedAt: ts });
    });
  }

  listActiveShareLinksByWorkspace(workspaceId: string): Promise<readonly ShareLink[]> {
    return syncToPromise(() => {
      const ts = nowIso();
      const rows = this.ctx.db
        .select()
        .from(shareLinks)
        .where(and(eq(shareLinks.workspaceId, workspaceId), isNull(shareLinks.revokedAt)))
        .orderBy(desc(shareLinks.createdAt))
        .all();
      return rows
        .filter((row) => row.expiresAt === null || row.expiresAt > ts)
        .map(mapShareLinkRow);
    });
  }
}

export function createSqliteShareRepo(ctx: SqliteRepoContext): ShareRepo {
  return new SqliteShareRepo(ctx);
}
