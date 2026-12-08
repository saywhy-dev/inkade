import { describe, expect, test } from "bun:test";
import {
  asDocumentId,
  asSpaceId,
  asWorkspaceId,
  type DocumentSummary,
  type HighlightColor,
} from "@inkade/core";
import { enUS, zhCN } from "@inkade/i18n";
import {
  HIGHLIGHT_COLOR_LABEL_KEYS,
  parseLibrarySpaceIdParam,
  parseLibraryViewParam,
  resolveHighlightColorLabelKey,
  resolveLibraryRowMicroIndicators,
} from "./library-helpers.ts";

function lookupKey(catalog: Record<string, unknown>, dotted: string): unknown {
  let cursor: unknown = catalog;
  for (const part of dotted.split(".")) {
    if (!cursor || typeof cursor !== "object") return undefined;
    cursor = (cursor as Record<string, unknown>)[part];
  }
  return cursor;
}

describe("Library deep-link params & highlight color i18n mapping", () => {
  test("parses library view and spaceId query parameters safely", () => {
    expect(parseLibraryViewParam("trash")).toBe("trash");
    expect(parseLibraryViewParam("  HIGHLIGHTS  ")).toBe("highlights");
    expect(parseLibraryViewParam(["tasks", "trash"])).toBe("tasks");
    expect(parseLibraryViewParam("documents")).toBe("documents");
    expect(parseLibraryViewParam("unknown")).toBeNull();
    expect(parseLibraryViewParam(undefined)).toBeNull();

    expect(parseLibrarySpaceIdParam("spc_work")).toBe(asSpaceId("spc_work"));
    expect(parseLibrarySpaceIdParam(["spc_reading"])).toBe(asSpaceId("spc_reading"));
    expect(parseLibrarySpaceIdParam("   ")).toBeNull();
    expect(parseLibrarySpaceIdParam(undefined)).toBeNull();
  });

  test("maps all 4 highlight colors to symmetric zh-CN and en-US i18n keys", () => {
    const colors: readonly HighlightColor[] = ["amber", "emerald", "blue", "rose"];
    expect(Object.keys(HIGHLIGHT_COLOR_LABEL_KEYS).sort()).toEqual([...colors].sort());

    for (const color of colors) {
      const key = resolveHighlightColorLabelKey(color);
      const zhVal = lookupKey(zhCN, key);
      const enVal = lookupKey(enUS, key);
      expect(typeof zhVal).toBe("string");
      expect(typeof enVal).toBe("string");
      expect((zhVal as string).trim().length).toBeGreaterThan(0);
      expect((enVal as string).trim().length).toBeGreaterThan(0);
    }
  });

  test("resolves Library document row micro-indicators (pinned, threads, highlights, tasks, kind) capped at 3 glyphs", () => {
    const base = {
      id: asDocumentId("doc_1"),
      workspaceId: asWorkspaceId("ws_1"),
      spaceId: asSpaceId("spc_1"),
      title: "Spec",
      slug: "spec",
      dailyDate: null,
      excerpt: "",
      tags: [] as readonly string[],
      version: 1,
      pinned: false,
      unreadAgentUpdate: false,
      lastEditedByType: "human" as const,
      trashedAt: null,
      createdAt: "2026-12-08T00:00:00.000Z",
      updatedAt: "2026-12-08T00:00:00.000Z",
    };

    const article: DocumentSummary = { ...base, kind: "article" };
    const pinnedClip: DocumentSummary = { ...base, kind: "clip", pinned: true };
    const outline: DocumentSummary = { ...base, kind: "outline" };

    expect(resolveLibraryRowMicroIndicators(article)).toEqual([]);
    expect(resolveLibraryRowMicroIndicators(pinnedClip)).toEqual(["pinned", "clip"]);
    expect(resolveLibraryRowMicroIndicators(outline)).toEqual(["outline"]);

    expect(
      resolveLibraryRowMicroIndicators(article, {
        hasLinkedThreads: true,
        hasHighlights: true,
        hasTasks: true,
      }),
    ).toEqual(["threads", "highlights", "tasks"]);

    expect(
      resolveLibraryRowMicroIndicators(pinnedClip, {
        hasLinkedThreads: true,
        hasHighlights: true,
        hasTasks: true,
      }),
    ).toEqual(["pinned", "threads", "highlights"]);

    for (const key of ["hasLinkedThreads", "hasHighlights", "hasTasks"] as const) {
      expect(zhCN.mobile.library[key].trim().length).toBeGreaterThan(0);
      expect(enUS.mobile.library[key].trim().length).toBeGreaterThan(0);
    }
  });
});
