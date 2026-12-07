import { describe, expect, test } from "bun:test";
import {
  asApprovalId,
  asDocumentId,
  asThreadBindingId,
  asWorkspaceId,
  computeLineAwareDiffTokens,
  type AdeThreadBinding,
  type AdeThreadStatus,
} from "@inkade/core";
import {
  buildThreadDiffViewModel,
  buildUnifiedDiffLines,
  buildUnifiedDiffLinesFromTokens,
  filterAndSortThreadBindings,
  findThreadBindingByDeepLink,
  hasPendingActionableApproval,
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
    documentId: asDocumentId("doc_1"),
    documentTitle: "Architecture Notes",
    nodeId: null,
    selectionAnchor: null,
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
});
