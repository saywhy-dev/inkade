import {
  InkadeError,
  type CreateRssFeedInput,
  type DocumentId,
  type RssFeedId,
  type RssFeedRecord,
  type RssSyncResult,
  type UpdateRssFeedInput,
} from "@inkade/core";
import type { ExecutionContext } from "../../application/execution-context.ts";
import { assertSafeExternalUrl } from "../../lib/ssrf-fetch.ts";
import { publishSpaceEntityChanged } from "../../realtime/entity-events.ts";
import type { Principal } from "../../types.ts";
import { assertScope, getAllWorkspaceSpaces, hasScopeAccess } from "../scope-guard.ts";
import { extractFeedEntries, safeFetchFeed } from "./feed-parser.ts";
import { resolveDefaultCaptureSpaceId, type IngestServiceRuntimeDeps } from "./types.ts";

export async function listFeedsOp(
  deps: IngestServiceRuntimeDeps,
  principal: Principal,
): Promise<readonly RssFeedRecord[]> {
  const allSpaces = await getAllWorkspaceSpaces(deps.spaceRepo, principal.workspaceId);
  const feeds = await deps.ingestRepo.listRssFeeds(principal.workspaceId);
  return feeds.filter((f) =>
    hasScopeAccess(
      principal.scope,
      "read",
      { spaceId: f.targetSpaceId, resourceType: "space" },
      allSpaces,
    ),
  );
}

export async function createFeedOp(
  deps: IngestServiceRuntimeDeps,
  principal: Principal,
  input: CreateRssFeedInput,
): Promise<RssFeedRecord> {
  if (!deps.transport.allowLocalForTest) {
    await assertSafeExternalUrl(input.url, deps.transport.resolveDns);
  }
  const targetSpaceId = await resolveDefaultCaptureSpaceId(deps, principal, input.targetSpaceId);
  const derivedTitle = input.title?.trim() || new URL(input.url).hostname.replace(/^www\./i, "");
  const feed = await deps.ingestRepo.createRssFeed(principal.workspaceId, {
    url: input.url,
    title: derivedTitle,
    targetSpaceId,
    enabled: input.enabled ?? true,
  });
  publishSpaceEntityChanged(deps.sseHub, principal, feed.targetSpaceId, {
    entity: "rss_feed",
    action: "created",
    entityId: feed.id,
  });
  return feed;
}

export async function updateFeedOp(
  deps: IngestServiceRuntimeDeps,
  principal: Principal,
  feedId: RssFeedId,
  patch: UpdateRssFeedInput,
): Promise<RssFeedRecord> {
  const existing = await deps.ingestRepo.getRssFeedById(principal.workspaceId, feedId);
  if (!existing) {
    throw new InkadeError("NOT_FOUND", `RSS feed "${feedId}" not found`);
  }
  const allSpaces = await getAllWorkspaceSpaces(deps.spaceRepo, principal.workspaceId);
  assertScope(
    principal.scope,
    "write",
    { spaceId: existing.targetSpaceId, resourceType: "space" },
    allSpaces,
  );
  if (patch.targetSpaceId) {
    await resolveDefaultCaptureSpaceId(deps, principal, patch.targetSpaceId);
  }
  const patchUrl = (patch as { readonly url?: unknown }).url;
  if ("url" in patch && patchUrl !== undefined) {
    if (typeof patchUrl !== "string" || !patchUrl.trim()) {
      throw new InkadeError("VALIDATION_ERROR", "Invalid RSS feed URL");
    }
    if (!deps.transport.allowLocalForTest) {
      await assertSafeExternalUrl(patchUrl, deps.transport.resolveDns);
    } else {
      const parsed = new URL(patchUrl);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        throw new InkadeError(
          "FORBIDDEN",
          `URL protocol "${parsed.protocol}" is blocked by SSRF policy`,
        );
      }
      if (parsed.username || parsed.password) {
        throw new InkadeError("FORBIDDEN", "URLs with embedded credentials are not allowed");
      }
    }
  } else if (!deps.transport.allowLocalForTest) {
    await assertSafeExternalUrl(existing.url, deps.transport.resolveDns);
  }
  const updated = await deps.ingestRepo.updateRssFeed(principal.workspaceId, feedId, patch);
  publishSpaceEntityChanged(deps.sseHub, principal, updated.targetSpaceId, {
    entity: "rss_feed",
    action: "updated",
    entityId: updated.id,
  });
  return updated;
}

export async function deleteFeedOp(
  deps: IngestServiceRuntimeDeps,
  principal: Principal,
  feedId: RssFeedId,
): Promise<void> {
  const existing = await deps.ingestRepo.getRssFeedById(principal.workspaceId, feedId);
  if (!existing) {
    throw new InkadeError("NOT_FOUND", `RSS feed "${feedId}" not found`);
  }
  const allSpaces = await getAllWorkspaceSpaces(deps.spaceRepo, principal.workspaceId);
  assertScope(
    principal.scope,
    "write",
    { spaceId: existing.targetSpaceId, resourceType: "space" },
    allSpaces,
  );
  await deps.ingestRepo.deleteRssFeed(principal.workspaceId, feedId);
  publishSpaceEntityChanged(deps.sseHub, principal, existing.targetSpaceId, {
    entity: "rss_feed",
    action: "deleted",
    entityId: feedId,
  });
}

export async function syncFeedOp(
  deps: IngestServiceRuntimeDeps,
  principal: Principal,
  feedId: RssFeedId,
  ctx?: ExecutionContext,
): Promise<RssSyncResult> {
  const feed = await deps.ingestRepo.getRssFeedById(principal.workspaceId, feedId);
  if (!feed) {
    throw new InkadeError("NOT_FOUND", `RSS feed "${feedId}" not found`);
  }
  const allSpaces = await getAllWorkspaceSpaces(deps.spaceRepo, principal.workspaceId);
  assertScope(
    principal.scope,
    "write",
    { spaceId: feed.targetSpaceId, resourceType: "space" },
    allSpaces,
  );

  const headers: Record<string, string> = {};
  if (feed.etag) headers["if-none-match"] = feed.etag;
  if (feed.lastModified) headers["if-modified-since"] = feed.lastModified;

  const now = new Date().toISOString();
  try {
    const fetched = await safeFetchFeed(deps.transport, feed.url, headers);

    if (fetched.status === 304) {
      const updatedFeed = await deps.ingestRepo.updateRssFeed(principal.workspaceId, feed.id, {
        lastFetchedAt: now,
        lastError: null,
        ...(fetched.etag ? { etag: fetched.etag } : {}),
        ...(fetched.lastModified ? { lastModified: fetched.lastModified } : {}),
      });
      return {
        feed: updatedFeed,
        fetchedCount: 0,
        createdCount: 0,
        skippedCount: 0,
        notModified: true,
        createdDocumentIds: [],
      };
    }

    const { feedTitle, items } = extractFeedEntries(fetched.text, feed.url);
    const seenUrls = new Set<string>();
    const createdDocumentIds: DocumentId[] = [];
    let skippedCount = 0;

    for (const item of items) {
      const rawUrl = item.url?.trim();
      const urlKey = rawUrl?.toLowerCase();
      if (rawUrl && urlKey) {
        if (seenUrls.has(urlKey)) {
          skippedCount += 1;
          continue;
        }
        seenUrls.add(urlKey);
        const existingDoc = await deps.documentRepo.findDocumentBySourceUrl(
          principal.workspaceId,
          rawUrl,
          { includeTrashed: false, includeSystem: false },
        );
        if (existingDoc) {
          skippedCount += 1;
          continue;
        }
      }

      const created = await deps.documentService.createDocument(
        principal,
        {
          spaceId: feed.targetSpaceId,
          kind: "clip",
          title: item.title,
          contentMarkdown: item.markdown,
          tags: ["rss"],
          sourceUrl: item.url ?? undefined,
          sourceMeta: {
            ingestChannel: "rss",
            feedId: feed.id,
            feedTitle,
            publishedAt: item.publishedAt,
            author: item.author,
          },
        },
        ctx,
      );
      createdDocumentIds.push(created.id);
    }

    const updatedFeed = await deps.ingestRepo.updateRssFeed(principal.workspaceId, feed.id, {
      title: feedTitle || feed.title,
      etag: fetched.etag ?? feed.etag,
      lastModified: fetched.lastModified ?? feed.lastModified,
      lastFetchedAt: now,
      lastError: null,
    });

    publishSpaceEntityChanged(deps.sseHub, principal, updatedFeed.targetSpaceId, {
      entity: "rss_feed",
      action: "synced",
      entityId: updatedFeed.id,
    });

    return {
      feed: updatedFeed,
      fetchedCount: items.length,
      createdCount: createdDocumentIds.length,
      skippedCount,
      notModified: false,
      createdDocumentIds,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await deps.ingestRepo.updateRssFeed(principal.workspaceId, feed.id, {
      lastFetchedAt: now,
      lastError: message,
    });
    throw err;
  }
}

export async function syncAllEnabledFeedsOp(
  deps: IngestServiceRuntimeDeps,
  principal: Principal,
  ctx?: ExecutionContext,
): Promise<readonly RssSyncResult[]> {
  const feeds = (await listFeedsOp(deps, principal)).filter((f) => f.enabled);
  const results: RssSyncResult[] = [];
  for (const feed of feeds) {
    try {
      results.push(await syncFeedOp(deps, principal, feed.id, ctx));
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const latestFeed =
        (await deps.ingestRepo.getRssFeedById(principal.workspaceId, feed.id)) ?? {
          ...feed,
          lastFetchedAt: new Date().toISOString(),
          lastError: message,
        };
      results.push({
        feed: latestFeed,
        fetchedCount: 0,
        createdCount: 0,
        skippedCount: 0,
        notModified: false,
        createdDocumentIds: [],
      });
    }
  }
  return results;
}
