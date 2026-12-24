import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import {
  DEFAULT_QUICK_CAPTURE_SHORTCUT,
  DESKTOP_MENU_ACTION_EVENT,
  DESKTOP_SHORTCUT_CONFLICT_EVENT,
  type TauriRuntimeBridge,
} from "@inkade/desktop/bridge";
import { act } from "react";
import { ShellShortcutsBridge } from "../../components/shell/ShellShortcutsBridge.tsx";
import { useWorkspaceTabsStore } from "../shell/workspace-tabs-store.ts";
import { installWebDomHarness, waitForCondition, type WebDomHarness } from "../../test-utils/dom-harness.ts";
import { renderWithApp } from "../../test-utils/render-with-app.tsx";
import { QuickCaptureShortcutRow } from "./DesktopModePanels.tsx";
import {
  QUICK_CAPTURE_SHORTCUT_STORAGE_KEY,
  applyAndPersistQuickCaptureShortcut,
  resetDesktopShortcutStoreForTests,
  useDesktopShortcutRuntime,
} from "./desktop-shortcut-runtime.ts";

function setInputValue(input: HTMLInputElement, value: string): void {
  const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value");
  descriptor?.set?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.dispatchEvent(new Event("change", { bubbles: true }));
}

function createEventRuntime(
  handlers: {
    readonly invoke?: (command: string, args?: Record<string, unknown>) => Promise<unknown>;
  } = {},
): {
  readonly runtime: TauriRuntimeBridge;
  readonly invoked: Array<{ readonly command: string; readonly args?: Record<string, unknown> | undefined }>;
  readonly emit: (event: string, payload: unknown) => void;
} {
  const listeners = new Map<string, Set<(payload: unknown) => void>>();
  const invoked: Array<{ readonly command: string; readonly args?: Record<string, unknown> | undefined }> = [];
  const runtime: TauriRuntimeBridge = {
    invoke<T>(command: string, args?: Record<string, unknown>): Promise<T> {
      invoked.push({ command, args });
      if (handlers.invoke) {
        return handlers.invoke(command, args) as Promise<T>;
      }
      return Promise.resolve(undefined as T);
    },
    listen(event, callback) {
      let set = listeners.get(event);
      if (!set) {
        set = new Set();
        listeners.set(event, set);
      }
      set.add(callback);
      return Promise.resolve(() => {
        set?.delete(callback);
      });
    },
  };
  return {
    runtime,
    invoked,
    emit(event, payload) {
      for (const cb of listeners.get(event) ?? []) cb(payload);
    },
  };
}

describe("desktop shortcut runtime & native menu actions", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    useWorkspaceTabsStore.getState().resetAll();
    resetDesktopShortcutStoreForTests();
    harness?.cleanup();
    harness = null;
  });

  it("persists shortcut updates, surfaces conflicts with actionable recovery toast, and allows switching in QuickCaptureShortcutRow", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    let openedSettings = 0;
    const mock = createEventRuntime({
      invoke: (cmd, args) => {
        if (cmd === "get_quick_capture_shortcut_status") {
          return Promise.resolve({
            activeShortcut: "",
            configuredShortcut: DEFAULT_QUICK_CAPTURE_SHORTCUT,
            conflictError: "already registered by OS",
          });
        }
        if (cmd === "register_quick_capture_shortcut") {
          if (args?.["accelerator"] === "CommandOrControl+Shift+I") {
            return Promise.resolve(null);
          }
          return Promise.reject(new Error("hotkey busy"));
        }
        return Promise.resolve(null);
      },
    });

    function RuntimeHost(): React.ReactElement {
      useDesktopShortcutRuntime({
        runtime: mock.runtime,
        onOpenSettings: () => {
          openedSettings += 1;
        },
      });
      return <QuickCaptureShortcutRow runtime={mock.runtime} />;
    }

    const handle = await renderWithApp(<RuntimeHost />, { container: harness.container });
    try {
      const conflictCallout = await waitForCondition(
        () => harness!.container.querySelector('[data-testid="desktop-shortcut-conflict-callout"]'),
        { label: "shortcut conflict callout" },
      );
      expect(conflictCallout.textContent).toContain("already registered by OS");

      const toastBtn = await waitForCondition(
        () =>
          Array.from(harness!.document.body.querySelectorAll<HTMLButtonElement>("button")).find(
            (btn) => btn.textContent?.includes("Open settings"),
          ) ?? null,
        { label: "conflict toast open settings action" },
      );
      act(() => {
        toastBtn.click();
      });
      expect(openedSettings).toBe(1);

      const input = harness.container.querySelector<HTMLInputElement>(
        '[data-testid="desktop-shortcut-custom-input"]',
      );
      expect(input).not.toBeNull();
      act(() => {
        setInputValue(input!, "CommandOrControl+Shift+I");
      });
      const applyBtn = harness.container.querySelector<HTMLButtonElement>(
        '[data-testid="desktop-shortcut-apply-btn"]',
      );
      expect(applyBtn).not.toBeNull();
      await act(async () => {
        applyBtn!.click();
        await Promise.resolve();
      });

      await waitForCondition(
        () =>
          harness!.container
            .querySelector('[data-testid="desktop-shortcut-active-badge"]')
            ?.textContent?.includes("CommandOrControl+Shift+I") ?? false,
        { label: "active shortcut badge updated" },
      );
      expect(harness.window.localStorage.getItem(QUICK_CAPTURE_SHORTCUT_STORAGE_KEY)).toBe(
        "CommandOrControl+Shift+I",
      );
      expect(
        harness.container.querySelector('[data-testid="desktop-shortcut-conflict-callout"]'),
      ).toBeNull();

      // Emit a live shortcut conflict event from Rust and verify warning returns
      act(() => {
        mock.emit(DESKTOP_SHORTCUT_CONFLICT_EVENT, {
          accelerator: "CommandOrControl+Alt+Space",
          error: "OS denied",
        });
      });
      await waitForCondition(
        () =>
          harness!.container
            .querySelector('[data-testid="desktop-shortcut-conflict-callout"]')
            ?.textContent?.includes("OS denied") ?? false,
        { label: "live conflict event reflected" },
      );

      const invalid = await applyAndPersistQuickCaptureShortcut("invalid", mock.runtime);
      expect(invalid.ok).toBe(false);
    } finally {
      await handle.unmount();
    }
  });

  it("routes macOS native menu events through ShellShortcutsBridge and hides main window on Cmd+W when no tabs remain", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const g = globalThis as Record<string, unknown>;
    const prevInternals = Object.getOwnPropertyDescriptor(globalThis, "__TAURI_INTERNALS__");
    const prevEventInternals = Object.getOwnPropertyDescriptor(
      globalThis,
      "__TAURI_EVENT_PLUGIN_INTERNALS__",
    );
    const callbacks = new Map<number, (eventData: unknown) => void>();
    const handlerByEvent = new Map<string, number>();
    const invokes: string[] = [];
    let nextCb = 10;

    g["__TAURI_INTERNALS__"] = {
      invoke: (cmd: string, args?: Record<string, unknown>) => {
        invokes.push(cmd);
        if (cmd === "plugin:event|listen" && typeof args?.["event"] === "string" && typeof args?.["handler"] === "number") {
          handlerByEvent.set(args["event"], args["handler"]);
          return Promise.resolve(1);
        }
        return Promise.resolve(null);
      },
      transformCallback: (cb: (eventData: unknown) => void) => {
        const id = nextCb;
        nextCb += 1;
        callbacks.set(id, cb);
        return id;
      },
      unregisterCallback: (id: number) => {
        callbacks.delete(id);
      },
    };
    g["__TAURI_EVENT_PLUGIN_INTERNALS__"] = {
      unregisterListener: () => undefined,
    };

    const actions: string[] = [];
    useWorkspaceTabsStore.setState({
      tabs: [
        { id: "t1", path: "/daily", title: "Daily", routeKind: "daily" },
        { id: "t2", path: "/inbox", title: "Inbox", routeKind: "inbox" },
      ],
      activeTabId: "t2",
      closedTabs: [],
    });

    const handle = await renderWithApp(
      <ShellShortcutsBridge
        enableWorkspaceTabs
        hideQuickCapture={false}
        isDesktop
        isSettingsRoute={false}
        isTauriDesktop
        onNavigate={() => undefined}
        onNavigateRawPath={() => undefined}
        onOpenQuickCapture={() => undefined}
        onOpenShortcuts={() => undefined}
        onSetSidebarCollapsed={(collapsed) => actions.push(`sidebar:${String(collapsed)}`)}
        onToggleCommandPalette={() => actions.push("palette")}
        onToggleRightRail={() => undefined}
        onToggleSettingsModal={() => actions.push("settings")}
        pathname="/daily"
        searchStr=""
        sidebarCollapsed={false}
      />,
      { container: harness.container, hotkeyScopes: ["shell", "workspace"] },
    );

    try {
      await waitForCondition(
        () => handlerByEvent.has(DESKTOP_MENU_ACTION_EVENT),
        { label: "menu action listener registered" },
      );
      const emitMenu = (payload: string): void => {
        const id = handlerByEvent.get(DESKTOP_MENU_ACTION_EVENT);
        if (id !== undefined) {
          callbacks.get(id)?.({ event: DESKTOP_MENU_ACTION_EVENT, id: 1, payload });
        }
      };

      act(() => {
        emitMenu("open-settings");
        emitMenu("command-palette");
        emitMenu("toggle-sidebar");
      });
      expect(actions).toEqual(["settings", "palette", "sidebar:true"]);

      // First close-tab-or-window closes the active tab without hiding main window
      act(() => {
        emitMenu("close-tab-or-window");
      });
      expect(useWorkspaceTabsStore.getState().tabs).toHaveLength(1);
      expect(invokes.includes("hide_main_window")).toBe(false);

      // Second close-tab-or-window with only 1 tab left hides main window to tray
      act(() => {
        emitMenu("close-tab-or-window");
      });
      expect(invokes.includes("hide_main_window")).toBe(true);
    } finally {
      if (prevInternals) Object.defineProperty(globalThis, "__TAURI_INTERNALS__", prevInternals);
      else delete g["__TAURI_INTERNALS__"];
      if (prevEventInternals) {
        Object.defineProperty(globalThis, "__TAURI_EVENT_PLUGIN_INTERNALS__", prevEventInternals);
      } else {
        delete g["__TAURI_EVENT_PLUGIN_INTERNALS__"];
      }
      await handle.unmount();
    }
  });
});
