import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { asDocumentId, asSavedViewId, asSpaceId } from "@inkade/core";
import { initInkadeI18n, t } from "@inkade/i18n";
import {
  dailySearchSchema,
  docDetailSearchSchema,
  docNewSearchSchema,
  librarySearchSchema,
  tasksSearchSchema,
} from "./route-search.ts";
import {
  allowNextDraftMaterializationNavigation,
  clearUnsavedNavigationBlocker,
  consumeDraftMaterializationBypass,
  getUnsavedNavigationBlocker,
  setUnsavedNavigationBlocker,
  useWorkspaceShellStore,
} from "./workspace-shell-store.ts";
import { matchWorkspaceTab, useWorkspaceTabsStore } from "./workspace-tabs-store.ts";

beforeEach(() => {
  initInkadeI18n("en-US");
  useWorkspaceShellStore.getState().resetTransientNavigationState();
  useWorkspaceTabsStore.getState().resetAll();
});

afterAll(() => {
  initInkadeI18n("zh-CN");
  useWorkspaceShellStore.getState().resetTransientNavigationState();
});

describe("Wave 2 store & route-search hardening", () => {
  test("stores transient unsaved blocker and draft bypass inside Zustand state with clean reset", () => {
    setUnsavedNavigationBlocker({
      shouldBlock: true,
      confirmMessage: "Discard changes?",
    });
    expect(useWorkspaceShellStore.getState().activeUnsavedBlocker.shouldBlock).toBe(true);
    expect(getUnsavedNavigationBlocker().confirmMessage).toBe("Discard changes?");

    const docId = asDocumentId("doc_123");
    allowNextDraftMaterializationNavigation(docId);
    expect(useWorkspaceShellStore.getState().pendingDraftMaterializePath).toBe("/docs/doc_123");

    useWorkspaceShellStore.getState().resetTransientNavigationState();
    expect(getUnsavedNavigationBlocker().shouldBlock).toBe(false);
    expect(consumeDraftMaterializationBypass("/docs/doc_123")).toBe(false);

    clearUnsavedNavigationBlocker();
    expect(useWorkspaceShellStore.getState().activeUnsavedBlocker.shouldBlock).toBe(false);
  });

  test("localizes last-tab fallback title via @inkade/i18n and matches tabs deterministically", () => {
    const store = useWorkspaceTabsStore.getState();
    const tab = store.openTab({
      path: "/graph",
      title: "Graph",
      routeKind: "graph",
    });

    initInkadeI18n("zh-CN");
    const fallbackZh = store.closeTab(tab.id);
    expect(fallbackZh?.title).toBe(t("tabs.daily"));
    expect(fallbackZh?.title).not.toBe("Daily");

    const docTab = {
      id: "t1",
      path: "/docs/doc_a",
      title: "Doc A",
      routeKind: "doc" as const,
      docId: asDocumentId("doc_a"),
    };
    const libTab = {
      id: "t2",
      path: "/library?tag=ai",
      title: "Library",
      routeKind: "library" as const,
    };

    expect(
      matchWorkspaceTab([docTab, libTab], {
        path: "/docs/doc_a?heading=Intro",
        routeKind: "doc",
        docId: asDocumentId("doc_a"),
      }),
    ).toBe(0);
    expect(
      matchWorkspaceTab([docTab, libTab], {
        path: "/library?tag=ml",
        routeKind: "library",
      }),
    ).toBe(1);
    expect(
      matchWorkspaceTab([docTab, libTab], {
        path: "/inbox",
        routeKind: "inbox",
      }),
    ).toBe(-1);
  });

  test("rejects mismatched branded ID prefixes in route search params without throwing", () => {
    expect(
      librarySearchSchema.parse({
        spaceId: "doc_not_space",
        viewId: "spc_not_view",
        doc: "tok_not_doc",
      }),
    ).toEqual({
      spaceId: undefined,
      viewId: undefined,
      doc: undefined,
    });

    expect(
      librarySearchSchema.parse({
        spaceId: "spc_valid",
        viewId: "view_valid",
        doc: "doc_valid",
      }),
    ).toEqual({
      spaceId: asSpaceId("spc_valid"),
      viewId: asSavedViewId("view_valid"),
      doc: asDocumentId("doc_valid"),
    });

    expect(dailySearchSchema.parse({ nodeId: "doc_wrong" }).nodeId).toBeUndefined();
    expect(tasksSearchSchema.parse({ space: "doc_wrong" }).space).toBeUndefined();
    expect(
      docDetailSearchSchema.parse({ nodeId: "spc_wrong", comment: "doc_wrong" }),
    ).toEqual({
      nodeId: undefined,
      comment: undefined,
    });
    expect(
      docNewSearchSchema.parse({ spaceId: "tpl_wrong", templateId: "spc_wrong" }),
    ).toEqual({
      spaceId: undefined,
      templateId: undefined,
    });
  });

  test("accepts Daily outline/document/tasks views and drops the retired kanban params", () => {
    expect(dailySearchSchema.parse({ view: "outline" })).toEqual({ view: "outline" });
    expect(dailySearchSchema.parse({ view: "document" })).toEqual({ view: "document" });
    expect(dailySearchSchema.parse({ view: "tasks" })).toEqual({ view: "tasks" });
    expect(dailySearchSchema.parse({ view: "kanban" })).toEqual({ view: undefined });
    expect(dailySearchSchema.parse({ view: "board" })).toEqual({ view: undefined });
    expect(dailySearchSchema.parse({ kanbanGroup: "status" })).toEqual({});
  });
});
