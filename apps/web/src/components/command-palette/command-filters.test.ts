import "../../test-utils/bootstrap-dom.ts";
import { describe, expect, it } from "bun:test";
import { asDocumentId, asSpaceId } from "@inkade/core";
import { inkadeI18n, initInkadeI18n } from "@inkade/i18n";
import type { InkadeClient } from "@inkade/sdk";
import type { SyncSearchIndex } from "@inkade/sync-engine";
import { parseSuperCommandQuery } from "../../features/shell/super-command-parser.ts";
import { makeTestDoc, makeTestSpace } from "../../test-utils/factories.ts";
import {
  buildCommandActiveFilterChips,
  detectClipUrlFromQuery,
  filterCommandRecentDocs,
  filterCommandSearchHits,
  runCommandPaletteSearch,
} from "./command-filters.ts";
import { buildAppearanceCommandActions } from "./command-appearance-actions.tsx";
import { buildCommandPaletteGroups } from "./command-helpers.ts";

const SPACE = makeTestSpace({ id: asSpaceId("spc_filter"), name: "Research Notes", slug: "research-notes" });
const OTHER_SPACE = makeTestSpace({ id: asSpaceId("spc_other"), name: "Other", slug: "other" });
const DOC = makeTestDoc({
  id: asDocumentId("doc_filter"),
  spaceId: SPACE.id,
  title: "Filter Doc",
  tags: ["alpha"],
  unreadAgentUpdate: true,
  updatedAt: "2026-12-02T00:00:00.000Z",
});
const HIT = {
  entityType: "document" as const,
  entityId: DOC.id,
  documentId: DOC.id,
  nodeId: null,
  spaceId: SPACE.id,
  kind: "article" as const,
  title: DOC.title,
  snippet: DOC.excerpt,
  tags: DOC.tags,
  score: 1,
  updatedAt: DOC.updatedAt,
};

function parsed(raw: string) {
  return parseSuperCommandQuery(raw, "2026-12-01");
}

describe("command filters", () => {
  it("detects only valid absolute http(s) clip urls", () => {
    expect((detectClipUrlFromQuery("https://example.com/a?b=1") ?? "")).toContain(
      "https://example.com/a?b=1",
    );
    expect(detectClipUrlFromQuery("see https://example.com")).toBeNull();
    expect(detectClipUrlFromQuery("ftp://example.com")).toBeNull();
    expect(detectClipUrlFromQuery("")).toBeNull();
  });

  it("filters recent docs by scope, quick tag, daily blank docs and recent visits", () => {
    const dailyBlank = makeTestDoc({
      id: asDocumentId("doc_daily_blank"),
      spaceId: SPACE.id,
      kind: "outline",
      dailyDate: "2026-12-01",
      title: "2026-12-01",
      slug: "2026-12-01",
      tags: [],
      excerpt: "# 2026-12-01\n\n",
    });
    const context = {
      spaceNameById: new Map([[SPACE.id, SPACE.name], [OTHER_SPACE.id, OTHER_SPACE.name]]),
      spaceSlugById: new Map([[SPACE.id, SPACE.slug], [OTHER_SPACE.id, OTHER_SPACE.slug]]),
      waitingDocIds: new Set([DOC.id]),
    };
    const docs = [
      DOC,
      makeTestDoc({ id: asDocumentId("doc_other"), spaceId: OTHER_SPACE.id, tags: ["beta"] }),
      dailyBlank,
    ];

    expect(
      filterCommandRecentDocs({
        activeDocs: docs,
        effectiveScopeSpace: SPACE,
        quickTagFilter: "alpha",
        parsedLive: parsed(""),
        lockedSpaceSlug: undefined,
        recentVisitTimestamps: {},
        filterContext: context,
      }).map((doc) => doc.id),
    ).toEqual([DOC.id]);

    expect(
      filterCommandRecentDocs({
        activeDocs: docs,
        effectiveScopeSpace: null,
        quickTagFilter: null,
        parsedLive: parsed(""),
        lockedSpaceSlug: "daily",
        recentVisitTimestamps: { [dailyBlank.id]: 10, [DOC.id]: 5 },
        filterContext: context,
      })[0]?.id,
    ).toBe(dailyBlank.id);

    expect(
      filterCommandRecentDocs({
        activeDocs: docs,
        effectiveScopeSpace: null,
        quickTagFilter: null,
        parsedLive: parsed("space:research"),
        lockedSpaceSlug: undefined,
        recentVisitTimestamps: {},
        filterContext: context,
      }).map((doc) => doc.id),
    ).toEqual([DOC.id, dailyBlank.id]);
  });

  it("filters search hits by scope, tags, unread, waiting and space query", () => {
    const base = {
      rawHits: [HIT],
      isCommandMode: false,
      debouncedTextLength: 3,
      effectiveScopeSpace: null,
      quickTagFilter: null,
      docById: new Map([[DOC.id, DOC]]),
      waitingDocIds: new Set([DOC.id]),
      spaceNameById: new Map([[SPACE.id, SPACE.name]]),
      spaceSlugById: new Map([[SPACE.id, SPACE.slug]]),
    };
    expect(filterCommandSearchHits({ ...base, parsedLive: parsed("") })).toEqual([HIT]);
    expect(filterCommandSearchHits({ ...base, parsedLive: parsed(""), isCommandMode: true })).toEqual([]);
    expect(filterCommandSearchHits({ ...base, parsedLive: parsed(""), debouncedTextLength: 0 })).toEqual([]);
    expect(
      filterCommandSearchHits({ ...base, parsedLive: parsed(""), effectiveScopeSpace: OTHER_SPACE }),
    ).toEqual([]);
    expect(filterCommandSearchHits({ ...base, parsedLive: parsed(""), quickTagFilter: "beta" })).toEqual([]);
    expect(filterCommandSearchHits({ ...base, parsedLive: parsed(""), quickTagFilter: "#alpha" })).toEqual([HIT]);
    expect(filterCommandSearchHits({ ...base, parsedLive: parsed("is:unread") })).toEqual([HIT]);
    expect(filterCommandSearchHits({ ...base, parsedLive: parsed("@waiting") })).toEqual([HIT]);
    expect(filterCommandSearchHits({ ...base, parsedLive: parsed("space:missing") })).toEqual([]);
    expect(filterCommandSearchHits({ ...base, parsedLive: parsed("space:research") })).toEqual([HIT]);
    expect(filterCommandSearchHits({ ...base, parsedLive: parsed("#beta") })).toEqual([]);
    expect(filterCommandSearchHits({ ...base, parsedLive: parsed("space:research #alpha") })).toEqual([HIT]);
  });

  it("builds active filter chips for tags, quick tag, space, kind and flags", () => {
    const formatters = {
      tag: (tag: string) => `#${tag}`,
      space: (space: string) => `@${space}`,
      kind: (kind: string) => `kind:${kind}`,
      unread: "Unread",
      waiting: "Waiting",
    };
    expect(
      buildCommandActiveFilterChips({
        parsedLive: parsed("space:research #alpha kind:article is:unread @waiting"),
        quickTagFilter: "beta",
        resolvedSpace: SPACE,
        formatters,
      }),
    ).toEqual([
      { key: "tag:alpha", label: "#alpha" },
      { key: "quick-tag:beta", label: "#beta" },
      { key: "space:research", label: "@Research Notes" },
      { key: "kind:article", label: "kind:article" },
      { key: "is:unread", label: "Unread" },
      { key: "@waiting", label: "Waiting" },
    ]);
    expect(
      buildCommandActiveFilterChips({
        parsedLive: parsed("space:unknown"),
        quickTagFilter: "alpha",
        resolvedSpace: null,
        formatters,
      }),
    ).toEqual([
      { key: "quick-tag:alpha", label: "#alpha" },
      { key: "space:unknown", label: "@unknown" },
    ]);
  });

  it("runs hybrid and keyword searches returning hits and fallback state without side effects", async () => {
    let semanticCalls = 0;
    let keywordCalls = 0;
    const signals: Array<AbortSignal | undefined> = [];
    const client = {
      search: {
        semantic: (_input: unknown, options?: { readonly signal?: AbortSignal }) => {
          semanticCalls += 1;
          signals.push(options?.signal);
          return Promise.resolve({ hits: [HIT] });
        },
        query: (_input: unknown, options?: { readonly signal?: AbortSignal }) => {
          keywordCalls += 1;
          signals.push(options?.signal);
          return Promise.resolve([HIT]);
        },
      },
    } as unknown as InkadeClient;
    const controller = new AbortController();

    const hybrid = await runCommandPaletteSearch({
      client,
      searchMode: "hybrid",
      q: "alpha",
      spaceId: SPACE.id,
      kind: "article",
      tag: "alpha",
      signal: controller.signal,
    });
    expect(hybrid.hits).toEqual([{ ...HIT, matchSource: undefined }]);
    expect(hybrid.semanticFallbackError).toBeNull();
    expect(semanticCalls).toBe(1);

    const keyword = await runCommandPaletteSearch({
      client,
      searchMode: "keyword",
      q: "alpha",
      spaceId: undefined,
      kind: undefined,
      tag: undefined,
      signal: controller.signal,
    });
    expect(keyword.hits).toEqual([{ ...HIT, matchSource: "keyword" }]);
    expect(keyword.semanticFallbackError).toBeNull();
    expect(keywordCalls).toBe(1);
    expect(signals).toEqual([controller.signal, controller.signal]);
  });

  it("returns semantic fallback errors on the result and rethrows aborted searches", async () => {
    const semanticBoom = new Error("Embedding worker unavailable");
    const client = {
      search: {
        semantic: () => Promise.reject(semanticBoom),
        query: () => Promise.resolve([HIT]),
      },
    } as unknown as InkadeClient;
    const outcome = await runCommandPaletteSearch({
      client,
      searchMode: "hybrid",
      q: "fallback",
      spaceId: undefined,
      kind: undefined,
      tag: undefined,
    });
    expect(outcome.semanticFallbackError).toBe(semanticBoom);
    expect(outcome.hits).toEqual([{ ...HIT, matchSource: "keyword" }]);

    const controller = new AbortController();
    controller.abort();
    let caught: unknown = null;
    try {
      await runCommandPaletteSearch({
        client,
        searchMode: "hybrid",
        q: "cancel",
        spaceId: undefined,
        kind: undefined,
        tag: undefined,
        signal: controller.signal,
      });
    } catch (error) {
      caught = error;
    }
    expect(caught).toMatchObject({ name: "AbortError" });
  });

  it("rethrows AbortError from offline local palette search instead of returning empty hits", async () => {
    const controller = new AbortController();
    const abortError = new Error("The operation was aborted.");
    abortError.name = "AbortError";
    const localSearchIndex = {
      search: () => {
        controller.abort();
        return Promise.reject(abortError);
      },
    } as unknown as SyncSearchIndex;
    const client = {
      search: {
        semantic: () => Promise.reject(new Error("remote search must not run while offline")),
        query: () => Promise.reject(new Error("remote search must not run while offline")),
      },
    } as unknown as InkadeClient;

    let caught: unknown = null;
    try {
      await runCommandPaletteSearch({
        client,
        searchMode: "keyword",
        q: "alpha",
        spaceId: undefined,
        kind: undefined,
        tag: undefined,
        signal: controller.signal,
        isOffline: true,
        localSearchIndex,
      });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBe(abortError);
    expect(caught).toMatchObject({ name: "AbortError" });
  });

  it("pins contextual document actions above recent docs and keeps entity hits above settings rows", () => {
    const labels = {
      groupUrlClip: "URL Clip",
      groupRecentDocs: "Recent Documents",
      groupQuickActions: "Quick Actions",
      entityGroup: (entityType: string) => (entityType === "document" ? "Notes" : entityType),
    };
    const actions = [
      { id: "doc-pin", label: "Pin", group: "This document", onSelect: () => {} },
      { id: "surface-theme", label: "Change surface theme…", keywords: ["theme", "主题"], onSelect: () => {} },
      { id: "other", label: "Export Workspace ZIP", keywords: ["archive"], onSelect: () => {} },
    ];

    const browseGroups = buildCommandPaletteGroups({
      isCommandMode: false,
      normalizedFilter: "",
      urlClipAction: null,
      extraGroups: [],
      searchHits: [],
      recentDocuments: [DOC],
      bypassDocumentFilter: false,
      actions,
      untitledLabel: "Untitled",
      labels,
    });
    expect(browseGroups[0]?.value).toBe("This document");
    expect(browseGroups[1]?.value).toBe("Recent Documents");

    const themeSearchGroups = buildCommandPaletteGroups({
      isCommandMode: false,
      normalizedFilter: "主题",
      urlClipAction: null,
      extraGroups: [],
      searchHits: [{ ...HIT, matchSource: "hybrid" }],
      recentDocuments: [DOC],
      bypassDocumentFilter: true,
      actions,
      untitledLabel: "Untitled",
      labels,
    });
    // A document hit exists, so commands and settings never outrank it.
    expect(themeSearchGroups[0]?.value).toBe("Notes");
    expect(themeSearchGroups[1]?.value).toBe("Recent Documents");
    expect(themeSearchGroups.some((group) => group.value === "Quick Actions")).toBe(false);

    const noEntityGroups = buildCommandPaletteGroups({
      isCommandMode: false,
      normalizedFilter: "主题",
      urlClipAction: null,
      extraGroups: [],
      searchHits: [],
      recentDocuments: [],
      bypassDocumentFilter: true,
      actions,
      untitledLabel: "Untitled",
      labels,
    });
    // Nothing matched an entity: the matching command becomes the honest fallback.
    expect(noEntityGroups[0]?.value).toBe("Quick Actions");
    expect(noEntityGroups[0]?.items[0]?.id).toBe("action:surface-theme");

    const singleAsciiGroups = buildCommandPaletteGroups({
      isCommandMode: false,
      normalizedFilter: "a",
      urlClipAction: null,
      extraGroups: [],
      searchHits: [{ ...HIT, matchSource: "hybrid" }],
      recentDocuments: [DOC],
      bypassDocumentFilter: true,
      actions,
      untitledLabel: "Untitled",
      labels,
    });
    expect(singleAsciiGroups[0]?.value).toBe("Notes");
  });

  it("ranks surface-theme-submenu #1 ahead of toggle-theme for plain-text 主题 / theme queries", () => {
    initInkadeI18n("en-US");
    const labels = {
      groupUrlClip: "URL Clip",
      groupRecentDocs: "Recent Documents",
      groupQuickActions: "Quick Actions",
      entityGroup: (entityType: string) => (entityType === "document" ? "Notes" : entityType),
    };
    const zhT = inkadeI18n.getFixedT("zh-CN");
    const zhActions = buildAppearanceCommandActions({
      t: zhT,
      effectiveTheme: "light",
      surfaceTheme: "light",
      accent: "mono",
      setSurfaceTheme: () => {},
      setAccent: () => {},
      onToggleTheme: () => {},
    });
    const zhGroups = buildCommandPaletteGroups({
      isCommandMode: false,
      normalizedFilter: "主题",
      urlClipAction: null,
      extraGroups: [],
      searchHits: [],
      recentDocuments: [],
      bypassDocumentFilter: true,
      actions: zhActions,
      untitledLabel: "无标题",
      labels,
    });
    expect(zhGroups[0]?.items[0]?.id).toBe("action:surface-theme-submenu");

    const enT = inkadeI18n.getFixedT("en-US");
    const enActions = buildAppearanceCommandActions({
      t: enT,
      effectiveTheme: "light",
      surfaceTheme: "light",
      accent: "mono",
      setSurfaceTheme: () => {},
      setAccent: () => {},
      onToggleTheme: () => {},
    });
    const enGroups = buildCommandPaletteGroups({
      isCommandMode: false,
      normalizedFilter: "theme",
      urlClipAction: null,
      extraGroups: [],
      searchHits: [],
      recentDocuments: [],
      bypassDocumentFilter: true,
      actions: enActions,
      untitledLabel: "Untitled",
      labels,
    });
    expect(enGroups[0]?.items[0]?.id).toBe("action:surface-theme-submenu");
  });

  it("keeps explicit alwaysShow intent actions (e.g. todo quick-add) pinned even when entity hits arrive", () => {
    const groups = buildCommandPaletteGroups({
      isCommandMode: false,
      normalizedFilter: "todo weekly review",
      urlClipAction: null,
      extraGroups: [],
      searchHits: [{ ...HIT, matchSource: "hybrid" }],
      recentDocuments: [DOC],
      bypassDocumentFilter: true,
      actions: [
        { id: "add-todo:weekly review", label: "Add todo: weekly review", alwaysShow: true, onSelect: () => {} },
        { id: "go-settings-ai", label: "AI Settings", keywords: ["settings", "weekly"], onSelect: () => {} },
      ],
      untitledLabel: "Untitled",
      labels: {
        groupUrlClip: "URL Clip",
        groupRecentDocs: "Recent Documents",
        groupQuickActions: "Quick Actions",
        entityGroup: (entityType: string) => (entityType === "document" ? "Notes" : entityType),
      },
    });
    expect(groups[0]?.items[0]?.id).toBe("action:add-todo:weekly review");
    expect(groups.some((g) => g.value === "Notes")).toBe(true);
    expect(groups.flatMap((g) => g.items).some((item) => item.id === "action:go-settings-ai")).toBe(false);
  });
});
