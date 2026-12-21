import { asDocumentId, SYNC_WIRE_PROTOCOL_VERSION } from "@inkade/core";
import { afterEach, describe, expect, test } from "bun:test";
import {
  createSqliteDatabase,
  createInkadeDbKernel,
  DEFAULT_SPACE_IDS,
  seedDefaultWorkspace,
  type InkadeDbKernel,
  type SqliteDatabaseBundle,
} from "@inkade/db";
import { makeOwnerPrincipal, makeScopedPrincipal } from "../../test/harness.ts";
import type { Principal } from "../../types.ts";
import { SyncPullService } from "./sync-pull-service.ts";

const PAGE_BYTES = 16 * 1024;
const DOC_BODY = "x".repeat(900);
const BUCKET_DOC_BODY = "y".repeat(3000);

interface PaginationCtx {
  readonly kernel: InkadeDbKernel;
  readonly owner: Principal;
  readonly wsId: Principal["workspaceId"];
  readonly pullService: SyncPullService;
}

const openBundles: SqliteDatabaseBundle[] = [];

afterEach(() => {
  while (openBundles.length > 0) {
    openBundles.pop()?.sqlite.close();
  }
});

function decodeCursor(raw: string): Record<string, unknown> {
  return JSON.parse(Buffer.from(raw, "base64url").toString("utf8")) as Record<string, unknown>;
}

async function setupCtx(): Promise<PaginationCtx> {
  const bundle = createSqliteDatabase(":memory:");
  openBundles.push(bundle);
  const kernel = createInkadeDbKernel(bundle.sqlite, bundle.db);
  const seeded = await seedDefaultWorkspace(kernel);
  const owner = makeOwnerPrincipal({
    workspaceId: seeded.workspace.id,
    userId: seeded.workspace.ownerUserId,
  });
  return {
    kernel,
    owner,
    wsId: seeded.workspace.id,
    pullService: new SyncPullService({
      kernel,
      getServerInstanceId: () => "srv_pagination_instance",
    }),
  };
}

/**
 * A fresh `SyncPullService` instance shares no `bootstrapCache`, exactly like a restarted server,
 * a second load-balanced replica, or a plan evicted by TTL / MAX_CACHED_PLANS.
 */
function freshService(ctx: PaginationCtx): SyncPullService {
  return new SyncPullService({
    kernel: ctx.kernel,
    getServerInstanceId: () => "srv_pagination_instance",
  });
}

async function pullAllBootstrapPages(
  ctx: PaginationCtx,
  firstCursor: string,
  service: SyncPullService,
  onPage?: () => Promise<void>,
): Promise<{ readonly delivered: Set<string>; readonly appliedSeq: number }> {
  const delivered = new Set<string>();
  let cursor: string | null = firstCursor;
  let appliedSeq = 0;
  let pageIndex = 0;
  while (cursor !== null) {
    if (pageIndex > 200) {
      throw new Error("Infinite bootstrap pagination loop in test");
    }
    const page = await service.pull(ctx.owner, {
      clientId: "cli_pagination",
      minProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      maxProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      mode: "bootstrap_hot",
      lastSyncSeq: 0,
      maxBytes: PAGE_BYTES,
      cursor,
    });
    pageIndex += 1;
    for (const entry of page.entries) {
      delivered.add(`${entry.entityType}:${entry.entityId}`);
    }
    appliedSeq = page.appliedSeq;
    cursor = page.hasMore ? page.nextCursor : null;
    if (pageIndex === 1 && onPage) {
      await onPage();
    }
  }
  return { delivered, appliedSeq };
}

describe("SyncPullService keyset pagination & scope revocation tombstones", () => {
  test("bootstrap_hot resumes from a stable (entityType, entityId) keyset anchor after plan-cache loss and never skips an entity re-sequenced mid-pagination", async () => {
    const ctx = await setupCtx();
    const createdIds: string[] = [];
    for (let i = 0; i < 60; i += 1) {
      const doc = await ctx.kernel.proseTree.createDocument(ctx.wsId, {
        spaceId: DEFAULT_SPACE_IDS.inbox,
        kind: "article",
        title: `doc-${String(i).padStart(2, "0")}`,
        contentMarkdown: `# doc-${i}\n\n${DOC_BODY}`,
      });
      createdIds.push(doc.id);
    }

    const serverA = ctx.pullService;
    const page1 = await serverA.pull(ctx.owner, {
      clientId: "cli_pagination",
      minProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      maxProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      mode: "bootstrap_hot",
      lastSyncSeq: 0,
      maxBytes: PAGE_BYTES,
    });
    expect(page1.hasMore).toBe(true);
    expect(page1.nextCursor).not.toBeNull();

    const cursorPayload = decodeCursor(page1.nextCursor!);
    expect(typeof cursorPayload.afterEntityType).toBe("string");
    expect(typeof cursorPayload.afterEntityId).toBe("string");

    const snapshot = await ctx.kernel.syncAudit.getBootstrapSnapshot(
      ctx.wsId,
      { allowedSpaceIds: "*", principalKey: `user:${ctx.owner.actorId}` },
      { mode: "bootstrap_hot" },
    );
    const victimKey = `${snapshot.candidates[Number(cursorPayload.offset)]!.entityType}:${
      snapshot.candidates[Number(cursorPayload.offset)]!.entityId
    }`;

    // A perfectly ordinary concurrent write re-sequences an entity that already sorted before the
    // cursor, which is exactly what broke raw-offset resumption.
    await ctx.kernel.proseTree.updateDocument(ctx.wsId, asDocumentId(createdIds[0]!), {
      contentMarkdown: `# doc-0 rewritten\n\n${DOC_BODY}`,
    });

    const serverB = freshService(ctx);
    const delivered = new Set<string>();
    for (const entry of page1.entries) {
      delivered.add(`${entry.entityType}:${entry.entityId}`);
    }
    const rest = await pullAllBootstrapPages(ctx, page1.nextCursor!, serverB);
    for (const key of rest.delivered) {
      delivered.add(key);
    }

    const serverBuckets = await ctx.kernel.syncAudit.computeScopedChecksumBuckets(ctx.wsId, {
      allowedSpaceIds: "*",
      principalKey: `user:${ctx.owner.actorId}`,
    });
    const serverTotal = serverBuckets.reduce((sum, bucket) => sum + bucket.count, 0);

    expect(delivered.has(victimKey)).toBe(true);
    expect(delivered.size).toBe(serverTotal);
    expect(rest.appliedSeq).toBe(page1.bootstrapStartSeq!);
  });

  test("bucketFilter repair paginates by keyset so concurrent bucket writes cannot hide an entity from checksum self-healing", async () => {
    const ctx = await setupCtx();
    for (let i = 0; i < 900; i += 1) {
      await ctx.kernel.proseTree.createDocument(ctx.wsId, {
        spaceId: DEFAULT_SPACE_IDS.inbox,
        kind: "article",
        title: `bucket-${String(i).padStart(2, "0")}`,
        contentMarkdown: `# b${i}\n\n${BUCKET_DOC_BODY}`,
      });
    }

    const scope = { allowedSpaceIds: "*", principalKey: `user:${ctx.owner.actorId}` } as const;
    const allBuckets = await ctx.kernel.syncAudit.computeScopedChecksumBuckets(ctx.wsId, scope, [
      "document",
    ]);
    const target = [...allBuckets].sort((a, b) => b.count - a.count)[0]!;
    const bucketFilter = { entityType: "document" as const, buckets: [target.bucket] };

    const page1 = await ctx.pullService.pull(ctx.owner, {
      clientId: "cli_pagination",
      minProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      maxProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      mode: "delta",
      lastSyncSeq: 0,
      maxBytes: PAGE_BYTES,
      bucketFilter,
    });
    expect(page1.hasMore).toBe(true);
    const cursorPayload = decodeCursor(page1.nextCursor!);
    expect(typeof cursorPayload.afterEntityId).toBe("string");

    const bucketRows = await ctx.kernel.syncAudit.listEntityIdsInBuckets(ctx.wsId, scope, bucketFilter);
    const victim = bucketRows[Number(cursorPayload.offset)]!;

    await ctx.kernel.proseTree.updateDocument(ctx.wsId, asDocumentId(bucketRows[0]!.entityId), {
      contentMarkdown: `# moved\n\n${BUCKET_DOC_BODY}`,
    });

    const delivered = new Set(page1.entries.map((entry) => entry.entityId));
    let cursor: string | null = page1.nextCursor;
    let deltaPages = 0;
    while (cursor !== null) {
      deltaPages += 1;
      if (deltaPages > 500) {
        throw new Error("Infinite delta pagination loop in test");
      }
      const page = await ctx.pullService.pull(ctx.owner, {
        clientId: "cli_pagination",
        minProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
        maxProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
        mode: "delta",
        lastSyncSeq: 0,
        maxBytes: PAGE_BYTES,
        bucketFilter,
        cursor,
      });
      for (const entry of page.entries) {
        delivered.add(entry.entityId);
      }
      cursor = page.hasMore ? page.nextCursor : null;
    }

    expect(delivered.has(victim.entityId)).toBe(true);
    expect(delivered.size).toBe(bucketRows.length);
  });

  test("delta pull emits a content-free tombstone when a replicated document leaves the token space scope, and stays fail-closed for entityType/tag narrowing", async () => {
    const ctx = await setupCtx();
    const allowedSpace = await ctx.kernel.workspaceAuth.createSpace(ctx.wsId, { name: "Allowed" });
    const revokedSpace = await ctx.kernel.workspaceAuth.createSpace(ctx.wsId, { name: "Revoked" });

    const movedDoc = await ctx.kernel.proseTree.createDocument(ctx.wsId, {
      spaceId: allowedSpace.id,
      kind: "article",
      title: "Moved Out",
      contentMarkdown: "越界正文",
      tags: ["public"],
    });
    const keptDoc = await ctx.kernel.proseTree.createDocument(ctx.wsId, {
      spaceId: allowedSpace.id,
      kind: "article",
      title: "Kept",
      contentMarkdown: "对照正文",
      tags: ["public"],
    });
    const tagDeniedDoc = await ctx.kernel.proseTree.createDocument(ctx.wsId, {
      spaceId: allowedSpace.id,
      kind: "article",
      title: "Tag Denied",
      contentMarkdown: "标签越界",
      tags: ["internal"],
    });

    const token = makeScopedPrincipal(
      { permission: "read", spaceIds: [allowedSpace.id] },
      { workspaceId: ctx.wsId },
    );

    const before = await ctx.pullService.pull(token, {
      clientId: "cli_revoke",
      minProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      maxProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      mode: "delta",
      lastSyncSeq: 0,
    });
    expect(before.entries.some((entry) => entry.entityId === movedDoc.id && entry.op === "put")).toBe(
      true,
    );

    const lastSeq = before.appliedSeq;
    await ctx.kernel.proseTree.updateDocument(ctx.wsId, movedDoc.id, {
      spaceId: revokedSpace.id,
    });

    const after = await ctx.pullService.pull(token, {
      clientId: "cli_revoke",
      minProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      maxProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      mode: "delta",
      lastSyncSeq: lastSeq,
      lastSyncEpoch: before.syncEpoch,
    });

    const tombstone = after.entries.find(
      (entry) => entry.entityType === "document" && entry.entityId === movedDoc.id,
    );
    expect(tombstone?.op).toBe("del");
    // Only the locator leaks — never body, title, space, kind or tag metadata.
    expect(tombstone && "data" in tombstone ? tombstone.data : undefined).toBeUndefined();
    expect(tombstone?.spaceId).toBeNull();
    expect(after.entries.some((entry) => entry.entityId === keptDoc.id)).toBe(false);

    // EntityType/tag narrowing inside an allowed space stays fail-closed: the token never had the doc.
    const taggedToken = makeScopedPrincipal(
      {
        permission: "read",
        spaceIds: [allowedSpace.id],
        tagAllowlist: ["public"],
      },
      { workspaceId: ctx.wsId, tokenId: "tok_tag_scoped" },
    );
    const tagDelta = await ctx.pullService.pull(taggedToken, {
      clientId: "cli_revoke_tags",
      minProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      maxProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      mode: "delta",
      lastSyncSeq: 0,
    });
    expect(tagDelta.entries.some((entry) => entry.entityId === tagDeniedDoc.id)).toBe(false);
  });

  test("delta pull keeps foreign-space tombstones invisible for scoped tokens (no cross-space leakage)", async () => {
    const ctx = await setupCtx();
    const allowedSpace = await ctx.kernel.workspaceAuth.createSpace(ctx.wsId, { name: "Allowed" });
    const foreignSpace = await ctx.kernel.workspaceAuth.createSpace(ctx.wsId, { name: "Foreign" });
    const foreignDoc = await ctx.kernel.proseTree.createDocument(ctx.wsId, {
      spaceId: foreignSpace.id,
      kind: "article",
      title: "Foreign Secret",
      contentMarkdown: "secret",
      tags: ["public"],
    });
    await ctx.kernel.proseTree.trashDocument(ctx.wsId, foreignDoc.id);

    const token = makeScopedPrincipal(
      { permission: "read", spaceIds: [allowedSpace.id] },
      { workspaceId: ctx.wsId },
    );
    const delta = await ctx.pullService.pull(token, {
      clientId: "cli_foreign",
      minProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      maxProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      mode: "delta",
      lastSyncSeq: 0,
    });

    const allowedSpaceIds = new Set<string>([allowedSpace.id]);
    for (const entry of delta.entries) {
      if (entry.entityType === "document") {
        expect(entry.entityId).not.toBe(foreignDoc.id);
      }
      const spaceId = "spaceId" in entry ? entry.spaceId : null;
      if (typeof spaceId === "string") {
        expect(allowedSpaceIds.has(spaceId)).toBe(true);
      }
    }
    const spaces = await ctx.kernel.workspaceAuth.listSpaces(ctx.wsId, { includeArchived: true });
    expect(spaces.length).toBeGreaterThan(1);
  });
});
