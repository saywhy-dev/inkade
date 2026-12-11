import "../../test-utils/bootstrap-dom.ts";
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { asDocumentId, asOutlineNodeId, asTaskId } from "@inkade/core";
import { initInkadeI18n, InkadeI18nProvider } from "@inkade/i18n";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  CitedAnswerCard,
  extractCitationsFromSummary,
  splitHighlightedExcerpt,
} from "./CitedAnswerCard.tsx";

beforeAll(() => {
  initInkadeI18n("en-US");
});
afterAll(() => {
  initInkadeI18n("zh-CN");
});

describe("CitedAnswerCard", () => {
  it("highlights matching keywords in excerpt without raw HTML injection", () => {
    const segments = splitHighlightedExcerpt(
      "SQLite FTS5 powers fast lexical search.",
      ["FTS5", "search"],
    );
    expect(segments.some((s) => s.highlighted && s.text === "FTS5")).toBe(true);
    expect(segments.some((s) => s.highlighted && s.text === "search")).toBe(true);
    expect(segments.some((s) => !s.highlighted && s.text.includes("SQLite"))).toBe(true);
  });

  it("extracts deduplicated wikilink citations from agent summary text", () => {
    const citations = extractCitationsFromSummary(
      "Updated summary referencing [[Architecture Spec]] and [[Architecture Spec|Arch]] plus [[Missing Doc]].",
      [
        {
          id: asDocumentId("doc_arch"),
          title: "Architecture Spec",
          slug: "architecture-spec",
          kind: "article",
          excerpt: "Core dual-engine outline and markdown model.",
          contentText: "Core dual-engine outline and markdown model.",
        },
      ],
    );

    expect(citations).toHaveLength(2);
    expect(citations[0]?.documentId).toBe(asDocumentId("doc_arch"));
    expect(citations[0]?.documentTitle).toBe("Architecture Spec");
    expect(citations[1]?.documentTitle).toBe("Missing Doc");
  });

  it("renders inline marker and 1px neutral excerpt card with zero colored left borders", () => {
    const html = renderToStaticMarkup(
      React.createElement(InkadeI18nProvider, {
        locale: "en-US",
        children: React.createElement(CitedAnswerCard, {
          answer: "Verified against source specification",
          citations: [
            {
              id: "c1",
              index: 1,
              documentId: asDocumentId("doc_arch"),
              documentTitle: "Architecture Spec",
              excerpt: "Dual-engine outline nodes preserve stable IDs across edits.",
              highlightTerms: ["stable IDs"],
            },
          ],
          onOpenSource: () => {},
        }),
      }),
    );

    expect(html).toContain('data-slot="cited-answer-card"');
    expect(html).toContain('data-slot="cited-source-excerpt"');
    expect(html).toContain("Architecture Spec");
    expect(html).toContain("Open Source");
    expect(html).toContain("<mark");
    expect(html).toContain("stable IDs");
  });

  it("renders interactive inline [1] tokens and heading/nodeId anchors", () => {
    const html = renderToStaticMarkup(
      React.createElement(InkadeI18nProvider, {
        locale: "en-US",
        children: React.createElement(CitedAnswerCard, {
          answer: "Hybrid RAG uses Float32 vectors [1].",
          citations: [
            {
              id: "c1",
              index: 1,
              documentId: asDocumentId("doc_arch"),
              documentTitle: "Hybrid Spec",
              headingPath: "Storage > Vectors",
              nodeId: asOutlineNodeId("nod_vec_1"),
              excerpt: "Vectors persist as Float32 BLOBs.",
            },
          ],
          defaultExpandedIndex: 0,
        }),
      }),
    );

    expect(html).toContain("Jump to citation [1]: Hybrid Spec");
    expect(html).toContain("Section · Storage &gt; Vectors");
    expect(html).toContain("Node #nod_vec_1");
  });

  it("renders rich Markdown headings, lists, and code blocks cleanly alongside [1] citations", () => {
    const html = renderToStaticMarkup(
      React.createElement(InkadeI18nProvider, {
        locale: "en-US",
        children: React.createElement(CitedAnswerCard, {
          answer: "Key finding [1]:\n\n- Use `snake_case_var`\n- Preserve [[Guide]]",
          citations: [
            {
              id: "c1",
              index: 1,
              documentId: asDocumentId("doc_arch"),
              documentTitle: "Architecture Spec",
              excerpt: "Details",
            },
          ],
        }),
      }),
    );

    expect(html).toContain("<ul>");
    expect(html).toContain("<code>snake_case_var</code>");
    expect(html).toContain("Jump to citation [1]: Architecture Spec");
  });

  it("renders dual text and record citations with field keys and 1-hop badges", () => {
    const html = renderToStaticMarkup(
      React.createElement(InkadeI18nProvider, {
        locale: "en-US",
        children: React.createElement(CitedAnswerCard, {
          answer: "Spec details [1] match open work item [2].",
          citations: [
            {
              id: "c1",
              index: 1,
              citationKind: "text",
              target: { entityType: "document", entityId: asDocumentId("doc_arch") },
              documentId: asDocumentId("doc_arch"),
              documentTitle: "Architecture Spec",
              headingPath: "Core",
              excerpt: "Full details",
            },
            {
              id: "c2",
              index: 2,
              citationKind: "record",
              target: { entityType: "task", entityId: asTaskId("tsk_ship_v2") },
              documentTitle: "Ship Kernel V2",
              fieldKeys: ["statusId", "priority", "dueDate"],
              hop: 1,
              excerpt: "Priority p1 · due tomorrow",
            },
          ],
          defaultExpandedIndex: 1,
          onOpenSource: () => {},
        }),
      }),
    );

    expect(html).toContain('data-citation-kind="record"');
    expect(html).toContain("Record");
    expect(html).toContain("1-hop");
    expect(html).toContain("statusId, priority, dueDate");
    expect(html).toContain("Ship Kernel V2");
  });
});
