import { afterEach, describe, expect, test } from "bun:test";
import {
  asDocumentId,
  asSpaceId,
  ENTITY_TYPE_MANIFEST_HASH,
  SYNC_WIRE_PROTOCOL_VERSION,
} from "@inkade/core";
import type { SyncWorkspaceStateRecord } from "@inkade/db";
import { cleanupAllTestServers, createTestApp, makeOwnerPrincipal, registerAutoCleanup } from "../../../test/harness.ts";
import { buildRebootstrapResponse, indexHydratedPuts, packPlanItems } from "./helpers.ts";
import {
  buildBootstrapCacheKey,
  buildCvrCacheKey,
  compareEntityKey,
  findKeysetResumeIndex,
  isZeroSpaceScope,
  type PullPlanItem,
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
});
