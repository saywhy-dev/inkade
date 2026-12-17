import { describe, expect, test } from "bun:test";
import { evaluateProjectScopeRule, matchProjectScopeRules } from "@inkade/ade-kit";
import {
  asApiTokenId,
  asAuditLogId,
  asDocumentId,
  asProjectRuleId,
  asRevisionId,
  asSpaceId,
  asWorkspaceId,
  computeEntityCascade,
  deriveQuietGovernanceSummary,
  formatBytes,
  quietModeToScopePatch,
  type AuditLogRecord,
} from "@inkade/core";
import { computeBucketMeterLayout } from "./BucketMeter.tsx";
import { filterSettingsSections, groupSettingsSections } from "./registry.ts";
import {
  DEFAULT_WORKSPACE_SECTION,
  isSettingsSection,
  resolveSettingsSection,
  SETTINGS_SECTIONS,
} from "./types.ts";

describe("settings/types helpers", () => {
  test("isSettingsSection & resolveSettingsSection validate and normalize section slugs", () => {
    for (const section of SETTINGS_SECTIONS) {
      expect(isSettingsSection(section)).toBe(true);
      expect(resolveSettingsSection(section)).toBe(section);
    }

    expect(resolveSettingsSection("  TOKENS  ")).toBe("tokens-scope");
    expect(resolveSettingsSection("scope-rules")).toBe("tokens-scope");
    expect(resolveSettingsSection("rag")).toBe("ai");
    expect(resolveSettingsSection("intelligence")).toBe("ai");
    expect(resolveSettingsSection("sync")).toBe("sync");
    expect(resolveSettingsSection("unknown-slug")).toBe(DEFAULT_WORKSPACE_SECTION);
    expect(resolveSettingsSection("")).toBe(DEFAULT_WORKSPACE_SECTION);
    expect(resolveSettingsSection(null)).toBe(DEFAULT_WORKSPACE_SECTION);
    expect(resolveSettingsSection(undefined)).toBe(DEFAULT_WORKSPACE_SECTION);
    expect(isSettingsSection("invalid")).toBe(false);
  });

  test("filterSettingsSections matches by id, keywords, and localized text", () => {
    expect(filterSettingsSections("").length).toBe(SETTINGS_SECTIONS.length);
    expect(filterSettingsSections("   ").length).toBe(SETTINGS_SECTIONS.length);

    const mcpHits = filterSettingsSections("mcp");
    expect(mcpHits.some((item) => item.id === "integrations")).toBe(true);

    const aiHits = filterSettingsSections("vector");
    expect(aiHits.map((item) => item.id)).toEqual(["ai"]);

    const syncHits = filterSettingsSections("indexeddb");
    expect(syncHits.map((item) => item.id)).toEqual(["sync"]);

    const zhHits = filterSettingsSections("暖纸");
    expect(zhHits.map((item) => item.id)).toEqual(["appearance"]);

    const customTextHits = filterSettingsSections("自定义描述", (meta) =>
      meta.id === "storage-data" ? "自定义描述 ZIP" : "",
    );
    expect(customTextHits.map((item) => item.id)).toEqual(["storage-data"]);

    expect(filterSettingsSections("nonexistent_zzz_query")).toEqual([]);
  });

  test("groupSettingsSections preserves group order and omits empty groups", () => {
    const allGrouped = groupSettingsSections(filterSettingsSections(""));
    expect(allGrouped.map((g) => g.group)).toEqual([
      "personal",
      "workspace",
      "contentOrg",
      "aiIntegrations",
      "dataSecurity",
    ]);
    expect(allGrouped[0]?.items.map((i) => i.id)).toEqual([
      "general",
      "appearance",
      "behavior",
      "account",
    ]);
    expect(allGrouped[1]?.items.map((i) => i.id)).toEqual(["workspace"]);
    expect(allGrouped[2]?.items.map((i) => i.id)).toEqual([
      "spaces",
      "tags-templates",
      "capture",
      "publishing",
    ]);
    expect(allGrouped[3]?.items.map((i) => i.id)).toEqual([
      "ai",
      "integrations",
      "tokens-scope",
    ]);
    expect(allGrouped[4]?.items.map((i) => i.id)).toEqual([
      "sync",
      "storage-data",
      "security-audit",
    ]);

    const onlyAudit = groupSettingsSections(filterSettingsSections("security-audit"));
    expect(onlyAudit.length).toBe(1);
    expect(onlyAudit[0]?.group).toBe("dataSecurity");
  });

  test("evaluateProjectScopeRule & matchProjectScopeRules evaluate all matchTypes and sort by priority", () => {
    const repoRule = { matchType: "repo_name" as const, pattern: "inkade", priority: 5 };
    const remoteRule = {
      matchType: "git_remote" as const,
      pattern: "github.com/acme/inkade",
      priority: 15,
    };
    const globRule = {
      matchType: "path_glob" as const,
      pattern: "**/projects/inkade/**",
      priority: 25,
    };

    expect(evaluateProjectScopeRule(repoRule, "Inkade")).toBe(true);
    expect(evaluateProjectScopeRule(repoRule, "other-repo")).toBe(false);
    expect(evaluateProjectScopeRule(repoRule, "   ")).toBe(false);

    expect(evaluateProjectScopeRule(remoteRule, "git@github.com:acme/inkade.git")).toBe(true);
    expect(evaluateProjectScopeRule(remoteRule, "https://github.com/acme/inkade.git")).toBe(true);

    expect(evaluateProjectScopeRule(globRule, "/Users/alice/projects/inkade/apps/web")).toBe(true);
    expect(evaluateProjectScopeRule(globRule, "/Users/alice/other/apps/web")).toBe(false);

    const matched = matchProjectScopeRules(
      {
        repoName: "other-repo",
        gitRemote: "git@github.com:acme/inkade.git",
        localPath: "/Users/alice/work/inkade/README.md",
      },
      [
        {
          id: asProjectRuleId("rul_1"),
          writableSpaceIds: [],
          readonlySpaceIds: [],
          ...repoRule,
        },
        {
          id: asProjectRuleId("rul_2"),
          matchType: "git_remote" as const,
          pattern: "acme/inkade",
          writableSpaceIds: [],
          readonlySpaceIds: [],
          priority: 20,
        },
        {
          id: asProjectRuleId("rul_3"),
          matchType: "path_glob" as const,
          pattern: "**/inkade/**",
          writableSpaceIds: [],
          readonlySpaceIds: [],
          priority: 30,
        },
      ],
    );
    expect(matched.map((m) => m.rule.id)).toEqual([
      asProjectRuleId("rul_3"),
      asProjectRuleId("rul_2"),
    ]);
    expect(
      matchProjectScopeRules("", [
        {
          id: asProjectRuleId("rul_empty"),
          writableSpaceIds: [],
          readonlySpaceIds: [],
          ...repoRule,
        },
      ]),
    ).toEqual([]);
  });

  test("formatBytes from @inkade/core formats B, KB, and MB cleanly", () => {
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(2000)).toBe("2.0 KB");
    expect(formatBytes(1000 * 1000 * 3.5)).toBe("3.50 MB");
  });
});

describe("Settings governance & storage meter helpers", () => {
  test("quiet governance policy mapping keeps denyHardDelete locked across all execution modes", () => {
    const autoPatch = quietModeToScopePatch("autonomous");
    expect(autoPatch.permission).toBe("write");
    expect(autoPatch.denyHardDelete).toBe(true);

    const sandboxPatch = quietModeToScopePatch("sandbox_only");
    expect(sandboxPatch.permission).toBe("append");
    expect(sandboxPatch.denyHardDelete).toBe(true);

    const readOnlyPatch = quietModeToScopePatch("read_only");
    expect(readOnlyPatch.permission).toBe("read");
    expect(readOnlyPatch.denyHardDelete).toBe(true);

    const sandboxSummary = deriveQuietGovernanceSummary({
      ...sandboxPatch,
      spaceIds: [asSpaceId("spc_1")],
      includeDescendants: true,
    });
    expect(sandboxSummary.mode).toBe("sandbox_only");
    expect(sandboxSummary.rollbackGuaranteed).toBe(true);
    expect(sandboxSummary.blockedActions).toContain("hard_delete");
  });

  test("audit ledger cascade highlights downstream document edits and bucket meter detects high watermark", () => {
    const wsId = asWorkspaceId("ws_1");
    const spcId = asSpaceId("spc_1");
    const docId = asDocumentId("doc_1");
    const aud1 = asAuditLogId("aud_1");
    const aud2 = asAuditLogId("aud_2");
    const entries: AuditLogRecord[] = [
      {
        id: aud1,
        workspaceId: wsId,
        principalKind: "token",
        tokenId: asApiTokenId("tok_bb"),
        tokenName: "BB Agent",
        transport: "mcp",
        action: "outline.batch",
        resource: "document:doc_1",
        spaceId: spcId,
        documentId: docId,
        entityType: "document",
        entityId: docId,
        decision: "allowed",
        reason: null,
        summary: "First agent edit",
        createdAt: "2026-11-24T10:00:00.000Z",
        beforeRevisionId: asRevisionId("rev_1"),
        afterRevisionId: asRevisionId("rev_2"),
        reversible: true,
      },
      {
        id: aud2,
        workspaceId: wsId,
        principalKind: "token",
        tokenId: asApiTokenId("tok_paseo"),
        tokenName: "Paseo",
        transport: "rest",
        action: "document.update",
        resource: "document:doc_1",
        spaceId: spcId,
        documentId: docId,
        entityType: "document",
        entityId: docId,
        decision: "allowed",
        reason: null,
        summary: "Follow-up edit",
        createdAt: "2026-11-24T10:05:00.000Z",
        beforeRevisionId: asRevisionId("rev_2"),
        afterRevisionId: asRevisionId("rev_3"),
        reversible: true,
      },
    ];

    const cascade = computeEntityCascade(entries, aud1);
    expect(cascade.reversible).toBe(true);
    expect(cascade.affectedAuditIds).toEqual([aud2]);

    const meter = computeBucketMeterLayout(
      [
        { id: "articles", label: "Articles", value: 600 },
        { id: "outlines", label: "Outlines", value: 280 },
      ],
      { capacity: 1000, highWatermarkRatio: 0.85 },
    );
    expect(meter.usagePercent).toBe(88);
    expect(meter.warningLevel).toBe("warning");
  });
});
