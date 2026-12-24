import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { asDocumentId, asSavedViewId, asSpaceId, asTaskId } from "@inkade/core";
import { initInkadeI18n, t } from "@inkade/i18n";
import {
  dailySearchSchema,
  docDetailSearchSchema,
  docNewSearchSchema,
  inboxSearchSchema,
  librarySearchSchema,
  preserveWorkspaceOverlaySearch,
  projectDetailSearchSchema,
  searchRedirectSchema,
  tasksSearchSchema,
  withWorkspaceOverlaySearch,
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
    expect(useWorkspaceShellStore.getState().unsavedBlockers["main-doc"]?.shouldBlock).toBe(true);
    expect(getUnsavedNavigationBlocker().confirmMessage).toBe("Discard changes?");

    const docId = asDocumentId("doc_123");
    allowNextDraftMaterializationNavigation(docId);
    expect(useWorkspaceShellStore.getState().pendingDraftMaterializePath).toBe("/docs/doc_123");

    useWorkspaceShellStore.getState().resetTransientNavigationState();
    expect(getUnsavedNavigationBlocker().shouldBlock).toBe(false);
    expect(consumeDraftMaterializationBypass("/docs/doc_123")).toBe(false);

    clearUnsavedNavigationBlocker();
    expect(useWorkspaceShellStore.getState().unsavedBlockers["main-doc"]?.shouldBlock ?? false).toBe(false);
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
        boardGroup: "  priority  ",
      }),
    ).toEqual({
      spaceId: asSpaceId("spc_valid"),
      viewId: asSavedViewId("view_valid"),
      doc: asDocumentId("doc_valid"),
      boardGroup: "priority",
    });

    expect(librarySearchSchema.parse({ boardGroup: "   " })).toEqual({
      boardGroup: undefined,
    });
    expect(
      withWorkspaceOverlaySearch(librarySearchSchema).parse({
        view: "board",
        boardGroup: "status",
        peek: "doc:doc_peek_board",
      }),
    ).toEqual({
      view: "board",
      boardGroup: "status",
      peek: "doc:doc_peek_board",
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

  test("extends route schemas with ?peek= and preserves overlay search across same-route updates", () => {
    const schema = withWorkspaceOverlaySearch(tasksSearchSchema);
    const taskId = asTaskId("tsk_01JXYZ");
    expect(schema.parse({ peek: "  doc:doc_missing_123  ", taskId })).toEqual({
      peek: "doc:doc_missing_123",
      taskId,
    });

    expect(
      preserveWorkspaceOverlaySearch({ peek: "doc:doc_abc" }, { view: "board" }),
    ).toEqual({
      view: "board",
      peek: "doc:doc_abc",
    });

    expect(
      preserveWorkspaceOverlaySearch({ peek: "doc:doc_abc" }, { view: "list", peek: undefined }),
    ).toEqual({
      view: "list",
      peek: undefined,
    });

    expect(
      withWorkspaceOverlaySearch(searchRedirectSchema).parse({
        q: "  architecture  ",
        peek: "doc:doc_9",
      }),
    ).toEqual({
      q: "architecture",
      peek: "doc:doc_9",
    });
  });

  test("keeps /tasks fail-closed on tab while /projects/$projectId preserves tab, and parses Tasks viewId/agendaDate and Inbox unreadOnly", () => {
    const viewId = asSavedViewId("view_01JXYZ");
    const taskId = asTaskId("tsk_01JXYZ");
    expect(
      tasksSearchSchema.parse({
        tab: "overview",
        viewId,
        agendaDate: "2026-04-12",
      }),
    ).toEqual({
      viewId,
      agendaDate: "2026-04-12",
    });

    expect(
      tasksSearchSchema.parse({
        tab: "overview",
        viewId: "not_a_view",
        agendaDate: "2026-02-29",
      }),
    ).toEqual({
      viewId: undefined,
      agendaDate: undefined,
    });

    expect(
      projectDetailSearchSchema.parse({
        tab: "overview",
        taskId,
      }),
    ).toEqual({
      tab: "overview",
      taskId,
    });

    expect(
      projectDetailSearchSchema.parse({
        tab: "invalid-tab",
      }),
    ).toEqual({
      tab: undefined,
    });

    expect(
      withWorkspaceOverlaySearch(inboxSearchSchema).parse({
        tab: "system",
        unreadOnly: "true",
        peek: "doc:doc_in_inbox",
      }),
    ).toEqual({
      tab: "system",
      unreadOnly: true,
      peek: "doc:doc_in_inbox",
    });

    // F-P1-04: numeric 1 / 0 map to boolean true / false
    expect(inboxSearchSchema.parse({ unreadOnly: 1 })).toEqual({ unreadOnly: true });
    expect(inboxSearchSchema.parse({ unreadOnly: 0 })).toEqual({ unreadOnly: false });
  });
});
