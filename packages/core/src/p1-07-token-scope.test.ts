import { describe, expect, test } from "bun:test";
import { asSpaceId } from "./ids.ts";
import {
  evaluateScopeAccess,
  intersectTokenScopes,
  summarizeEffectiveScope,
} from "./scope.ts";
import { computeScopeHash } from "./sync/scope-hash.ts";
import {
  createApiTokenInputSchema,
  TOKEN_SCOPE_FIELDS,
  updateApiTokenInputSchema,
  type TokenScope,
} from "./types/scope.ts";

const spaces = [{ id: asSpaceId("spc_research"), parentId: null }];

function baseScope(): TokenScope {
  return {
    permission: "read",
    spaceIds: "*",
    includeDescendants: true,
    denyHardDelete: true,
  };
}

describe("P1-07 — strict TokenScope contract", () => {
  test("token create schema rejects unknown authorization keys instead of stripping them", () => {
    const result = createApiTokenInputSchema.safeParse({
      name: "restricted",
      scope: { ...baseScope(), unknownScopeKey: true },
    });
    expect(result.success).toBe(false);
  });

  test("token update schema rejects unknown authorization keys instead of stripping them", () => {
    const result = updateApiTokenInputSchema.safeParse({
      scope: { ...baseScope(), unknownScopeKey: true },
    });
    expect(result.success).toBe(false);
  });

  test("token schemas preserve allowedTrustTiers (including explicit empty deny-all) and reject invalid values", () => {
    const parsed = createApiTokenInputSchema.parse({
      name: "restricted",
      scope: { ...baseScope(), allowedTrustTiers: ["external_clip"] },
    });
    expect(parsed.scope.allowedTrustTiers).toEqual(["external_clip"]);
    const emptyCreate = createApiTokenInputSchema.safeParse({
      name: "deny-all-tiers",
      scope: { ...baseScope(), allowedTrustTiers: [] },
    });
    expect(emptyCreate.success).toBe(true);
    expect(emptyCreate.data?.scope.allowedTrustTiers).toEqual([]);
    const emptyUpdate = updateApiTokenInputSchema.safeParse({
      scope: { ...baseScope(), allowedTrustTiers: [] },
    });
    expect(emptyUpdate.success).toBe(true);
    expect(emptyUpdate.data?.scope?.allowedTrustTiers).toEqual([]);
    expect(
      updateApiTokenInputSchema.safeParse({
        scope: { ...baseScope(), allowedTrustTiers: ["not_a_tier"] },
      }).success,
    ).toBe(false);
  });

  test("allowedTrustTiers is a first-class TokenScope field and appears in the effective summary", () => {
    expect(TOKEN_SCOPE_FIELDS).toContain("allowedTrustTiers");
    const summary = summarizeEffectiveScope(
      { ...baseScope(), allowedTrustTiers: ["owner_authored", "agent_authored"] },
      spaces,
    );
    expect(summary.allowedTrustTiers).toEqual(["owner_authored", "agent_authored"]);
  });

  test("computeScopeHash changes when allowedTrustTiers is narrowed", () => {
    const wide = computeScopeHash({ ...baseScope(), allowedTrustTiers: ["owner_authored", "external_clip"] });
    const narrow = computeScopeHash({ ...baseScope(), allowedTrustTiers: ["owner_authored"] });
    const absent = computeScopeHash(baseScope());
    expect(wide).not.toBe(narrow);
    expect(narrow).not.toBe(absent);
    expect(computeScopeHash({ ...baseScope(), allowedTrustTiers: ["external_clip", "owner_authored"] })).toBe(wide);
  });

  test("evaluateScopeAccess fails closed on a trust tier outside the token allowlist", () => {
    const scope: TokenScope = { ...baseScope(), allowedTrustTiers: ["owner_authored"] };
    expect(
      evaluateScopeAccess(scope, "read", { entityType: "document", spaceId: spaces[0]!.id, trustTier: "owner_authored" }, spaces).allowed,
    ).toBe(true);
    expect(
      evaluateScopeAccess(scope, "read", { entityType: "document", spaceId: spaces[0]!.id, trustTier: "external_clip" }, spaces).allowed,
    ).toBe(false);
    expect(
      evaluateScopeAccess({ ...baseScope(), allowedTrustTiers: [] }, "read", { entityType: "document", spaceId: spaces[0]!.id, trustTier: "owner_authored" }, spaces).allowed,
    ).toBe(false);
  });

  test("intersectTokenScopes narrows allowedTrustTiers to the intersection", () => {
    const base: TokenScope = { ...baseScope(), allowedTrustTiers: ["owner_authored", "external_clip"] };
    const overlay: TokenScope = { ...baseScope(), allowedTrustTiers: ["external_clip"] };
    expect(intersectTokenScopes(base, overlay, spaces).allowedTrustTiers).toEqual(["external_clip"]);
    expect(intersectTokenScopes(base, { ...baseScope(), allowedTrustTiers: ["agent_authored"] }, spaces).allowedTrustTiers).toEqual([]);
  });
});
