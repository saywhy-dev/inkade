import { afterAll, describe, expect, test } from "bun:test";
import { buildDispatchPrompt } from "@inkade/ade-kit";
import { asDocumentId, asOutlineNodeId } from "@inkade/core";
import { setInkadeLocale } from "@inkade/i18n";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  formatDailyHeading,
  formatTimestamp,
  getRelativeDailyBadge,
  shiftDailyDate,
} from "../features/shell/dates.ts";
import { resolveReadOnlyMode, useReadOnlyMode } from "../features/shell/embed-host-bridge.ts";
import { buildMcpConfigSnippet } from "../features/connect/mcp-snippet.ts";
import { isImeEvent } from "./shortcuts.ts";

describe("apps/web helpers", () => {
  afterAll(() => {
    setInkadeLocale("zh-CN");
  });

  test("buildMcpConfigSnippet produces valid Streamable HTTP config JSON", () => {
    const raw = buildMcpConfigSnippet({
      baseUrl: "http://localhost:3456/",
      token: "ink_secret_123",
    });
    const parsed = JSON.parse(raw) as {
      mcpServers: {
        inkade: {
          type: string;
          url: string;
          headers: { Authorization: string };
        };
      };
    };
    expect(parsed.mcpServers.inkade.type).toBe("http");
    expect(parsed.mcpServers.inkade.url).toBe("http://localhost:3456/mcp");
    expect(parsed.mcpServers.inkade.headers.Authorization).toBe("Bearer ink_secret_123");
  });

  test("buildDispatchPrompt includes node, section, excerpt, and task", () => {
    const prompt = buildDispatchPrompt({
      adeKind: "bb",
      document: {
        id: asDocumentId("doc_123"),
        title: "Daily · 2026-11-24",
        kind: "outline",
      },
      node: {
        id: asOutlineNodeId("nod_456"),
        contentMarkdown: "Investigate BM25 weights",
        checked: false,
      },
      selectionAnchor: { quote: "FTS5 ranking", headingSlug: "search" },
      excerpt: "Investigate BM25 weights",
      extraInstructions: "Compare alternatives",
    });
    expect(prompt).toContain("documentId: doc_123");
    expect(prompt).toContain("nodeId: nod_456");
    expect(prompt).toContain("Heading slug: search");
    expect(prompt).toContain("> Investigate BM25 weights");
    expect(prompt).toContain("Additional instructions: Compare alternatives");
  });

  test("date helpers shift calendar days and compute locale-aware relative badges", () => {
    expect(shiftDailyDate("2026-11-24", -1)).toBe("2026-11-23");
    expect(shiftDailyDate("2026-11-24", 1)).toBe("2026-11-25");

    setInkadeLocale("zh-CN");
    expect(getRelativeDailyBadge("2026-11-24", "2026-11-24")).toBe("今天");
    expect(getRelativeDailyBadge("2026-11-23", "2026-11-24")).toBe("昨天");
    expect(getRelativeDailyBadge("2026-11-25", "2026-11-24")).toBe("明天");
    expect(getRelativeDailyBadge("2026-11-20", "2026-11-24")).toBeNull();
    expect(formatDailyHeading("2026-11-24", "zh-CN")).toContain("2026 年 11 月 24 日");

    setInkadeLocale("en-US");
    expect(getRelativeDailyBadge("2026-11-24", "2026-11-24")).toBe("Today");
    expect(getRelativeDailyBadge("2026-11-23", "2026-11-24")).toBe("Yesterday");
    expect(getRelativeDailyBadge("2026-11-25", "2026-11-24")).toBe("Tomorrow");
    expect(formatDailyHeading("2026-11-24", "en-US")).toContain("2026");

    setInkadeLocale("zh-CN");
  });

  test("isImeEvent detects composition and keyCode 229", () => {
    expect(isImeEvent({ isComposing: true, keyCode: 13 })).toBe(true);
    expect(isImeEvent({ isComposing: false, keyCode: 229 })).toBe(true);
    expect(isImeEvent({ isComposing: false, keyCode: 13 })).toBe(false);
  });

  test("formatTimestamp handles iso, compact, short, locale, and invalid inputs", () => {
    const sampleIso = "2026-11-24T09:05:30.000Z";
    const sampleDate = new Date(sampleIso);
    const pad2 = (n: number) => String(n).padStart(2, "0");
    const expectedLocalCompact = `${pad2(sampleDate.getMonth() + 1)}-${pad2(sampleDate.getDate())} ${pad2(sampleDate.getHours())}:${pad2(sampleDate.getMinutes())}`;

    expect(formatTimestamp(sampleIso, { variant: "iso-full" })).toBe("2026-11-24 09:05");
    expect(formatTimestamp(sampleIso, { variant: "iso-short" })).toBe("11-24 09:05");
    expect(formatTimestamp(sampleIso, { variant: "compact" })).toBe(expectedLocalCompact);
    expect(formatTimestamp(sampleIso, { variant: "short", locale: "en-US" }).length).toBeGreaterThan(0);
    expect(formatTimestamp(sampleIso, { variant: "locale", locale: "zh-CN" })).toContain("2026");
    expect(formatTimestamp("", { variant: "iso-full" })).toBe("");
    expect(formatTimestamp("not-a-timestamp-at-all", { variant: "iso-short" })).toBe("not-a-time");
    expect(formatTimestamp("not-a-timestamp", { variant: "locale" })).toBe("not-a-timestamp");
  });

  test("resolveReadOnlyMode and useReadOnlyMode always return deterministic booleans", () => {
    expect(resolveReadOnlyMode(undefined, undefined)).toBe(false);
    expect(resolveReadOnlyMode(undefined, true)).toBe(true);
    expect(resolveReadOnlyMode(false, true)).toBe(false);
    expect(resolveReadOnlyMode(true, false)).toBe(true);

    function ReadOnlyProbe({ override }: { readonly override?: boolean | undefined }) {
      const value = useReadOnlyMode(override);
      return React.createElement("span", null, String(value));
    }

    expect(renderToStaticMarkup(React.createElement(ReadOnlyProbe, {}))).toBe("<span>false</span>");
    expect(renderToStaticMarkup(React.createElement(ReadOnlyProbe, { override: true }))).toBe(
      "<span>true</span>",
    );
    expect(renderToStaticMarkup(React.createElement(ReadOnlyProbe, { override: false }))).toBe(
      "<span>false</span>",
    );
  });
});
