import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import { findAppHotkeyConflicts, HotkeysProvider, useAppHotkeys, type Hotkey } from "@tanstack/react-hotkeys";
import type React from "react";
import { act, useState } from "react";
import { GlobalShortcutsDrawer } from "../../components/GlobalShortcutsDrawer.tsx";
import { ShellShortcutsBridge } from "../../components/shell/ShellShortcutsBridge.tsx";
import { useShortcutDisplayFormatter } from "../../lib/hotkey-display.tsx";
import {
  resetInkadeShortcutRuntimeState,
  useInkadeHotkey,
} from "../../lib/shortcuts.ts";
import {
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import { renderWithApp } from "../../test-utils/render-with-app.tsx";
import { useAgendaKeyboard } from "../tasks/agenda/useAgendaKeyboard.ts";
import { useTasksKeyboardExtras } from "../tasks/tasks-keyboard-extras.ts";
import { useTasksBatchAndKeyboard } from "../tasks/hooks/useTasksBatchAndKeyboard.ts";
import { useLibrarySelection } from "../library/useLibrarySelection.ts";
import { useInboxKeyboard, type InboxKeyboardDeps } from "../inbox/useInboxKeyboard.ts";
import { useApprovalCardState } from "../agents/useApprovalCardState.ts";
import { asApprovalId, asDocumentId, asSpaceId, asTaskId } from "@inkade/core";
import { makeTestDoc, makeTestTask } from "../../test-utils/factories.ts";
import { APP_HOTKEYS, formatAppHotkeyChord } from "./app-hotkeys.ts";
import { SearchShortcutOwnerProvider, useRegisterSearchFocusHandler } from "./SearchShortcutOwnerContext.tsx";

describe("APP_HOTKEYS contract, isolation, mutual exclusion, and recorder UX", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    harness?.window.dispatchEvent(new harness.window.Event("blur"));
    resetInkadeShortcutRuntimeState();
    harness?.cleanup();
    harness = null;
  });

  function fireKey(
    target: EventTarget,
    key: string,
    init: KeyboardEventInit = {},
  ): KeyboardEvent {
    const ev = new harness!.window.KeyboardEvent("keydown", {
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

  it("declares conflict-free APP_HOTKEYS with explicit non-global scopes and required metadata", () => {
    expect(findAppHotkeyConflicts(APP_HOTKEYS)).toEqual([]);
    for (const [id, entry] of Object.entries(APP_HOTKEYS)) {
      expect(id.length).toBeGreaterThan(0);
      expect(typeof entry.scope).toBe("string");
      expect(entry.scope).not.toBe("global");
      expect(entry.meta?.labelKey).toBeTruthy();
      expect(entry.meta?.surfaceGroup).toBeTruthy();
    }
  });

  it("formats chords accurately for mac, windows, and linux platforms", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    expect(formatAppHotkeyChord("cmd-k", { platform: "mac" })).toBe("⌘K");
    expect(formatAppHotkeyChord("cmd-k", { platform: "windows" })).toBe("Ctrl+K");
    expect(formatAppHotkeyChord("cmd-k", { platform: "linux" })).toBe("Ctrl+K");

    let renderedLabel = "";
    function Probe(): React.ReactElement | null {
      const format = useShortcutDisplayFormatter();
      renderedLabel = format("Mod+Shift+K");
      return null;
    }

    const winHandle = await renderWithApp(<Probe />, {
      container: harness.container,
      hotkeyPlatform: "windows",
    });
    expect(renderedLabel).toBe("Ctrl+Shift+K");
    await winHandle.unmount();

    const macHandle = await renderWithApp(<Probe />, {
      container: harness.container,
      hotkeyPlatform: "mac",
    });
    expect(renderedLabel).toBe("⇧⌘K");
    await macHandle.unmount();
  });

  it("handles cmd-dot inside normal inputs, yields inside [role=tree], and respects ignoreDefaultPrevented: false", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const events: string[] = [];

    const handle = await renderWithApp(
      <ShellShortcutsBridge
        enableWorkspaceTabs={false}
        hideQuickCapture={false}
        isDesktop={false}
        isSettingsRoute={false}
        onNavigate={(to) => events.push(`nav:${to}`)}
        onNavigateRawPath={(to) => events.push(`raw:${to}`)}
        onOpenQuickCapture={() => events.push("capture")}
        onOpenShortcuts={() => events.push("shortcuts")}
        onSetSidebarCollapsed={() => events.push("sidebar")}
        onToggleCommandPalette={() => events.push("palette")}
        onToggleRightRail={(kind) => events.push(`rail:${kind}`)}
        onToggleSettingsModal={() => events.push("settings")}
        pathname="/daily"
        searchStr=""
        sidebarCollapsed={false}
      />,
      { container: harness.container, hotkeyScopes: ["shell", "workspace"] },
    );
    try {
      const input = harness.document.createElement("input");
      harness.document.body.appendChild(input);
      fireKey(input, ".", { metaKey: true });
      expect(events).toEqual(["rail:inspector"]);

      const tree = harness.document.createElement("div");
      tree.setAttribute("role", "tree");
      const treeItem = harness.document.createElement("div");
      treeItem.setAttribute("role", "treeitem");
      tree.appendChild(treeItem);
      harness.document.body.appendChild(tree);
      const treeEv = fireKey(treeItem, ".", { metaKey: true });
      expect(treeEv.defaultPrevented).toBe(false);
      expect(events).toEqual(["rail:inspector"]);

      const prePrevented = new harness.window.KeyboardEvent("keydown", {
        key: ".",
        metaKey: true,
        bubbles: true,
        cancelable: true,
      });
      prePrevented.preventDefault();
      act(() => {
        harness!.document.body.dispatchEvent(prePrevented);
      });
      expect(events).toEqual(["rail:inspector", "rail:inspector"]);
    } finally {
      await handle.unmount();
    }
  });

  it("isolates sequence windows across editable/overlay contexts, g g -> t, rebound ['Z','D'], and unsuppressed keys", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const events: string[] = [];
    const t1 = makeTestTask({ id: asTaskId("tsk_seq_1"), title: "Seq Task" });

    function Probes(): React.ReactElement {
      const appHotkeys = useAppHotkeys();
      useTasksBatchAndKeyboard({
        isReadOnly: false,
        keyboardEnabled: true,
        allTasks: [t1],
        visibleOrderedTasks: [t1],
        dispatchTarget: null,
        whenOpenTaskId: null,
        selectedTaskId: t1.id,
        setSelectedTaskId: () => {},
        selectedBatchIds: new Set(),
        setSelectedBatchIds: () => {},
        detailTaskId: null,
        clearBatchSelection: () => {},
        rowRefs: { current: new Map() },
        scrollToTaskIdRef: { current: null },
        setDispatchTarget: () => {},
        onOpenQuickAdd: () => {},
        setWhenOpenTaskId: () => {},
        onToggleComplete: () => {},
        onJumpToContext: () => events.push("task:jump"),
        onOpenDetail: () => events.push("task:detail"),
      });
      useTasksKeyboardExtras({
        enabled: true,
        isReadOnly: false,
        dispatchOpen: false,
        visibleOrderedTasks: [t1],
        activeTaskId: t1.id,
        onOpenPriorityPicker: () => events.push("task:priority"),
      });
      useInkadeHotkey(
        appHotkeys["agenda-today"],
        () => events.push("agenda:today"),
        { guardMode: "editable", ignoreWhenOverlayOpen: true },
      );
      return (
        <ShellShortcutsBridge
          enableWorkspaceTabs={false}
          hideQuickCapture={false}
          isDesktop={false}
          isSettingsRoute={false}
          onNavigate={(to) => events.push(`nav:${to}`)}
          onNavigateRawPath={(raw) => events.push(`raw:${raw}`)}
          onOpenQuickCapture={() => events.push("capture")}
          onOpenShortcuts={() => events.push("shortcuts")}
          onSetSidebarCollapsed={() => {}}
          onToggleCommandPalette={() => events.push("palette")}
          onToggleRightRail={() => {}}
          onToggleSettingsModal={() => {}}
          pathname="/tasks"
          searchStr=""
          sidebarCollapsed={false}
        />
      );
    }

    const handle = await renderWithApp(
      <HotkeysProvider scope="view:tasks">
        <HotkeysProvider scope="view:agenda">
          <Probes />
        </HotkeysProvider>
      </HotkeysProvider>,
      { container: harness.container, hotkeyScopes: ["shell", "workspace"] },
    );
    try {
      const input = harness.document.createElement("input");
      harness.document.body.appendChild(input);

      // input g -> g -> blur -> d must NOT navigate
      fireKey(input, "g");
      fireKey(input, "g");
      input.blur();
      fireKey(harness.document.body, "d");
      expect(events).toEqual([]);

      // g -> input a/d leaves no dangling window
      fireKey(harness.document.body, "g");
      fireKey(input, "a");
      fireKey(harness.document.body, "d");
      expect(events).toEqual([]);

      // g g completes go-graph and does NOT leave a window that suppresses trailing t
      fireKey(harness.document.body, "g");
      fireKey(harness.document.body, "g");
      fireKey(harness.document.body, "t");
      expect(events).toEqual(["nav:/graph", "agenda:today"]);

      // g p must NOT trigger tasks-keyboard-extras priority picker
      events.length = 0;
      fireKey(harness.document.body, "g");
      fireKey(harness.document.body, "p");
      expect(events).toEqual(["nav:/projects"]);

      // g + Enter is NOT suppressed by the dynamic alphanumeric prefix rule
      events.length = 0;
      fireKey(harness.document.body, "g");
      fireKey(harness.document.body, "Enter");
      expect(events).toContain("task:detail");

      // overlay g -> close -> d must NOT navigate
      events.length = 0;
      const overlay = harness.document.createElement("div");
      overlay.setAttribute("role", "dialog");
      harness.document.body.appendChild(overlay);
      fireKey(harness.document.body, "g");
      overlay.remove();
      fireKey(harness.document.body, "d");
      expect(events).toEqual([]);

      // readonly input protects editable shortcuts
      const roInput = harness.document.createElement("input");
      roInput.readOnly = true;
      harness.document.body.appendChild(roInput);
      fireKey(roInput, "c");
      expect(events).toEqual([]);
    } finally {
      await handle.unmount();
    }

    // Rebound go-daily: ['Z', 'D'] registers Z prefix suppression and stops G D
    const reboundEvents: string[] = [];
    const customHotkeys: Record<string, Hotkey | null> = { "go-daily": ["Z", "D"] };
    const reboundHandle = await renderWithApp(
      <ShellShortcutsBridge
        enableWorkspaceTabs={false}
        hideQuickCapture={false}
        isDesktop={false}
        isSettingsRoute={false}
        onNavigate={(to) => reboundEvents.push(`nav:${to}`)}
        onNavigateRawPath={(raw) => reboundEvents.push(`raw:${raw}`)}
        onOpenQuickCapture={() => reboundEvents.push("capture")}
        onOpenShortcuts={() => {}}
        onSetSidebarCollapsed={() => {}}
        onToggleCommandPalette={() => {}}
        onToggleRightRail={() => {}}
        onToggleSettingsModal={() => {}}
        pathname="/tasks"
        searchStr=""
        sidebarCollapsed={false}
      />,
      {
        container: harness.container,
        hotkeyScopes: ["shell", "workspace"],
        customHotkeys,
      },
    );
    try {
      fireKey(harness.document.body, "g");
      fireKey(harness.document.body, "d");
      expect(reboundEvents).toEqual([]);
      fireKey(harness.document.body, "z");
      fireKey(harness.document.body, "d");
      expect(reboundEvents).toEqual(["nav:/daily"]);
    } finally {
      await reboundHandle.unmount();
    }
  });

  it("keeps Agenda C winning over workspace when non-readonly, falling back on readonly, and silent on exempt targets", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const events: string[] = [];

    function Harness({ agendaEnabled }: { readonly agendaEnabled: boolean }): React.ReactElement {
      function AgendaChild(): null {
        useAgendaKeyboard({
          enabled: agendaEnabled,
          onSelectView: () => events.push("agenda:view"),
          onToday: () => events.push("agenda:today"),
          onStep: () => events.push("agenda:step"),
          onCreate: () => events.push("agenda:create"),
          onUndo: () => events.push("agenda:undo"),
        });
        return null;
      }
      return (
        <>
          <HotkeysProvider enabled={agendaEnabled} scope="view:agenda">
            <AgendaChild />
          </HotkeysProvider>
          <ShellShortcutsBridge
            enableWorkspaceTabs={false}
            hideQuickCapture={false}
            isDesktop={false}
            isSettingsRoute={false}
            onNavigate={() => {}}
            onNavigateRawPath={() => {}}
            onOpenQuickCapture={() => events.push("quick-capture")}
            onOpenShortcuts={() => {}}
            onSetSidebarCollapsed={() => {}}
            onToggleCommandPalette={() => {}}
            onToggleRightRail={() => {}}
            onToggleSettingsModal={() => {}}
            pathname="/tasks"
            searchStr=""
            sidebarCollapsed={false}
          />
        </>
      );
    }

    const handle = await renderWithApp(<Harness agendaEnabled />, {
      container: harness.container,
      hotkeyScopes: ["shell", "workspace"],
    });
    try {
      fireKey(harness.document.body, "c");
      expect(events).toEqual(["agenda:create"]);

      const combobox = harness.document.createElement("div");
      combobox.setAttribute("role", "combobox");
      harness.document.body.appendChild(combobox);
      fireKey(combobox, "c");
      expect(events).toEqual(["agenda:create"]);

      events.length = 0;
      await handle.rerender(<Harness agendaEnabled={false} />);
      fireKey(harness.document.body, "c");
      expect(events).toEqual(["quick-capture"]);
    } finally {
      await handle.unmount();
    }
  });

  it("enforces mutually exclusive editor-toggle (view:docs) vs editor-toggle-peek (peek) with zero double fire", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const events: string[] = [];

    function Harness({ peekOpen }: { readonly peekOpen: boolean }): React.ReactElement {
      function MainDoc(): null {
        const hk = useAppHotkeys();
        useInkadeHotkey(hk["editor-toggle"], () => events.push("main:e"), {
          enabled: !peekOpen,
          guardMode: "editable",
          ignoreWhenOverlayOpen: true,
        });
        return null;
      }
      function PeekDoc(): null {
        const hk = useAppHotkeys();
        useInkadeHotkey(hk["editor-toggle-peek"], () => events.push("peek:e"), {
          enabled: peekOpen,
          guardMode: "editable",
          ignoreWhenOverlayOpen: true,
          overlayOwnerId: "side-peek-drawer",
        });
        return null;
      }
      return (
        <>
          <HotkeysProvider enabled={!peekOpen} scope="view:docs">
            <MainDoc />
          </HotkeysProvider>
          <HotkeysProvider enabled={peekOpen} scope="peek">
            <PeekDoc />
          </HotkeysProvider>
        </>
      );
    }

    const handle = await renderWithApp(<Harness peekOpen={false} />, {
      container: harness.container,
      hotkeyScopes: ["shell", "workspace"],
    });
    try {
      fireKey(harness.document.body, "e");
      expect(events).toEqual(["main:e"]);

      events.length = 0;
      await handle.rerender(<Harness peekOpen />);
      fireKey(harness.document.body, "e");
      expect(events).toEqual(["peek:e"]);
    } finally {
      await handle.unmount();
    }
  });

  it("blocks approval card Mod+Enter when an overlay dialog (UnsavedBlockerAlertDialog) is open or target is editable", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const decisions: string[] = [];

    function Probe(): React.ReactElement | null {
      useApprovalCardState({
        approval: {
          id: asApprovalId("apr_1"),
          action: "Approve?",
          risk: "low",
        },
        onDecision: (d) => {
          decisions.push(d);
        },
        autoFocusShortcuts: true,
        pending: false,
      });
      return null;
    }

    const handle = await renderWithApp(<Probe />, { container: harness.container });
    try {
      const dialog = harness.document.createElement("div");
      dialog.setAttribute("role", "alertdialog");
      harness.document.body.appendChild(dialog);

      fireKey(harness.document.body, "Enter", { metaKey: true });
      expect(decisions).toEqual([]);

      dialog.remove();
      const input = harness.document.createElement("input");
      harness.document.body.appendChild(input);
      fireKey(input, "Enter", { metaKey: true });
      expect(decisions).toEqual([]);

      fireKey(harness.document.body, "Enter", { metaKey: true });
      expect(decisions).toEqual(["approved"]);
    } finally {
      await handle.unmount();
    }
  });

  it("keeps SearchShortcutOwnerProvider single-owner LIFO with zero conflict errors", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const focused: string[] = [];

    function Bar({ id }: { readonly id: string }): null {
      useRegisterSearchFocusHandler(() => focused.push(id), true);
      return null;
    }

    const handle = await renderWithApp(
      <SearchShortcutOwnerProvider>
        <Bar id="first" />
        <Bar id="second" />
      </SearchShortcutOwnerProvider>,
      { container: harness.container, hotkeyScopes: ["workspace"] },
    );
    try {
      fireKey(harness.document.body, "/");
      expect(focused).toEqual(["second"]);
    } finally {
      await handle.unmount();
    }
  });

  it("enforces GlobalShortcutsDrawer recorder rules: blur search, reject conflict, cancel on close, explicit unbind, no silent Backspace unbind", async () => {
    harness = installWebDomHarness({ locale: "en-US" });

    function Host(): React.ReactElement {
      const [open, setOpen] = useState(true);
      return (
        <>
          <button data-testid="toggle-drawer" onClick={() => setOpen((p) => !p)} type="button">
            toggle
          </button>
          <GlobalShortcutsDrawer onOpenChange={setOpen} open={open} />
        </>
      );
    }

    const handle = await renderWithApp(<Host />, {
      container: harness.container,
      hotkeyScopes: ["shell", "workspace"],
    });
    try {
      const drawer = await waitForCondition(
        () => harness!.document.body.querySelector<HTMLElement>('[data-testid="global-shortcuts-drawer"]'),
        { label: "shortcuts drawer mounted" },
      );
      const searchInput = drawer.querySelector<HTMLInputElement>("input")!;
      searchInput.focus();
      expect(harness.document.activeElement).toBe(searchInput);

      const rebindBtn = drawer.querySelector<HTMLButtonElement>('[data-testid="shortcut-rebind-quick-capture"]')!;
      act(() => {
        rebindBtn.click();
      });
      // Rule 1: blurs search input before startRecording()
      expect(harness.document.activeElement).not.toBe(searchInput);
      expect(drawer.querySelector('[data-testid="shortcut-recording-hint-quick-capture"]')).not.toBeNull();

      // Rule 4: empty Backspace does NOT silently unbind (binding stays non-unbound)
      fireKey(harness.document.body, "Backspace");
      act(() => {
        harness!.document.body.dispatchEvent(
          new harness!.window.KeyboardEvent("keyup", { key: "Backspace", bubbles: true }),
        );
      });
      expect(
        drawer.querySelector('[data-hotkey-id="quick-capture"]')?.getAttribute("data-hotkey-status"),
      ).not.toBe("unbound");

      // Re-start recording and trigger Rule 2: conflict rejection writes inline localized error
      if (drawer.querySelector('[data-testid="shortcut-rebind-quick-capture"]')) {
        act(() => {
          drawer.querySelector<HTMLButtonElement>('[data-testid="shortcut-rebind-quick-capture"]')!.click();
        });
      }
      // Press "?" (open-shortcuts-help, same `workspace` scope) then Enter to commit and trigger conflict rejection
      fireKey(harness.document.body, "?");
      fireKey(harness.document.body, "Enter");
      act(() => {
        harness!.document.body.dispatchEvent(
          new harness!.window.KeyboardEvent("keyup", { key: "?", bubbles: true }),
        );
        harness!.document.body.dispatchEvent(
          new harness!.window.KeyboardEvent("keyup", { key: "Enter", bubbles: true }),
        );
      });
      const errEl = drawer.querySelector('[data-testid="shortcut-error-quick-capture"]');
      expect(errEl?.textContent).toContain("Conflicts with");

      // Rule 3: closing drawer cancels active recording
      act(() => {
        harness!.container.querySelector<HTMLButtonElement>('[data-testid="toggle-drawer"]')!.click();
      });
      await waitForCondition(() => harness!.document.body.querySelector('[data-testid="global-shortcuts-drawer"]') === null, {
        label: "drawer closed",
      });
      act(() => {
        harness!.container.querySelector<HTMLButtonElement>('[data-testid="toggle-drawer"]')!.click();
      });
      const reopened = await waitForCondition(
        () => harness!.document.body.querySelector<HTMLElement>('[data-testid="global-shortcuts-drawer"]'),
        { label: "drawer reopened" },
      );
      expect(reopened.querySelector('[data-testid="shortcut-recording-hint-quick-capture"]')).toBeNull();

      // Explicit Unbind button sets binding to Unbound without silent Backspace
      const unbindBtn = reopened.querySelector<HTMLButtonElement>('[data-testid="shortcut-unbind-quick-capture"]')!;
      act(() => {
        unbindBtn.click();
      });
      expect(
        reopened.querySelector('[data-hotkey-id="quick-capture"]')?.getAttribute("data-hotkey-status"),
      ).toBe("unbound");
      expect(reopened.querySelector('[data-testid="shortcuts-reset-all"]')).not.toBeNull();

      // Reset all restores default
      act(() => {
        reopened.querySelector<HTMLButtonElement>('[data-testid="shortcuts-reset-all"]')!.click();
      });
      expect(reopened.querySelector('[data-testid="shortcuts-reset-all"]')).toBeNull();
    } finally {
      await handle.unmount();
    }
  });

  it("applies customHotkeys rebinds at runtime across Tasks, Library, and Inbox with dynamic sequence suppression", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const events: string[] = [];
    const task = makeTestTask({ id: asTaskId("tsk_rebind_1"), title: "Rebind Task" });
    const doc1 = makeTestDoc({ id: asDocumentId("doc_rb_1"), spaceId: asSpaceId("spc_rb"), title: "Doc 1" });
    const doc2 = makeTestDoc({ id: asDocumentId("doc_rb_2"), spaceId: asSpaceId("spc_rb"), title: "Doc 2" });

    function TasksProbe(): null {
      useTasksBatchAndKeyboard({
        isReadOnly: false,
        keyboardEnabled: true,
        allTasks: [task],
        visibleOrderedTasks: [task],
        dispatchTarget: null,
        whenOpenTaskId: null,
        selectedTaskId: task.id,
        setSelectedTaskId: () => {},
        selectedBatchIds: new Set(),
        setSelectedBatchIds: () => {},
        detailTaskId: null,
        clearBatchSelection: () => {},
        rowRefs: { current: new Map() },
        scrollToTaskIdRef: { current: null },
        setDispatchTarget: () => {},
        onOpenQuickAdd: () => {},
        setWhenOpenTaskId: (updater) => {
          const next = typeof updater === "function" ? updater(null) : updater;
          if (next) events.push(`tasks:when:${next}`);
        },
        onToggleComplete: () => {},
        onJumpToContext: () => {},
      });
      useTasksKeyboardExtras({
        enabled: true,
        isReadOnly: false,
        dispatchOpen: false,
        visibleOrderedTasks: [task],
        activeTaskId: task.id,
        onOpenPriorityPicker: () => events.push("tasks:priority"),
      });
      return null;
    }

    function LibraryProbe(): null {
      const sel = useLibrarySelection({
        navigation: {
          openDocument: () => {},
          openDaily: () => {},
          openSpace: () => {},
          openProjects: () => {},
          openProject: () => {},
          openLibrary: () => {},
          openGraph: () => {},
          openTasks: () => {},
          openInbox: () => {},
          openTrash: () => {},
          openSettings: () => {},
          openSidePeek: () => {},
          closeSidePeek: () => {},
        },
        isUrlSearchControlled: false,
        viewMode: "list",
        showSplitPreview: false,
        setViewMode: () => {},
        isMdUp: true,
        isLgUp: true,
        allDocs: [doc1, doc2],
        filteredDocs: [doc1, doc2],
        bulkTagPopoverOpen: false,
        setBulkTagPopoverOpen: () => {},
        displayPopoverOpen: false,
        setDisplayPopoverOpen: () => {},
        scrollToDocIdRef: { current: null },
      });
      if (sel.activeCursorDocId) events.push(`library:cursor:${sel.activeCursorDocId}`);
      return null;
    }

    function InboxProbe(): null {
      const deps = {
        isReadOnly: false,
        dispatchTarget: null,
        moveMenuOpen: false,
        snoozePopoverOpen: false,
        filteredItems: [{ id: `doc:${doc1.id}`, kind: "clip", doc: doc1 }],
        selectedItem: { id: `doc:${doc1.id}`, kind: "clip", doc: doc1 },
        selectedDoc: doc1,
        selectedFullDoc: null,
        hasReviewDiff: false,
        todayStr: "2026-12-19",
        scrollToIndexRef: { current: null },
        setSelectedItemId: () => {},
        setCustomSnoozeDate: () => {},
        setSnoozePopoverOpen: () => {},
        setMoveMenuOpen: (open: boolean) => {
          if (open) events.push("inbox:move");
        },
        setDispatchTarget: () => {},
        clearReadMutation: { isPending: false, mutate: () => {} },
        approveBindingMutation: { isPending: false, mutateAsync: () => Promise.resolve() },
        toggleUnreadMutation: { isPending: false, mutate: () => {} },
        archiveBindingMutation: { isPending: false, mutate: () => {} },
        dismissBriefingMutation: { isPending: false, mutate: () => {} },
        convertToArticleMutation: { isPending: false, mutate: () => {} },
        markReadMutation: { isPending: false, mutate: () => {} },
        archiveOutMutation: { isPending: false, mutate: () => events.push("inbox:dismiss") },
        trashMutation: { isPending: false, mutate: () => {} },
      } as unknown as InboxKeyboardDeps;
      useInboxKeyboard(deps);
      return null;
    }

    const handle = await renderWithApp(
      <>
        <HotkeysProvider scope="view:tasks">
          <TasksProbe />
        </HotkeysProvider>
        <HotkeysProvider scope="view:library">
          <LibraryProbe />
        </HotkeysProvider>
        <HotkeysProvider scope="view:inbox">
          <InboxProbe />
        </HotkeysProvider>
        <ShellShortcutsBridge
          enableWorkspaceTabs={false}
          hideQuickCapture={false}
          isDesktop={false}
          isSettingsRoute={false}
          onNavigate={(to) => events.push(`nav:${to}`)}
          onNavigateRawPath={() => {}}
          onOpenQuickCapture={() => {}}
          onOpenShortcuts={() => {}}
          onSetSidebarCollapsed={() => {}}
          onToggleCommandPalette={() => {}}
          onToggleRightRail={() => {}}
          onToggleSettingsModal={() => {}}
          pathname="/tasks"
          searchStr=""
          sidebarCollapsed={false}
        />
      </>,
      {
        container: harness.container,
        hotkeyScopes: ["shell", "workspace"],
        customHotkeys: {
          "tasks-priority": "Q",
          "tasks-when": "R",
          "library-next": "N",
          "inbox-dismiss": "Y",
          "inbox-move": "V",
        },
      },
    );
    try {
      // Old default keys must stay completely inert after rebind
      for (const oldKey of ["p", "s", "j", "e", "m"]) {
        fireKey(harness.document.body, oldKey);
      }
      expect(events).toEqual([]);

      // New rebound keys must fire real semantic callbacks
      fireKey(harness.document.body, "q");
      fireKey(harness.document.body, "r");
      fireKey(harness.document.body, "n");
      fireKey(harness.document.body, "y");
      fireKey(harness.document.body, "v");
      expect(events).toContain("tasks:priority");
      expect(events).toContain(`tasks:when:${task.id}`);
      expect(events).toContain(`library:cursor:${doc1.id}`);
      expect(events).toContain("inbox:dismiss");
      expect(events).toContain("inbox:move");

      // Dynamic sequence prefix window suppresses ANY bare alphanumeric rebound key (e.g. Q/R) without hardcoded lists
      events.length = 0;
      fireKey(harness.document.body, "g");
      fireKey(harness.document.body, "q");
      expect(events).toEqual([]);
    } finally {
      await handle.unmount();
    }
  });
});
