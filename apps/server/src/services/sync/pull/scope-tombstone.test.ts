import { describe, expect, test } from "bun:test";
import { asDocumentId, asSpaceId } from "@inkade/core";
import type { SyncChangelogRow, SyncScopeFilter } from "@inkade/db";
import {
  isChangelogDeleteVisible,
  isScopeRestrictedDocumentPutTombstoneVisible,
  isScopeRevokedDocumentPut,
  needsScopedDeleteRebootstrap,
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
  return {
    workspaceId: "ws_probe",
    entityType: "document",
    entityId: asDocumentId("doc_probe"),
    syncSeq: 1,
    spaceId,
    prevSpaceId,
    op: "put",
    occurredAt: "2026-01-01T00:00:00.000Z",
    ...extra,
  };
}

function delRow(extra: Partial<SyncChangelogRow> = {}): SyncChangelogRow {
  return {
    workspaceId: "ws_probe",
    entityType: "document",
    entityId: asDocumentId("doc_probe"),
    syncSeq: 2,
    spaceId: "spc_allowed",
    prevSpaceId: "spc_allowed",
    op: "del",
    occurredAt: "2026-01-01T00:00:00.000Z",
    ...extra,
  };
}

describe("scoped delta tombstone safety", () => {
  test("never tombstones a document with no previous space (no existence oracle)", () => {
    expect(isScopeRevokedDocumentPut(putRow("spc_outsider", null), allowedScope)).toBe(false);
    expect(isScopeRevokedDocumentPut(putRow(null, null), allowedScope)).toBe(false);
  });

  test("never tombstones a document that was always outside the token scope", () => {
    expect(
      isScopeRevokedDocumentPut(putRow("spc_outsider", "spc_outsider"), allowedScope),
    ).toBe(false);
  });

  test("tombstones a previously visible document that moved out of scope", () => {
    expect(
      isScopeRevokedDocumentPut(putRow("spc_outsider", "spc_allowed"), allowedScope),
    ).toBe(true);
  });

  test("does not tombstone a document that still lives in another allowed space", () => {
    // The token can still see it in spc_allowed_two, so no revocation is needed.
    expect(
      isScopeRevokedDocumentPut(putRow("spc_allowed_two", "spc_allowed"), allowedScope),
    ).toBe(false);
  });

  test("keeps the revocation tombstone through A -> B -> C chained moves", () => {
    const multiHop = putRow("spc_c", "spc_b", {
      prevSpaceIds: ["spc_a", "spc_b"],
    });
    const scopeA: SyncScopeFilter = {
      allowedSpaceIds: [asSpaceId("spc_a")],
      principalKey: "tok_probe",
    };
    expect(isScopeRevokedDocumentPut(multiHop, scopeA)).toBe(true);
    expect(
      isScopeRevokedDocumentPut(multiHop, {
        allowedSpaceIds: [asSpaceId("spc_b")],
        principalKey: "tok_probe",
      }),
    ).toBe(true);
  });

  test("wildcard and zero-space scopes never emit revocation tombstones", () => {
    expect(
      isScopeRevokedDocumentPut(putRow("spc_outsider", "spc_allowed"), {
        ...allowedScope,
        allowedSpaceIds: "*",
      }),
    ).toBe(false);
    expect(
      isScopeRevokedDocumentPut(putRow("spc_outsider", "spc_allowed"), {
        ...allowedScope,
        allowedSpaceIds: [],
      }),
    ).toBe(false);
  });
});

describe("restricted tag/kind delta tombstones", () => {
  const tagScope: SyncScopeFilter = {
    allowedSpaceIds: "*",
    tagAllowlist: ["keep"],
    principalKey: "tok_probe",
  };
  const kindScope: SyncScopeFilter = {
    allowedSpaceIds: "*",
    allowedKinds: ["article"],
    principalKey: "tok_probe",
  };

  test("emits a del tombstone when a previously matching document leaves the tag filter", () => {
    expect(
      isChangelogDeleteVisible(delRow({ prevTags: ["keep"], prevKind: "article" }), tagScope),
    ).toBe(true);
    expect(
      isChangelogDeleteVisible(
        delRow({ prevTags: ["other"], prevKind: "article" }),
        tagScope,
      ),
    ).toBe(false);
  });

  test("emits a del tombstone when a previously matching document leaves the kind filter", () => {
    expect(
      isChangelogDeleteVisible(delRow({ prevTags: ["keep"], prevKind: "article" }), kindScope),
    ).toBe(true);
    expect(
      isChangelogDeleteVisible(delRow({ prevTags: ["keep"], prevKind: "clip" }), kindScope),
    ).toBe(false);
  });

  test("fail-closes legacy rows without a metadata snapshot and forces rebootstrap", () => {
    const legacy = delRow({ prevTags: null, prevKind: null });
    expect(isChangelogDeleteVisible(legacy, tagScope)).toBe(false);
    expect(needsScopedDeleteRebootstrap(legacy, tagScope)).toBe(true);
    expect(needsScopedDeleteRebootstrap(legacy, kindScope)).toBe(true);
    // An unrestricted token needs no snapshot and never rebootstraps for this reason.
    expect(needsScopedDeleteRebootstrap(legacy, { ...allowedScope })).toBe(false);
  });

  test("a known-empty snapshot is provably out of scope and needs no rebootstrap", () => {
    const knownEmpty = delRow({ prevTags: [], prevKind: "article" });
    expect(isChangelogDeleteVisible(knownEmpty, tagScope)).toBe(false);
    expect(needsScopedDeleteRebootstrap(knownEmpty, tagScope)).toBe(false);
  });
});

describe("tag/kind-scoped put tombstones (S02-P1-4)", () => {
  const tagScope: SyncScopeFilter = {
    allowedSpaceIds: "*",
    tagAllowlist: ["keep"],
    principalKey: "tok_probe",
  };
  const kindScope: SyncScopeFilter = {
    allowedSpaceIds: "*",
    allowedKinds: ["article"],
    principalKey: "tok_probe",
  };

  test("emits a tombstone for a put row whose tag no longer matches the allowlist", () => {
    expect(
      isScopeRestrictedDocumentPutTombstoneVisible(
        putRow("spc_allowed", "spc_allowed", { prevTags: ["keep"], prevKind: "article" }),
        tagScope,
      ),
    ).toBe(true);
  });

  test("kind-restricted tokens never receive a tombstone for a row they could not observe", () => {
    // `prev_kind` is the row's current kind, so a document whose kind is outside the allowlist was
    // never observable through that token: emitting a tombstone would leak its existence.
    expect(
      isScopeRestrictedDocumentPutTombstoneVisible(
        putRow("spc_allowed", "spc_allowed", { prevTags: ["keep"], prevKind: "outline" }),
        kindScope,
      ),
    ).toBe(false);
    expect(
      isScopeRestrictedDocumentPutTombstoneVisible(
        putRow("spc_allowed", "spc_allowed", { prevTags: ["keep"], prevKind: "article" }),
        kindScope,
      ),
    ).toBe(true);
  });

  test("never emits an existence oracle for documents that never matched the filter", () => {
    expect(
      isScopeRestrictedDocumentPutTombstoneVisible(
        putRow("spc_allowed", "spc_allowed", { prevTags: [], prevKind: "article" }),
        tagScope,
      ),
    ).toBe(false);
    expect(
      isScopeRestrictedDocumentPutTombstoneVisible(
        putRow("spc_allowed", "spc_allowed", { prevTags: ["other"], prevKind: "clip" }),
        kindScope,
      ),
    ).toBe(false);
    // Legacy rows without a snapshot prove nothing.
    expect(
      isScopeRestrictedDocumentPutTombstoneVisible(
        putRow("spc_allowed", null, { prevTags: null, prevKind: null }),
        tagScope,
      ),
    ).toBe(false);
  });

  test("only restricted tokens qualify; space revocation keeps its own path", () => {
    expect(
      isScopeRestrictedDocumentPutTombstoneVisible(
        putRow("spc_allowed", "spc_allowed", { prevTags: ["keep"], prevKind: "article" }),
        { ...allowedScope },
      ),
    ).toBe(false);
    // A document that moved out of a space-restricted token's scope is handled by
    // `isScopeRevokedDocumentPut`; this helper deliberately declines it (no duplicate path).
    expect(
      isScopeRestrictedDocumentPutTombstoneVisible(
        putRow("spc_outsider", "spc_allowed", { prevTags: ["keep"], prevKind: "article" }),
        { ...tagScope, allowedSpaceIds: [asSpaceId("spc_allowed")] },
      ),
    ).toBe(false);
    expect(
      isScopeRestrictedDocumentPutTombstoneVisible(
        putRow("spc_allowed", "spc_allowed", { prevTags: ["keep"], prevKind: "article" }),
        { ...tagScope, allowedSpaceIds: [] },
      ),
    ).toBe(false);
  });
});
