import { describe, expect, test } from "bun:test";
import { asSpaceId } from "./ids.ts";
import { summarizeThreadTokenScope } from "./thread-token-scope.ts";
import {
  CONTENT_TRUST_TIERS,
  CORE_ENTITY_TYPES,
  TOKEN_PERMISSIONS,
  type TokenScope,
} from "./types/index.ts";

function makeScope(overrides: Partial<TokenScope> = {}): TokenScope {
  return {
    spaceIds: "*",
    includeDescendants: true,
    permission: TOKEN_PERMISSIONS.byKey.Read,
    denyHardDelete: true,
    ...overrides,
  };
}

describe("summarizeThreadTokenScope", () => {
  test("marks read and append as readOnly and write and admin as writable", () => {
    expect(summarizeThreadTokenScope(makeScope({ permission: TOKEN_PERMISSIONS.byKey.Read })).readOnly).toBe(true);
    expect(summarizeThreadTokenScope(makeScope({ permission: TOKEN_PERMISSIONS.byKey.Append })).readOnly).toBe(true);
    expect(summarizeThreadTokenScope(makeScope({ permission: TOKEN_PERMISSIONS.byKey.Write })).readOnly).toBe(false);
    expect(summarizeThreadTokenScope(makeScope({ permission: TOKEN_PERMISSIONS.byKey.Admin })).readOnly).toBe(false);
  });

  test("redacts wildcard and concrete spaceIds into allSpaces and spaceCount", () => {
    const allSummary = summarizeThreadTokenScope(makeScope({ spaceIds: "*" }));
    expect(allSummary.allSpaces).toBe(true);
    expect(allSummary.spaceCount).toBeNull();

    const scopedSummary = summarizeThreadTokenScope(
      makeScope({
        spaceIds: [asSpaceId("spc_secret_alpha"), asSpaceId("spc_secret_beta")],
        includeDescendants: false,
      }),
    );
    expect(scopedSummary.allSpaces).toBe(false);
    expect(scopedSummary.spaceCount).toBe(2);
    expect(scopedSummary.includeDescendants).toBe(false);
    expect(JSON.stringify(scopedSummary)).not.toContain("spc_secret_alpha");
    expect(JSON.stringify(scopedSummary)).not.toContain("spc_secret_beta");
  });

  test("counts tagAllowlist without leaking tags and clones entity/trust allowlists", () => {
    const entityTypes = [CORE_ENTITY_TYPES.byKey.Document, CORE_ENTITY_TYPES.byKey.Task];
    const trustTiers = [CONTENT_TRUST_TIERS.byKey.OwnerAuthored];

    const emptyOptional = summarizeThreadTokenScope(makeScope());
    expect(emptyOptional.tagAllowlistCount).toBeNull();
    expect(emptyOptional.allowedEntityTypes).toBeNull();
    expect(emptyOptional.allowedTrustTiers).toBeNull();
    expect(emptyOptional.denyHardDelete).toBe(true);
    expect(emptyOptional.allowGovernanceMutation).toBe(false);

    const populated = summarizeThreadTokenScope(
      makeScope({
        tagAllowlist: ["secret/tag", "internal"],
        allowedEntityTypes: entityTypes,
        allowedTrustTiers: trustTiers,
        denyHardDelete: false,
        allowGovernanceMutation: true,
      }),
    );
    expect(populated.tagAllowlistCount).toBe(2);
    expect(populated.allowedEntityTypes).toEqual(entityTypes);
    expect(populated.allowedEntityTypes).not.toBe(entityTypes);
    expect(populated.allowedTrustTiers).toEqual(trustTiers);
    expect(populated.allowedTrustTiers).not.toBe(trustTiers);
    expect(populated.denyHardDelete).toBe(false);
    expect(populated.allowGovernanceMutation).toBe(true);
    expect(JSON.stringify(populated)).not.toContain("secret/tag");

    expect(
      summarizeThreadTokenScope(makeScope({ allowGovernanceMutation: false }))
        .allowGovernanceMutation,
    ).toBe(false);
  });
});
