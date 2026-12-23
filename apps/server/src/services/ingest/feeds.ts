import {
  INKADE_ERROR_CODES,
  InkadeError,
  isInkadeError,
  type CreateRssFeedInput,
  type RssFeedId,
  type RssFeedRecord,
  type RssSyncResult,
  type SpaceId,
  type UpdateRssFeedInput,
  CORE_ENTITY_TYPES,
} from "@inkade/core";
import {
  createExecutionContext,
  type ExecutionContext,
} from "../../application/execution-context.ts";
import { assertSafeExternalUrl } from "../../lib/ssrf-fetch.ts";
import {
  publishSpaceEntityChanged,
  type EntityChange,
} from "../../realtime/entity-events.ts";
import type { Principal } from "../../types.ts";
import { assertScope, getAllWorkspaceSpaces, hasScopeAccess } from "../scope-guard.ts";
import { createRssSyncCommand, createRssSyncFailureCommand } from "./commands.ts";
import { resolveDefaultCaptureSpaceId, type IngestServiceRuntimeDeps } from "./types.ts";

/** Seams for a `CommandPipeline` route wrapper: the route validates the URL in `prepare`. */
export interface RssFeedWriteOptions {
  readonly skipUrlValidation?: boolean | undefined;
}

/**
 * Emits one RSS-feed frame. Inside a `CommandPipeline` (`ctx.postCommit` present) the frame is queued
 * and only fires after the outermost transaction commits, so a rolled-back feed write emits zero
 * frames. Direct service calls keep the original synchronous path.
 */
function publishFeedChangeAfterCommit(
  deps: Pick<IngestServiceRuntimeDeps, "sseHub">,
  principal: Principal,
  spaceId: SpaceId,
  change: EntityChange,
  ctx?: ExecutionContext,
): void {
  if (ctx?.suppressSse) return;
  const publish = (): void => {
    publishSpaceEntityChanged(deps.sseHub, principal, spaceId, change);
  };
  const postCommit = ctx?.postCommit;
  if (postCommit !== undefined) {
    postCommit.enqueueSse(publish);
    return;
  }
  publish();
}

/**
 * Lock-free SSRF/URL guard for a feed URL, including the loopback-for-test escape hatch. REST routes
 * call it from their command `prepare` so no DNS lookup ever runs inside `BEGIN IMMEDIATE`.
 */
export async function validateFeedUrlOp(
  deps: Pick<IngestServiceRuntimeDeps, "transport">,
  rawUrl: string,
): Promise<void> {
  if (!deps.transport.allowLocalForTest) {
    await assertSafeExternalUrl(rawUrl, deps.transport.resolveDns);
    return;
  }
  const parsed = new URL(rawUrl);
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

export async function listFeedsOp(
  deps: IngestServiceRuntimeDeps,
  principal: Principal,
): Promise<readonly RssFeedRecord[]> {
  const allSpaces = await getAllWorkspaceSpaces(deps.kernel, principal.workspaceId);
  const feeds = await deps.kernel.object.listRssFeeds(principal.workspaceId);
  return feeds.filter((f) =>
    hasScopeAccess(
      principal.scope,
      "read",
      { entityType: CORE_ENTITY_TYPES.byKey.Space, spaceId: f.targetSpaceId },
      allSpaces,
    ),
  );
}

export async function createFeedOp(
  deps: IngestServiceRuntimeDeps,
  principal: Principal,
  input: CreateRssFeedInput,
  ctx?: ExecutionContext,
  options?: RssFeedWriteOptions,
): Promise<RssFeedRecord> {
  const targetSpaceId = await resolveDefaultCaptureSpaceId(deps, principal, input.targetSpaceId);
  if (options?.skipUrlValidation !== true) {
    await validateFeedUrlOp(deps, input.url);
  }
  const derivedTitle = input.title?.trim() || new URL(input.url).hostname.replace(/^www\./i, "");
  const feed = await deps.kernel.object.createRssFeed(principal.workspaceId, {
    url: input.url,
    title: derivedTitle,
    targetSpaceId,
    enabled: input.enabled ?? true,
  });
  publishFeedChangeAfterCommit(
    deps,
    principal,
    feed.targetSpaceId,
    { entity: "rss_feed", action: "created", entityId: feed.id },
    ctx,
  );
  return feed;
}

export async function updateFeedOp(
  deps: IngestServiceRuntimeDeps,
  principal: Principal,
  feedId: RssFeedId,
  patch: UpdateRssFeedInput,
  ctx?: ExecutionContext,
  options?: RssFeedWriteOptions,
): Promise<RssFeedRecord> {
  const existing = await deps.kernel.object.getRssFeedById(principal.workspaceId, feedId);
  if (!existing) {
    throw new InkadeError("NOT_FOUND", `RSS feed "${feedId}" not found`);
  }
  const allSpaces = await getAllWorkspaceSpaces(deps.kernel, principal.workspaceId);
  assertScope(
    principal.scope,
    "write",
    { entityType: CORE_ENTITY_TYPES.byKey.Space, spaceId: existing.targetSpaceId },
    allSpaces,
  );
  if (patch.targetSpaceId) {
    await resolveDefaultCaptureSpaceId(deps, principal, patch.targetSpaceId);
  }
  const patchUrl = (patch as { readonly url?: unknown }).url;
  const hasUrlPatch = "url" in patch && patchUrl !== undefined;
  if (hasUrlPatch) {
    if (typeof patchUrl !== "string" || !patchUrl.trim()) {
      throw new InkadeError("VALIDATION_ERROR", "Invalid RSS feed URL");
    }
  }
  if (options?.skipUrlValidation !== true) {
    if (hasUrlPatch) {
      await validateFeedUrlOp(deps, patchUrl as string);
    } else if (!deps.transport.allowLocalForTest) {
      // A patch without a new URL re-validates the stored one so a feed can never drift into an
      // SSRF-blocked target through a stale row. Routes that opt out have already validated their
      // own URL in `prepare`, and every actual fetch is re-guarded by `safeFetchFeed`.
      await assertSafeExternalUrl(existing.url, deps.transport.resolveDns);
    }
  }
  const updated = await deps.kernel.object.updateRssFeed(principal.workspaceId, feedId, patch);
  publishFeedChangeAfterCommit(
    deps,
    principal,
    updated.targetSpaceId,
    { entity: "rss_feed", action: "updated", entityId: updated.id },
    ctx,
  );
  return updated;
}

export async function deleteFeedOp(
  deps: IngestServiceRuntimeDeps,
  principal: Principal,
  feedId: RssFeedId,
  ctx?: ExecutionContext,
): Promise<void> {
  const existing = await deps.kernel.object.getRssFeedById(principal.workspaceId, feedId);
  if (!existing) {
    throw new InkadeError("NOT_FOUND", `RSS feed "${feedId}" not found`);
  }
  const allSpaces = await getAllWorkspaceSpaces(deps.kernel, principal.workspaceId);
  assertScope(
    principal.scope,
    "write",
    { entityType: CORE_ENTITY_TYPES.byKey.Space, spaceId: existing.targetSpaceId },
    allSpaces,
  );
  await deps.kernel.object.deleteRssFeed(principal.workspaceId, feedId);
  publishFeedChangeAfterCommit(
    deps,
    principal,
    existing.targetSpaceId,
    { entity: "rss_feed", action: "deleted", entityId: feedId },
    ctx,
  );
}

/**
 * Manual/background RSS sync: the conditional fetch, XML parse and per-entry dedup all run in the
 * command's lock-free `prepare()`; the commit only creates the surviving documents and updates
 * the channel. A transport/parse failure is persisted onto the feed and rethrown unchanged.
 */
export async function syncFeedOp(
  deps: IngestServiceRuntimeDeps,
  principal: Principal,
  feedId: RssFeedId,
  ctx?: ExecutionContext,
): Promise<RssSyncResult> {
  const execCtx = createExecutionContext({
    transport: ctx?.transport ?? "system",
    commandTransport: ctx?.commandTransport ?? "system",
    ...(ctx?.batchId !== undefined && ctx.batchId !== null ? { batchId: ctx.batchId } : {}),
    ...(ctx?.bridgeContext !== undefined ? { bridgeContext: ctx.bridgeContext } : {}),
  });
  try {
    const output = await deps.commandPipeline.run(
      createRssSyncCommand(deps),
      principal,
      { feedId },
      execCtx,
    );
    return output.result;
  } catch (err) {
    if (isInkadeError(err) && err.code === INKADE_ERROR_CODES.byKey.NotFound) throw err;
    const message = err instanceof Error ? err.message : String(err);
    await deps.commandPipeline.run(
      createRssSyncFailureCommand(),
      principal,
      { feedId, message, fetchedAt: new Date().toISOString() },
      execCtx,
    );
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
        (await deps.kernel.object.getRssFeedById(principal.workspaceId, feed.id)) ?? {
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
