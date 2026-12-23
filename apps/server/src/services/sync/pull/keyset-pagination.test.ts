import { afterEach, describe, expect, test } from "bun:test";
import {
  asDocumentId,
  asSpaceId,
  ENTITY_TYPE_MANIFEST_HASH,
  SYNC_MAX_PROTOCOL_VERSION,
  SYNC_WIRE_PROTOCOL_VERSION,
} from "@inkade/core";
import type { SyncBootstrapCandidate, SyncWorkspaceStateRecord } from "@inkade/db";
import { cleanupAllTestServers, createTestApp, makeOwnerPrincipal, registerAutoCleanup } from "../../../test/harness.ts";
import { pullCvrReconcileCore } from "./cvr.ts";
import { buildRebootstrapResponse, indexHydratedPuts, packPlanItems } from "./helpers.ts";
import { cvrPutTierRank, decodeCursor, encodeCursor } from "./scope.ts";
import {
  buildBootstrapCacheKey,
  buildCvrCacheKey,
  compareEntityKey,
  findKeysetResumeIndex,
  isZeroSpaceScope,
  type BootstrapCaches,
  type PullPlanItem,
  type PullRequestContext,
  type SyncPullServiceDeps,
} from "./types.ts";

afterEach(cleanupAllTestServers);
registerAutoCleanup();

describe("sync pull keyset types and helpers", () => {
  test("compareEntityKey orders by dependencyTier, entityType, and entityId deterministically", () => {
    const typeA = { entityType: "object_type", entityId: "custom:alpha" };
    const typeB = { entityType: "object_type", entityId: "custom:beta" };
    const docA = { entityType: "document", entityId: asDocumentId("doc_alpha") };
    const docB = { entityType: "document", entityId: asDocumentId("doc_beta") };
    const unknown = { entityType: "custom:item", entityId: "obj_1" };

    expect(compareEntityKey(typeA, typeB)).toBeLessThan(0);
    expect(compareEntityKey(typeB, typeA)).toBeGreaterThan(0);
    expect(compareEntityKey(docA, docA)).toBe(0);
    expect(compareEntityKey(typeA, docA)).toBeLessThan(0);
    expect(compareEntityKey(docB, docA)).toBeGreaterThan(0);
    expect(compareEntityKey({ ...docA, tier: 1 }, { ...typeA, tier: 5 })).toBeLessThan(0);
    expect(compareEntityKey(unknown, docA)).not.toBe(0);
  });

  test("findKeysetResumeIndex returns exact next index across present and deleted anchors", () => {
    const sorted = [
      { entityType: "object_type", entityId: "custom:a" },
      { entityType: "object_type", entityId: "custom:b" },
      { entityType: "document", entityId: "doc_1" },
      { entityType: "document", entityId: "doc_3" },
    ];
    expect(findKeysetResumeIndex(sorted, { entityType: "object_type", entityId: "custom:0" })).toBe(0);
    expect(findKeysetResumeIndex(sorted, { entityType: "object_type", entityId: "custom:a" })).toBe(1);
    expect(findKeysetResumeIndex(sorted, { entityType: "document", entityId: "doc_2" })).toBe(3);
    expect(findKeysetResumeIndex(sorted, { entityType: "document", entityId: "doc_3" })).toBe(4);
    expect(findKeysetResumeIndex([], { entityType: "document", entityId: "doc_1" })).toBe(0);
  });

  test("isZeroSpaceScope, cache keys, and buildRebootstrapResponse preserve exact fields", () => {
    expect(isZeroSpaceScope({ allowedSpaceIds: "*", principalKey: "p1" })).toBe(false);
    expect(isZeroSpaceScope({ allowedSpaceIds: [], principalKey: "p1" })).toBe(true);
    expect(isZeroSpaceScope({ allowedSpaceIds: [asSpaceId("spc_1")], principalKey: "p1" })).toBe(false);

    expect(buildBootstrapCacheKey("ws_1", "pk_1", "sh_1", "bootstrap_hot", 42, "ep_1")).toBe(
      "ws_1\u0000pk_1\u0000sh_1\u0000bootstrap_hot\u000042\u0000ep_1",
    );
    expect(buildCvrCacheKey("ws_1", "pk_1", "sh_1", "ep_1", "plan_1")).toBe(
      "ws_1\u0000pk_1\u0000sh_1\u0000ep_1\u0000plan_1",
    );

    const state: SyncWorkspaceStateRecord = {
      workspaceId: "ws_1" as never,
      syncEpoch: "epoch_9",
      currentSeq: 120,
      minRetainedSeq: 10,
      schemaVersion: 3,
      updatedAt: "2026-01-01T00:00:00.000Z",
    };
    const reboot = buildRebootstrapResponse(
      { protocolVersion: SYNC_WIRE_PROTOCOL_VERSION, serverInstanceId: "srv_1", scopeHash: "hash_1" },
      state,
      "epoch_mismatch",
    );
    expect(reboot).toEqual({
      protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
      workspaceSchemaVersion: 3,
      serverInstanceId: "srv_1",
      syncEpoch: "epoch_9",
      serverCurrentSeq: 120,
      bootstrapStartSeq: null,
      scopeHash: "hash_1",
      rebootstrapRequired: true,
      rebootstrapReason: "epoch_mismatch",
      entries: [],
      hasMore: false,
      nextCursor: null,
      appliedSeq: 0,
    });
  });

  test("indexHydratedPuts and packPlanItems handle puts, dels, missing hydrations, and byte splitting", async () => {
    const harness = await createTestApp({ prefix: "inkade-keyset-pack-", inMemory: true });
    const { kernel, services } = harness.instance;
    const owner = makeOwnerPrincipal();
    const doc1 = await services.document.createDocument(owner, {
      spaceId: asSpaceId("spc_research"),
      kind: "article",
      title: "Keyset pack doc one",
      contentMarkdown: "Alpha body " + "x".repeat(200),
    });
    const doc2 = await services.document.createDocument(owner, {
      spaceId: asSpaceId("spc_research"),
      kind: "article",
      title: "Keyset pack doc two",
      contentMarkdown: "Beta body " + "y".repeat(200),
    });

    const deps = { kernel, getServerInstanceId: () => "srv_keyset" };
    const scopeFilter = { allowedSpaceIds: "*" as const, principalKey: owner.actorId };

    expect((await indexHydratedPuts(deps, owner.workspaceId, scopeFilter, [])).size).toBe(0);

    const items: PullPlanItem[] = [
      { op: "put", entityType: "document", entityId: "doc_nonexistent_skip", syncSeq: 1 },
      { op: "put", entityType: "document", entityId: doc1.id, syncSeq: 2 },
      {
        op: "del",
        entityType: "document",
        entityId: "doc_deleted_1",
        syncSeq: 3,
        scopeRootType: "document",
        scopeRootId: "doc_deleted_1",
        spaceId: asSpaceId("spc_research"),
      },
      { op: "put", entityType: "document", entityId: doc2.id, syncSeq: 4 },
    ];

    const page1 = await packPlanItems(deps, owner.workspaceId, scopeFilter, items, 0, 500);
    expect(page1.entries.length).toBe(1);
    expect(page1.entries[0]?.entityId).toBe(doc1.id);
    expect(page1.hasMore).toBe(true);
    expect(page1.nextOffset).toBe(2);

    const page2 = await packPlanItems(deps, owner.workspaceId, scopeFilter, items, page1.nextOffset, 64 * 1024);
    expect(page2.hasMore).toBe(false);
    expect(page2.nextOffset).toBe(4);
    expect(page2.entries.map((e) => `${e.op}:${e.entityId}`)).toEqual([
      "del:doc_deleted_1",
      `put:${doc2.id}`,
    ]);
  });

  test("CVR keyset pagination sorts deterministically, resumes across cache miss & del->put boundary, and gates legacy offset cursors", async () => {
    const owner = makeOwnerPrincipal();
    const state: SyncWorkspaceStateRecord = {
      workspaceId: owner.workspaceId,
      syncEpoch: "ep_cvr_ks",
      currentSeq: 50,
      minRetainedSeq: 1,
      schemaVersion: 4,
      updatedAt: "2026-01-01T00:00:00.000Z",
    };
    const ctx: PullRequestContext = {
      protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      serverInstanceId: "srv_cvr_ks",
      scopeFilter: { allowedSpaceIds: "*", principalKey: owner.actorId },
      scopeHash: "scope_cvr_ks",
      maxBytes: 240,
    };

    const spc1 = asSpaceId("spc_b");
    const docA = asDocumentId("doc_a");
    const docB = asDocumentId("doc_b");
    const docZ = asDocumentId("doc_z");

    // Deliberately assign reversed syncSeq values so sorting by syncSeq would produce the wrong order.
    let serverCandidates: SyncBootstrapCandidate[] = [
      { entityType: "document", entityId: docZ, syncSeq: 1, scopeRootType: "document", scopeRootId: docZ, spaceId: spc1 },
      { entityType: "document", entityId: docA, syncSeq: 99, scopeRootType: "document", scopeRootId: docA, spaceId: spc1 },
      { entityType: "space", entityId: spc1, syncSeq: 50, scopeRootType: "space", scopeRootId: spc1, spaceId: spc1 },
    ];
    let serverRoots = [
      { entityType: "document" as const, entityIds: [docZ, docA] },
      { entityType: "space" as const, entityIds: [spc1] },
    ];

    const deps = {
      getServerInstanceId: () => "srv_cvr_ks",
      kernel: {
        syncAudit: {
          ensureWorkspaceState: () => Promise.resolve(state),
          listVisibleRootIds: () => Promise.resolve({ spaceIds: [spc1], roots: serverRoots }),
          getBootstrapSnapshot: () => Promise.resolve({ state, candidates: serverCandidates }),
          hydrateEntitiesForSync: (_ws: unknown, _scope: unknown, items: readonly { entityType: string; entityId: string; syncSeq: number }[]) =>
            Promise.resolve(
              items.map((item) => ({
                entityType: item.entityType,
                entityId: item.entityId,
                syncSeq: item.syncSeq,
                scopeRootType: item.entityType,
                scopeRootId: item.entityId,
                spaceId: item.entityType === "space" ? asSpaceId(item.entityId) : spc1,
                data: { id: item.entityId, title: "T".repeat(120) },
              })),
            ),
        },
      },
    } as unknown as SyncPullServiceDeps;

    const makeCaches = (): BootstrapCaches => ({
      bootstrapCache: new Map(),
      cvrPlanCache: new Map(),
    });

    // Pass revoked roots in scrambled order (document before space, IDs reversed) to assert global compareEntityKey order.
    const cvrRoots = {
      roots: [
        { entityType: "document" as const, entityIds: ["doc_rev_b", "doc_rev_a"] },
        { entityType: "space" as const, entityIds: ["spc_rev_z", "spc_rev_a"] },
      ],
    };

    // 1. Collect full deterministic sequence using warm cache
    const warmCaches = makeCaches();
    const collectedWarm: string[] = [];
    let cursor: string | null = null;
    const emittedCursors: string[] = [];
    for (let guard = 0; guard < 16; guard += 1) {
      const page = await pullCvrReconcileCore(deps, warmCaches, owner, {
        clientId: "cli_ks",
        minProtocolVersion: SYNC_MAX_PROTOCOL_VERSION,
        maxProtocolVersion: SYNC_MAX_PROTOCOL_VERSION,
        mode: "cvr_reconcile",
        lastSyncSeq: 10,
        cursor,
        cvrRoots,
      }, ctx);
      collectedWarm.push(...page.entries.map((e) => `${e.op}:${e.entityType}:${e.entityId}`));
      if (!page.hasMore) break;
      expect(page.nextCursor).not.toBeNull();
      emittedCursors.push(page.nextCursor!);
      cursor = page.nextCursor;
    }

    // del globally sorted by (tier, entityType, entityId) -> space before document; put sorted by (tier, entityType, entityId) ignoring syncSeq!
    expect(collectedWarm).toEqual([
      "del:space:spc_rev_a",
      "del:space:spc_rev_z",
      "del:document:doc_rev_a",
      "del:document:doc_rev_b",
      `put:space:${spc1}`,
      `put:document:${docA}`,
      `put:document:${docZ}`,
    ]);

    // Check emitted cursor includes both offset and complete 4-tuple keyset anchor
    const delCursorDecoded = decodeCursor(emittedCursors[0]!);
    expect(delCursorDecoded.kind).toBe("cvr");
    if (delCursorDecoded.kind === "cvr") {
      expect(typeof delCursorDecoded.offset).toBe("number");
      expect(delCursorDecoded.afterPhase).toBe("del");
      expect(typeof delCursorDecoded.afterTier).toBe("number");
      expect(delCursorDecoded.afterEntityType).toBeDefined();
      expect(delCursorDecoded.afterEntityId).toBeDefined();
    }

    // 2. Cache miss across del -> put boundary + concurrent insert/delete shifting offsets before anchor
    const boundaryCtx: PullRequestContext = { ...ctx, maxBytes: 1_000 };
    const boundaryCaches = makeCaches();
    const p1 = await pullCvrReconcileCore(deps, boundaryCaches, owner, {
      clientId: "cli_ks_miss",
      minProtocolVersion: SYNC_MAX_PROTOCOL_VERSION,
      maxProtocolVersion: SYNC_MAX_PROTOCOL_VERSION,
      mode: "cvr_reconcile",
      lastSyncSeq: 10,
      cvrRoots,
    }, boundaryCtx);
    expect(p1.hasMore).toBe(true);
    const p1Cursor = decodeCursor(p1.nextCursor!);
    expect(p1Cursor.kind).toBe("cvr");
    const deliveredP1 = p1.entries.map((e) => `${e.op}:${e.entityType}:${e.entityId}`);
    // Ensure we have a del -> put transition or mid-put cursor test by forcing a single-entry page size
    const singleCtx: PullRequestContext = { ...ctx, maxBytes: 16 };
    const singleCaches = makeCaches();
    let curDelToPut: string | null = null;
    const beforeBoundary: string[] = [];
    for (let i = 0; i < 4; i += 1) {
      const page = await pullCvrReconcileCore(deps, singleCaches, owner, {
        clientId: "cli_ks_bdry",
        minProtocolVersion: SYNC_MAX_PROTOCOL_VERSION,
        maxProtocolVersion: SYNC_MAX_PROTOCOL_VERSION,
        mode: "cvr_reconcile",
        lastSyncSeq: 10,
        cursor: curDelToPut,
        cvrRoots,
      }, singleCtx);
      beforeBoundary.push(...page.entries.map((e) => `${e.op}:${e.entityType}:${e.entityId}`));
      curDelToPut = page.nextCursor;
    }
    expect(beforeBoundary).toEqual([
      "del:space:spc_rev_a",
      "del:space:spc_rev_z",
      "del:document:doc_rev_a",
      "del:document:doc_rev_b",
    ]);
    expect(deliveredP1.length).toBeGreaterThan(0);

    // Simulate cache eviction + concurrent insertion of an earlier revoked doc AND removal of an earlier revoked space AND insertion of docB between docA and docZ
    const shiftedCvrRoots = {
      roots: [
        { entityType: "document" as const, entityIds: ["doc_rev_b", "doc_rev_a", "doc_rev_0"] },
        { entityType: "space" as const, entityIds: ["spc_rev_z"] },
      ],
    };
    serverRoots = [
      { entityType: "document" as const, entityIds: [docZ, docB, docA] },
      { entityType: "space" as const, entityIds: [spc1] },
    ];
    serverCandidates = [
      { entityType: "document", entityId: docZ, syncSeq: 1, scopeRootType: "document", scopeRootId: docZ, spaceId: spc1 },
      { entityType: "document", entityId: docB, syncSeq: 2, scopeRootType: "document", scopeRootId: docB, spaceId: spc1 },
      { entityType: "document", entityId: docA, syncSeq: 99, scopeRootType: "document", scopeRootId: docA, spaceId: spc1 },
      { entityType: "space", entityId: spc1, syncSeq: 50, scopeRootType: "space", scopeRootId: spc1, spaceId: spc1 },
    ];

    const coldCaches = makeCaches();
    const afterBoundary = await pullCvrReconcileCore(deps, coldCaches, owner, {
      clientId: "cli_ks_bdry",
      minProtocolVersion: SYNC_MAX_PROTOCOL_VERSION,
      maxProtocolVersion: SYNC_MAX_PROTOCOL_VERSION,
      mode: "cvr_reconcile",
      lastSyncSeq: 10,
      cursor: curDelToPut,
      cvrRoots: shiftedCvrRoots,
    }, { ...ctx, maxBytes: 64 * 1024 });
    // Anchor was last del (doc_rev_b); must resume cleanly at first put (space:spc_b), zero skipped puts and zero repeated dels!
    expect(afterBoundary.entries.map((e) => `${e.op}:${e.entityType}:${e.entityId}`)).toEqual([
      `put:space:${spc1}`,
      `put:document:${docA}`,
      `put:document:${docB}`,
      `put:document:${docZ}`,
    ]);

    // 3. Keyset resume inside put phase after anchor deletion + earlier insertion
    const putAnchorCursor = encodeCursor({
      kind: "cvr",
      planId: "evt_put_anchor",
      syncEpoch: state.syncEpoch,
      snapshotSeq: state.currentSeq,
      offset: 1, // deliberately stale offset!
      afterPhase: "put",
      afterTier: cvrPutTierRank("document"),
      afterEntityType: "document",
      afterEntityId: "doc_deleted_mid",
    });
    const putResumed = await pullCvrReconcileCore(deps, makeCaches(), owner, {
      clientId: "cli_ks_put",
      minProtocolVersion: SYNC_MAX_PROTOCOL_VERSION,
      maxProtocolVersion: SYNC_MAX_PROTOCOL_VERSION,
      mode: "cvr_reconcile",
      lastSyncSeq: 10,
      cursor: putAnchorCursor,
      cvrRoots: shiftedCvrRoots,
    }, { ...ctx, maxBytes: 64 * 1024 });
    expect(putResumed.entries.map((e) => `${e.op}:${e.entityType}:${e.entityId}`)).toEqual([
      `put:document:${docZ}`,
    ]);

    // 4. Legacy offset-only / partial-anchor cursor handling:
    //    - On cache miss, safely rescan from 0 (idempotent, avoids skipping entities across sort changes
    //      without emitting rebootstrapRequired to legacy V4 clients).
    //    - On cache hit (same plan array), legacy offset-only cursor still resumes at cursor.offset.
    const legacyCursor = encodeCursor({
      kind: "cvr",
      planId: "evt_legacy",
      syncEpoch: state.syncEpoch,
      snapshotSeq: state.currentSeq,
      offset: 5,
    });
    const legacyV4MissPage = await pullCvrReconcileCore(deps, makeCaches(), owner, {
      clientId: "cli_legacy_v4",
      minProtocolVersion: SYNC_MAX_PROTOCOL_VERSION,
      maxProtocolVersion: SYNC_MAX_PROTOCOL_VERSION,
      mode: "cvr_reconcile",
      lastSyncSeq: 10,
      cursor: legacyCursor,
      cvrRoots,
    }, { ...ctx, maxBytes: 64 * 1024 });
    expect(legacyV4MissPage.rebootstrapRequired).toBe(false);
    expect(legacyV4MissPage.entries.map((e) => `${e.op}:${e.entityType}:${e.entityId}`)).toEqual([
      "del:space:spc_rev_a",
      "del:space:spc_rev_z",
      "del:document:doc_rev_a",
      "del:document:doc_rev_b",
      `put:space:${spc1}`,
      `put:document:${docA}`,
      `put:document:${docB}`,
      `put:document:${docZ}`,
    ]);

    const hitCaches = makeCaches();
    const firstPageForHit = await pullCvrReconcileCore(deps, hitCaches, owner, {
      clientId: "cli_legacy_hit",
      minProtocolVersion: SYNC_MAX_PROTOCOL_VERSION,
      maxProtocolVersion: SYNC_MAX_PROTOCOL_VERSION,
      mode: "cvr_reconcile",
      lastSyncSeq: 10,
      cvrRoots,
    }, { ...ctx, maxBytes: 400 });
    expect(firstPageForHit.nextCursor).toBeTruthy();
    const decodedHitCursor = decodeCursor(firstPageForHit.nextCursor!);
    expect(decodedHitCursor.kind).toBe("cvr");
    if (decodedHitCursor.kind === "cvr") {
      const bareHitCursor = encodeCursor({
        kind: "cvr",
        planId: decodedHitCursor.planId,
        syncEpoch: decodedHitCursor.syncEpoch,
        snapshotSeq: decodedHitCursor.snapshotSeq,
        offset: 5,
      });
      const legacyV4HitPage = await pullCvrReconcileCore(deps, hitCaches, owner, {
        clientId: "cli_legacy_hit",
        minProtocolVersion: SYNC_MAX_PROTOCOL_VERSION,
        maxProtocolVersion: SYNC_MAX_PROTOCOL_VERSION,
        mode: "cvr_reconcile",
        lastSyncSeq: 10,
        cursor: bareHitCursor,
        cvrRoots,
      }, { ...ctx, maxBytes: 64 * 1024 });
      expect(legacyV4HitPage.entries.map((e) => `${e.op}:${e.entityType}:${e.entityId}`)).toEqual([
        `put:document:${docA}`,
        `put:document:${docB}`,
        `put:document:${docZ}`,
      ]);
    }

    const partialAnchorCursor = encodeCursor({
      kind: "cvr",
      planId: "evt_partial",
      syncEpoch: state.syncEpoch,
      snapshotSeq: state.currentSeq,
      offset: 6,
      afterPhase: "del",
      afterEntityType: "document",
      afterEntityId: "doc_rev_a",
    });
    const partialV4Page = await pullCvrReconcileCore(deps, makeCaches(), owner, {
      clientId: "cli_partial",
      minProtocolVersion: SYNC_MAX_PROTOCOL_VERSION,
      maxProtocolVersion: SYNC_MAX_PROTOCOL_VERSION,
      mode: "cvr_reconcile",
      lastSyncSeq: 10,
      cursor: partialAnchorCursor,
      cvrRoots,
    }, { ...ctx, maxBytes: 64 * 1024 });
    expect(partialV4Page.entries.map((e) => `${e.op}:${e.entityType}:${e.entityId}`)).toEqual([
      "del:space:spc_rev_a",
      "del:space:spc_rev_z",
      "del:document:doc_rev_a",
      "del:document:doc_rev_b",
      `put:space:${spc1}`,
      `put:document:${docA}`,
      `put:document:${docB}`,
      `put:document:${docZ}`,
    ]);
  });
});
