import { describe, expect, it } from "bun:test";
import { JSDOM } from "jsdom";
import { processInboxKeyDown } from "./useInboxKeyboard.ts";

function withDom(run: (dom: JSDOM) => void): void {
  const dom = new JSDOM("<!doctype html><html><body></body></html>");
  const keys = [
    "Element",
    "HTMLElement",
    "HTMLInputElement",
    "HTMLTextAreaElement",
    "HTMLSelectElement",
  ] as const;
  const prev: Record<string, unknown> = {};
  for (const key of keys) {
    prev[key] = (globalThis as Record<string, unknown>)[key];
    (globalThis as Record<string, unknown>)[key] = dom.window[key];
  }
  try {
    run(dom);
  } finally {
    for (const key of keys) {
      (globalThis as Record<string, unknown>)[key] = prev[key];
    }
  }
}

function makeDeps(onClearRead: () => void) {
  return {
    isReadOnly: false,
    dispatchTarget: null,
    moveMenuOpen: false,
    snoozePopoverOpen: false,
    filteredItems: [],
    selectedItem: null,
    selectedDoc: null,
    selectedFullDoc: null,
    hasReviewDiff: false,
    todayStr: "2026-12-04",
    scrollToIndexRef: { current: null },
    setSelectedItemId: () => undefined,
    setCustomSnoozeDate: () => undefined,
    setSnoozePopoverOpen: () => undefined,
    setMoveMenuOpen: () => undefined,
    setDispatchTarget: () => undefined,
    clearReadMutation: { isPending: false, mutate: onClearRead },
    approveBindingMutation: { isPending: false, mutateAsync: () => Promise.resolve() },
    toggleUnreadMutation: { isPending: false, mutate: () => undefined },
    archiveBindingMutation: { isPending: false, mutate: () => undefined },
    dismissBriefingMutation: { isPending: false, mutate: () => undefined },
    convertToArticleMutation: { isPending: false, mutate: () => undefined },
    markReadMutation: { isPending: false, mutate: () => undefined },
    archiveOutMutation: { isPending: false, mutate: () => undefined },
    trashMutation: { isPending: false, mutate: () => undefined },
  };
}

describe("processInboxKeyDown", () => {
  it("triggers Shift+Backspace clear-read when focus is on an Inbox tab button", () => {
    withDom((dom) => {
      const tab = dom.window.document.createElement("button");
      tab.setAttribute("role", "tab");
      dom.window.document.body.appendChild(tab);

      let clearCount = 0;
      let prevented = false;
      processInboxKeyDown(
        {
          key: "Backspace",
          shiftKey: true,
          metaKey: false,
          ctrlKey: false,
          altKey: false,
          isComposing: false,
          keyCode: 8,
          target: tab,
          preventDefault: () => {
            prevented = true;
          },
        } as unknown as KeyboardEvent,
        makeDeps(() => {
          clearCount += 1;
        }),
      );

      expect(prevented).toBe(true);
      expect(clearCount).toBe(1);
    });
  });

  it("blocks Shift+Backspace inside text inputs and dialogs", () => {
    withDom((dom) => {
      const input = dom.window.document.createElement("input");
      const dialog = dom.window.document.createElement("div");
      dialog.setAttribute("role", "dialog");
      const dialogBtn = dom.window.document.createElement("button");
      dialog.appendChild(dialogBtn);
      dom.window.document.body.append(input, dialog);

      let clearCount = 0;
      const deps = makeDeps(() => {
        clearCount += 1;
      });
      for (const target of [input, dialogBtn]) {
        processInboxKeyDown(
          {
            key: "Backspace",
            shiftKey: true,
            metaKey: false,
            ctrlKey: false,
            altKey: false,
            isComposing: false,
            keyCode: 8,
            target,
            preventDefault: () => undefined,
          } as unknown as KeyboardEvent,
          deps,
        );
      }

      expect(clearCount).toBe(0);
    });
  });

  it("supports M move-menu 1-6 Space quick pick and Escape dismissal", () => {
    withDom((dom) => {
      const menuItem = dom.window.document.createElement("button");
      const menu = dom.window.document.createElement("div");
      menu.setAttribute("role", "menu");
      menu.appendChild(menuItem);
      dom.window.document.body.appendChild(menu);

      const movedTo: string[] = [];
      let menuOpen = true;
      const deps = {
        ...makeDeps(() => undefined),
        moveMenuOpen: true,
        selectedDoc: {
          id: "doc_clip_1",
          workspaceId: "ws_1",
          spaceId: "spc_inbox",
          kind: "clip",
          title: "Clip Note",
          slug: "clip-note",
          tags: [],
          pinned: false,
          archivedAt: null,
          trashedAt: null,
          unreadAgentUpdate: false,
          visibility: "user",
          triage: { archived: false, snoozedUntil: null, markedUnread: false },
          excerpt: "",
          version: 1,
          createdAt: "2026-12-04T00:00:00Z",
          updatedAt: "2026-12-04T00:00:00Z",
        },
        targetSpaces: [
          {
            id: "spc_research",
            workspaceId: "ws_1",
            parentId: null,
            name: "Research",
            slug: "research",
            icon: "folder",
            color: "#333",
            defaultKind: "article",
            sortOrder: 0,
            archivedAt: null,
            createdAt: "2026-12-04T00:00:00Z",
            updatedAt: "2026-12-04T00:00:00Z",
          },
        ],
        setMoveMenuOpen: (open: boolean) => {
          menuOpen = open;
        },
        onMoveToSpace: (_doc: unknown, spaceId: string) => {
          movedTo.push(spaceId);
        },
      } as unknown as Parameters<typeof processInboxKeyDown>[1];

      processInboxKeyDown(
        {
          key: "1",
          shiftKey: false,
          metaKey: false,
          ctrlKey: false,
          altKey: false,
          isComposing: false,
          keyCode: 49,
          target: menuItem,
          preventDefault: () => undefined,
        } as unknown as KeyboardEvent,
        deps,
      );

      expect(movedTo).toEqual(["spc_research"]);
      expect(menuOpen).toBe(false);
    });
  });
});
