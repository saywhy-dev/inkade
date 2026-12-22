import { describe, expect, test } from "bun:test";
import { asSpaceId } from "@inkade/core";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
import {
  createTestApp,
  expectInkadeError,
  makeOwnerPrincipal,
  makeScopedPrincipal,
  registerAutoCleanup,
} from "../test/harness.ts";
import { ScopeRuleService } from "./scope-rule-service.ts";

registerAutoCleanup();

describe("ScopeRuleService authorization and CRUD", () => {
  test("enforces readable space check for listRules/matchRules and admin governance for mutations", async () => {
    const harness = await createTestApp({
      prefix: "inkade-scope-rule-svc-",
      inMemory: true,
    });
    const service = new ScopeRuleService(harness.instance.kernel);
    const owner = makeOwnerPrincipal();

    const wildcardReadToken = makeScopedPrincipal({
      permission: "read",
      spaceIds: "*",
      includeDescendants: true,
      denyHardDelete: true,
    });
    const researchReadToken = makeScopedPrincipal({
      permission: "read",
      spaceIds: [DEFAULT_SPACE_IDS.research],
      includeDescendants: true,
      denyHardDelete: true,
    });
    const emptySpaceToken = makeScopedPrincipal({
      permission: "read",
      spaceIds: [asSpaceId("spc_nonexistent")],
      includeDescendants: false,
      denyHardDelete: true,
    });
    const nonAdminToken = makeScopedPrincipal({
      permission: "write",
      spaceIds: "*",
      includeDescendants: true,
      denyHardDelete: true,
    });

    // Empty-space scoped token is rejected fail-closed on both read entrypoints.
    await expectInkadeError(service.listRules(emptySpaceToken), {
      status: 403,
      code: "FORBIDDEN",
    });
    await expectInkadeError(service.matchRules(emptySpaceToken, { repoName: "inkade" }), {
      status: 403,
      code: "FORBIDDEN",
    });

    // Non-admin write token cannot create, update, or delete rules.
    await expectInkadeError(
      service.createRule(nonAdminToken, {
        matchType: "repo_name",
        pattern: "inkade",
        writableSpaceIds: [DEFAULT_SPACE_IDS.research],
        readonlySpaceIds: [],
        priority: 10,
      }),
      { status: 403, code: "FORBIDDEN" },
    );

    // Owner creates rule and scoped readers can list/match.
    const created = await service.createRule(owner, {
      matchType: "repo_name",
      pattern: "inkade",
      writableSpaceIds: [DEFAULT_SPACE_IDS.research],
      readonlySpaceIds: [DEFAULT_SPACE_IDS.inbox],
      defaultInboxSpaceId: DEFAULT_SPACE_IDS.inbox,
      defaultResearchSpaceId: DEFAULT_SPACE_IDS.research,
      extraInstructions: "Follow AGENTS.md",
      priority: 50,
    });
    expect(await service.listRules(owner)).toHaveLength(1);
    expect(await service.listRules(wildcardReadToken)).toHaveLength(1);
    expect(await service.listRules(researchReadToken)).toHaveLength(1);

    const matched = await service.matchRules(researchReadToken, { repoName: "inkade" });
    expect(matched.matched?.rule.id).toBe(created.id);
    expect(matched.matches).toHaveLength(1);
    // Rules can only narrow server authorization: a read-only token scoped to [research]
    // must NOT gain write access or access to [inbox] even when the matched rule grants both.
    expect(matched.effectiveScope).toMatchObject({
      effectiveWritableSpaceIds: [],
      effectiveAppendSpaceIds: [],
      effectiveReadonlySpaceIds: [DEFAULT_SPACE_IDS.research],
      effectiveReadableSpaceIds: [DEFAULT_SPACE_IDS.research],
      blockedWritableSpaceIds: [DEFAULT_SPACE_IDS.research],
      deniedByTokenSpaceIds: [DEFAULT_SPACE_IDS.inbox],
      narrowedByToken: true,
    });

    const appendToken = makeScopedPrincipal({
      permission: "append",
      spaceIds: [DEFAULT_SPACE_IDS.research, DEFAULT_SPACE_IDS.inbox],
      includeDescendants: true,
      denyHardDelete: true,
    });
    const appendMatched = await service.matchRules(appendToken, { repoName: "inkade" });
    expect(appendMatched.effectiveScope).toMatchObject({
      effectiveWritableSpaceIds: [],
      effectiveAppendSpaceIds: [DEFAULT_SPACE_IDS.research],
      effectiveReadonlySpaceIds: [DEFAULT_SPACE_IDS.inbox],
      deniedByTokenSpaceIds: [],
      narrowedByToken: true,
    });

    const unmatched = await service.matchRules(owner, { repoName: "other-repo" });
    expect(unmatched.matched).toBeNull();
    expect(unmatched.matches).toEqual([]);
    expect(unmatched.effectiveScope).toBeUndefined();

    await expectInkadeError(
      service.updateRule(nonAdminToken, created.id, { priority: 99 }),
      { status: 403, code: "FORBIDDEN" },
    );
    await expectInkadeError(service.deleteRule(nonAdminToken, created.id), {
      status: 403,
      code: "FORBIDDEN",
    });

    // Partial update leaves unspecified fields untouched.
    const partial = await service.updateRule(owner, created.id, { priority: 80 });
    expect(partial.priority).toBe(80);
    expect(partial.matchType).toBe("repo_name");
    expect(partial.pattern).toBe("inkade");
    expect(partial.writableSpaceIds).toEqual([DEFAULT_SPACE_IDS.research]);
    expect(partial.readonlySpaceIds).toEqual([DEFAULT_SPACE_IDS.inbox]);
    expect(partial.defaultInboxSpaceId).toBe(DEFAULT_SPACE_IDS.inbox);
    expect(partial.defaultResearchSpaceId).toBe(DEFAULT_SPACE_IDS.research);
    expect(partial.extraInstructions).toBe("Follow AGENTS.md");

    // Full update exercises every optional branch.
    const full = await service.updateRule(owner, created.id, {
      matchType: "path_glob",
      pattern: "/repos/inkade/**",
      writableSpaceIds: [DEFAULT_SPACE_IDS.inbox],
      readonlySpaceIds: [DEFAULT_SPACE_IDS.research],
      defaultInboxSpaceId: DEFAULT_SPACE_IDS.research,
      defaultResearchSpaceId: DEFAULT_SPACE_IDS.inbox,
      extraInstructions: "Updated rules",
      priority: 120,
    });
    expect(full.matchType).toBe("path_glob");
    expect(full.pattern).toBe("/repos/inkade/**");
    expect(full.writableSpaceIds).toEqual([DEFAULT_SPACE_IDS.inbox]);
    expect(full.readonlySpaceIds).toEqual([DEFAULT_SPACE_IDS.research]);
    expect(full.defaultInboxSpaceId).toBe(DEFAULT_SPACE_IDS.research);
    expect(full.defaultResearchSpaceId).toBe(DEFAULT_SPACE_IDS.inbox);
    expect(full.extraInstructions).toBe("Updated rules");
    expect(full.priority).toBe(120);

    await service.deleteRule(owner, created.id);
    expect(await service.listRules(owner)).toEqual([]);
  });
});
