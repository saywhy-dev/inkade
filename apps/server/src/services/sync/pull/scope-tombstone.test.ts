import { describe, expect, test } from "bun:test";
import { asDocumentId, asEntityCommentId, asSpaceId, asTaskId, asWorkspaceId } from "@inkade/core";
import type { SyncChangelogRow, SyncScopeFilter } from "@inkade/db";
import {
  isChangelogDeleteVisible,
  isScopeRestrictedEntityPutTombstoneVisible,
  isScopeRevokedEntityPut,
  needsScopedDeleteRebootstrap,
  needsScopedPutRebootstrap,
} from "./scope.ts";

const allowedScope: SyncScopeFilter = {
  allowedSpaceIds: [asSpaceId("spc_allowed"), asSpaceId("spc_allowed_two")],
  principalKey: "tok_probe",
};

function putRow(
  spaceId: string | null,
  prevSpaceId: string | null,
  extra: Partial<SyncChangelogRow> = {},
): SyncChangelogRow {
  const entityType = extra.entityType ?? "document";
  const entityId = extra.entityId ?? asDocumentId("doc_probe");
  return {
    workspaceId: asWorkspaceId("ws_probe"),
    entityType,
    entityId,
    scopeRootType: extra.scopeRootType ?? entityType,
    scopeRootId: extra.scopeRootId ?? entityId,
    syncSeq: 1,
    spaceId: spaceId ? asSpaceId(spaceId) : null,
    entitySubtype: null,
    visibility: null,
    prevSpaceId: prevSpaceId ? asSpaceId(prevSpaceId) : null,
    prevSpaceIds: [],
    prevSubtypes: [],
    prevTags: [],
    op: "put",
    occurredAt: "2026-01-01T00:00:00.000Z",
    ...extra,
  };
}

function delRow(extra: Partial<SyncChangelogRow> = {}): SyncChangelogRow {
  const entityType = extra.entityType ?? "document";
  const entityId = extra.entityId ?? asDocumentId("doc_probe");
  return {
    workspaceId: asWorkspaceId("ws_probe"),
    entityType,
    entityId,
    scopeRootType: extra.scopeRootType ?? entityType,
    scopeRootId: extra.scopeRootId ?? entityId,
    syncSeq: 2,
    spaceId: asSpaceId("spc_allowed"),
    entitySubtype: null,
    visibility: null,
    prevSpaceId: asSpaceId("spc_allowed"),
    prevSpaceIds: [asSpaceId("spc_allowed")],
    prevSubtypes: [],
    prevTags: [],
    op: "del",
    occurredAt: "2026-01-01T00:00:00.000Z",
    ...extra,
  };
}

describe("scoped delta tombstone safety", () => {
  test("never tombstones an entity with no previous space (no existence oracle)", () => {
    expect(isScopeRevokedEntityPut(putRow("spc_outsider", null), allowedScope)).toBe(false);
    expect(isScopeRevokedEntityPut(putRow(null, null), allowedScope)).toBe(false);
  });

  test("never tombstones an entity that was always outside the token scope", () => {
    expect(
      isScopeRevokedEntityPut(putRow("spc_outsider", "spc_outsider"), allowedScope),
    ).toBe(false);
  });

  test("tombstones previously visible Class A entities (document/task/comment) moved out of scope", () => {
    expect(isScopeRevokedEntityPut(putRow("spc_outsider", "spc_allowed"), allowedScope)).toBe(true);
    expect(
      isScopeRevokedEntityPut(
        putRow("spc_outsider", "spc_allowed", {
          entityType: "task",
          entityId: asTaskId("tsk_probe"),
        }),
        allowedScope,
      ),
    ).toBe(true);
    expect(
      isScopeRevokedEntityPut(
        putRow("spc_outsider", "spc_allowed", {
          entityType: "entity_comment",
          entityId: asEntityCommentId("cmt_probe"),
        }),
        allowedScope,
      ),
    ).toBe(true);
  });

  test("does not tombstone an entity that still lives in another allowed space", () => {
    expect(
      isScopeRevokedEntityPut(putRow("spc_allowed_two", "spc_allowed"), allowedScope),
    ).toBe(false);
  });

  test("keeps the revocation tombstone through A -> B -> C chained moves", () => {
    const multiHop = putRow("spc_c", "spc_b", {
      prevSpaceIds: [asSpaceId("spc_a"), asSpaceId("spc_b")],
    });
    const scopeA: SyncScopeFilter = {
      allowedSpaceIds: [asSpaceId("spc_a")],
      principalKey: "tok_probe",
    };
    expect(isScopeRevokedEntityPut(multiHop, scopeA)).toBe(true);
    expect(
      isScopeRevokedEntityPut(multiHop, {
        allowedSpaceIds: [asSpaceId("spc_b")],
        principalKey: "tok_probe",
      }),
    ).toBe(true);
  });

  test("wildcard and zero-space scopes never emit revocation tombstones", () => {
    expect(
      isScopeRevokedEntityPut(putRow("spc_outsider", "spc_allowed"), {
        ...allowedScope,
        allowedSpaceIds: "*",
      }),
    ).toBe(false);
    expect(
      isScopeRevokedEntityPut(putRow("spc_outsider", "spc_allowed"), {
        ...allowedScope,
        allowedSpaceIds: [],
      }),
    ).toBe(false);
  });
});

describe("restricted tag/entityType delta tombstones", () => {
  const tagScope: SyncScopeFilter = {
    allowedSpaceIds: "*",
    tagAllowlist: ["keep"],
    principalKey: "tok_probe",
  };
  const entityTypeScope: SyncScopeFilter = {
    allowedSpaceIds: "*",
    allowedEntityTypes: ["document"],
    principalKey: "tok_probe",
  };

  test("emits a del tombstone when a previously matching entity leaves the tag filter", () => {
    expect(isChangelogDeleteVisible(delRow({ prevTags: ["keep"] }), tagScope)).toBe(true);
    expect(isChangelogDeleteVisible(delRow({ prevTags: ["other"] }), tagScope)).toBe(false);
  });

  test("emits a del tombstone when a previously matching entity matches allowedEntityTypes", () => {
    expect(isChangelogDeleteVisible(delRow({ prevTags: ["keep"] }), entityTypeScope)).toBe(true);
    expect(
      isChangelogDeleteVisible(
        delRow({
          entityType: "task",
          entityId: asTaskId("tsk_probe"),
          prevTags: ["keep"],
        }),
        entityTypeScope,
      ),
    ).toBe(false);
  });

  test("fail-closes legacy rows without a metadata snapshot and forces rebootstrap", () => {
    const legacy = delRow({ prevTags: null as never });
    expect(isChangelogDeleteVisible(legacy, tagScope)).toBe(false);
    expect(needsScopedDeleteRebootstrap(legacy, tagScope)).toBe(true);
    expect(needsScopedDeleteRebootstrap(legacy, entityTypeScope)).toBe(false);
    expect(needsScopedDeleteRebootstrap(legacy, { ...allowedScope })).toBe(false);
  });

  test("a known-empty snapshot is provably out of scope and needs no rebootstrap", () => {
    const knownEmpty = delRow({ prevTags: [] });
    expect(isChangelogDeleteVisible(knownEmpty, tagScope)).toBe(false);
    expect(needsScopedDeleteRebootstrap(knownEmpty, tagScope)).toBe(false);
  });
});

describe("tag/entityType-scoped put tombstones (Class A)", () => {
  const tagScope: SyncScopeFilter = {
    allowedSpaceIds: "*",
    tagAllowlist: ["keep"],
    principalKey: "tok_probe",
  };
  const entityTypeScope: SyncScopeFilter = {
    allowedSpaceIds: "*",
    allowedEntityTypes: ["document"],
    principalKey: "tok_probe",
  };

  test("emits a tombstone for a document or task put row whose tag no longer matches the allowlist", () => {
    expect(
      isScopeRestrictedEntityPutTombstoneVisible(
        putRow("spc_allowed", "spc_allowed", { prevTags: ["keep"] }),
        tagScope,
      ),
    ).toBe(true);
    expect(
      isScopeRestrictedEntityPutTombstoneVisible(
        putRow("spc_allowed", "spc_allowed", {
          entityType: "task",
          entityId: asTaskId("tsk_probe"),
          prevTags: ["keep"],
        }),
        tagScope,
      ),
    ).toBe(true);
  });

  test("entityType-restricted tokens never receive a tombstone for entity types they could not observe", () => {
    expect(
      isScopeRestrictedEntityPutTombstoneVisible(
        putRow("spc_allowed", "spc_allowed", {
          entityType: "task",
          entityId: asTaskId("tsk_probe"),
          prevTags: ["keep"],
        }),
        entityTypeScope,
      ),
    ).toBe(false);
  });

  test("never emits an existence oracle for entities that never matched the filter", () => {
    expect(
      isScopeRestrictedEntityPutTombstoneVisible(
        putRow("spc_allowed", "spc_allowed", { prevTags: [] }),
        tagScope,
      ),
    ).toBe(false);
    expect(
      isScopeRestrictedEntityPutTombstoneVisible(
        putRow("spc_allowed", "spc_allowed", {
          entityType: "task",
          entityId: asTaskId("tsk_probe"),
          prevTags: ["other"],
        }),
        entityTypeScope,
      ),
    ).toBe(false);
    expect(
      isScopeRestrictedEntityPutTombstoneVisible(
        putRow("spc_allowed", null, { prevTags: null as never }),
        tagScope,
      ),
    ).toBe(false);
  });

  test("only restricted tokens qualify; space revocation keeps its own path", () => {
    expect(
      isScopeRestrictedEntityPutTombstoneVisible(
        putRow("spc_allowed", "spc_allowed", { prevTags: ["keep"] }),
        { ...allowedScope },
      ),
    ).toBe(false);
    expect(
      isScopeRestrictedEntityPutTombstoneVisible(
        putRow("spc_outsider", "spc_allowed", { prevTags: ["keep"] }),
        { ...tagScope, allowedSpaceIds: [asSpaceId("spc_allowed")] },
      ),
    ).toBe(false);
    expect(
      isScopeRestrictedEntityPutTombstoneVisible(
        putRow("spc_allowed", "spc_allowed", { prevTags: ["keep"] }),
        { ...tagScope, allowedSpaceIds: [] },
      ),
    ).toBe(false);
  });
});

describe("allowedTrustTiers delta tombstones", () => {
  const trustScope: SyncScopeFilter = {
    allowedSpaceIds: "*",
    allowedTrustTiers: ["owner_authored"],
    principalKey: "tok_probe",
  };

  test("only deletes of entities that were once trusted are visible", () => {
    expect(isChangelogDeleteVisible(delRow({ prevTrustTiers: ["owner_authored"] }), trustScope)).toBe(true);
    expect(isChangelogDeleteVisible(delRow({ prevTrustTiers: ["external_clip"] }), trustScope)).toBe(false);
    expect(isChangelogDeleteVisible(delRow({ prevTrustTiers: [] }), trustScope)).toBe(false);
    expect(
      isChangelogDeleteVisible(
        delRow({ entityType: "project", entityId: "prj_probe", prevTrustTiers: undefined }),
        trustScope,
      ),
    ).toBe(true);
  });

  test("un-hydratable puts tombstone only entities previously inside the trust allowlist", () => {
    expect(
      isScopeRestrictedEntityPutTombstoneVisible(
        putRow("spc_allowed", "spc_allowed", { prevTrustTiers: ["owner_authored"] }),
        trustScope,
      ),
    ).toBe(true);
    expect(
      isScopeRestrictedEntityPutTombstoneVisible(
        putRow("spc_allowed", "spc_allowed", { prevTrustTiers: ["external_clip"] }),
        trustScope,
      ),
    ).toBe(false);
    expect(
      isScopeRestrictedEntityPutTombstoneVisible(
        putRow("spc_allowed", "spc_allowed", { prevTrustTiers: [] }),
        trustScope,
      ),
    ).toBe(false);
  });

  test("missing historical trust metadata fails closed and forces rebootstrap", () => {
    const legacyDelete = delRow({ prevTrustTiers: null as never });
    expect(isChangelogDeleteVisible(legacyDelete, trustScope)).toBe(false);
    expect(needsScopedDeleteRebootstrap(legacyDelete, trustScope)).toBe(true);
    const legacyPut = putRow("spc_allowed", "spc_allowed", {
      prevTrustTiers: null as never,
    });
    expect(needsScopedPutRebootstrap(legacyPut, trustScope)).toBe(true);
    expect(
      needsScopedPutRebootstrap(
        putRow("spc_allowed", "spc_allowed", { prevTrustTiers: [] }),
        trustScope,
      ),
    ).toBe(false);
    expect(
      needsScopedPutRebootstrap(
        putRow("spc_allowed", "spc_allowed", {
          entityType: "project",
          entityId: "prj_probe",
          prevTrustTiers: null as never,
        }),
        trustScope,
      ),
    ).toBe(false);
    expect(needsScopedPutRebootstrap(legacyPut, allowedScope)).toBe(false);
  });
});
