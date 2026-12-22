import { describe, expect, test } from "bun:test";
import { asProjectRuleId, asSpaceId } from "./ids.ts";
import {
  evaluateProjectScopeRule,
  intersectScopeRuleWithTokenScope,
  matchProjectScopeRule,
  matchProjectScopeRules,
  matchProjectScopeRulesInputSchema,
  normalizeGitRemote,
  type ProjectScopeRuleCandidate,
} from "./scope-rules.ts";

function makeRule(
  overrides: Partial<ProjectScopeRuleCandidate> &
    Pick<ProjectScopeRuleCandidate, "id" | "matchType" | "pattern">,
): ProjectScopeRuleCandidate {
  return {
    writableSpaceIds: [],
    readonlySpaceIds: [],
    priority: 10,
    ...overrides,
  };
}

describe("scope-rules: git remote normalization, path globs, tie-breaking, and non-escalation", () => {
  test("normalizeGitRemote canonicalizes scp-style, ssh:// with port, https:// with credentials, and backslashes", () => {
    expect(normalizeGitRemote("git@github.com:Inkade/Inkade.git")).toBe("github.com/inkade/inkade");
    expect(normalizeGitRemote("ssh://git@github.com:2222/Inkade/Inkade.git")).toBe(
      "github.com/inkade/inkade",
    );
    expect(normalizeGitRemote("SSH://gitlab.internal:2200/Team/Sub/Repo.GIT/")).toBe(
      "gitlab.internal/team/sub/repo",
    );
    expect(normalizeGitRemote("https://x-access-token:secret@github.com/Inkade/Inkade/")).toBe(
      "github.com/inkade/inkade",
    );
    expect(normalizeGitRemote("http://git.example.com/Org/Repo.git///")).toBe(
      "git.example.com/org/repo",
    );
    expect(normalizeGitRemote("github.com\\Org\\Repo.git")).toBe("github.com/org/repo");
    expect(normalizeGitRemote("   ")).toBe("");
  });

  test("evaluateProjectScopeRule matches git_remote, repo_name, and cross-platform path_glob rules", () => {
    const remoteExact = makeRule({
      id: asProjectRuleId("rul_remote_exact"),
      matchType: "git_remote",
      pattern: "https://github.com/acme/inkade.git",
    });
    expect(
      evaluateProjectScopeRule(remoteExact, {
        gitRemote: "ssh://git@github.com:2222/Acme/Inkade",
      }),
    ).toBe(true);
    expect(
      evaluateProjectScopeRule(remoteExact, {
        gitRemote: "git@github.com:acme/other.git",
      }),
    ).toBe(false);

    const remoteSuffix = makeRule({
      id: asProjectRuleId("rul_remote_suffix"),
      matchType: "git_remote",
      pattern: "acme/inkade",
    });
    expect(
      evaluateProjectScopeRule(remoteSuffix, { gitRemote: "git@github.com:acme/inkade.git" }),
    ).toBe(true);
    expect(
      evaluateProjectScopeRule(remoteSuffix, { gitRemote: "git@github.com:evilacme/inkade.git" }),
    ).toBe(false);

    const remoteGlob = makeRule({
      id: asProjectRuleId("rul_remote_glob"),
      matchType: "git_remote",
      pattern: "github.com/acme/*",
    });
    expect(
      evaluateProjectScopeRule(remoteGlob, { gitRemote: "git@github.com:acme/sdk.git" }),
    ).toBe(true);

    const repoRule = makeRule({
      id: asProjectRuleId("rul_repo"),
      matchType: "repo_name",
      pattern: "Inkade-*.git",
    });
    expect(evaluateProjectScopeRule(repoRule, { repoName: "inkade-cli.git" })).toBe(true);
    expect(evaluateProjectScopeRule(repoRule, { repoName: "other-cli" })).toBe(false);

    const pathRuleWin = makeRule({
      id: asProjectRuleId("rul_path_win"),
      matchType: "path_glob",
      pattern: "**\\work\\inkade\\**",
    });
    expect(
      evaluateProjectScopeRule(pathRuleWin, { localPath: "C:\\Users\\alice\\work\\inkade\\apps\\web\\" }),
    ).toBe(true);
    expect(
      evaluateProjectScopeRule(pathRuleWin, { localPath: "/Users/alice/work/inkade/packages/core" }),
    ).toBe(true);
    expect(
      evaluateProjectScopeRule(pathRuleWin, { localPath: "C:\\Users\\alice\\personal\\inkade" }),
    ).toBe(false);

    // Rejects blank context or blank pattern
    expect(evaluateProjectScopeRule(pathRuleWin, "   ")).toBe(false);
    expect(evaluateProjectScopeRule(pathRuleWin, {})).toBe(false);
    expect(
      evaluateProjectScopeRule(
        makeRule({ id: asProjectRuleId("rul_blank"), matchType: "repo_name", pattern: "   " }),
        { repoName: "inkade" },
      ),
    ).toBe(false);
  });

  test("matchProjectScopeRules breaks priority ties deterministically by original declaration order", () => {
    const spcA = asSpaceId("spc_alpha");
    const spcB = asSpaceId("spc_beta");
    const spcC = asSpaceId("spc_gamma");

    const rules: ProjectScopeRuleCandidate[] = [
      makeRule({
        id: asProjectRuleId("rul_low"),
        matchType: "path_glob",
        pattern: "**/inkade/**",
        priority: 5,
        writableSpaceIds: [spcC],
      }),
      makeRule({
        id: asProjectRuleId("rul_tie_first"),
        matchType: "repo_name",
        pattern: "inkade",
        priority: 20,
        writableSpaceIds: [spcA],
      }),
      makeRule({
        id: asProjectRuleId("rul_tie_second"),
        matchType: "git_remote",
        pattern: "github.com/acme/inkade",
        priority: 20,
        writableSpaceIds: [spcB],
      }),
    ];

    const matches = matchProjectScopeRules(
      {
        repoName: "inkade",
        gitRemote: "git@github.com:acme/inkade.git",
        localPath: "/Users/dev/inkade/apps/web",
      },
      rules,
    );

    expect(matches.map((m) => m.rule.id)).toEqual([
      asProjectRuleId("rul_tie_first"),
      asProjectRuleId("rul_tie_second"),
      asProjectRuleId("rul_low"),
    ]);
    expect(matchProjectScopeRule({ repoName: "inkade" }, rules)?.rule.id).toBe(
      asProjectRuleId("rul_tie_first"),
    );
    expect(matchProjectScopeRule({ repoName: "unmatched" }, rules)).toBeNull();
  });

  test("overlapping multi-rule matches keep writable/readonly boundaries isolated without privilege escalation", () => {
    const spcSecret = asSpaceId("spc_secret");
    const spcDocs = asSpaceId("spc_docs");
    const spcInbox = asSpaceId("spc_inbox");

    const highPriorityReadonly = makeRule({
      id: asProjectRuleId("rul_readonly_strict"),
      matchType: "git_remote",
      pattern: "github.com/acme/inkade",
      priority: 100,
      writableSpaceIds: [spcInbox, spcInbox],
      readonlySpaceIds: [spcSecret, spcDocs, spcDocs],
    });
    const lowPriorityBroadWrite = makeRule({
      id: asProjectRuleId("rul_broad_write"),
      matchType: "path_glob",
      pattern: "**/repos/**",
      priority: 10,
      writableSpaceIds: [spcSecret, spcDocs],
      readonlySpaceIds: [],
    });

    const context = {
      gitRemote: "ssh://git@github.com:22/acme/inkade.git",
      localPath: "D:\\repos\\inkade",
    };

    const matches = matchProjectScopeRules(context, [lowPriorityBroadWrite, highPriorityReadonly]);
    expect(matches).toHaveLength(2);

    // Highest priority winner must not inherit write grants from lower-priority rules
    const winner = matchProjectScopeRule(context, [lowPriorityBroadWrite, highPriorityReadonly]);
    expect(winner?.rule.id).toBe(asProjectRuleId("rul_readonly_strict"));
    expect(winner?.writableSpaceIds).toEqual([spcInbox]);
    expect(winner?.readonlySpaceIds).toEqual([spcSecret, spcDocs]);
    expect(winner?.writableSpaceIds).not.toContain(spcSecret);
    expect(winner?.writableSpaceIds).not.toContain(spcDocs);
    expect(winner?.allReadableSpaceIds).toEqual([spcInbox, spcSecret, spcDocs]);
  });

  test("matchProjectScopeRulesInputSchema trims and bounds input strings", () => {
    const parsed = matchProjectScopeRulesInputSchema.parse({
      repoName: "  inkade  ",
      gitRemote: " git@github.com:acme/inkade.git ",
      localPath: " /tmp/inkade ",
    });
    expect(parsed).toEqual({
      repoName: "inkade",
      gitRemote: "git@github.com:acme/inkade.git",
      localPath: "/tmp/inkade",
    });
  });

  test("supports free-text string queries and fails closed on missing fields or empty-after-normalization patterns/targets", () => {
    const remoteRule = makeRule({
      id: asProjectRuleId("rul_remote_text"),
      matchType: "git_remote",
      pattern: "github.com/acme/inkade",
    });
    const repoRule = makeRule({
      id: asProjectRuleId("rul_repo_text"),
      matchType: "repo_name",
      pattern: "inkade",
    });
    const pathRule = makeRule({
      id: asProjectRuleId("rul_path_text"),
      matchType: "path_glob",
      pattern: "**/work/inkade/**",
    });

    // Free-text string context populates all three context slots
    expect(evaluateProjectScopeRule(remoteRule, "git@github.com:acme/inkade.git")).toBe(true);
    expect(evaluateProjectScopeRule(repoRule, "inkade.git")).toBe(true);
    expect(evaluateProjectScopeRule(pathRule, "/Users/dev/work/inkade/apps/web")).toBe(true);
    expect(matchProjectScopeRule("inkade", [remoteRule, repoRule])?.rule.id).toBe(repoRule.id);

    // Missing relevant field for rule matchType fails closed
    expect(
      evaluateProjectScopeRule(repoRule, { gitRemote: "git@github.com:acme/inkade.git" }),
    ).toBe(false);
    expect(evaluateProjectScopeRule(remoteRule, { repoName: "inkade" })).toBe(false);
    expect(evaluateProjectScopeRule(pathRule, { repoName: "inkade" })).toBe(false);

    // Inputs that become empty after normalization (".git" or bare slashes "///") must fail closed
    const emptyNormalizedRemoteRule = makeRule({
      id: asProjectRuleId("rul_empty_remote"),
      matchType: "git_remote",
      pattern: ".git",
    });
    const emptyNormalizedRepoRule = makeRule({
      id: asProjectRuleId("rul_empty_repo"),
      matchType: "repo_name",
      pattern: ".git",
    });
    const emptyNormalizedPathRule = makeRule({
      id: asProjectRuleId("rul_empty_path"),
      matchType: "path_glob",
      pattern: "///",
    });

    expect(
      evaluateProjectScopeRule(emptyNormalizedRemoteRule, { gitRemote: "github.com/acme/inkade" }),
    ).toBe(false);
    expect(evaluateProjectScopeRule(remoteRule, { gitRemote: ".git" })).toBe(false);
    expect(evaluateProjectScopeRule(emptyNormalizedRepoRule, { repoName: "inkade" })).toBe(false);
    expect(evaluateProjectScopeRule(repoRule, { repoName: ".git" })).toBe(false);
    expect(evaluateProjectScopeRule(emptyNormalizedPathRule, { localPath: "/work/inkade" })).toBe(
      false,
    );
    expect(evaluateProjectScopeRule(pathRule, { localPath: "///" })).toBe(false);
  });

  test("intersectScopeRuleWithTokenScope strictly narrows rule spaces and never expands token authorization", () => {
    const RESEARCH = asSpaceId("spc_research");
    const DAILY = asSpaceId("spc_daily");
    const INBOX = asSpaceId("spc_inbox");
    const spaces = [
      { id: RESEARCH, parentId: null },
      { id: DAILY, parentId: null },
      { id: INBOX, parentId: null },
    ];
    const matched = {
      writableSpaceIds: [RESEARCH, DAILY],
      readonlySpaceIds: [INBOX],
      allReadableSpaceIds: [RESEARCH, DAILY, INBOX],
    };

    const readOnlyToken = intersectScopeRuleWithTokenScope(
      matched,
      { permission: "read", spaceIds: [RESEARCH], includeDescendants: true, denyHardDelete: true },
      spaces,
    );
    expect(readOnlyToken.effectiveWritableSpaceIds).toEqual([]);
    expect(readOnlyToken.effectiveAppendSpaceIds).toEqual([]);
    expect(readOnlyToken.effectiveReadonlySpaceIds).toEqual([RESEARCH]);
    expect(readOnlyToken.effectiveReadableSpaceIds).toEqual([RESEARCH]);
    expect(readOnlyToken.blockedWritableSpaceIds).toEqual([RESEARCH, DAILY]);
    expect(readOnlyToken.deniedByTokenSpaceIds).toEqual([DAILY, INBOX]);
    expect(readOnlyToken.narrowedByToken).toBe(true);

    const appendToken = intersectScopeRuleWithTokenScope(
      matched,
      { permission: "append", spaceIds: [RESEARCH, INBOX], includeDescendants: true, denyHardDelete: true },
      spaces,
    );
    expect(appendToken.effectiveWritableSpaceIds).toEqual([]);
    expect(appendToken.effectiveAppendSpaceIds).toEqual([RESEARCH]);
    expect(appendToken.effectiveReadonlySpaceIds).toEqual([INBOX]);
    expect(appendToken.deniedByTokenSpaceIds).toEqual([DAILY]);
    expect(appendToken.narrowedByToken).toBe(true);

    const fullWriteToken = intersectScopeRuleWithTokenScope(
      matched,
      { permission: "write", spaceIds: "*", includeDescendants: true, denyHardDelete: true },
      spaces,
    );
    expect(fullWriteToken.effectiveWritableSpaceIds).toEqual([RESEARCH, DAILY]);
    expect(fullWriteToken.effectiveReadonlySpaceIds).toEqual([INBOX]);
    expect(fullWriteToken.deniedByTokenSpaceIds).toEqual([]);
    expect(fullWriteToken.narrowedByToken).toBe(false);

    // Explicit empty allowlists (deny-all) on entityTypes / tags / trustTiers yield empty effective scope.
    for (const emptyConstraint of [
      { allowedEntityTypes: [] },
      { tagAllowlist: [] },
      { allowedTrustTiers: [] },
    ]) {
      const denied = intersectScopeRuleWithTokenScope(
        matched,
        {
          permission: "write",
          spaceIds: "*",
          includeDescendants: true,
          denyHardDelete: true,
          ...emptyConstraint,
        },
        spaces,
      );
      expect(denied.deniedByScopeConstraint).toBe(true);
      expect(denied.narrowedByToken).toBe(true);
      expect(denied.effectiveWritableSpaceIds).toEqual([]);
      expect(denied.effectiveAppendSpaceIds).toEqual([]);
      expect(denied.effectiveReadonlySpaceIds).toEqual([]);
      expect(denied.effectiveReadableSpaceIds).toEqual([]);
      expect(denied.deniedByTokenSpaceIds).toEqual([RESEARCH, DAILY, INBOX]);
    }
  });
});
