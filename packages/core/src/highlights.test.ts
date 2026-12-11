import { describe, expect, it } from "bun:test";
import { formatHighlightsReviewMarkdown } from "./highlights.ts";
import { asDocumentId, asHighlightCommentId, asHighlightId, asWorkspaceId } from "./ids.ts";
import type { DocumentHighlight, HighlightComment } from "./types/index.ts";

function makeHighlight(
  overrides: Omit<Partial<DocumentHighlight>, "id"> & { id: string; quote: string },
): DocumentHighlight {
  const { id, ...rest } = overrides;
  return {
    workspaceId: asWorkspaceId("ws_1"),
    documentId: asDocumentId("doc_1"),
    anchorKind: "quote",
    prefixContext: "",
    suffixContext: "",
    color: "amber",
    noteMarkdown: "",
    bindingId: null,
    status: "open",
    resolvedAt: null,
    resolvedByType: null,
    createdAt: "2026-12-01T10:00:00Z",
    updatedAt: "2026-12-01T10:00:00Z",
    ...rest,
    id: asHighlightId(id),
  };
}

describe("formatHighlightsReviewMarkdown", () => {
  it("sorts highlights by document offset, attaches nearest heading paths, and renders notes + comments", () => {
    const markdown = [
      "# System Plan",
      "",
      "## Architecture",
      "We use SQLite WAL mode for local writes.",
      "",
      "## Rollout",
      "Deploy directly without rollback checks.",
    ].join("\n");

    const secondInDoc = makeHighlight({
      id: "hl_second",
      quote: "Deploy directly without rollback checks.",
      noteMarkdown: "Must add batchId rollback gate before rollout.",
      createdAt: "2026-12-01T09:00:00Z",
    });
    const firstInDoc = makeHighlight({
      id: "hl_first",
      quote: "SQLite WAL mode",
      prefixContext: "We use ",
      suffixContext: " for local writes.",
      noteMarkdown: "Clarify busy_timeout setting.",
      createdAt: "2026-12-01T10:00:00Z",
    });

    const comments: readonly HighlightComment[] = [
      {
        id: asHighlightCommentId("cmt_1"),
        workspaceId: asWorkspaceId("ws_1"),
        highlightId: firstInDoc.id,
        documentId: asDocumentId("doc_1"),
        authorType: "human",
        authorId: "usr_1",
        authorName: "Alice",
        bodyMarkdown: "Set busy_timeout to 5000ms.",
        sentToAgentAt: null,
        wakeEventId: null,
        createdAt: "2026-12-01T10:05:00Z",
      },
    ];

    const out = formatHighlightsReviewMarkdown({
      docTitle: "System Plan",
      contentMarkdown: markdown,
      items: [
        { highlight: secondInDoc },
        { highlight: firstInDoc, comments },
      ],
      instruction: "Revise only the marked paragraphs.",
      locale: "en-US",
    });

    expect(out).toContain('## Review Highlights: "System Plan" (2 items)');
    expect(out).toContain("**Overall instruction**: Revise only the marked paragraphs.");
    const firstPos = out.indexOf("SQLite WAL mode");
    const secondPos = out.indexOf("Deploy directly without rollback checks.");
    expect(firstPos).toBeGreaterThan(-1);
    expect(secondPos).toBeGreaterThan(firstPos);
    expect(out).toContain("System Plan › Architecture");
    expect(out).toContain("System Plan › Rollout");
    expect(out).toContain("[Alice] Set busy_timeout to 5000ms.");
  });

  it("flags highlights whose quote no longer matches the document content", () => {
    const out = formatHighlightsReviewMarkdown({
      docTitle: "草稿",
      contentMarkdown: "# 标题\n\n全新内容",
      items: [
        {
          highlight: makeHighlight({
            id: "hl_drift",
            quote: "已被删除的旧段落",
            noteMarkdown: "请核对",
          }),
        },
      ],
      locale: "zh-CN",
    });

    expect(out).toContain("锚点可能已漂移");
    expect(out).toContain("已被删除的旧段落");
  });
});
