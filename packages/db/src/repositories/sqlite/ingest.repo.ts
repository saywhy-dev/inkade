import { and, desc, eq } from "drizzle-orm";
import {
  asIngestWebhookId,
  asRssFeedId,
  asSpaceId,
  asWorkspaceId,
  createId,
  ID_PREFIXES,
  InkadeError,
  parseJsonWithSchema,
  stringArraySchema,
  type CreateIngestWebhookInput,
  type CreateRssFeedInput,
  type DocumentKind,
  type IngestWebhookId,
  type IngestWebhookRecord,
  type RssFeedId,
  type RssFeedRecord,
  type SpaceId,
  type UpdateIngestWebhookInput,
  type UpdateRssFeedInput,
} from "@inkade/core";
import { ingestWebhooks, rssFeeds } from "../../schema/sqlite.ts";
import type { IngestRepo } from "../ports/ingest.port.ts";
import { nowIso, syncToPromise, type SqliteRepoContext } from "./helpers.ts";

function mapRssFeedRow(row: typeof rssFeeds.$inferSelect): RssFeedRecord {
  return {
    id: asRssFeedId(row.id),
    workspaceId: asWorkspaceId(row.workspaceId),
    url: row.url,
    title: row.title,
    targetSpaceId: asSpaceId(row.targetSpaceId),
    enabled: Boolean(row.enabled),
    etag: row.etag,
    lastModified: row.lastModified,
    lastFetchedAt: row.lastFetchedAt,
    lastError: row.lastError,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function mapIngestWebhookRow(row: typeof ingestWebhooks.$inferSelect): IngestWebhookRecord {
  return {
    id: asIngestWebhookId(row.id),
    workspaceId: asWorkspaceId(row.workspaceId),
    name: row.name,
    tokenPrefix: row.tokenPrefix,
    targetSpaceId: asSpaceId(row.targetSpaceId),
    defaultKind: row.defaultKind as DocumentKind,
    tags: parseJsonWithSchema(row.tagsJson, stringArraySchema, []),
    enabled: Boolean(row.enabled),
    lastUsedAt: row.lastUsedAt,
    createdAt: row.createdAt,
  };
}

export class SqliteIngestRepo implements IngestRepo {
  constructor(private readonly ctx: SqliteRepoContext) {}

  listRssFeeds(workspaceId: string): Promise<readonly RssFeedRecord[]> {
    return syncToPromise(() =>
      this.ctx.db
        .select()
        .from(rssFeeds)
        .where(eq(rssFeeds.workspaceId, workspaceId))
        .orderBy(desc(rssFeeds.updatedAt))
        .all()
        .map(mapRssFeedRow),
    );
  }

  getRssFeedById(workspaceId: string, feedId: RssFeedId | string): Promise<RssFeedRecord | null> {
    return syncToPromise(() => {
      const row = this.ctx.db
        .select()
        .from(rssFeeds)
        .where(and(eq(rssFeeds.workspaceId, workspaceId), eq(rssFeeds.id, feedId)))
        .get();
      return row ? mapRssFeedRow(row) : null;
    });
  }

  createRssFeed(
    workspaceId: string,
    input: Omit<CreateRssFeedInput, "targetSpaceId" | "title"> & {
      readonly title: string;
      readonly targetSpaceId: SpaceId;
    },
    options?: { readonly id?: string | undefined },
  ): Promise<RssFeedRecord> {
    return this.ctx.tx.runAtomic(() => {
      const id = options?.id ? asRssFeedId(options.id) : createId(ID_PREFIXES.rssFeed);
      const ts = nowIso();
      const row: typeof rssFeeds.$inferSelect = {
        id,
        workspaceId,
        url: input.url.trim(),
        title: input.title.trim(),
        targetSpaceId: input.targetSpaceId,
        enabled: input.enabled ?? true,
        etag: null,
        lastModified: null,
        lastFetchedAt: null,
        lastError: null,
        createdAt: ts,
        updatedAt: ts,
      };
      this.ctx.db.insert(rssFeeds).values(row).run();
      return mapRssFeedRow(row);
    });
  }

  updateRssFeed(
    workspaceId: string,
    feedId: RssFeedId | string,
    patch: UpdateRssFeedInput & {
      readonly etag?: string | null | undefined;
      readonly lastModified?: string | null | undefined;
      readonly lastFetchedAt?: string | null | undefined;
      readonly lastError?: string | null | undefined;
    },
  ): Promise<RssFeedRecord> {
    return this.ctx.tx.runAtomic(() => {
      const existing = this.ctx.db
        .select()
        .from(rssFeeds)
        .where(and(eq(rssFeeds.workspaceId, workspaceId), eq(rssFeeds.id, feedId)))
        .get();
      if (!existing) {
        throw new InkadeError("NOT_FOUND", `RSS feed "${feedId}" not found`);
      }
      const ts = nowIso();
      const next: typeof rssFeeds.$inferSelect = {
        ...existing,
        title: patch.title !== undefined ? patch.title.trim() : existing.title,
        targetSpaceId: patch.targetSpaceId ?? existing.targetSpaceId,
        enabled: patch.enabled ?? existing.enabled,
        etag: patch.etag !== undefined ? patch.etag : existing.etag,
        lastModified: patch.lastModified !== undefined ? patch.lastModified : existing.lastModified,
        lastFetchedAt: patch.lastFetchedAt !== undefined ? patch.lastFetchedAt : existing.lastFetchedAt,
        lastError: patch.lastError !== undefined ? patch.lastError : existing.lastError,
        updatedAt: ts,
      };
      this.ctx.db
        .update(rssFeeds)
        .set({
          title: next.title,
          targetSpaceId: next.targetSpaceId,
          enabled: next.enabled,
          etag: next.etag,
          lastModified: next.lastModified,
          lastFetchedAt: next.lastFetchedAt,
          lastError: next.lastError,
          updatedAt: next.updatedAt,
        })
        .where(eq(rssFeeds.id, existing.id))
        .run();
      return mapRssFeedRow(next);
    });
  }

  deleteRssFeed(workspaceId: string, feedId: RssFeedId | string): Promise<void> {
    return this.ctx.tx.runAtomic(() => {
      const existing = this.ctx.db
        .select({ id: rssFeeds.id })
        .from(rssFeeds)
        .where(and(eq(rssFeeds.workspaceId, workspaceId), eq(rssFeeds.id, feedId)))
        .get();
      if (!existing) {
        throw new InkadeError("NOT_FOUND", `RSS feed "${feedId}" not found`);
      }
      this.ctx.db.delete(rssFeeds).where(eq(rssFeeds.id, existing.id)).run();
    });
  }

  listIngestWebhooks(workspaceId: string): Promise<readonly IngestWebhookRecord[]> {
    return syncToPromise(() =>
      this.ctx.db
        .select()
        .from(ingestWebhooks)
        .where(eq(ingestWebhooks.workspaceId, workspaceId))
        .orderBy(desc(ingestWebhooks.createdAt))
        .all()
        .map(mapIngestWebhookRow),
    );
  }

  findIngestWebhookByTokenHash(tokenHash: string): Promise<IngestWebhookRecord | null> {
    return syncToPromise(() => {
      const row = this.ctx.db
        .select()
        .from(ingestWebhooks)
        .where(eq(ingestWebhooks.tokenHash, tokenHash))
        .get();
      return row ? mapIngestWebhookRow(row) : null;
    });
  }

  createIngestWebhook(
    workspaceId: string,
    input: Omit<CreateIngestWebhookInput, "targetSpaceId"> & {
      readonly targetSpaceId: SpaceId;
      readonly tokenHash: string;
      readonly tokenPrefix: string;
    },
    options?: { readonly id?: string | undefined },
  ): Promise<IngestWebhookRecord> {
    return this.ctx.tx.runAtomic(() => {
      const id = options?.id
        ? asIngestWebhookId(options.id)
        : createId(ID_PREFIXES.ingestWebhook);
      const ts = nowIso();
      const row: typeof ingestWebhooks.$inferSelect = {
        id,
        workspaceId,
        name: input.name.trim(),
        tokenHash: input.tokenHash,
        tokenPrefix: input.tokenPrefix,
        targetSpaceId: input.targetSpaceId,
        defaultKind: input.defaultKind ?? "clip",
        tagsJson: JSON.stringify(input.tags ?? []),
        enabled: input.enabled ?? true,
        lastUsedAt: null,
        createdAt: ts,
      };
      this.ctx.db.insert(ingestWebhooks).values(row).run();
      return mapIngestWebhookRow(row);
    });
  }

  updateIngestWebhook(
    workspaceId: string,
    webhookId: IngestWebhookId | string,
    patch: UpdateIngestWebhookInput,
  ): Promise<IngestWebhookRecord> {
    return this.ctx.tx.runAtomic(() => {
      const existing = this.ctx.db
        .select()
        .from(ingestWebhooks)
        .where(
          and(eq(ingestWebhooks.workspaceId, workspaceId), eq(ingestWebhooks.id, webhookId)),
        )
        .get();
      if (!existing) {
        throw new InkadeError("NOT_FOUND", `Ingest webhook "${webhookId}" not found`);
      }
      const next: typeof ingestWebhooks.$inferSelect = {
        ...existing,
        name: patch.name !== undefined ? patch.name.trim() : existing.name,
        targetSpaceId: patch.targetSpaceId ?? existing.targetSpaceId,
        defaultKind: patch.defaultKind ?? existing.defaultKind,
        tagsJson: patch.tags !== undefined ? JSON.stringify(patch.tags) : existing.tagsJson,
        enabled: patch.enabled ?? existing.enabled,
      };
      this.ctx.db
        .update(ingestWebhooks)
        .set({
          name: next.name,
          targetSpaceId: next.targetSpaceId,
          defaultKind: next.defaultKind,
          tagsJson: next.tagsJson,
          enabled: next.enabled,
        })
        .where(eq(ingestWebhooks.id, existing.id))
        .run();
      return mapIngestWebhookRow(next);
    });
  }

  deleteIngestWebhook(workspaceId: string, webhookId: IngestWebhookId | string): Promise<void> {
    return this.ctx.tx.runAtomic(() => {
      const existing = this.ctx.db
        .select({ id: ingestWebhooks.id })
        .from(ingestWebhooks)
        .where(
          and(eq(ingestWebhooks.workspaceId, workspaceId), eq(ingestWebhooks.id, webhookId)),
        )
        .get();
      if (!existing) {
        throw new InkadeError("NOT_FOUND", `Ingest webhook "${webhookId}" not found`);
      }
      this.ctx.db.delete(ingestWebhooks).where(eq(ingestWebhooks.id, existing.id)).run();
    });
  }

  touchIngestWebhookLastUsed(
    webhookId: IngestWebhookId | string,
    timestamp: string,
  ): Promise<void> {
    return this.ctx.tx.runAtomic(() => {
      this.ctx.db
        .update(ingestWebhooks)
        .set({ lastUsedAt: timestamp })
        .where(eq(ingestWebhooks.id, webhookId))
        .run();
    });
  }
}
