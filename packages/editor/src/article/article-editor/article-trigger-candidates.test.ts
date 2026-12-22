import { describe, expect, it } from "bun:test";
import { t } from "@inkade/i18n";
import React from "react";
import type { MentionDocumentCandidate, SlashCommandItem, TriggerMatch } from "../../core/triggers/types.ts";
import { computeArticleTriggerItems } from "./article-trigger-candidates.ts";

function command(
  id: string,
  label: string,
  keywords: string,
  category: SlashCommandItem["category"] = "basic",
): SlashCommandItem {
  return {
    id,
    category,
    label,
    description: `${id} description`,
    keywords,
    icon: React.createElement("span"),
    run: () => undefined,
  };
}

const docs: readonly MentionDocumentCandidate[] = [
  { id: "doc_self", title: "Self Note", kind: "article" },
  { id: "doc_alpha", title: "Alpha Project", kind: "article" },
  { id: "doc_beta", title: "beta tasks", kind: "outline" },
];

function compute(match: TriggerMatch | null) {
  return computeArticleTriggerItems({
    triggerMatch: match,
    slashCommands: [
      command("columns", "Columns", "layout grid collapse"),
      command("toggle", "Toggle", "collapse fold"),
      command("table", "Table", "grid data"),
    ],
    mentionCandidates: docs,
    docId: "doc_self",
    docTitle: "Self Note",
    docTocEntries: [
      { text: "Introduction", slug: "introduction", depth: 2, path: ["0"], startOffset: 0, endOffset: 12 },
      { text: "Related Work", slug: "related-work", depth: 2, path: ["1"], startOffset: 13, endOffset: 25 },
    ],
    t,
  });
}

describe("article trigger candidate composition", () => {
  it("returns no candidates when no trigger is active", () => {
    expect(compute(null)).toEqual([]);
  });

  it("ranks exact/prefix slash ids above coincidental keyword matches", () => {
    const exact = compute({ kind: "slash", query: "col", rangeFrom: 0, rangeTo: 4 });
    expect(exact.map((item) => (item.triggerKind === "slash" ? item.id : ""))).toEqual([
      "columns",
      "toggle",
    ]);
    expect(exact.some((item) => item.triggerKind === "slash" && item.id === "table")).toBe(false);

    const byLabel = compute({ kind: "slash", query: "tog", rangeFrom: 0, rangeTo: 4 });
    expect(byLabel[0]).toMatchObject({ triggerKind: "slash", id: "toggle" });
  });

  it("wikilink candidates exclude the current document and match case-insensitively", () => {
    expect(compute({ kind: "wikilink", query: "BETA", rangeFrom: 0, rangeTo: 6 })).toEqual([
      { triggerKind: "wikilink", id: "doc_beta", title: "beta tasks", kind: "outline" },
    ]);
    const all = compute({ kind: "wikilink", query: "", rangeFrom: 0, rangeTo: 0 });
    expect(all).toHaveLength(2);
    expect(all.every((item) => item.triggerKind === "wikilink" && item.id !== "doc_self")).toBe(true);
  });

  it("mention candidates combine scoped docs, date shortcuts, and explicit create/bind actions", () => {
    const items = compute({ kind: "mention", query: "", rangeFrom: 0, rangeTo: 0 });
    const docIds = items.filter((i) => i.triggerKind === "mention-doc").map((i) => i.id);
    expect(docIds).toEqual(["doc_alpha", "doc_beta"]);

    expect(items.filter((i) => i.triggerKind === "mention-date").map((i) => i.id)).toEqual([
      "date-today",
      "date-tomorrow",
      "date-next-monday",
    ]);
    expect(items.filter((i) => i.triggerKind === "mention-create-doc").map((i) => i.id)).toEqual([
      "create-article",
      "create-outline",
    ]);
    expect(items.at(-1)).toEqual({ triggerKind: "mention-bind-ade", id: "bind-ade", query: "" });
  });

  it("mention quick-create uses the raw query as title and keeps ADE query intact", () => {
    const items = compute({ kind: "mention", query: "  New Idea  ", rangeFrom: 0, rangeTo: 12 });
    const createItems = items.filter((i) => i.triggerKind === "mention-create-doc");
    expect(createItems.map((i) => (i.triggerKind === "mention-create-doc" ? i.title : ""))).toEqual([
      "New Idea",
      "New Idea",
    ]);
    expect(items.at(-1)).toEqual({
      triggerKind: "mention-bind-ade",
      id: "bind-ade",
      query: "New Idea",
    });
  });

  it("blockref candidates expose TOC headings before document references with stable ids", () => {
    const items = compute({ kind: "blockref", query: "", rangeFrom: 0, rangeTo: 0 });
    expect(items).toEqual([
      {
        triggerKind: "blockref",
        id: "heading:introduction",
        label: "Self Note#introduction",
        display: "Introduction",
      },
      {
        triggerKind: "blockref",
        id: "heading:related-work",
        label: "Self Note#related-work",
        display: "Related Work",
      },
      {
        triggerKind: "blockref",
        id: "doc:doc_alpha",
        label: "Alpha Project",
        display: "Alpha Project",
      },
      {
        triggerKind: "blockref",
        id: "doc:doc_beta",
        label: "beta tasks",
        display: "beta tasks",
      },
    ]);

    const filtered = compute({ kind: "blockref", query: "RELATED", rangeFrom: 0, rangeTo: 7 });
    expect(filtered).toHaveLength(1);
    expect(filtered[0]).toMatchObject({ id: "heading:related-work" });
  });

  it("matches Chinese colloquial/pinyin keywords and ranks exact object titles first", () => {
    const slashResult = computeArticleTriggerItems({
      triggerMatch: { kind: "slash", query: "bg", rangeFrom: 0, rangeTo: 3 },
      slashCommands: [
        command("columns", "Columns", "layout 分栏 fl bgx"),
        command("table", "Table", "grid 表格 bg"),
      ],
      mentionCandidates: [],
      docId: "doc_self",
      docTitle: "Self Note",
      docTocEntries: [],
      t,
    });
    expect(slashResult.map((i) => (i.triggerKind === "slash" ? i.id : ""))).toEqual([
      "table",
      "columns",
    ]);

    const wikiResult = computeArticleTriggerItems({
      triggerMatch: { kind: "wikilink", query: "spec", rangeFrom: 0, rangeTo: 6 },
      slashCommands: [],
      mentionCandidates: [
        { id: "doc_sub", title: "My Spec Notes", kind: "article" },
        { id: "doc_prefix", title: "Spec Guide", kind: "article" },
        { id: "doc_exact", title: "Spec", kind: "article" },
      ],
      docId: "doc_self",
      docTitle: "Self Note",
      docTocEntries: [],
      t,
    });
    expect(wikiResult.map((i) => i.id)).toEqual(["doc_exact", "doc_prefix", "doc_sub"]);
  });
});
