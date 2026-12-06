import { describe, expect, test } from "bun:test";
import { asApiTokenId, asDocumentId, asUserId } from "./ids.ts";
import {
  formatUtcWeekdayName,
  parseMarkdownListToOutlineOps,
  renderTemplateVariables,
} from "./template-vars.ts";

describe("template-vars: weekday formatting, placeholder interpolation, and Markdown list to outline ops", () => {
  test("formatUtcWeekdayName returns exact English UTC weekday names for all 7 days", () => {
    const expected = [
      ["2026-11-29T00:00:00.000Z", "Sunday"],
      ["2026-11-30T12:00:00.000Z", "Monday"],
      ["2026-12-01T23:59:59.000Z", "Tuesday"],
      ["2026-12-02T08:00:00.000Z", "Wednesday"],
      ["2026-12-03T08:00:00.000Z", "Thursday"],
      ["2026-12-04T08:00:00.000Z", "Friday"],
      ["2026-12-05T08:00:00.000Z", "Saturday"],
    ] as const;

    for (const [iso, weekday] of expected) {
      expect(formatUtcWeekdayName(new Date(iso))).toBe(weekday);
    }
  });

  test("renderTemplateVariables interpolates strings, numbers, booleans, dotted keys, and blanks missing/null values", () => {
    const rendered = renderTemplateVariables(
      "Daily {{ date }} ({{weekday}}) — count={{count}}, active={{ active }}, missing={{unknown}}, null={{empty}}, dotted={{meta.author}}",
      {
        date: "2026-12-06",
        weekday: "Sunday",
        count: 3,
        active: true,
        empty: null,
        "meta.author": "Ada",
      },
    );

    expect(rendered).toBe(
      "Daily 2026-12-06 (Sunday) — count=3, active=true, missing=, null=, dotted=Ada",
    );

    // Non-placeholder braces remain untouched
    expect(renderTemplateVariables("Keep {single} and {{ invalid space }}", {})).toBe(
      "Keep {single} and {{ invalid space }}",
    );
  });

  test("parseMarkdownListToOutlineOps preserves hierarchy, checklist states, and mixed list markers", () => {
    const docId = asDocumentId("doc_tpl_1");
    const userId = asUserId("usr_1");
    const tokenId = asApiTokenId("tok_agent_1");

    const ops = parseMarkdownListToOutlineOps(
      docId,
      [
        "- Top goal",
        "  * [ ] Open subtask",
        "    1. [X] Nested done step",
        "  + [x] Sibling done task",
        "",
        "Standalone note line",
      ].join("\r\n"),
      "human",
      userId,
    );

    expect(ops).toEqual([
      {
        op: "create",
        tempId: "tpl_nod_1",
        documentId: docId,
        parentNodeId: null,
        contentMarkdown: "Top goal",
        checked: null,
        collapsed: false,
        authorType: "human",
        authorId: userId,
      },
      {
        op: "create",
        tempId: "tpl_nod_2",
        documentId: docId,
        parentNodeId: "tpl_nod_1",
        contentMarkdown: "Open subtask",
        checked: false,
        collapsed: false,
        authorType: "human",
        authorId: userId,
      },
      {
        op: "create",
        tempId: "tpl_nod_3",
        documentId: docId,
        parentNodeId: "tpl_nod_2",
        contentMarkdown: "Nested done step",
        checked: true,
        collapsed: false,
        authorType: "human",
        authorId: userId,
      },
      {
        op: "create",
        tempId: "tpl_nod_4",
        documentId: docId,
        parentNodeId: "tpl_nod_1",
        contentMarkdown: "Sibling done task",
        checked: true,
        collapsed: false,
        authorType: "human",
        authorId: userId,
      },
      {
        op: "create",
        tempId: "tpl_nod_5",
        documentId: docId,
        parentNodeId: null,
        contentMarkdown: "Standalone note line",
        checked: null,
        collapsed: false,
        authorType: "human",
        authorId: userId,
      },
    ]);

    const agentOps = parseMarkdownListToOutlineOps(docId, "- [ ] Agent check", "agent", tokenId);
    expect(agentOps).toHaveLength(1);
    expect(agentOps[0]).toMatchObject({
      authorType: "agent",
      authorId: tokenId,
      checked: false,
    });
  });
});
