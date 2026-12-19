import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import type { Hotkey } from "@tanstack/react-hotkeys";
import { act, createElement } from "react";
import {
  installWebDomHarness,
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import { renderWithApp } from "../../test-utils/render-with-app.tsx";
import {
  processInboxMoveMenuCaptureKeyDown,
  useInboxKeyboard,
  type InboxKeyboardDeps,
} from "./useInboxKeyboard.ts";

let activeHarness: WebDomHarness | null = null;

afterEach(() => {
  activeHarness?.cleanup();
  activeHarness = null;
});

function makeDeps(onClearRead: () => void): InboxKeyboardDeps {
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

async function mountInboxKeyboard(
  deps: InboxKeyboardDeps,
  customHotkeys?: Readonly<Record<string, Hotkey | null>>,
) {
  function Probe(): null {
    useInboxKeyboard(deps);
    return null;
  }
  return renderWithApp(createElement(Probe), {
    container: activeHarness!.container,
    hotkeyScopes: ["view:inbox"],
    customHotkeys,
  });
}

function fireKey(target: EventTarget, key: string, init: KeyboardEventInit = {}): KeyboardEvent {
  const ev = new activeHarness!.window.KeyboardEvent("keydown", {
    key,
    bubbles: true,
    cancelable: true,
    ...init,
  });
  act(() => {
    target.dispatchEvent(ev);
  });
  return ev;
}

describe("useInboxKeyboard", () => {
  it("triggers Shift+Backspace clear-read when focus is on an Inbox tab button", async () => {
    activeHarness = installWebDomHarness({ locale: "en-US" });
    const tab = activeHarness.document.createElement("button");
    tab.setAttribute("role", "tab");
    activeHarness.document.body.appendChild(tab);

    let clearCount = 0;
    const handle = await mountInboxKeyboard(
      makeDeps(() => {
        clearCount += 1;
      }),
    );
    try {
      const ev = fireKey(tab, "Backspace", { shiftKey: true });
      expect(ev.defaultPrevented).toBe(true);
      expect(clearCount).toBe(1);
    } finally {
      await handle.unmount();
    }
  });

  it("opens clear-read preview confirmation when onRequestClearReadPreview is provided", async () => {
    activeHarness = installWebDomHarness({ locale: "en-US" });
    const tab = activeHarness.document.createElement("button");
    tab.setAttribute("role", "tab");
    activeHarness.document.body.appendChild(tab);

    let directClearCount = 0;
    let previewCount = 0;
    const handle = await mountInboxKeyboard({
      ...makeDeps(() => {
        directClearCount += 1;
      }),
      onRequestClearReadPreview: () => {
        previewCount += 1;
      },
    });
    try {
      fireKey(tab, "Backspace", { shiftKey: true });
      expect(previewCount).toBe(1);
      expect(directClearCount).toBe(0);
    } finally {
      await handle.unmount();
    }
  });

  it("blocks Shift+Backspace inside text inputs and dialogs", async () => {
    activeHarness = installWebDomHarness({ locale: "en-US" });
    const input = activeHarness.document.createElement("input");
    const dialog = activeHarness.document.createElement("div");
    dialog.setAttribute("role", "dialog");
    const dialogBtn = activeHarness.document.createElement("button");
    dialog.appendChild(dialogBtn);
    activeHarness.document.body.append(input, dialog);

    let clearCount = 0;
    const handle = await mountInboxKeyboard(
      makeDeps(() => {
        clearCount += 1;
      }),
    );
    try {
      fireKey(input, "Backspace", { shiftKey: true });
      fireKey(dialogBtn, "Backspace", { shiftKey: true });
      expect(clearCount).toBe(0);
    } finally {
      await handle.unmount();
    }
  });

  it("supports M move-menu 1-6 Space quick pick and Escape dismissal", () => {
    activeHarness = installWebDomHarness({ locale: "en-US" });
    const menuItem = activeHarness.document.createElement("button");
    const menu = activeHarness.document.createElement("div");
    menu.setAttribute("role", "menu");
    menu.setAttribute("data-open", "");
    menu.setAttribute("data-control-family", "popup");
    menu.setAttribute("data-popup-kind", "menu");
    menu.appendChild(menuItem);
    activeHarness.document.body.appendChild(menu);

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
    } as unknown as InboxKeyboardDeps;

    let stoppedPick = false;
    const handledPick = processInboxMoveMenuCaptureKeyDown(
      {
        key: "1",
        shiftKey: false,
        metaKey: false,
        ctrlKey: false,
        altKey: false,
        isComposing: false,
        keyCode: 49,
        defaultPrevented: false,
        target: menuItem,
        preventDefault: () => undefined,
        stopPropagation: () => {
          stoppedPick = true;
        },
      } as unknown as KeyboardEvent,
      deps,
    );

    expect(handledPick).toBe(true);
    expect(stoppedPick).toBe(true);
    expect(movedTo).toEqual(["spc_research"]);
    expect(menuOpen).toBe(false);

    menuOpen = true;
    let stoppedEscape = false;
    const handledEscape = processInboxMoveMenuCaptureKeyDown(
      {
        key: "Escape",
        shiftKey: false,
        metaKey: false,
        ctrlKey: false,
        altKey: false,
        isComposing: false,
        keyCode: 27,
        defaultPrevented: false,
        target: menu,
        preventDefault: () => undefined,
        stopPropagation: () => {
          stoppedEscape = true;
        },
      } as unknown as KeyboardEvent,
      { ...deps, moveMenuOpen: true },
    );

    expect(handledEscape).toBe(true);
    expect(stoppedEscape).toBe(true);
    expect(menuOpen).toBe(false);
  });

  it("allows h and m while a Toast dialog is visible, but blocks M + 1 when a real modal dialog is open", async () => {
    activeHarness = installWebDomHarness({ locale: "en-US" });
    const toast = activeHarness.document.createElement("div");
    toast.setAttribute("role", "dialog");
    toast.setAttribute("data-control-family", "popup");
    toast.setAttribute("data-open", "");
    toast.setAttribute("data-popup-kind", "toast");
    activeHarness.document.body.appendChild(toast);

    let snoozeOpen = false;
    let moveMenuOpen = false;
    const movedTo: string[] = [];
    const docSummary = {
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
    };
    const baseDeps = {
      ...makeDeps(() => undefined),
      filteredItems: [{ id: "doc:doc_clip_1", kind: "clip", doc: docSummary }],
      selectedItem: { id: "doc:doc_clip_1", kind: "clip", doc: docSummary },
      selectedDoc: docSummary,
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
      setSnoozePopoverOpen: (updater: boolean | ((prev: boolean) => boolean)) => {
        snoozeOpen = typeof updater === "function" ? updater(snoozeOpen) : updater;
      },
      setMoveMenuOpen: (open: boolean) => {
        moveMenuOpen = open;
      },
      onMoveToSpace: (_doc: unknown, spaceId: string) => {
        movedTo.push(spaceId);
      },
    } as unknown as InboxKeyboardDeps;

    const handle = await mountInboxKeyboard(baseDeps);
    try {
      fireKey(activeHarness.document.body, "h");
      expect(snoozeOpen).toBe(true);

      fireKey(activeHarness.document.body, "m");
      expect(moveMenuOpen).toBe(true);

      const modal = activeHarness.document.createElement("div");
      modal.setAttribute("role", "dialog");
      activeHarness.document.body.appendChild(modal);

      await handle.rerender(
        createElement(() => {
          useInboxKeyboard({ ...baseDeps, moveMenuOpen: true });
          return null;
        }),
      );
      fireKey(activeHarness.document.body, "1");
      expect(movedTo).toEqual([]);
    } finally {
      await handle.unmount();
    }
  });
});

describe("useInboxKeyboard blocking-question keys", () => {
  function makeBlockingQuestionDeps(decisions: Array<Record<string, unknown>>, dispatched: unknown[]) {
    const binding = {
      id: "thb_blocking_1",
      pendingApproval: {
        id: "appr_pending_1",
        action: "Delete 3 documents",
        risk: "high",
        options: ["Approve delete", "Keep documents"],
        decision: null,
      },
    };
    const item = {
      id: "exceptions:thb_blocking_1",
      kind: "blocking_question",
      bucket: "exceptions",
      priority: 0,
      sortAt: "2026-12-04T00:00:00Z",
      title: "Agent needs approval",
      subtitle: "Delete 3 documents",
      unread: true,
      snoozedUntil: null,
      binding,
    };
    const selectedDoc = {
      id: "doc_blocking_1",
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
    };
    return {
      isReadOnly: false,
      dispatchTarget: null,
      moveMenuOpen: false,
      snoozePopoverOpen: false,
      filteredItems: [item],
      selectedItem: item,
      selectedDoc,
      selectedFullDoc: null,
      hasReviewDiff: false,
      todayStr: "2026-12-04",
      scrollToIndexRef: { current: null },
      setSelectedItemId: () => undefined,
      setCustomSnoozeDate: () => undefined,
      setSnoozePopoverOpen: () => undefined,
      setMoveMenuOpen: () => undefined,
      setDispatchTarget: (target: unknown) => {
        dispatched.push(target);
      },
      clearReadMutation: { isPending: false, mutate: () => undefined },
      approveBindingMutation: {
        isPending: false,
        mutateAsync: (vars: Record<string, unknown>) => {
          decisions.push(vars);
          return Promise.resolve();
        },
      },
      toggleUnreadMutation: { isPending: false, mutate: () => undefined },
      archiveBindingMutation: { isPending: false, mutate: () => undefined },
      dismissBriefingMutation: { isPending: false, mutate: () => undefined },
      convertToArticleMutation: { isPending: false, mutate: () => undefined },
      markReadMutation: { isPending: false, mutate: () => undefined },
      archiveOutMutation: { isPending: false, mutate: () => undefined },
      trashMutation: { isPending: false, mutate: () => undefined },
    } as unknown as InboxKeyboardDeps;
  }

  it("never denies a pending approval on the documented D dispatch shortcut", async () => {
    activeHarness = installWebDomHarness({ locale: "en-US" });
    const decisions: Array<Record<string, unknown>> = [];
    const dispatched: unknown[] = [];
    const handle = await mountInboxKeyboard(makeBlockingQuestionDeps(decisions, dispatched));
    try {
      fireKey(activeHarness.document.body, "d");
      expect(decisions).toEqual([]);
      expect(dispatched).toHaveLength(1);
      expect(dispatched[0]).toMatchObject({
        target: { entityType: "document", entityId: "doc_blocking_1" },
      });
    } finally {
      await handle.unmount();
    }
  });

  it("approves through the numbered option shortcut", async () => {
    activeHarness = installWebDomHarness({ locale: "en-US" });
    const decisions: Array<Record<string, unknown>> = [];
    const dispatched: unknown[] = [];
    const handle = await mountInboxKeyboard(makeBlockingQuestionDeps(decisions, dispatched));
    try {
      fireKey(activeHarness.document.body, "2");
      expect(dispatched).toEqual([]);
      expect(decisions).toHaveLength(1);
      expect(decisions[0]).toMatchObject({
        approvalId: "appr_pending_1",
        decision: "approved",
        note: "Keep documents",
      });
    } finally {
      await handle.unmount();
    }
  });

  it("does not approve on a bare A press either", async () => {
    activeHarness = installWebDomHarness({ locale: "en-US" });
    const decisions: Array<Record<string, unknown>> = [];
    const dispatched: unknown[] = [];
    const handle = await mountInboxKeyboard(makeBlockingQuestionDeps(decisions, dispatched));
    try {
      fireKey(activeHarness.document.body, "a");
      expect(decisions).toEqual([]);
    } finally {
      await handle.unmount();
    }
  });
});
