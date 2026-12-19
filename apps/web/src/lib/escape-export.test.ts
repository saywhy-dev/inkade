import "../test-utils/bootstrap-dom.ts";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import type { OutboxEscapeBundle } from "@inkade/sync-engine";
import { strFromU8, unzipSync } from "fflate";
import { installWebDomHarness, type WebDomHarness } from "../test-utils/dom-harness.ts";
import {
  buildEscapeMarkdownText,
  buildEscapeZipBytes,
  exportSupplementalEscapeDrafts,
} from "./escape-export.ts";

const EMPTY_BUNDLE: OutboxEscapeBundle = {
  exportedAt: "2026-12-19T00:00:00.000Z",
  namespace: "ns_escape_test",
  mutations: [],
  deadLetters: [],
  pendingBlobs: [],
};

describe("web escape-export outline emergency operations", () => {
  let harness: WebDomHarness | null = null;

  beforeEach(() => {
    harness = installWebDomHarness({ locale: "en-US" });
    window.localStorage.clear();
  });

  afterEach(() => {
    window.localStorage.clear();
    harness?.cleanup();
    harness = null;
  });

  it("includes non-empty outline emergency ops in ZIP and Markdown exports while skipping empty or malformed entries", () => {
    const validOps = [
      { op: "create", contentMarkdown: "Offline outline item", parentNodeId: null },
      { op: "update", nodeId: "nod_1", contentMarkdown: "Edited outline item" },
    ];
    window.localStorage.setItem(
      "inkade:outline-emergency-ops:v1:ws_a:doc_outline_1",
      JSON.stringify({
        documentId: "doc_outline_1",
        operations: validOps,
        baseCreateCounts: {},
        updatedAt: "2026-12-19T01:00:00.000Z",
      }),
    );
    window.localStorage.setItem(
      "inkade:outline-emergency-ops:v1:ws_a:doc_outline_empty",
      JSON.stringify({
        documentId: "doc_outline_empty",
        operations: [],
        baseCreateCounts: {},
        updatedAt: "2026-12-19T01:00:00.000Z",
      }),
    );
    window.localStorage.setItem(
      "inkade:outline-emergency-ops:v1:ws_a:doc_outline_corrupt",
      "{not-valid-json",
    );
    window.localStorage.setItem(
      "inkade:doc-emergency-draft:v1:ws_a:doc_article_1",
      JSON.stringify({
        documentId: "doc_article_1",
        title: "Article Draft",
        contentMarkdown: "Unsaved article body",
        updatedAt: "2026-12-19T01:05:00.000Z",
      }),
    );

    const drafts = exportSupplementalEscapeDrafts();
    expect(drafts.map((d) => d.id).sort()).toEqual([
      "draft:doc_article_1",
      "outline-ops:doc_outline_1",
    ]);

    const outlineDraft = drafts.find((d) => d.id === "outline-ops:doc_outline_1");
    expect(outlineDraft?.contentMarkdown).toContain("Pending outline operations: 2");
    expect(outlineDraft?.contentMarkdown).toContain("Offline outline item");

    const zipFiles = unzipSync(buildEscapeZipBytes(EMPTY_BUNDLE, drafts));
    const supplementalJson = JSON.parse(strFromU8(zipFiles["supplemental-drafts.json"]!)) as {
      drafts: Array<{ id: string }>;
    };
    expect(supplementalJson.drafts.map((d) => d.id).sort()).toEqual([
      "draft:doc_article_1",
      "outline-ops:doc_outline_1",
    ]);
    const outlineFileKey = Object.keys(zipFiles).find((k) =>
      k.startsWith("drafts/local-outline-ops"),
    );
    expect(outlineFileKey).toBeDefined();
    expect(strFromU8(zipFiles[outlineFileKey!]!)).toContain("Edited outline item");

    const markdownText = buildEscapeMarkdownText(EMPTY_BUNDLE, drafts);
    expect(markdownText).toContain("Outline emergency ops (doc_outline_1)");
    expect(markdownText).toContain("Offline outline item");
    expect(markdownText).toContain("Unsaved article body");
  });

  it("keeps distinct workspace scopes with the same docId separate without overwriting ZIP files", () => {
    window.localStorage.setItem(
      "inkade:outline-emergency-ops:v1:ws_one:doc_shared",
      JSON.stringify({
        documentId: "doc_shared",
        operations: [{ op: "create", contentMarkdown: "From ws_one", parentNodeId: null }],
        baseCreateCounts: {},
        updatedAt: "2026-12-19T01:00:00.000Z",
      }),
    );
    window.localStorage.setItem(
      "inkade:outline-emergency-ops:v1:ws_two:doc_shared",
      JSON.stringify({
        documentId: "doc_shared",
        operations: [{ op: "create", contentMarkdown: "From ws_two", parentNodeId: null }],
        baseCreateCounts: {},
        updatedAt: "2026-12-19T01:01:00.000Z",
      }),
    );

    const drafts = exportSupplementalEscapeDrafts();
    expect(drafts).toHaveLength(2);
    const zipFiles = unzipSync(buildEscapeZipBytes(EMPTY_BUNDLE, drafts));
    const outlineKeys = Object.keys(zipFiles).filter((k) =>
      k.startsWith("drafts/local-outline-ops"),
    );
    expect(outlineKeys).toHaveLength(2);
    const combined = outlineKeys.map((k) => strFromU8(zipFiles[k] ?? new Uint8Array())).join("\n");
    expect(combined).toContain("From ws_one");
    expect(combined).toContain("From ws_two");
  });
});
