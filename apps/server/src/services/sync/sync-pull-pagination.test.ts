import { asDocumentId, asSpaceId, ENTITY_TYPE_MANIFEST_HASH, SYNC_WIRE_PROTOCOL_VERSION } from "@inkade/core";
import { afterEach, describe, expect, test } from "bun:test";
import {
  createSqliteDatabase,
  createInkadeDbKernel,
  DEFAULT_SPACE_IDS,
  seedDefaultWorkspace,
  type InkadeDbKernel,
  type SqliteDatabaseBundle,
} from "@inkade/db";
import { expectInkadeError, makeOwnerPrincipal, makeScopedPrincipal } from "../../test/harness.ts";
import type { Principal } from "../../types.ts";
import { pullCvrReconcileCore } from "./pull/cvr.ts";
import type { BootstrapCaches, PullRequestContext } from "./pull/types.ts";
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

  test("cvr_reconcile orders del before put, skips snapshot when nothing added, and includes space-scoped child entities for added spaces", async () => {
    const ctx = await setupCtx();
    const existingSpace = await ctx.kernel.workspaceAuth.createSpace(ctx.wsId, { name: "Existing" });
    const addedSpace = await ctx.kernel.workspaceAuth.createSpace(ctx.wsId, { name: "Added" });
    const existingDoc = await ctx.kernel.proseTree.createDocument(ctx.wsId, {
      spaceId: existingSpace.id,
      kind: "article",
      title: "Already Synced",
      contentMarkdown: "existing",
    });
    const addedDoc = await ctx.kernel.proseTree.createDocument(ctx.wsId, {
      spaceId: addedSpace.id,
      kind: "outline",
      title: "Added Outline",
      contentMarkdown: "",
    });
    const addedNode = await ctx.kernel.proseTree.createOutlineNode(ctx.wsId, {
      documentId: addedDoc.id,
      parentNodeId: null,
      contentMarkdown: "Child node inside added doc",
    });
    const addedWf = await ctx.kernel.work.createWorkflowState(ctx.wsId, {
      scopeType: "space",
      scopeId: addedSpace.id,
      name: "Added State",
      category: "unstarted",
    });
    const addedSchema = await ctx.kernel.object.upsertPropertySchema(ctx.wsId, {
      entityType: "document",
      scopeType: "space",
      scopeId: addedSpace.id,
      spaceId: addedSpace.id,
      fields: [{ key: "stage", label: "Stage", type: "text", options: [], showInTable: true, showInCard: false, requiredByAgent: false }],
    });
    const addedProject = await ctx.kernel.work.createProject(ctx.wsId, {
      spaceId: addedSpace.id,
      name: "Added Project",
      slug: "added-project",
      keyPrefix: "ADD",
    });
    const addedMilestone = await ctx.kernel.work.createMilestone(ctx.wsId, addedProject.id, {
      name: "Added Milestone",
    });
    const addedView = await ctx.kernel.object.createSavedView(ctx.wsId, {
      name: "Added View",
      filter: { spaceId: addedSpace.id },
    });
    const existingProject = await ctx.kernel.work.createProject(ctx.wsId, {
      spaceId: existingSpace.id,
      name: "Existing Project",
      slug: "existing-project",
      keyPrefix: "EXI",
    });
    const existingMilestone = await ctx.kernel.work.createMilestone(ctx.wsId, existingProject.id, {
      name: "Existing Milestone",
    });
    const existingWf = await ctx.kernel.work.createWorkflowState(ctx.wsId, {
      scopeType: "space",
      scopeId: existingSpace.id,
      name: "Existing State",
      category: "unstarted",
    });

    const scopeFilter = { allowedSpaceIds: "*" as const, principalKey: `user:${ctx.owner.actorId}` };
    const serverRoots = await ctx.kernel.syncAudit.listVisibleRootIds(ctx.wsId, scopeFilter);
    const ghostDocId = asDocumentId("doc_cvr_ghost_only_on_client");

    let snapshotCalls = 0;
    const origSnapshot = ctx.kernel.syncAudit.getBootstrapSnapshot.bind(ctx.kernel.syncAudit);
    const instrumentedKernel: InkadeDbKernel = {
      ...ctx.kernel,
      syncAudit: {
        ...ctx.kernel.syncAudit,
        getBootstrapSnapshot: (...args) => {
          snapshotCalls += 1;
          return origSnapshot(...args);
        },
      },
    };
    const caches: BootstrapCaches = { bootstrapCache: new Map(), cvrPlanCache: new Map() };
    const pullCtx: PullRequestContext = {
      protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      serverInstanceId: "srv_cvr_test",
      scopeFilter,
      scopeHash: "hash_cvr_test",
      maxBytes: 1024 * 1024,
    };

    // 1. Exact root match (no added roots) must not invoke getBootstrapSnapshot at all.
    const noAddRes = await pullCvrReconcileCore(
      { kernel: instrumentedKernel, getServerInstanceId: () => "srv_cvr_test" },
      caches,
      ctx.owner,
      {
        clientId: "cli_cvr_unit",
        minProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
        maxProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
        mode: "cvr_reconcile",
        lastSyncSeq: 7,
        cvrRoots: { roots: serverRoots.roots },
      },
      pullCtx,
    );
    expect(noAddRes.entries).toEqual([]);
    expect(noAddRes.appliedSeq).toBe(7);
    expect(snapshotCalls).toBe(0);

    // 2. Missing addedSpace + ghost client doc produces del strictly before put, plus scoped children.
    const clientRoots = serverRoots.roots.map((slice) => {
      if (slice.entityType === "space") {
        return { entityType: slice.entityType, entityIds: slice.entityIds.filter((id) => id !== addedSpace.id) };
      }
      if (slice.entityType === "document") {
        return {
          entityType: slice.entityType,
          entityIds: [...slice.entityIds.filter((id) => id !== addedDoc.id), ghostDocId],
        };
      }
      return slice;
    });
    const diffRes = await pullCvrReconcileCore(
      { kernel: instrumentedKernel, getServerInstanceId: () => "srv_cvr_test" },
      caches,
      ctx.owner,
      {
        clientId: "cli_cvr_unit",
        minProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
        maxProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
        mode: "cvr_reconcile",
        lastSyncSeq: 9,
        cvrRoots: { roots: clientRoots },
      },
      pullCtx,
    );
    expect(snapshotCalls).toBe(1);
    expect(diffRes.entries[0]).toMatchObject({ op: "del", entityType: "document", entityId: ghostDocId });
    const putKeys = new Set(diffRes.entries.filter((e) => e.op === "put").map((e) => `${e.entityType}:${e.entityId}`));
    const firstPutIdx = diffRes.entries.findIndex((e) => e.op === "put");
    const lastDelIdx = diffRes.entries.findLastIndex((e) => e.op === "del");
    expect(lastDelIdx).toBeLessThan(firstPutIdx);
    expect(putKeys.has(`space:${addedSpace.id}`)).toBe(true);
    expect(putKeys.has(`document:${addedDoc.id}`)).toBe(true);
    expect(putKeys.has(`outline_node:${addedNode.id}`)).toBe(true);
    expect(putKeys.has(`workflow_state:${addedWf.id}`)).toBe(true);
    expect(putKeys.has(`entity_property_schema:${addedSchema.id}`)).toBe(true);
    expect(putKeys.has(`project_milestone:${addedMilestone.id}`)).toBe(true);
    expect(putKeys.has(`saved_view:${addedView.id}`)).toBe(true);
    expect(putKeys.has(`document:${existingDoc.id}`)).toBe(false);
    expect(putKeys.has(`workflow_state:${existingWf.id}`)).toBe(false);
    expect(putKeys.has(`project_milestone:${existingMilestone.id}`)).toBe(false);
    expect(addedView.id).toBeTruthy();
    expect(existingSpace.id).not.toBe(asSpaceId("spc_nonexistent"));
  });

  test("cvr_reconcile enforces cursor kind/epoch/cache isolation, partial-anchor restart, and expired-plan rejection", async () => {
    const ctx = await setupCtx();
    const space = await ctx.kernel.workspaceAuth.createSpace(ctx.wsId, { name: "CVR Paginate" });
    for (let i = 0; i < 6; i += 1) {
      await ctx.kernel.proseTree.createDocument(ctx.wsId, {
        spaceId: space.id,
        kind: "article",
        title: `cvr-doc-${i}`,
        contentMarkdown: "z".repeat(1200),
      });
    }
    const state = await ctx.kernel.syncAudit.ensureWorkspaceState(ctx.wsId);
    const scopeFilter = { allowedSpaceIds: "*" as const, principalKey: `user:${ctx.owner.actorId}` };
    const caches: BootstrapCaches = { bootstrapCache: new Map(), cvrPlanCache: new Map() };
    const pullCtx: PullRequestContext = {
      protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      serverInstanceId: "srv_cvr_cursor",
      scopeFilter,
      scopeHash: "hash_cvr_cursor",
      maxBytes: 2_000,
    };
    const deps = { kernel: ctx.kernel, getServerInstanceId: () => "srv_cvr_cursor" };
    const cvrRoots = {
      roots: [{ entityType: "document" as const, entityIds: ["doc_ghost_1", "doc_ghost_2"] }],
    };

    // Wrong lastSyncEpoch returns rebootstrapRequired.
    const epochMismatch = await pullCvrReconcileCore(
      deps,
      caches,
      ctx.owner,
      {
        clientId: "cli_cvr_cur",
        minProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
        maxProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
        mode: "cvr_reconcile",
        lastSyncSeq: 0,
        lastSyncEpoch: "evt_wrong_epoch",
        cvrRoots,
      },
      pullCtx,
    );
    expect(epochMismatch.rebootstrapRequired).toBe(true);
    expect(epochMismatch.rebootstrapReason).toBe("epoch_mismatch");

    // Wrong cursor kind fails with VALIDATION_ERROR.
    const badKindCursor = Buffer.from(
      JSON.stringify({
        kind: "bootstrap",
        mode: "bootstrap_hot",
        syncEpoch: state.syncEpoch,
        snapshotSeq: state.currentSeq,
        offset: 0,
      }),
    ).toString("base64url");
    await expectInkadeError(
      pullCvrReconcileCore(
        deps,
        caches,
        ctx.owner,
        {
          clientId: "cli_cvr_cur",
          minProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
          maxProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
          mode: "cvr_reconcile",
          lastSyncSeq: 0,
          cursor: badKindCursor,
          cvrRoots,
        },
        pullCtx,
      ),
      { code: "VALIDATION_ERROR", status: 400 },
    );

    // Page 1 populates cvrPlanCache and returns a full keyset cursor.
    const page1 = await pullCvrReconcileCore(
      deps,
      caches,
      ctx.owner,
      {
        clientId: "cli_cvr_cur",
        minProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
        maxProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
        mode: "cvr_reconcile",
        lastSyncSeq: 0,
        cvrRoots,
      },
      pullCtx,
    );
    expect(page1.hasMore).toBe(true);
    expect(page1.entityTypeManifestHash).toBe(ENTITY_TYPE_MANIFEST_HASH);
    const cur1 = decodeCursor(page1.nextCursor!);
    expect(cur1.kind).toBe("cvr");
    expect(typeof cur1.afterPhase).toBe("string");
    expect(typeof cur1.afterTier).toBe("number");
    expect(typeof cur1.afterEntityType).toBe("string");
    expect(typeof cur1.afterEntityId).toBe("string");

    // Cache hit with offset-only cursor resumes at cursor.offset (before stale epoch deletes cache).
    const offsetOnlyCursor = Buffer.from(
      JSON.stringify({
        kind: "cvr",
        planId: cur1.planId,
        syncEpoch: state.syncEpoch,
        snapshotSeq: cur1.snapshotSeq,
        offset: 1,
      }),
    ).toString("base64url");
    const cachedOffsetPage = await pullCvrReconcileCore(
      deps,
      caches,
      ctx.owner,
      {
        clientId: "cli_cvr_cur",
        minProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
        maxProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
        mode: "cvr_reconcile",
        lastSyncSeq: 0,
        cursor: offsetOnlyCursor,
      },
      pullCtx,
    );
    expect(cachedOffsetPage.entries[0]?.entityId).toBe("doc_ghost_2");

    // Cursor with wrong syncEpoch forces rebootstrap and deletes cache entry.
    const wrongEpochCursor = Buffer.from(
      JSON.stringify({ ...cur1, syncEpoch: "evt_stale_epoch" }),
    ).toString("base64url");
    const staleRes = await pullCvrReconcileCore(
      deps,
      caches,
      ctx.owner,
      {
        clientId: "cli_cvr_cur",
        minProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
        maxProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
        mode: "cvr_reconcile",
        lastSyncSeq: 0,
        cursor: wrongEpochCursor,
        cvrRoots,
      },
      pullCtx,
    );
    expect(staleRes.rebootstrapRequired).toBe(true);
    expect(staleRes.rebootstrapReason).toBe("epoch_mismatch");
    expect(caches.cvrPlanCache.size).toBe(0);

    // Re-populate cache to verify cache-entry mismatch isolation without cvrRoots.
    await pullCvrReconcileCore(
      deps,
      caches,
      ctx.owner,
      {
        clientId: "cli_cvr_cur",
        minProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
        maxProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
        mode: "cvr_reconcile",
        lastSyncSeq: 0,
        cvrRoots,
      },
      pullCtx,
    );
    // Replace key with the original page1 planId entry check via fresh page1.
    const page1Again = await pullCvrReconcileCore(
      deps,
      caches,
      ctx.owner,
      {
        clientId: "cli_cvr_cur",
        minProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
        maxProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
        mode: "cvr_reconcile",
        lastSyncSeq: 0,
        cvrRoots,
      },
      pullCtx,
    );
    const activeCursor = page1Again.nextCursor!;

    // Cache mismatch (different scopeHash) without cvrRoots fails closed.
    await expectInkadeError(
      pullCvrReconcileCore(
        deps,
        caches,
        ctx.owner,
        {
          clientId: "cli_cvr_cur",
          minProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
          maxProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
          mode: "cvr_reconcile",
          lastSyncSeq: 0,
          cursor: page1.nextCursor!,
        },
        { ...pullCtx, scopeHash: "different_hash" },
      ),
      { code: "VALIDATION_ERROR", status: 400 },
    );

    // Cache miss (different principalKey) with partial anchors restarts safely at offset 0.
    const emptyCaches: BootstrapCaches = { bootstrapCache: new Map(), cvrPlanCache: new Map() };
    const partialAnchors = [
      { kind: "cvr", planId: cur1.planId, syncEpoch: state.syncEpoch, snapshotSeq: cur1.snapshotSeq, offset: 2, afterTier: 1, afterEntityType: "document", afterEntityId: "doc_ghost_2" },
      { kind: "cvr", planId: cur1.planId, syncEpoch: state.syncEpoch, snapshotSeq: cur1.snapshotSeq, offset: 2, afterPhase: "del", afterEntityType: "document", afterEntityId: "doc_ghost_2" },
      { kind: "cvr", planId: cur1.planId, syncEpoch: state.syncEpoch, snapshotSeq: cur1.snapshotSeq, offset: 2, afterPhase: "del", afterTier: 1, afterEntityId: "doc_ghost_2" },
      { kind: "cvr", planId: cur1.planId, syncEpoch: state.syncEpoch, snapshotSeq: cur1.snapshotSeq, offset: 2, afterPhase: "del", afterTier: 1, afterEntityType: "document" },
    ];
    for (const partial of partialAnchors) {
      const restarted = await pullCvrReconcileCore(
        deps,
        { bootstrapCache: new Map(), cvrPlanCache: new Map() },
        ctx.owner,
        {
          clientId: "cli_cvr_cur",
          minProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
          maxProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
          mode: "cvr_reconcile",
          lastSyncSeq: 0,
          cursor: Buffer.from(JSON.stringify(partial)).toString("base64url"),
          cvrRoots,
        },
        pullCtx,
      );
      expect(restarted.entries[0]?.entityId).toBe("doc_ghost_1");
    }

    // Cache miss with full anchor resumes strictly after the anchor (binary search).
    const resumed = await pullCvrReconcileCore(
      deps,
      emptyCaches,
      ctx.owner,
      {
        clientId: "cli_cvr_cur",
        minProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
        maxProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
        mode: "cvr_reconcile",
        lastSyncSeq: 0,
        cursor: page1.nextCursor!,
        cvrRoots,
      },
      pullCtx,
    );
    const page1Ids = new Set(page1.entries.map((e) => `${e.op}:${e.entityType}:${e.entityId}`));
    for (const entry of resumed.entries) {
      expect(page1Ids.has(`${entry.op}:${entry.entityType}:${entry.entityId}`)).toBe(false);
    }

    // Stale/wrong principalKey/workspaceId on cache entry cannot be reused without cvrRoots.
    const activePlanId = String(decodeCursor(activeCursor).planId);
    const cacheEntryPair = [...caches.cvrPlanCache.entries()].find(([k]) => k.endsWith(activePlanId))!;
    const [cacheKey, cachedVal] = cacheEntryPair;
    for (const poisoned of [
      { ...cachedVal, workspaceId: "ws_other" },
      { ...cachedVal, principalKey: "tok_other" },
      { ...cachedVal, scopeHash: "hash_other" },
      { ...cachedVal, syncEpoch: "evt_other" },
      { ...cachedVal, createdAt: 0 },
    ]) {
      caches.cvrPlanCache.set(cacheKey, poisoned);
      await expectInkadeError(
        pullCvrReconcileCore(
          deps,
          caches,
          ctx.owner,
          {
            clientId: "cli_cvr_cur",
            minProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
            maxProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
            mode: "cvr_reconcile",
            lastSyncSeq: 0,
            cursor: activeCursor,
          },
          pullCtx,
        ),
        { code: "VALIDATION_ERROR", status: 400 },
      );
    }
  });
});
