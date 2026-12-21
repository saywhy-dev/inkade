import { describe, expect, test } from "bun:test";
import { asDocumentId, asSpaceId, asWorkspaceId } from "@inkade/core";
import { validateCachedWhoAmI } from "./session-snapshot.ts";

function buildWhoAmI(spaceOverrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    workspaceId: asWorkspaceId("ws_snap_1"),
    principalKind: "user",
    tokenId: null,
    tokenName: "Owner",
    userId: "usr_snap_1",
    scope: {
      spaceIds: "*",
      includeDescendants: true,
      permission: "admin",
      denyHardDelete: false,
    },
    visibleSpaces: [
      {
        id: asSpaceId("spc_snap_1"),
        workspaceId: asWorkspaceId("ws_snap_1"),
        parentId: null,
        slug: "notes",
        name: "Notes",
        icon: null,
        color: null,
        defaultKind: null,
        sortOrder: 0,
        archivedAt: null,
        createdAt: "2026-12-20T00:00:00.000Z",
        updatedAt: "2026-12-20T00:00:00.000Z",
        ...spaceOverrides,
      },
    ],
    effectiveSummary: {
      permission: "admin",
      allowedSpaceIds: "*",
      includeDescendants: true,
      tagAllowlist: null,
      allowedEntityTypes: null,
      allowedTrustTiers: null,
      denyHardDelete: false,
    },
  };
}

describe("session-snapshot parseCachedSpace guidanceDocId", () => {
  test("preserves non-empty guidanceDocId via asDocumentId", () => {
    const parsed = validateCachedWhoAmI(buildWhoAmI({ guidanceDocId: "doc_guidance_42" }));
    expect(parsed).not.toBeNull();
    expect(parsed?.visibleSpaces[0]?.guidanceDocId).toBe(asDocumentId("doc_guidance_42"));
  });

  test("normalizes null, omitted, or blank guidanceDocId to null", () => {
    expect(validateCachedWhoAmI(buildWhoAmI({ guidanceDocId: null }))?.visibleSpaces[0]?.guidanceDocId).toBeNull();
    expect(validateCachedWhoAmI(buildWhoAmI())?.visibleSpaces[0]?.guidanceDocId).toBeNull();
    expect(validateCachedWhoAmI(buildWhoAmI({ guidanceDocId: "   " }))?.visibleSpaces[0]?.guidanceDocId).toBeNull();
  });

  test("rejects non-string guidanceDocId", () => {
    expect(validateCachedWhoAmI(buildWhoAmI({ guidanceDocId: 12345 }))).toBeNull();
  });
});
