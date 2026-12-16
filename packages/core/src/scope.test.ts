import { describe, expect, test } from "bun:test";
import { InkadeError } from "./errors.ts";
import { asSpaceId } from "./ids.ts";
import {
  ADMIN_USER_SCOPE,
  GOVERNANCE_MUTATION_ENTITY_TYPES,
  SCOPE_FIELDS,
  TRUST_TIER_ENTITY_TYPES,
  assertScopeDecoded,
  evaluateScopeAccess,
  isTrustTierScopedEntityType,
  intersectEntityTypePatterns,
  intersectTokenScopes,
  matchesEntityTypePattern,
  resolveAllowedSpaceIds,
  summarizeEffectiveScope,
} from "./scope.ts";
import { TOKEN_SCOPE_FIELDS, type Space, type TokenScope } from "./types/index.ts";

const spaces: readonly Pick<Space, "id" | "parentId">[] = [
  { id: asSpaceId("spc_daily"), parentId: null },
  { id: asSpaceId("spc_research"), parentId: null },
  { id: asSpaceId("spc_research_ai"), parentId: asSpaceId("spc_research") },
  { id: asSpaceId("spc_research_ai_ade"), parentId: asSpaceId("spc_research_ai") },
  { id: asSpaceId("spc_private"), parentId: null },
];

describe("evaluateScopeAccess & V2 entity-type scope contracts", () => {
  test("SCOPE_FIELDS aligns 1:1 with TOKEN_SCOPE_FIELDS", () => {
    expect(Object.keys(SCOPE_FIELDS).sort()).toEqual([...TOKEN_SCOPE_FIELDS].sort());
  });

  test("inherits descendant spaces when includeDescendants is enabled and denies null spaceIds on whitelists", () => {
    const scope: TokenScope = {
      permission: "write",
      spaceIds: [asSpaceId("spc_research")],
      includeDescendants: true,
      allowedEntityTypes: ["document", "task"],
      denyHardDelete: true,
    };

    const allowedSpaces = resolveAllowedSpaceIds(scope, spaces);
    expect(allowedSpaces).not.toBe("*");
    if (allowedSpaces !== "*") {
      expect(allowedSpaces.has(asSpaceId("spc_research"))).toBe(true);
      expect(allowedSpaces.has(asSpaceId("spc_research_ai"))).toBe(true);
      expect(allowedSpaces.has(asSpaceId("spc_research_ai_ade"))).toBe(true);
      expect(allowedSpaces.has(asSpaceId("spc_private"))).toBe(false);
    }

    expect(
      evaluateScopeAccess(
        scope,
        "write",
        { spaceId: asSpaceId("spc_research_ai_ade"), entityType: "document" },
        spaces,
      ).allowed,
    ).toBe(true);

    expect(
      evaluateScopeAccess(
        scope,
        "read",
        { spaceId: asSpaceId("spc_private"), entityType: "document" },
        spaces,
      ).allowed,
    ).toBe(false);

    // Non-wildcard spaceIds MUST fail closed for workspace-wide null spaceId entities
    expect(
      evaluateScopeAccess(
        scope,
        "read",
        { spaceId: null, entityType: "task" },
        spaces,
      ).allowed,
    ).toBe(false);

    // Wildcard spaceIds allows workspace-wide null spaceId entities
    expect(
      evaluateScopeAccess(
        ADMIN_USER_SCOPE,
        "read",
        { spaceId: null, entityType: "task" },
        spaces,
      ).allowed,
    ).toBe(true);
  });

  test("respects includeDescendants: false without leaking child spaces", () => {
    const scope: TokenScope = {
      permission: "write",
      spaceIds: [asSpaceId("spc_research")],
      includeDescendants: false,
      denyHardDelete: true,
    };

    expect(
      evaluateScopeAccess(
        scope,
        "write",
        { spaceId: asSpaceId("spc_research"), entityType: "document" },
        spaces,
      ).allowed,
    ).toBe(true);

    expect(
      evaluateScopeAccess(
        scope,
        "read",
        { spaceId: asSpaceId("spc_research_ai"), entityType: "document" },
        spaces,
      ).allowed,
    ).toBe(false);
  });

  test("handles cyclic space parents safely without infinite loop", () => {
    const cyclicSpaces: readonly Pick<Space, "id" | "parentId">[] = [
      { id: asSpaceId("spc_a"), parentId: asSpaceId("spc_b") },
      { id: asSpaceId("spc_b"), parentId: asSpaceId("spc_a") },
    ];
    const scope: TokenScope = {
      permission: "read",
      spaceIds: [asSpaceId("spc_a")],
      includeDescendants: true,
      denyHardDelete: true,
    };

    const resolved = resolveAllowedSpaceIds(scope, cyclicSpaces);
    expect(resolved).not.toBe("*");
    if (resolved !== "*") {
      expect(resolved.has(asSpaceId("spc_a"))).toBe(true);
      expect(resolved.has(asSpaceId("spc_b"))).toBe(true);
    }
  });

  test("enforces permission levels, allowedEntityTypes filtering, custom subtypes, governance guard, and hard-delete guard", () => {
    const appendOnly: TokenScope = {
      permission: "append",
      spaceIds: [asSpaceId("spc_daily")],
      includeDescendants: false,
      allowedEntityTypes: ["outline_node", "custom:invoice"],
      denyHardDelete: true,
    };

    expect(
      evaluateScopeAccess(
        appendOnly,
        "append",
        { spaceId: asSpaceId("spc_daily"), entityType: "outline_node" },
        spaces,
      ).allowed,
    ).toBe(true);

    expect(
      evaluateScopeAccess(
        appendOnly,
        "write",
        { spaceId: asSpaceId("spc_daily"), entityType: "outline_node" },
        spaces,
      ).allowed,
    ).toBe(false);

    expect(
      evaluateScopeAccess(
        appendOnly,
        "append",
        { spaceId: asSpaceId("spc_daily"), entityType: "document" },
        spaces,
      ).allowed,
    ).toBe(false);

    expect(
      evaluateScopeAccess(
        appendOnly,
        "append",
        { spaceId: asSpaceId("spc_daily"), entityType: "document", entitySubtype: "custom:invoice" },
        spaces,
      ).allowed,
    ).toBe(true);

    // Governance entity mutations require explicit allowGovernanceMutation: true
    const adminWithoutGovernance: TokenScope = {
      permission: "admin",
      spaceIds: "*",
      includeDescendants: true,
      denyHardDelete: true,
      allowGovernanceMutation: false,
    };

    expect(
      evaluateScopeAccess(
        adminWithoutGovernance,
        "hard_delete",
        { spaceId: asSpaceId("spc_daily"), entityType: "document" },
        spaces,
      ).allowed,
    ).toBe(false);

    expect(
      evaluateScopeAccess(
        adminWithoutGovernance,
        "read",
        { spaceId: null, entityType: "workspace" },
        spaces,
      ).allowed,
    ).toBe(true);

    expect(
      evaluateScopeAccess(
        adminWithoutGovernance,
        "write",
        { spaceId: null, entityType: "workspace" },
        spaces,
      ).allowed,
    ).toBe(false);

    expect(
      evaluateScopeAccess(
        ADMIN_USER_SCOPE,
        "write",
        { spaceId: null, entityType: "workspace" },
        spaces,
      ).allowed,
    ).toBe(true);

    expect(
      evaluateScopeAccess(
        ADMIN_USER_SCOPE,
        "hard_delete",
        { spaceId: asSpaceId("spc_daily"), entityType: "document" },
        spaces,
      ).allowed,
    ).toBe(true);
  });

  test("fails closed on unknown permissions and missing denyHardDelete for hard_delete", () => {
    const unknownPermission = {
      ...ADMIN_USER_SCOPE,
      permission: "owner",
    } as unknown as TokenScope;
    expect(
      evaluateScopeAccess(
        unknownPermission,
        "read",
        { spaceId: asSpaceId("spc_daily"), entityType: "document" },
        spaces,
      ).allowed,
    ).toBe(false);

    const missingDenyHardDelete = {
      permission: "admin",
      spaceIds: "*",
      includeDescendants: true,
    } as unknown as TokenScope;
    expect(
      evaluateScopeAccess(
        missingDenyHardDelete,
        "hard_delete",
        { spaceId: asSpaceId("spc_daily"), entityType: "document" },
        spaces,
      ).allowed,
    ).toBe(false);
    expect(
      evaluateScopeAccess(
        missingDenyHardDelete,
        "read",
        { spaceId: asSpaceId("spc_daily"), entityType: "document" },
        spaces,
      ).allowed,
    ).toBe(true);
    expect(
      evaluateScopeAccess(
        { ...missingDenyHardDelete, denyHardDelete: false },
        "hard_delete",
        { spaceId: asSpaceId("spc_daily"), entityType: "document" },
        spaces,
      ).allowed,
    ).toBe(true);
  });

  test("treats allowedEntityTypes: [] as fail-closed deny-all (including spaces)", () => {
    const zeroScope: TokenScope = {
      permission: "admin",
      spaceIds: "*",
      includeDescendants: true,
      allowedEntityTypes: [],
      denyHardDelete: false,
      allowGovernanceMutation: true,
    };

    expect(
      evaluateScopeAccess(
        zeroScope,
        "read",
        { spaceId: asSpaceId("spc_daily"), entityType: "space" },
        spaces,
      ).allowed,
    ).toBe(false);

    expect(
      evaluateScopeAccess(
        zeroScope,
        "read",
        { spaceId: asSpaceId("spc_daily"), entityType: "document" },
        spaces,
      ).allowed,
    ).toBe(false);
  });

  test("tightens tagAllowlist: rejects undefined/empty tags for entities, allows space checks", () => {
    const scope: TokenScope = {
      permission: "read",
      spaceIds: [asSpaceId("spc_research")],
      includeDescendants: true,
      tagAllowlist: ["project/inkade", "shared"],
      allowedEntityTypes: ["document", "space"],
      denyHardDelete: true,
    };

    expect(
      evaluateScopeAccess(
        scope,
        "read",
        { spaceId: asSpaceId("spc_research_ai"), entityType: "document", tags: ["project/inkade"] },
        spaces,
      ).allowed,
    ).toBe(true);

    expect(
      evaluateScopeAccess(
        scope,
        "read",
        { spaceId: asSpaceId("spc_research_ai"), entityType: "document", tags: ["personal-diary"] },
        spaces,
      ).allowed,
    ).toBe(false);

    expect(
      evaluateScopeAccess(
        scope,
        "read",
        { spaceId: asSpaceId("spc_research_ai"), entityType: "document", tags: [] },
        spaces,
      ).allowed,
    ).toBe(false);

    expect(
      evaluateScopeAccess(
        scope,
        "read",
        { spaceId: asSpaceId("spc_research_ai"), entityType: "document" },
        spaces,
      ).allowed,
    ).toBe(false);

    expect(
      evaluateScopeAccess(
        scope,
        "read",
        { spaceId: asSpaceId("spc_research_ai"), entityType: "space" },
        spaces,
      ).allowed,
    ).toBe(true);
  });

  test("summarizeEffectiveScope expands allowed spaces and nullable allowedEntityTypes", () => {
    const scope: TokenScope = {
      permission: "append",
      spaceIds: [asSpaceId("spc_research")],
      includeDescendants: true,
      tagAllowlist: ["ai"],
      allowedEntityTypes: ["task", "custom:*"],
      denyHardDelete: true,
    };

    const summary = summarizeEffectiveScope(scope, spaces);
    expect(summary.permission).toBe("append");
    expect(summary.allowedSpaceIds).toEqual([
      asSpaceId("spc_research"),
      asSpaceId("spc_research_ai"),
      asSpaceId("spc_research_ai_ade"),
    ]);
    expect(summary.tagAllowlist).toEqual(["ai"]);
    expect(summary.allowedEntityTypes).toEqual(["task", "custom:*"]);
    expect(summary.denyHardDelete).toBe(true);

    const unrestrictedTypesSummary = summarizeEffectiveScope(ADMIN_USER_SCOPE, spaces);
    expect(unrestrictedTypesSummary.allowedEntityTypes).toBeNull();
    expect(unrestrictedTypesSummary.tagAllowlist).toBeNull();
    expect(unrestrictedTypesSummary.allowedSpaceIds).toBe("*");
  });

  test("treats empty tagAllowlist: [] as deny-all for entities and preserves disjoint empty intersections", () => {
    const denyAllTags: TokenScope = {
      permission: "write",
      spaceIds: [asSpaceId("spc_research")],
      includeDescendants: true,
      tagAllowlist: [],
      denyHardDelete: true,
    };

    expect(
      evaluateScopeAccess(
        denyAllTags,
        "read",
        { spaceId: asSpaceId("spc_research"), entityType: "document", tags: ["public"] },
        spaces,
      ).allowed,
    ).toBe(false);

    expect(
      evaluateScopeAccess(
        denyAllTags,
        "read",
        { spaceId: asSpaceId("spc_research"), entityType: "space" },
        spaces,
      ).allowed,
    ).toBe(true);

    const aOnly: TokenScope = {
      permission: "write",
      spaceIds: "*",
      includeDescendants: true,
      tagAllowlist: ["a"],
      allowedEntityTypes: ["custom:*", "document"],
      denyHardDelete: true,
    };
    const bOnly: TokenScope = {
      permission: "read",
      spaceIds: "*",
      includeDescendants: true,
      tagAllowlist: ["b"],
      allowedEntityTypes: ["custom:invoice", "task"],
      denyHardDelete: true,
    };
    const intersected = intersectTokenScopes(aOnly, bOnly, spaces);
    expect(intersected.tagAllowlist).toEqual([]);
    expect(intersected.allowedEntityTypes).toEqual(["custom:invoice"]);
    expect(
      evaluateScopeAccess(
        intersected,
        "read",
        { spaceId: asSpaceId("spc_research"), entityType: "document", tags: ["a"] },
        spaces,
      ).allowed,
    ).toBe(false);

    const emptyAndScoped = intersectTokenScopes(denyAllTags, aOnly, spaces);
    expect(emptyAndScoped.tagAllowlist).toEqual([]);
    expect(
      evaluateScopeAccess(
        emptyAndScoped,
        "read",
        { spaceId: asSpaceId("spc_research"), entityType: "document", tags: ["a"] },
        spaces,
      ).allowed,
    ).toBe(false);
  });
});

describe("matchesEntityTypePattern, intersectEntityTypePatterns & assertScopeDecoded", () => {
  test("matchesEntityTypePattern handles core, wildcard, custom wildcard, exact custom, and invalid inputs fail-closed", () => {
    expect(matchesEntityTypePattern("task", "*")).toBe(true);
    expect(matchesEntityTypePattern("custom:invoice", "*")).toBe(true);
    expect(matchesEntityTypePattern("custom:invoice", "custom:*")).toBe(true);
    expect(matchesEntityTypePattern("custom:invoice", "custom:invoice")).toBe(true);
    expect(matchesEntityTypePattern("custom:receipt", "custom:invoice")).toBe(false);
    expect(matchesEntityTypePattern("task", "custom:*")).toBe(false);
    expect(matchesEntityTypePattern("task", "task")).toBe(true);
    expect(matchesEntityTypePattern("task", "document")).toBe(false);

    // Invalid types/patterns always fail closed
    expect(matchesEntityTypePattern("not_an_entity", "*")).toBe(false);
    expect(matchesEntityTypePattern("custom:BAD!", "custom:*")).toBe(false);
    expect(matchesEntityTypePattern("task", "invalid" as unknown as "*")).toBe(false);
  });

  test("intersectEntityTypePatterns implements wildcard & custom namespace intersections", () => {
    expect(intersectEntityTypePatterns(["*"], ["task", "custom:invoice"])).toEqual([
      "custom:invoice",
      "task",
    ]);
    expect(intersectEntityTypePatterns(["custom:*"], ["custom:invoice"])).toEqual(["custom:invoice"]);
    expect(intersectEntityTypePatterns(["custom:invoice"], ["custom:*"])).toEqual(["custom:invoice"]);
    expect(intersectEntityTypePatterns(["custom:*"], ["task"])).toEqual([]);
    expect(intersectEntityTypePatterns(["*"], ["*"])).toEqual(["*"]);
    expect(intersectEntityTypePatterns([], ["*"])).toEqual([]);
    expect(intersectEntityTypePatterns(["custom:*", "custom:invoice"], ["*"])).toEqual(["custom:*"]);
  });

  test("assertScopeDecoded fails closed on unknown legacy keys, invalid patterns, and non-objects", () => {
    const valid = assertScopeDecoded({
      permission: "write",
      spaceIds: [asSpaceId("spc_daily")],
      allowedEntityTypes: ["task", "custom:invoice"],
      denyHardDelete: true,
    });
    expect(valid.permission).toBe("write");
    expect(valid.allowedEntityTypes).toEqual(["task", "custom:invoice"]);

    const legacyPayload = {
      permission: "read",
      spaceIds: "*",
      ...Object.fromEntries([["allowed" + "Kinds", ["article"]]]),
    };

    expect(() => assertScopeDecoded(null)).toThrow(InkadeError);
    expect(() => assertScopeDecoded("read")).toThrow(InkadeError);
    expect(() => assertScopeDecoded([])).toThrow(InkadeError);
    expect(() => assertScopeDecoded(legacyPayload)).toThrow(InkadeError);
    expect(() =>
      assertScopeDecoded({
        permission: "read",
        spaceIds: "*",
        extraUnexpectedField: true,
      }),
    ).toThrow(InkadeError);
    expect(() =>
      assertScopeDecoded({
        permission: "read",
        spaceIds: "*",
        allowedEntityTypes: ["document", "unknown_type"],
      }),
    ).toThrow(InkadeError);
  });
});

describe("V3.2 custom:* six-mouth scope & object_type governance", () => {
  const customTarget = {
    entityType: "custom:media_asset" as const,
    spaceId: asSpaceId("spc_research"),
    tags: ["public"],
    trustTier: "external_ingest" as const,
  };

  const scoped: TokenScope = {
    permission: "read",
    spaceIds: [asSpaceId("spc_research")],
    includeDescendants: false,
    tagAllowlist: ["public"],
    allowedEntityTypes: ["custom:*"],
    allowedTrustTiers: ["external_ingest"],
    denyHardDelete: true,
    allowGovernanceMutation: false,
  };

  test("isTrustTierScopedEntityType covers every valid custom type and GOVERNANCE set includes object_type", () => {
    expect(GOVERNANCE_MUTATION_ENTITY_TYPES.has("object_type")).toBe(true);
    expect(GOVERNANCE_MUTATION_ENTITY_TYPES.has("workspace")).toBe(true);
    expect(GOVERNANCE_MUTATION_ENTITY_TYPES.has("document")).toBe(false);
    expect(isTrustTierScopedEntityType("custom:media_asset")).toBe(true);
    expect(isTrustTierScopedEntityType("custom:invoice")).toBe(true);
    expect(isTrustTierScopedEntityType("custom:Bad")).toBe(false);
    expect(isTrustTierScopedEntityType("task")).toBe(TRUST_TIER_ENTITY_TYPES.has("task"));
    expect(isTrustTierScopedEntityType("project")).toBe(false);
  });

  test("all six mouths fail closed for custom objects", () => {
    expect(evaluateScopeAccess(scoped, "read", customTarget, spaces).allowed).toBe(true);

    // 1. spaceIds + includeDescendants
    expect(evaluateScopeAccess(scoped, "read", { ...customTarget, spaceId: asSpaceId("spc_private") }, spaces).allowed).toBe(false);
    expect(evaluateScopeAccess({ ...scoped, includeDescendants: true }, "read", { ...customTarget, spaceId: asSpaceId("spc_research_ai") }, spaces).allowed).toBe(true);

    // 2. tagAllowlist
    expect(evaluateScopeAccess(scoped, "read", { ...customTarget, tags: [] }, spaces).allowed).toBe(false);
    expect(evaluateScopeAccess({ ...scoped, tagAllowlist: ["other"] }, "read", customTarget, spaces).allowed).toBe(false);
    expect(evaluateScopeAccess({ ...scoped, tagAllowlist: undefined }, "read", customTarget, spaces).allowed).toBe(true);

    // 3. allowedEntityTypes (wildcard, exact custom and mismatch)
    expect(evaluateScopeAccess({ ...scoped, allowedEntityTypes: ["custom:media_asset"] }, "read", customTarget, spaces).allowed).toBe(true);
    expect(evaluateScopeAccess({ ...scoped, allowedEntityTypes: ["custom:invoice"] }, "read", customTarget, spaces).allowed).toBe(false);
    expect(evaluateScopeAccess({ ...scoped, allowedEntityTypes: ["task"] }, "read", customTarget, spaces).allowed).toBe(false);
    expect(evaluateScopeAccess({ ...scoped, allowedEntityTypes: [] }, "read", customTarget, spaces).allowed).toBe(false);

    // 4. allowedTrustTiers
    expect(evaluateScopeAccess({ ...scoped, allowedTrustTiers: ["owner_authored"] }, "read", customTarget, spaces).allowed).toBe(false);
    expect(evaluateScopeAccess({ ...scoped, allowedTrustTiers: ["external_ingest"] }, "read", customTarget, spaces).allowed).toBe(true);
    expect(evaluateScopeAccess({ ...scoped, allowedTrustTiers: [] }, "read", customTarget, spaces).allowed).toBe(false);
    expect(evaluateScopeAccess({ ...scoped, allowedTrustTiers: undefined }, "read", customTarget, spaces).allowed).toBe(true);

    // 5. permission
    expect(evaluateScopeAccess({ ...scoped, permission: "append" }, "write", customTarget, spaces).allowed).toBe(false);
    expect(evaluateScopeAccess({ ...scoped, permission: "write" }, "write", customTarget, spaces).allowed).toBe(true);

    // 6. denyHardDelete
    expect(evaluateScopeAccess(scoped, "hard_delete", customTarget, spaces).allowed).toBe(false);
    expect(evaluateScopeAccess({ ...scoped, permission: "admin", denyHardDelete: false }, "hard_delete", customTarget, spaces).allowed).toBe(true);
  });

  test("object_type mutations require allowGovernanceMutation while reads do not", () => {
    const governanceTarget = { entityType: "object_type" as const, spaceId: null };
    const adminScope: TokenScope = {
      permission: "admin",
      spaceIds: "*",
      includeDescendants: true,
      denyHardDelete: false,
      allowGovernanceMutation: false,
    };

    expect(evaluateScopeAccess(adminScope, "read", governanceTarget, spaces).allowed).toBe(true);
    for (const action of ["write", "soft_delete", "admin"] as const) {
      expect(evaluateScopeAccess(adminScope, action, governanceTarget, spaces).allowed).toBe(false);
      expect(evaluateScopeAccess({ ...adminScope, allowGovernanceMutation: true }, action, governanceTarget, spaces).allowed).toBe(true);
    }
    expect(evaluateScopeAccess(ADMIN_USER_SCOPE, "write", governanceTarget, spaces).allowed).toBe(true);
    expect(matchesEntityTypePattern("object_type", "*")).toBe(true);
    expect(matchesEntityTypePattern("object_type", "custom:*")).toBe(false);
  });
});
