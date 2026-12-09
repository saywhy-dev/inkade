import { describe, expect, test } from "bun:test";
import { asDocumentId, asSpaceId } from "@inkade/core";
import type { SyncChangelogRow, SyncScopeFilter } from "@inkade/db";
import { isScopeRevokedDocumentPut } from "./scope.ts";

const allowedScope: SyncScopeFilter = {
  allowedSpaceIds: [asSpaceId("spc_allowed"), asSpaceId("spc_allowed_two")],
  principalKey: "tok_probe",
};

function putRow(spaceId: string | null, prevSpaceId: string | null): SyncChangelogRow {
  return {
    workspaceId: "ws_probe",
    entityType: "document",
    entityId: asDocumentId("doc_probe"),
    syncSeq: 1,
    spaceId,
    prevSpaceId,
    op: "put",
    occurredAt: "2026-01-01T00:00:00.000Z",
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
    expect(
      isScopeRevokedDocumentPut(putRow("spc_allowed_two", "spc_allowed"), allowedScope),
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
