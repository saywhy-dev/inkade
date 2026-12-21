import { describe, expect, test } from "bun:test";
import {
  asApprovalId,
  asSpaceId,
  asThreadBindingId,
  asWorkspaceId,
  computeLineAwareDiffTokens,
  type AdeThreadBinding,
  type AdeThreadStatus,
  type Space,
  type ThreadTokenScopeSummary,
} from "@inkade/core";
import { enUS, zhCN } from "@inkade/i18n";
import {
  buildThreadDiffViewModel,
  buildThreadRowMetadataLine,
  canArchiveThreadBinding,
  canRetryThreadBinding,
  buildUnifiedDiffLines,
  buildUnifiedDiffLinesFromTokens,
  filterAndSortThreadBindings,
  findThreadBindingByDeepLink,
  hasPendingActionableApproval,
  isThreadSteerable,
  matchesThreadFilter,
  resolveThreadScopePosture,
  resolveThreadScopeSummary,
  resolveThreadStatusBadgeKind,
  resolveThreadStatusLabelKey,
  resolveThreadTargetLabel,
  resolveThreadTitleHierarchy,
  stripDiffCodeFences,
} from "./threads-helpers.ts";

function makeBinding(
  id: string,
  status: AdeThreadStatus,
  overrides: Partial<AdeThreadBinding> = {},
): AdeThreadBinding {
  return {
    id: asThreadBindingId(id),
    workspaceId: asWorkspaceId("ws_1"),
    spaceId: asSpaceId("spc_default"),
    target: { entityType: "document", entityId: "doc_1" },
    targetTitle: "Architecture Notes",
    anchor: null,
    adeKind: "codex",
    externalWorkspaceId: null,
    externalThreadId: `ext_${id}`,
    deepLink: null,
    title: `Thread ${id}`,
    status,
    lastSummary: "Summary text",
    unreadResult: false,
    lastSyncedAt: "2026-12-08T10:00:00.000Z",
    createdAt: "2026-12-08T09:00:00.000Z",
    lastAckAt: null,
    cancelRequestedAt: null,
    leaseExpiresAt: null,
    releasedAt: null,
    activities: overrides.activities ?? [],
    createdByTokenId: null,
    tokenScopeSummary: null,
    runningSince: null,
    parentBindingId: null,
    progressSteps: [],
    pendingApproval: null,
    steeringQueue: [],
    ...overrides,
  };
}

describe("threads-helpers line-level diff and duplicate fence stripping", () => {
  test("computes separate deletion/insertion rows without inline word gluing", () => {
    const lines = buildUnifiedDiffLines(
      "line one\nold value\nline three",
      "line one\nnew value\nextra line\nline three",
    );

    expect(lines.map((l) => `${l.prefix}${l.text}`)).toEqual([
      " line one",
      "-old value",
      "+new value",
      "+extra line",
      " line three",
    ]);
    expect(lines[1]?.oldLineNumber).toBe(2);
    expect(lines[1]?.newLineNumber).toBeNull();
    expect(lines[2]?.oldLineNumber).toBeNull();
    expect(lines[2]?.newLineNumber).toBe(2);

    const tokens = computeLineAwareDiffTokens("alpha\nbeta", "alpha\ngamma");
    const reconstructed = buildUnifiedDiffLinesFromTokens(tokens);
    expect(reconstructed.map((l) => `${l.prefix}${l.text}`)).toEqual([
      " alpha",
      "-beta",
      "+gamma",
    ]);
  });

  test("strips fenced diff/patch blocks while preserving prose and non-diff code fences", () => {
    const summary = [
      "Proposed update:",
      "",
      "```diff",
      "-before",
      "+after",
      "```",
      "",
      "```ts",
      "const kept = true;",
      "```",
    ].join("\n");

    const stripped = stripDiffCodeFences(summary);
    expect(stripped).toContain("Proposed update:");
    expect(stripped).toContain("```ts\nconst kept = true;\n```");
    expect(stripped).not.toContain("```diff");
    expect(stripped).not.toContain("-before");

    const binding = makeBinding("th_diff", "waiting_input", { lastSummary: summary });
    const vm = buildThreadDiffViewModel(binding);
    expect(vm?.additions).toBe(1);
    expect(vm?.deletions).toBe(1);
    expect(vm?.lines.map((l) => `${l.prefix}${l.text}`)).toEqual(["-before", "+after"]);
  });

  test("filters by adeKind, resolves deep links, and detects actionable approvals", () => {
    const pending = makeBinding("th_pending", "waiting_input", {
      adeKind: "claude-code",
      externalThreadId: "ext_claude_1",
      pendingApproval: {
        id: asApprovalId("apr_1"),
        action: "update_document",
        risk: "medium",
        question: "Approve rewrite?",
        diffPreview: { oldSnippet: "a", newSnippet: "b" },
        decision: null,
        decidedAt: null,
      },
    });
    const decided = makeBinding("th_decided", "completed", {
      adeKind: "codex",
      pendingApproval: {
        id: asApprovalId("apr_2"),
        action: "update_document",
        risk: "low",
        question: "Already decided",
        diffPreview: null,
        decision: "approved",
        decidedAt: "2026-12-08T09:05:00.000Z",
      },
    });

    expect(hasPendingActionableApproval(pending)).toBe(true);
    expect(hasPendingActionableApproval(decided)).toBe(false);

    const claudeOnly = filterAndSortThreadBindings([pending, decided], "all", "claude-code");
    expect(claudeOnly.map((b) => b.id)).toEqual([pending.id]);

    expect(findThreadBindingByDeepLink([pending, decided], "ext_claude_1", "claude-code")?.id).toBe(
      pending.id,
    );
    expect(findThreadBindingByDeepLink([pending, decided], decided.id)?.id).toBe(decided.id);
    expect(findThreadBindingByDeepLink([pending, decided], "missing")).toBeUndefined();
  });

  test("classifies avatar status micro-badges and unread/active vs completed title luminance hierarchy", () => {
    const pendingApprovalBinding = makeBinding("th_apr", "running", {
      pendingApproval: {
        id: asApprovalId("apr_10"),
        action: "patch_doc",
        risk: "medium",
        decision: null,
        decidedAt: null,
      },
    });
    const waitingBinding = makeBinding("th_wait", "waiting_input");
    const runningBinding = makeBinding("th_run", "running");
    const completedReadBinding = makeBinding("th_done", "completed", { unreadResult: false });
    const completedUnreadBinding = makeBinding("th_done_unread", "completed", { unreadResult: true });
    const failedBinding = makeBinding("th_fail", "failed");
    const archivedBinding = makeBinding("th_arch", "archived");
    const canceledBinding = makeBinding("th_cancel", "canceled", {
      target: { entityType: "task", entityId: "tsk_1" },
      targetTitle: "Migrate mobile tasks",
    });
    const expiredBinding = makeBinding("th_exp", "expired");

    expect(resolveThreadStatusBadgeKind(pendingApprovalBinding)).toBe("waiting_approval");
    expect(resolveThreadStatusBadgeKind(waitingBinding)).toBe("waiting_approval");
    expect(resolveThreadStatusBadgeKind(runningBinding)).toBe("running");
    expect(resolveThreadStatusBadgeKind(completedReadBinding)).toBe("completed");
    expect(resolveThreadStatusBadgeKind(failedBinding)).toBe("failed");
    expect(resolveThreadStatusBadgeKind(archivedBinding)).toBe("archived");
    expect(resolveThreadStatusBadgeKind(canceledBinding)).toBe("canceled");
    expect(resolveThreadStatusBadgeKind(expiredBinding)).toBe("expired");
    expect(resolveThreadStatusLabelKey("canceled")).toBe("editor.adeStatusCanceled");
    expect(resolveThreadStatusLabelKey("expired")).toBe("editor.adeStatusExpired");
    expect(matchesThreadFilter("canceled", "done")).toBe(true);
    expect(matchesThreadFilter("expired", "done")).toBe(true);
    expect(resolveThreadTargetLabel(canceledBinding)).toBe("Migrate mobile tasks");
    expect(
      resolveThreadTargetLabel(makeBinding("th_notitle", "queued", { targetTitle: null })),
    ).toBe("doc_1");

    expect(resolveThreadTitleHierarchy(pendingApprovalBinding)).toEqual({
      emphasized: true,
      fontWeight: "600",
      tone: "foreground",
    });
    expect(resolveThreadTitleHierarchy(waitingBinding).tone).toBe("foreground");
    expect(resolveThreadTitleHierarchy(runningBinding).fontWeight).toBe("600");
    expect(resolveThreadTitleHierarchy(completedUnreadBinding).tone).toBe("foreground");
    expect(resolveThreadTitleHierarchy(completedReadBinding)).toEqual({
      emphasized: false,
      fontWeight: "500",
      tone: "recessed",
    });
    expect(resolveThreadTitleHierarchy(archivedBinding)).toEqual({
      emphasized: false,
      fontWeight: "500",
      tone: "recessed",
    });
  });

  test("resolveThreadScopePosture & resolveThreadScopeSummary project binding.tokenScopeSummary honestly and omit null", () => {
    const makeSpace = (id: string, name: string, archivedAt: string | null = null): Space => ({
      id: asSpaceId(id),
      workspaceId: asWorkspaceId("ws_1"),
      parentId: null,
      name,
      slug: id,
      icon: "book",
      color: "indigo",
      sortOrder: 0,
      archivedAt,
      createdAt: "2026-12-01T00:00:00.000Z",
      updatedAt: "2026-12-01T00:00:00.000Z",
      defaultKind: null,
      guidanceDocId: null,
    });

    const writableAllSpaces: ThreadTokenScopeSummary = {
      permission: "write",
      readOnly: false,
      allSpaces: true,
      spaceCount: null,
      includeDescendants: true,
      tagAllowlistCount: null,
      allowedEntityTypes: null,
      allowedTrustTiers: null,
      denyHardDelete: false,
      allowGovernanceMutation: false,
    };
    const writableSingleSpace: ThreadTokenScopeSummary = {
      permission: "write",
      readOnly: false,
      allSpaces: false,
      spaceCount: 1,
      includeDescendants: true,
      tagAllowlistCount: null,
      allowedEntityTypes: null,
      allowedTrustTiers: null,
      denyHardDelete: false,
      allowGovernanceMutation: false,
    };
    const writableMultiSpace: ThreadTokenScopeSummary = {
      ...writableSingleSpace,
      spaceCount: 2,
    };
    const readOnlySummary: ThreadTokenScopeSummary = {
      permission: "read",
      readOnly: true,
      allSpaces: true,
      spaceCount: null,
      includeDescendants: true,
      tagAllowlistCount: null,
      allowedEntityTypes: null,
      allowedTrustTiers: null,
      denyHardDelete: true,
      allowGovernanceMutation: false,
    };
    const appendSummary: ThreadTokenScopeSummary = {
      ...readOnlySummary,
      permission: "append",
      readOnly: true,
    };

    const research = makeSpace("spc_research", "Research");
    const product = makeSpace("spc_product", "Product");
    const archived = makeSpace("spc_old", "Legacy", "2026-12-02T00:00:00.000Z");

    const unattributedWaiting = makeBinding("th_scope_unattributed", "waiting_input", {
      tokenScopeSummary: null,
      pendingApproval: {
        id: asApprovalId("apr_scope_null"),
        action: "update_document",
        risk: "low",
        decision: null,
        decidedAt: null,
      },
    });
    const waiting = makeBinding("th_scope_wait", "waiting_input", {
      tokenScopeSummary: writableAllSpaces,
      pendingApproval: {
        id: asApprovalId("apr_scope"),
        action: "update_document",
        risk: "low",
        decision: null,
        decidedAt: null,
      },
    });
    const running = makeBinding("th_scope_run", "running", {
      tokenScopeSummary: writableSingleSpace,
    });
    const completedPlain = makeBinding("th_scope_plain", "completed", {
      tokenScopeSummary: writableAllSpaces,
    });
    const approvedDone = makeBinding("th_scope_ok", "completed", {
      tokenScopeSummary: writableAllSpaces,
      pendingApproval: {
        id: asApprovalId("apr_ok"),
        action: "update_document",
        risk: "low",
        decision: "approved",
        decidedAt: "2026-12-08T10:02:00.000Z",
      },
    });
    const deniedDone = makeBinding("th_scope_no", "completed", {
      tokenScopeSummary: writableAllSpaces,
      pendingApproval: {
        id: asApprovalId("apr_no"),
        action: "update_document",
        risk: "high",
        decision: "denied",
        decidedAt: "2026-12-08T10:02:00.000Z",
      },
    });

    // Missing tokenScopeSummary must return null so viewer whoami is never projected as external scope
    expect(resolveThreadScopePosture(unattributedWaiting)).toBeNull();
    expect(resolveThreadScopeSummary(unattributedWaiting, [research])).toBeNull();

    // Writable token + waiting/undecided pending approval -> approval_gated
    expect(resolveThreadScopePosture(waiting)).toBe("approval_gated");
    expect(resolveThreadScopeSummary(waiting, [research, product, archived])).toEqual({
      posture: "approval_gated",
      postureLabelKey: "mobile.threads.scopeApprovalGated",
      spaceTitle: null,
      allSpaces: true,
      spaceCount: null,
      denyHardDelete: false,
      spaceFallbackKey: "mobile.threads.scopeAllSpaces",
    });

    // Read-only / append token summary ALWAYS resolves to read_only (even with waiting_input or running)
    const waitingReadOnly = { ...waiting, tokenScopeSummary: readOnlySummary };
    const runningAppend = { ...running, tokenScopeSummary: appendSummary };
    expect(resolveThreadScopePosture(waitingReadOnly)).toBe("read_only");
    expect(resolveThreadScopeSummary(waitingReadOnly, [research])).toEqual({
      posture: "read_only",
      postureLabelKey: "mobile.threads.scopeReadOnly",
      spaceTitle: null,
      allSpaces: true,
      spaceCount: null,
      denyHardDelete: true,
      spaceFallbackKey: "mobile.threads.scopeAllSpaces",
    });
    expect(resolveThreadScopeSummary(runningAppend, [research])?.posture).toBe("read_only");

    // Executing single-space thread -> writable posture; exact targetSpaceId resolves its space title
    expect(
      resolveThreadScopeSummary(running, [research, product], {
        targetSpaceId: product.id,
      }),
    ).toEqual({
      posture: "writable",
      postureLabelKey: "mobile.threads.scopeWritable",
      spaceTitle: "Product",
      allSpaces: false,
      spaceCount: 1,
      denyHardDelete: false,
      spaceFallbackKey: "mobile.threads.scopeAllSpaces",
    });

    // Single-space token + single active space (ignoring archived spaces) automatically names that space
    expect(resolveThreadScopeSummary(running, [research, archived])).toEqual({
      posture: "writable",
      postureLabelKey: "mobile.threads.scopeWritable",
      spaceTitle: "Research",
      allSpaces: false,
      spaceCount: 1,
      denyHardDelete: false,
      spaceFallbackKey: "mobile.threads.scopeAllSpaces",
    });

    // Multi-space summary without a matching active space exposes numeric spaceCount
    expect(
      resolveThreadScopeSummary(
        { ...running, spaceId: asSpaceId("spc_other"), tokenScopeSummary: writableMultiSpace },
        [research, product],
      ),
    ).toEqual({
      posture: "writable",
      postureLabelKey: "mobile.threads.scopeWritable",
      spaceTitle: null,
      allSpaces: false,
      spaceCount: 2,
      denyHardDelete: false,
      spaceFallbackKey: "mobile.threads.scopeAllSpaces",
    });

    // Completed / historical threads under writable token stay truthfully writable
    expect(resolveThreadScopeSummary(completedPlain, [research])?.posture).toBe("writable");
    expect(resolveThreadScopeSummary(approvedDone, [research])?.posture).toBe("writable");
    expect(resolveThreadScopeSummary(deniedDone, [research])?.posture).toBe("writable");

    // Verify all active scope shield i18n keys exist symmetrically in zh-CN & en-US
    for (const key of [
      "scopeReadOnly",
      "scopeApprovalGated",
      "scopeWritable",
      "scopeAllSpaces",
    ] as const) {
      expect(zhCN.mobile.threads[key].trim().length).toBeGreaterThan(0);
      expect(enUS.mobile.threads[key].trim().length).toBeGreaterThan(0);
    }
  });

  test("keeps steering, retry, and archive affordances limited to actionable thread states", () => {
    expect(isThreadSteerable("queued")).toBe(true);
    expect(isThreadSteerable("running")).toBe(true);
    expect(isThreadSteerable("waiting_input")).toBe(true);
    expect(isThreadSteerable("completed")).toBe(false);
    expect(isThreadSteerable("failed")).toBe(false);
    expect(isThreadSteerable("archived")).toBe(false);

    expect(canRetryThreadBinding(makeBinding("thr_retry_failed", "failed"))).toBe(true);
    expect(canRetryThreadBinding(makeBinding("thr_retry_running", "running"))).toBe(false);
    expect(canRetryThreadBinding(makeBinding("thr_retry_archived", "archived"))).toBe(false);

    expect(canArchiveThreadBinding(makeBinding("thr_archive_failed", "failed"))).toBe(true);
    expect(canArchiveThreadBinding(makeBinding("thr_archive_running", "running"))).toBe(true);
    expect(canArchiveThreadBinding(makeBinding("thr_archive_done", "archived"))).toBe(false);
  });

  test("buildThreadRowMetadataLine formats quiet borderless Line 2 metadata cleanly per thread state", () => {
    expect(
      buildThreadRowMetadataLine({
        hostDisplayName: "Claude Code",
        statusLabel: "待确认",
        badgeKind: "waiting_approval",
        targetLabel: "产品架构",
      }),
    ).toBe("Claude Code · 待确认 · 产品架构");

    expect(
      buildThreadRowMetadataLine({
        hostDisplayName: "Codex",
        statusLabel: "运行中",
        badgeKind: "running",
        targetLabel: "Offline Sync",
      }),
    ).toBe("Codex · 运行中 · Offline Sync");

    // Completed & archived rows omit redundant status text since the trailing check icon already communicates completion.
    expect(
      buildThreadRowMetadataLine({
        hostDisplayName: "Codex",
        statusLabel: "已完成",
        badgeKind: "completed",
        targetLabel: "Architecture Notes",
      }),
    ).toBe("Codex · Architecture Notes");

    expect(
      buildThreadRowMetadataLine({
        hostDisplayName: "Cursor",
        statusLabel: "已归档",
        badgeKind: "archived",
        targetLabel: "",
        spaceTitle: "Engineering",
      }),
    ).toBe("Cursor · Engineering");
  });

  test("computes exact split additions/deletions counts for insertion-only, deletion-only, and mixed diffs", () => {
    const insertOnly = makeBinding("th_ins", "waiting_input", {
      pendingApproval: {
        id: asApprovalId("apr_ins"),
        action: "append_lines",
        risk: "low",
        diffPreview: {
          oldSnippet: "line 1",
          newSnippet: "line 1\nline 2\nline 3",
        },
        decision: null,
        decidedAt: null,
      },
    });
    const insVm = buildThreadDiffViewModel(insertOnly);
    expect(insVm?.additions).toBe(2);
    expect(insVm?.deletions).toBe(0);
    expect(insVm?.lines.filter((line) => line.kind === "context")).toHaveLength(1);

    const deleteOnly = makeBinding("th_del", "waiting_input", {
      pendingApproval: {
        id: asApprovalId("apr_del"),
        action: "remove_lines",
        risk: "high",
        diffPreview: {
          oldSnippet: "keep\ndrop 1\ndrop 2",
          newSnippet: "keep",
        },
        decision: null,
        decidedAt: null,
      },
    });
    const delVm = buildThreadDiffViewModel(deleteOnly);
    expect(delVm?.additions).toBe(0);
    expect(delVm?.deletions).toBe(2);

    expect(zhCN.sync.mergeDiffStats).toContain("{{additions}}");
    expect(zhCN.sync.mergeDiffStats).toContain("{{deletions}}");
    expect(enUS.sync.mergeDiffStats).toContain("{{additions}}");
    expect(enUS.sync.mergeDiffStats).toContain("{{deletions}}");
  });
});
