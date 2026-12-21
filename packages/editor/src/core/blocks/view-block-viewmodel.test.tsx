import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import {
  asDocumentId,
  asSpaceId,
  asWorkspaceId,
  propertyFieldDefinitionSchema,
  type PropertyFieldDefinition,
  type ViewQueryDocumentItem,
} from "@inkade/core";
import { initInkadeI18n, t } from "@inkade/i18n";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { renderDynamicCellValue } from "./view-block-viewmodel.tsx";

beforeAll(() => {
  initInkadeI18n("en-US");
});

afterAll(() => {
  initInkadeI18n("zh-CN");
});

const urlField: PropertyFieldDefinition = propertyFieldDefinitionSchema.parse({
  key: "url",
  label: "URL",
  type: "url",
});

function makeRow(url: string): ViewQueryDocumentItem {
  return {
    id: asDocumentId("doc_1"),
    workspaceId: asWorkspaceId("ws_1"),
    spaceId: asSpaceId("spc_1"),
    visibility: "user",
    trustTier: "owner_authored",
    ownerAttestedAt: null,
    ownerAttestedBy: null,
    ownerAttestedHash: null,
    triage: null,
    title: "Doc",
    icon: null,
    docStatus: null,
    slug: "doc",
    kind: "article",
    dailyDate: null,
    excerpt: "",
    tags: [],
    sourceUrl: null,
    sourceMeta: null,
    properties: { url },
    version: 1,
    pinned: false,
    unreadAgentUpdate: false,
    lastEditedByType: "human",
    trashedAt: null,
    trashGeneration: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

function renderUrlCell(url: string): string {
  return renderToStaticMarkup(
    createElement("div", null, renderDynamicCellValue(makeRow(url), "url", urlField, t)),
  );
}

describe("inkade-view url cell", () => {
  it("renders safe http(s) property urls as external links", () => {
    const html = renderUrlCell("https://example.com/spec");
    expect(html).toContain('href="https://example.com/spec"');
    expect(html).toContain('rel="noreferrer noopener"');
    expect(html).toContain('target="_blank"');
    expect(html).toContain("https://example.com/spec");
  });

  it("renders unsafe property schemes as inert text instead of a navigable href", () => {
    // `properties.url` is authored by agents/MCP/imports, not typed into the UI, so this sink must
    // clear the shared allowlist. `javascript:` used to be emitted verbatim as an anchor href.
    const unsafeValues = [
      "javascript:alert(document.domain)",
      "JavaScript:alert(1)",
      "data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==",
      "file:///etc/passwd",
      "inkade://doc/doc_1",
      "vbscript:msgbox(1)",
      "  javascript:alert(1)",
    ];
    for (const raw of unsafeValues) {
      const html = renderUrlCell(raw);
      expect({ raw, hasAnchor: html.includes("<a ") }).toEqual({ raw, hasAnchor: false });
      expect({ raw, hasHref: html.includes("href=") }).toEqual({ raw, hasHref: false });
      // The raw value is still shown (escaped by React) so the user sees what the field holds.
      expect(html.length).toBeGreaterThan(0);
    }
  });
});
