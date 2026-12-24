import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  Outlet,
  RouterProvider,
  useNavigate,
} from "@tanstack/react-router";
import type React from "react";
import { act, useState } from "react";
import type { SettingsSectionId } from "../../pages/settings/types.ts";
import { HotkeysProvider } from "@tanstack/react-hotkeys";
import { parseSuperCommandQuery } from "../../features/shell/super-command-parser.ts";
import { APP_HOTKEYS } from "../../features/shell/app-hotkeys.ts";
import { WORKSPACE_NAV_ITEMS } from "../../features/shell/workspace-commands.ts";
import { SETTINGS_SECTION_REGISTRY } from "../../pages/settings/registry.ts";
import {
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import { makeTestSpace } from "../../test-utils/factories.ts";
import { renderWithApp } from "../../test-utils/render-with-app.tsx";
import { useCommandPaletteActions } from "../command-palette/useCommandPaletteActions.tsx";
import { GlobalShortcutsDrawer } from "../GlobalShortcutsDrawer.tsx";
import { SettingsModal } from "../SettingsModal.tsx";
import { useAgendaKeyboard } from "../../features/tasks/agenda/useAgendaKeyboard.ts";
import { useSaveFlushHandler } from "../../lib/shortcuts.ts";
import { useWorkspaceTabsStore } from "../../features/shell/workspace-tabs-store.ts";
import { ShellShortcutsBridge } from "./ShellShortcutsBridge.tsx";

describe("workspace navigation & command registry integration", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    harness?.cleanup();
    harness = null;
  });

  it("projects APP_HOTKEYS chords into GlobalShortcutsDrawer and filters cleanly", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const handle = await renderWithApp(<GlobalShortcutsDrawer onOpenChange={() => {}} open />, {
      container: harness.container,
      hotkeyScopes: ["shell", "workspace"],
    });

    try {
      const dialog = await waitForCondition(
        () => harness!.document.body.querySelector('[role="dialog"]'),
        { label: "shortcuts dialog" },
      );

      expect(dialog.textContent).toContain("⌘");
      expect(dialog.textContent).toContain("K");
      expect(dialog.textContent).toContain("Agenda");

      const input = dialog.querySelector("input");
      expect(input).not.toBeNull();
      act(() => {
        if (!input) return;
        const descriptor = Object.getOwnPropertyDescriptor(
          harness!.window.HTMLInputElement.prototype,
          "value",
        );
        descriptor?.set?.call(input, "⌘K");
        input.dispatchEvent(new harness!.window.Event("input", { bubbles: true }));
      });
      await waitForCondition(() => dialog.textContent?.includes("⌘") && !dialog.textContent?.includes("Spaces") ? dialog : null, {
        label: "filtered shortcuts",
      });

      // Verify empty state renders clear-search button and restores shortcuts on click.
      act(() => {
        if (!input) return;
        const descriptor = Object.getOwnPropertyDescriptor(
          harness!.window.HTMLInputElement.prototype,
          "value",
        );
        descriptor?.set?.call(input, "__no_matching_shortcut__");
        input.dispatchEvent(new harness!.window.Event("input", { bubbles: true }));
      });
      const clearBtn = await waitForCondition(
        () => dialog.querySelector<HTMLButtonElement>('[data-testid="shortcuts-clear-search"]'),
        { label: "clear search button" },
      );
      act(() => {
        clearBtn.click();
      });
      await waitForCondition(() => Boolean(input && input.value === "" && dialog.textContent?.includes("Agenda")), {
        label: "shortcuts restored after clear",
      });
    } finally {
      await handle.unmount();
    }
  });

  it("dispatches WORKSPACE_NAV_ITEMS chords and ? shortcuts through a single TanStack Hotkeys bridge", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const navigated: string[] = [];
    const triggered: string[] = [];

    const handle = await renderWithApp(
      <ShellShortcutsBridge
        enableWorkspaceTabs={false}
        hideQuickCapture={false}
        isDesktop
        isSettingsRoute={false}
        onNavigate={(to) => navigated.push(to)}
        onNavigateRawPath={(raw) => navigated.push(raw)}
        onOpenQuickCapture={() => triggered.push("quick-capture")}
        onOpenShortcuts={() => triggered.push("shortcuts")}
        onSetSidebarCollapsed={() => triggered.push("sidebar")}
        onToggleCommandPalette={() => triggered.push("palette")}
        onToggleRightRail={(kind) => triggered.push(`rail:${kind}`)}
        onToggleSettingsModal={() => triggered.push("settings")}
        pathname="/inbox"
        searchStr=""
        sidebarCollapsed={false}
      />,
      { container: harness.container, hotkeyScopes: ["shell", "workspace"] },
    );

    try {
      act(() => {
        harness!.document.body.dispatchEvent(
          new harness!.window.KeyboardEvent("keydown", { key: "g", bubbles: true }),
        );
        harness!.document.body.dispatchEvent(
          new harness!.window.KeyboardEvent("keydown", { key: "i", bubbles: true }),
        );
        harness!.document.body.dispatchEvent(
          new harness!.window.KeyboardEvent("keydown", { key: "?", bubbles: true }),
        );
        harness!.document.body.dispatchEvent(
          new harness!.window.KeyboardEvent("keydown", { key: "c", bubbles: true }),
        );
      });

      expect(navigated).toContain("/inbox");
      expect(triggered).toEqual(["shortcuts", "quick-capture"]);

      // Editable targets ignore non-modifier global chords.
      const input = harness.document.createElement("input");
      harness.document.body.appendChild(input);
      input.focus();
      act(() => {
        input.dispatchEvent(
          new harness!.window.KeyboardEvent("keydown", { key: "c", bubbles: true }),
        );
      });
      expect(triggered).toEqual(["shortcuts", "quick-capture"]);
    } finally {
      await handle.unmount();
    }
  });

  it("ignores modified keys during a g-prefix window without suppressing modifier shortcuts like $mod+k", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const navigated: string[] = [];
    const triggered: string[] = [];
    const modKey = { metaKey: true };

    const handle = await renderWithApp(
      <ShellShortcutsBridge
        enableWorkspaceTabs={false}
        hideQuickCapture={false}
        isDesktop={false}
        isSettingsRoute={false}
        onNavigate={(to) => navigated.push(to)}
        onNavigateRawPath={(raw) => navigated.push(raw)}
        onOpenQuickCapture={() => triggered.push("quick-capture")}
        onOpenShortcuts={() => triggered.push("shortcuts")}
        onSetSidebarCollapsed={() => triggered.push("sidebar")}
        onToggleCommandPalette={() => triggered.push("palette")}
        onToggleRightRail={(kind) => triggered.push(`rail:${kind}`)}
        onToggleSettingsModal={() => triggered.push("settings")}
        pathname="/"
        searchStr=""
        sidebarCollapsed={false}
      />,
      { container: harness.container, hotkeyScopes: ["shell", "workspace"] },
    );

    try {
      act(() => {
        harness!.document.body.dispatchEvent(new harness!.window.KeyboardEvent("keydown", { key: "g", bubbles: true }));
        harness!.document.body.dispatchEvent(
          new harness!.window.KeyboardEvent("keydown", { key: "k", ...modKey, bubbles: true, cancelable: true }),
        );
      });
      expect(triggered).toContain("palette");
      expect(navigated).toEqual([]);

      // Pending g-chord was cleared when modified $mod+k arrived; trailing 'i' must not navigate.
      act(() => {
        harness!.document.body.dispatchEvent(new harness!.window.KeyboardEvent("keydown", { key: "i", bubbles: true }));
      });
      expect(navigated).toEqual([]);

      // Modified Alt+i right after 'g' is also ignored and clears the pending g-chord.
      act(() => {
        harness!.document.body.dispatchEvent(new harness!.window.KeyboardEvent("keydown", { key: "g", bubbles: true }));
        harness!.document.body.dispatchEvent(
          new harness!.window.KeyboardEvent("keydown", { key: "i", altKey: true, bubbles: true }),
        );
      });
      expect(navigated).toEqual([]);
    } finally {
      await handle.unmount();
    }
  });

  it("arbitrates global `c` vs Agenda `c`, guards `$mod+w` inside inputs on Desktop, and flushes `$mod+s`", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    expect("daily-toggle-edit" in APP_HOTKEYS).toBe(false);
    expect(APP_HOTKEYS["editor-save"].hotkey).toBe("Mod+S");

    useWorkspaceTabsStore.setState({
      tabs: [
        { id: "t1", path: "/daily", title: "Daily", routeKind: "daily" },
        { id: "t2", path: "/inbox", title: "Inbox", routeKind: "inbox" },
      ],
      activeTabId: "t2",
      closedTabs: [],
    });

    const events: string[] = [];
    function AgendaProbe(): null {
      useAgendaKeyboard({
        enabled: true,
        onSelectView: () => events.push("agenda:view"),
        onToday: () => events.push("agenda:today"),
        onStep: () => events.push("agenda:step"),
        onCreate: () => events.push("agenda:create"),
        onUndo: () => events.push("agenda:undo"),
      });
      return null;
    }
    function BridgeWithAgendaAndSave(): React.ReactElement {
      useSaveFlushHandler(() => events.push("save:flush"), true);
      return (
        <>
          <HotkeysProvider scope="view:agenda">
            <AgendaProbe />
          </HotkeysProvider>
          <ShellShortcutsBridge
            enableWorkspaceTabs
            hideQuickCapture={false}
            isDesktop
            isSettingsRoute={false}
            isTauriDesktop
            onNavigate={(to) => events.push(`nav:${to}`)}
            onNavigateRawPath={(raw) => events.push(`nav-raw:${raw}`)}
            onOpenQuickCapture={() => events.push("global:quick-capture")}
            onOpenShortcuts={() => events.push("shortcuts")}
            onSetSidebarCollapsed={() => events.push("sidebar")}
            onToggleCommandPalette={() => events.push("palette")}
            onToggleRightRail={() => events.push("rail")}
            onToggleSettingsModal={() => events.push("settings")}
            pathname="/inbox"
            searchStr=""
            sidebarCollapsed={false}
          />
        </>
      );
    }

    const handle = await renderWithApp(<BridgeWithAgendaAndSave />, {
      container: harness.container,
      hotkeyScopes: ["shell", "workspace"],
    });

    try {
      act(() => {
        harness!.document.body.dispatchEvent(
          new harness!.window.KeyboardEvent("keydown", { key: "c", bubbles: true }),
        );
      });
      expect(events).toEqual(["agenda:create"]);

      const modKey = { metaKey: true };
      const input = harness.document.createElement("input");
      harness.document.body.appendChild(input);
      input.focus();
      act(() => {
        input.dispatchEvent(
          new harness!.window.KeyboardEvent("keydown", { key: "w", ...modKey, bubbles: true, cancelable: true }),
        );
      });
      expect(useWorkspaceTabsStore.getState().tabs).toHaveLength(2);

      const saveEvent = new harness.window.KeyboardEvent("keydown", {
        key: "s",
        ...modKey,
        bubbles: true,
        cancelable: true,
      });
      act(() => {
        input.dispatchEvent(saveEvent);
      });
      expect(saveEvent.defaultPrevented).toBe(true);
      expect(events).toContain("save:flush");

      harness.document.body.focus();
      act(() => {
        harness!.document.body.dispatchEvent(
          new harness!.window.KeyboardEvent("keydown", { key: "w", ...modKey, bubbles: true, cancelable: true }),
        );
      });
      expect(useWorkspaceTabsStore.getState().tabs).toHaveLength(1);
    } finally {
      useWorkspaceTabsStore.getState().resetAll();
      await handle.unmount();
    }
  });

  it("never hijacks native browser $mod+w, $mod+Shift+T, or $mod+1..9 in Web browser mode", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    useWorkspaceTabsStore.setState({
      tabs: [
        { id: "t1", path: "/daily", title: "Daily", routeKind: "daily" },
        { id: "t2", path: "/inbox", title: "Inbox", routeKind: "inbox" },
      ],
      activeTabId: "t2",
      closedTabs: [{ id: "t3", path: "/graph", title: "Graph", routeKind: "graph" }],
    });
    const navigated: string[] = [];
    const modKey = { metaKey: true };

    const handle = await renderWithApp(
      <ShellShortcutsBridge
        enableWorkspaceTabs
        hideQuickCapture={false}
        isDesktop
        isSettingsRoute={false}
        isTauriDesktop={false}
        onNavigate={(to) => navigated.push(to)}
        onNavigateRawPath={(raw) => navigated.push(raw)}
        onOpenQuickCapture={() => {}}
        onOpenShortcuts={() => {}}
        onSetSidebarCollapsed={() => {}}
        onToggleCommandPalette={() => {}}
        onToggleRightRail={() => {}}
        onToggleSettingsModal={() => {}}
        pathname="/inbox"
        searchStr=""
        sidebarCollapsed={false}
      />,
      { container: harness.container, hotkeyScopes: ["shell", "workspace"] },
    );

    try {
      const closeEv = new harness.window.KeyboardEvent("keydown", {
        key: "w",
        ...modKey,
        bubbles: true,
        cancelable: true,
      });
      const reopenEv = new harness.window.KeyboardEvent("keydown", {
        key: "t",
        ...modKey,
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      });
      const switchEv = new harness.window.KeyboardEvent("keydown", {
        key: "1",
        ...modKey,
        bubbles: true,
        cancelable: true,
      });

      act(() => {
        harness!.window.dispatchEvent(closeEv);
        harness!.window.dispatchEvent(reopenEv);
        harness!.window.dispatchEvent(switchEv);
      });

      expect(closeEv.defaultPrevented).toBe(false);
      expect(reopenEv.defaultPrevented).toBe(false);
      expect(switchEv.defaultPrevented).toBe(false);
      expect(useWorkspaceTabsStore.getState().tabs).toHaveLength(2);
      expect(useWorkspaceTabsStore.getState().activeTabId).toBe("t2");
      expect(navigated).toEqual([]);
    } finally {
      useWorkspaceTabsStore.getState().resetAll();
      await handle.unmount();
    }
  });

  it("auto-detects Tauri runtime via __TAURI_INTERNALS__ for $mod+w when isTauriDesktop prop is omitted", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const origInternalsDesc = Object.getOwnPropertyDescriptor(globalThis, "__TAURI_INTERNALS__");
    Object.defineProperty(globalThis, "__TAURI_INTERNALS__", {
      configurable: true,
      writable: true,
      value: { invoke: () => Promise.resolve(null) },
    });
    useWorkspaceTabsStore.setState({
      tabs: [
        { id: "t1", path: "/daily", title: "Daily", routeKind: "daily" },
        { id: "t2", path: "/inbox", title: "Inbox", routeKind: "inbox" },
      ],
      activeTabId: "t2",
      closedTabs: [],
    });
    const modKey = { metaKey: true };
    const handle = await renderWithApp(
      <ShellShortcutsBridge
        enableWorkspaceTabs
        hideQuickCapture={false}
        isDesktop
        isSettingsRoute={false}
        onNavigate={() => {}}
        onNavigateRawPath={() => {}}
        onOpenQuickCapture={() => {}}
        onOpenShortcuts={() => {}}
        onSetSidebarCollapsed={() => {}}
        onToggleCommandPalette={() => {}}
        onToggleRightRail={() => {}}
        onToggleSettingsModal={() => {}}
        pathname="/inbox"
        searchStr=""
        sidebarCollapsed={false}
      />,
      { container: harness.container, hotkeyScopes: ["shell", "workspace"] },
    );
    try {
      const closeEv = new harness.window.KeyboardEvent("keydown", {
        key: "w",
        ...modKey,
        bubbles: true,
        cancelable: true,
      });
      act(() => {
        harness!.document.body.dispatchEvent(closeEv);
      });
      expect(closeEv.defaultPrevented).toBe(true);
      expect(useWorkspaceTabsStore.getState().tabs).toHaveLength(1);
    } finally {
      if (origInternalsDesc) {
        Object.defineProperty(globalThis, "__TAURI_INTERNALS__", origInternalsDesc);
      } else {
        delete (globalThis as Record<string, unknown>).__TAURI_INTERNALS__;
      }
      useWorkspaceTabsStore.getState().resetAll();
      await handle.unmount();
    }
  });

  it("subscribes useCommandPaletteActions to all WORKSPACE_NAV_ITEMS and all 15 SETTINGS_SECTION_REGISTRY entries", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    let capturedActionIds: string[] = [];
    let navigateCalls = 0;

    function ActionsHarness(): React.ReactElement {
      const { t } = useInkadeTranslation();
      const navigate = useNavigate();
      const wrappedNavigate = ((...args: Parameters<typeof navigate>) => {
        navigateCalls += 1;
        return navigate(...args);
      }) as typeof navigate;

      const { actions } = useCommandPaletteActions({
        t,
        navigate: wrappedNavigate,
        pathname: "/daily",
        effectiveTheme: "light",
        onToggleTheme: () => {},
        onNewDocument: () => {},
        onQuickCapture: () => {},
        onExportContextPack: () => {},
        onRequestDailySerendipity: () => {},
        todoQuickAddText: null,
        detectedClipUrl: null,
        parsedLive: parseSuperCommandQuery("", "2026-12-06"),
        defaultArticleSpace: makeTestSpace({ id: "spc_default" as never, name: "Default" }),
        activeSpaces: [makeTestSpace({ id: "spc_default" as never, name: "Default" })],
        waitingBindings: [],
        docById: new Map(),
        searchIsFetching: false,
        filteredSearchHitsCount: 0,
        filteredRecentDocsCount: 0,
        onCreateTodo: () => {},
        onCreateArticle: () => {},
        onExportZip: async () => {},
      });

      capturedActionIds = actions.map((a) => a.id);
      return <div data-count={String(actions.length)} />;
    }

    const rootRoute = createRootRoute({
      component: () => (
        <>
          <ActionsHarness />
          <Outlet />
        </>
      ),
    });
    const router = createRouter({
      routeTree: rootRoute,
      history: createMemoryHistory({ initialEntries: ["/daily"] }),
    });

    const handle = await renderWithApp(<RouterProvider router={router} />, {
      container: harness.container,
    });

    try {
      await waitForCondition(
        () => (capturedActionIds.length > 0 ? true : null),
        { label: "command actions populated" },
      );

      for (const navItem of WORKSPACE_NAV_ITEMS) {
        if (navItem.inCommandPalette) {
          expect(capturedActionIds).toContain(`go-${navItem.id}`);
        }
      }

      for (const section of SETTINGS_SECTION_REGISTRY) {
        expect(capturedActionIds).toContain(`go-settings-${section.id}`);
      }
      expect(SETTINGS_SECTION_REGISTRY.length).toBe(15);
      expect(capturedActionIds).toContain("go-settings-workspace");
      expect(capturedActionIds).toContain("go-settings-ai");
      expect(capturedActionIds).toContain("go-settings-sync");
      expect(capturedActionIds).toContain("go-settings-storage-data");
      expect(capturedActionIds).toContain("go-settings-account");
      expect(navigateCalls).toBe(0);
    } finally {
      await handle.unmount();
    }
  });

  it("resets SettingsModal active section on close without a redundant open useEffect", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    let closedByOnChange = false;
    let triggerReopen: ((section: SettingsSectionId) => void) | null = null;

    function ModalTestHost(): React.ReactElement {
      const [modalState, setModalState] = useState<{
        readonly open: boolean;
        readonly section: SettingsSectionId;
      }>({ open: true, section: "appearance" });

      triggerReopen = (section) => setModalState({ open: true, section });

      return (
        <SettingsModal
          initialSection={modalState.section}
          onOpenChange={(next) => {
            if (!next) closedByOnChange = true;
            setModalState((prev) => ({ ...prev, open: next }));
          }}
          open={modalState.open}
        />
      );
    }

    const rootRoute = createRootRoute({
      component: ModalTestHost,
    });
    const router = createRouter({
      routeTree: rootRoute,
      history: createMemoryHistory({ initialEntries: ["/daily"] }),
    });
    const handle = await renderWithApp(<RouterProvider router={router} />, {
      container: harness.container,
    });

    try {
      const dialog = await waitForCondition(
        () => harness!.document.body.querySelector('[role="dialog"]'),
        { label: "SettingsModal initial appearance section" },
      );

      // Select another section while open (`behavior`: "Behavior & Sidebar"), verify selection switches inside modal.
      const behaviorBtn = await waitForCondition(
        () =>
          Array.from(dialog.querySelectorAll("button")).find((btn) =>
            btn.textContent?.includes("Behavior & Sidebar"),
          ) ?? null,
        { label: "Behavior & Sidebar section nav button" },
      );
      act(() => {
        behaviorBtn.click();
      });
      await waitForCondition(
        () => (dialog.textContent?.includes("Sidebar Edge Hover-Peek") ? true : null),
        { label: "Behavior & Sidebar section rendered inside modal" },
      );

      // Close via modal close button (triggers handleOpenChange(false) -> resets selectedSection).
      const closeBtn = dialog.querySelector<HTMLButtonElement>('[aria-label="Close settings"]');
      expect(closeBtn).not.toBeNull();
      act(() => {
        closeBtn?.click();
      });
      expect(closedByOnChange).toBe(true);

      // Reopen with `initialSection="appearance"` and verify it opens cleanly on Appearance & Theme.
      act(() => {
        triggerReopen?.("appearance");
      });
      await waitForCondition(
        () =>
          harness!.document.body
            .querySelector('[role="dialog"]')
            ?.textContent?.includes("Surface Theme") ||
          harness!.document.body
            .querySelector('[role="dialog"]')
            ?.textContent?.includes("Appearance & Theme")
            ? true
            : null,
        { label: "SettingsModal reset cleanly to appearance section after reopen" },
      );
    } finally {
      await handle.unmount();
    }
  });
});
