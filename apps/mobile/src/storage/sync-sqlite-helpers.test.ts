import { describe, expect, test } from "bun:test";
import { asDocumentId, asOutlineNodeId, asSpaceId } from "@inkade/core";
import type { DeadLetterRecord } from "@inkade/sync-engine";
import { formatSyncDeadLetterAsMarkdown } from "./sync-sqlite-helpers.ts";

function makeDeadLetter(op: DeadLetterRecord["op"]): DeadLetterRecord {
  return {
    mutationId: "mut_test_1",
    clientId: "cli_test_1",
    clientSeq: 1,
    partitionKey: "doc:doc_test_1",
    dependsOn: [],
    op,
    errorCode: "CONFLICT",
    errorMessage: "Version mismatch",
    failedAt: "2026-12-09T12:00:00.000Z",
    retryable: false,
  };
}

describe("@inkade/mobile sync-sqlite-helpers dead-letter formatter", () => {
  test("formats document.create, document.update_content (inline & blob), daily.append, outline.batch, and fallback ops", () => {
    const createMd = formatSyncDeadLetterAsMarkdown(
      makeDeadLetter({
        kind: "document.create",
        entityId: asDocumentId("doc_c1"),
        input: {
          title: "Offline Draft",
          kind: "article",
          spaceId: asSpaceId("spc_inbox"),
          tags: ["work", "draft"],
          sourceUrl: "https://example.com/post",
          contentMarkdown: "Hello offline world",
        },
      }),
    );
    expect(createMd).toContain("# Offline Draft");
    expect(createMd).toContain("- Tags: #work #draft");
    expect(createMd).toContain("- Source: https://example.com/post");
    expect(createMd).toContain("Hello offline world");

    const updateInlineMd = formatSyncDeadLetterAsMarkdown(
      makeDeadLetter({
        kind: "document.update_content",
        entityId: asDocumentId("doc_u1"),
        baseVersion: 4,
        contentMarkdown: "Updated body",
        contentSha256: "sha256_inline",
      }),
    );
    expect(updateInlineMd).toContain("- Base Version: v4");
    expect(updateInlineMd).toContain("Updated body");

    const updateBlobMd = formatSyncDeadLetterAsMarkdown(
      makeDeadLetter({
        kind: "document.update_content",
        entityId: asDocumentId("doc_u2"),
        baseVersion: 5,
        contentBlobSha256: "abc123def456",
        contentSha256: "abc123def456",
      }),
    );
    expect(updateBlobMd).toContain("sha256: abc123def456");

    const dailyMd = formatSyncDeadLetterAsMarkdown(
      makeDeadLetter({
        kind: "daily.append",
        entityId: asDocumentId("doc_d1"),
        date: "2026-12-09",
        nodeId: asOutlineNodeId("nod_d1"),
        input: { contentMarkdown: "- Captured thought" },
      }),
    );
    expect(dailyMd).toContain("# Daily 2026-12-09");
    expect(dailyMd).toContain("- Captured thought");

    const outlineMd = formatSyncDeadLetterAsMarkdown(
      makeDeadLetter({
        kind: "outline.batch",
        entityId: asDocumentId("doc_o1"),
        operations: [
          { op: "update", nodeId: asOutlineNodeId("nod_1"), contentMarkdown: "Node Alpha" },
          { op: "delete", nodeId: asOutlineNodeId("nod_2") },
        ],
      }),
    );
    expect(outlineMd).toContain("- [update] Node Alpha");
    expect(outlineMd).toContain("- [delete]");

    const fallbackMd = formatSyncDeadLetterAsMarkdown(
      makeDeadLetter({
        kind: "space.delete",
        entityId: asSpaceId("spc_del"),
      }),
    );
    expect(fallbackMd).toContain("# Sync Mutation (space.delete)");
    expect(fallbackMd).toContain("```json");
  });

  test("truncates oversize dead-letter exports safely without splitting UTF-16 surrogate pairs", () => {
    const hugeBody = "😀".repeat(40_000);
    const rendered = formatSyncDeadLetterAsMarkdown(
      makeDeadLetter({
        kind: "document.update_content",
        entityId: asDocumentId("doc_big"),
        baseVersion: 1,
        contentMarkdown: hugeBody,
        contentSha256: "sha256_big",
      }),
    );
    expect(rendered).toContain("truncated at");
    expect(rendered.length).toBeLessThan(65_000);
    // Verify no lone high surrogate at the truncation cut boundary
    const cutIdx = rendered.indexOf("\n\n> [truncated at");
    expect(cutIdx).toBeGreaterThan(0);
    const charBeforeCut = rendered.charCodeAt(cutIdx - 1);
    expect(charBeforeCut < 0xd800 || charBeforeCut > 0xdbff).toBe(true);
  });
});
