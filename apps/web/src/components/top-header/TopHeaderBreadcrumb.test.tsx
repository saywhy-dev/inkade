import { describe, expect, it } from "bun:test";
import { t } from "@inkade/i18n";
import type { DocumentRecord, DocumentSummary, Space } from "@inkade/core";
import { resolveMobileRouteMeta } from "./TopHeaderBreadcrumb.tsx";

const spaces = [
  {
    id: "spc_work",
    name: "Work Space",
    slug: "work",
    parentId: null,
    icon: null,
    color: null,
    defaultKind: "article",
    sortOrder: 0,
    archivedAt: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  },
] as unknown as readonly Space[];

const docs = [
  {
    id: "doc_alpha",
    title: "Alpha Note",
    kind: "article",
    spaceId: "spc_work",
    visibility: "user",
    dailyDate: null,
    pinned: false,
    tags: [],
    properties: {},
    version: 1,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    trashedAt: null,
  },
] as unknown as readonly DocumentSummary[];

const inspectorDoc = {
  ...docs[0]!,
  contentMarkdown: "# Alpha",
  contentText: "Alpha",
} as unknown as DocumentRecord;

function meta(pathname: string, searchStr = "", isSettingsRoute = false) {
  return resolveMobileRouteMeta({
    pathname,
    searchStr,
    isSettingsRoute,
    spaces,
    docs,
    inspectorDoc: null,
    t,
  });
}

describe("resolveMobileRouteMeta", () => {
  it("falls back to the app name for unknown routes", () => {
    expect(meta("/unknown")).toEqual({
      icon: null,
      label: t("common.appName"),
      meta: null,
    });
  });

  it("uses the explicit daily date from the path for the daily badge", () => {
    const withDate = meta("/daily/2026-03-08");
    expect(withDate.label).toBe(t("nav.tabToday"));
    expect(withDate.meta).toBeTruthy();
    expect(withDate.meta).not.toBe(meta("/daily").meta === null ? null : "");
  });

  it("surfaces the library tag filter when present", () => {
    expect(meta("/library").meta).toBeNull();
    expect(meta("/library", "?tag=work").meta).toBe("#work");
  });

  it("resolves space names from the loaded space list", () => {
    expect(meta("/spaces/spc_work").label).toBe("Work Space");
    expect(meta("/spaces/spc_missing").label).toBe(t("nav.spaces"));
  });

  it("prefers the inspector document for the active doc route", () => {
    const withInspector = resolveMobileRouteMeta({
      pathname: "/docs/doc_alpha",
      searchStr: "",
      isSettingsRoute: false,
      spaces,
      docs,
      inspectorDoc,
      t,
    });
    expect(withInspector.label).toBe("Alpha Note");
    expect(withInspector.icon).not.toBeNull();
  });

  it("falls back to a loading label for an unresolved doc id", () => {
    expect(meta("/docs/doc_missing").label).toBe(t("common.loading"));
  });

  it("keeps nav labels for the remaining shortcut routes", () => {
    for (const [path, expected] of [
      ["/tasks", t("nav.tasks")],
      ["/inbox", t("nav.inbox")],
      ["/threads", t("nav.threads")],
      ["/settings", t("common.settings")],
    ] as const) {
      expect(meta(path).label).toBe(expected);
    }
  });
});
