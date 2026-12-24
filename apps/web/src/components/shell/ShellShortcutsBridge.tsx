import {
  DESKTOP_MENU_ACTION_EVENT,
  detectTauriRuntime,
  hideMainWindow,
  type DesktopMenuAction,
} from "@inkade/desktop/bridge";
import { t } from "@inkade/i18n";
import { HotkeysProvider, useAppHotkeys } from "@tanstack/react-hotkeys";
import { useRouter } from "@tanstack/react-router";
import { type ReactNode, useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { inkadeNotifier } from "../../features/shell/notifier.ts";
import {
  type AppHistoryRouter,
  getAppHistoryService,
} from "../../features/shell/app-history.ts";
import type { WorkspaceRightRailKind } from "../../features/shell/route-meta.ts";
import {
  clearUnsavedNavigationBlocker,
  getUnsavedNavigationBlocker,
} from "../../features/shell/workspace-shell-store.ts";
import {
  registerTabCloseDirtyResolver,
  useWorkspaceTabsStore,
} from "../../features/shell/workspace-tabs-store.ts";
import {
  flushActiveSaveHandlers,
  useInkadeHotkey,
} from "../../lib/shortcuts.ts";
import {
  WORKSPACE_NAV_ROUTE_MAP,
  type WorkspacePathNavigationOptions,
} from "./route-meta-resolver.ts";

export interface ShellShortcutsBridgeProps {
  readonly pathname: string;
  readonly searchStr: string;
  readonly isDesktop: boolean;
  readonly isTauriDesktop?: boolean | undefined;
  readonly isSettingsRoute: boolean;
  readonly enableWorkspaceTabs: boolean;
  readonly hideQuickCapture: boolean;
  readonly sidebarCollapsed: boolean;
  readonly onSetSidebarCollapsed: (collapsed: boolean) => void;
  readonly onToggleCommandPalette: () => void;
  readonly onToggleSettingsModal: () => void;
  readonly onToggleRightRail: (kind: WorkspaceRightRailKind) => void;
  readonly onOpenShortcuts: () => void;
  readonly onOpenQuickCapture: () => void;
  readonly onNavigate: (to: string) => void;
  readonly onNavigateRawPath: (
    rawPath: string,
    options?: WorkspacePathNavigationOptions,
  ) => void;
}

export function registerShellDirtyTabCloseGuard(): () => void {
  return registerTabCloseDirtyResolver(() => {
    const mainBlocker = getUnsavedNavigationBlocker("main-doc");
    const settingsBlocker = getUnsavedNavigationBlocker("settings");
    const blocker = mainBlocker.shouldBlock ? mainBlocker : settingsBlocker;
    const owner = blocker.owner ?? undefined;
    const onSaveAndLeave = blocker.options?.onSaveAndLeave;
    return {
      shouldBlock: blocker.shouldBlock,
      confirmMessage: blocker.confirmMessage,
      onSaveAndClose: onSaveAndLeave
        ? async () => {
            const ok = await Promise.resolve(onSaveAndLeave());
            if (ok && owner) clearUnsavedNavigationBlocker(owner);
            return ok;
          }
        : undefined,
      onDiscardAndClose: () => {
        blocker.options?.onDiscardAndLeave?.();
        if (owner) clearUnsavedNavigationBlocker(owner);
      },
    };
  });
}

function closeActiveTabOrHideWindow(params: {
  readonly tabsEnabled: boolean;
  readonly isTauriDesktop: boolean;
  readonly tauriRuntime: ReturnType<typeof detectTauriRuntime>;
  readonly pathname: string;
  readonly searchStr: string;
  readonly onNavigateRawPath: ShellShortcutsBridgeProps["onNavigateRawPath"];
}): boolean {
  const store = useWorkspaceTabsStore.getState();
  // reduceCloseTab always keeps a fallback /daily tab when closing the last tab,
  // so only tabCount > 1 closes a tab; <= 1 hides the desktop window to the tray.
  if (params.tabsEnabled && store.tabs.length > 1) {
    const currentFull = params.searchStr ? `${params.pathname}${params.searchStr}` : params.pathname;
    store.requestCloseTab(undefined, {
      currentPath: currentFull,
      onNavigatePath: (nextPath) => params.onNavigateRawPath(nextPath, { replace: true }),
    });
    return true;
  }
  if (params.isTauriDesktop) {
    void hideMainWindow(params.tauriRuntime).then(
      () => undefined,
      (error: unknown) => {
        inkadeNotifier.error(
          t("desktop.statusErrorPrefix", {
            message: error instanceof Error ? error.message : String(error),
          }),
        );
      },
    );
    return true;
  }
  return false;
}

function DesktopTabHotkeys({
  onNavigateRawPath,
}: Pick<ShellShortcutsBridgeProps, "onNavigateRawPath">): null {
  const appHotkeys = useAppHotkeys();

  const handleSwitchTab = (event: KeyboardEvent, index: number): void => {
    const store = useWorkspaceTabsStore.getState();
    if (store.tabs.length <= 1) return;
    event.preventDefault();
    const target = store.switchToTabIndex(index);
    if (target) onNavigateRawPath(target.path, { replace: true });
  };

  useInkadeHotkey(
    appHotkeys["tab-reopen"],
    (event) => {
      event.preventDefault();
      const restored = useWorkspaceTabsStore.getState().reopenLastClosedTab();
      if (restored) onNavigateRawPath(restored.path);
    },
    { guardMode: "none", ignoreWhenOverlayOpen: false, ignoreDefaultPrevented: false },
  );

  useInkadeHotkey(appHotkeys["tab-switch-1"], (e) => handleSwitchTab(e, 0), { guardMode: "none", ignoreWhenOverlayOpen: false, ignoreDefaultPrevented: false });
  useInkadeHotkey(appHotkeys["tab-switch-2"], (e) => handleSwitchTab(e, 1), { guardMode: "none", ignoreWhenOverlayOpen: false, ignoreDefaultPrevented: false });
  useInkadeHotkey(appHotkeys["tab-switch-3"], (e) => handleSwitchTab(e, 2), { guardMode: "none", ignoreWhenOverlayOpen: false, ignoreDefaultPrevented: false });
  useInkadeHotkey(appHotkeys["tab-switch-4"], (e) => handleSwitchTab(e, 3), { guardMode: "none", ignoreWhenOverlayOpen: false, ignoreDefaultPrevented: false });
  useInkadeHotkey(appHotkeys["tab-switch-5"], (e) => handleSwitchTab(e, 4), { guardMode: "none", ignoreWhenOverlayOpen: false, ignoreDefaultPrevented: false });
  useInkadeHotkey(appHotkeys["tab-switch-6"], (e) => handleSwitchTab(e, 5), { guardMode: "none", ignoreWhenOverlayOpen: false, ignoreDefaultPrevented: false });
  useInkadeHotkey(appHotkeys["tab-switch-7"], (e) => handleSwitchTab(e, 6), { guardMode: "none", ignoreWhenOverlayOpen: false, ignoreDefaultPrevented: false });
  useInkadeHotkey(appHotkeys["tab-switch-8"], (e) => handleSwitchTab(e, 7), { guardMode: "none", ignoreWhenOverlayOpen: false, ignoreDefaultPrevented: false });
  useInkadeHotkey(appHotkeys["tab-switch-9"], (e) => handleSwitchTab(e, 8), { guardMode: "none", ignoreWhenOverlayOpen: false, ignoreDefaultPrevented: false });

  return null;
}

export function ShellShortcutsBridge(props: ShellShortcutsBridgeProps): ReactNode {
  const router = useRouter({ warn: false }) as AppHistoryRouter | undefined;
  const appHotkeys = useAppHotkeys();
  const tauriRuntime = useMemo(() => detectTauriRuntime(), []);
  const isTauriDesktop = props.isTauriDesktop ?? tauriRuntime !== null;
  const tabsEnabled = isTauriDesktop && props.isDesktop && props.enableWorkspaceTabs;
  const latestPropsRef = useRef(props);
  const lastTabCloseRef = useRef<{ readonly source: "menu" | "hotkey"; readonly at: number } | null>(null);
  useLayoutEffect(() => {
    latestPropsRef.current = props;
  });

  const runDeduplicatedTabCloseOrHide = (
    source: "menu" | "hotkey",
    params: Parameters<typeof closeActiveTabOrHideWindow>[0],
  ): boolean => {
    const now = Date.now();
    const prev = lastTabCloseRef.current;
    if (prev && prev.source !== source && now - prev.at < 120) return true;
    const handled = closeActiveTabOrHideWindow(params);
    if (handled) lastTabCloseRef.current = { source, at: now };
    return handled;
  };

  useEffect(() => registerShellDirtyTabCloseGuard(), []);

  useEffect(() => {
    if (!isTauriDesktop || !tauriRuntime?.listen) return;
    let disposed = false;
    let unlisten: (() => void) | null = null;

    const handleMenuAction = (payload: unknown): void => {
      if (disposed || typeof payload !== "string") return;
      const action = payload as DesktopMenuAction;
      const current = latestPropsRef.current;
      switch (action) {
        case "open-settings":
          if (!current.isSettingsRoute) current.onToggleSettingsModal();
          return;
        case "command-palette":
          current.onToggleCommandPalette();
          return;
        case "toggle-sidebar":
          current.onSetSidebarCollapsed(!current.sidebarCollapsed);
          return;
        case "close-tab-or-window":
          runDeduplicatedTabCloseOrHide("menu", {
            tabsEnabled: isTauriDesktop && current.isDesktop && current.enableWorkspaceTabs,
            isTauriDesktop,
            tauriRuntime,
            pathname: current.pathname,
            searchStr: current.searchStr,
            onNavigateRawPath: current.onNavigateRawPath,
          });
          return;
      }
    };

    void Promise.resolve(tauriRuntime.listen(DESKTOP_MENU_ACTION_EVENT, handleMenuAction)).then(
      (fn) => {
        if (disposed) fn();
        else unlisten = fn;
      },
      (error: unknown) => {
        if (!disposed) {
          inkadeNotifier.error(
            t("desktop.statusErrorPrefix", {
              message: error instanceof Error ? error.message : String(error),
            }),
          );
        }
      },
    );

    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [isTauriDesktop, tauriRuntime]);

  // Single Mod+W registration for Tauri desktop: closes active tab when >1 tabs exist,
  // otherwise hides the main window to the tray (never hijacks browser Cmd/Ctrl+W on Web).
  useInkadeHotkey(
    appHotkeys["tab-close"],
    (event) => {
      const handled = runDeduplicatedTabCloseOrHide("hotkey", {
        tabsEnabled,
        isTauriDesktop,
        tauriRuntime,
        pathname: props.pathname,
        searchStr: props.searchStr,
        onNavigateRawPath: props.onNavigateRawPath,
      });
      if (handled) event.preventDefault();
    },
    { enabled: isTauriDesktop, guardMode: "editable", ignoreWhenOverlayOpen: false, ignoreDefaultPrevented: false },
  );

  // Always-on shell shortcuts (`scope: "shell"`)
  useInkadeHotkey(
    appHotkeys["cmd-k"],
    (event) => {
      event.preventDefault();
      props.onToggleCommandPalette();
    },
    { guardMode: "none", ignoreWhenOverlayOpen: false, ignoreDefaultPrevented: false },
  );
  useInkadeHotkey(
    appHotkeys["cmd-dot"],
    (event) => {
      event.preventDefault();
      props.onToggleRightRail("inspector");
    },
    { guardMode: "outline-safe", ignoreWhenOverlayOpen: false, ignoreDefaultPrevented: false },
  );
  useInkadeHotkey(
    appHotkeys["toggle-sidebar"],
    (event) => {
      event.preventDefault();
      props.onSetSidebarCollapsed(!props.sidebarCollapsed);
    },
    { guardMode: "none", ignoreWhenOverlayOpen: false, ignoreDefaultPrevented: false },
  );
  useInkadeHotkey(
    appHotkeys["open-settings"],
    (event) => {
      event.preventDefault();
      if (!props.isSettingsRoute) props.onToggleSettingsModal();
    },
    { guardMode: "none", ignoreWhenOverlayOpen: false, ignoreDefaultPrevented: false },
  );
  useInkadeHotkey(
    appHotkeys["editor-save"],
    (event) => {
      event.preventDefault();
      flushActiveSaveHandlers();
    },
    { guardMode: "none", ignoreWhenOverlayOpen: false, ignoreDefaultPrevented: false },
  );
  useInkadeHotkey(
    appHotkeys["open-shortcuts"],
    (event) => {
      event.preventDefault();
      props.onOpenShortcuts();
    },
    { guardMode: "none", ignoreWhenOverlayOpen: false, ignoreDefaultPrevented: false },
  );

  // History (`scope: "workspace"`, yields inside text-editable incl. readonly/checkbox/ProseMirror)
  const handleBack = (event: KeyboardEvent): void => {
    event.preventDefault();
    getAppHistoryService(router)?.goBack();
  };
  const handleForward = (event: KeyboardEvent): void => {
    event.preventDefault();
    getAppHistoryService(router)?.goForward();
  };
  useInkadeHotkey(appHotkeys["history-back"], handleBack, { guardMode: "text-editable", ignoreWhenOverlayOpen: true, ignoreDefaultPrevented: true });
  useInkadeHotkey(appHotkeys["history-back-alt"], handleBack, { guardMode: "text-editable", ignoreWhenOverlayOpen: true, ignoreDefaultPrevented: true });
  useInkadeHotkey(appHotkeys["history-forward"], handleForward, { guardMode: "text-editable", ignoreWhenOverlayOpen: true, ignoreDefaultPrevented: true });
  useInkadeHotkey(appHotkeys["history-forward-alt"], handleForward, { guardMode: "text-editable", ignoreWhenOverlayOpen: true, ignoreDefaultPrevented: true });

  // Single-key & sequence workspace shortcuts (`scope: "workspace"`)
  useInkadeHotkey(
    appHotkeys["quick-capture"],
    (event) => {
      if (props.hideQuickCapture) return;
      event.preventDefault();
      props.onOpenQuickCapture();
    },
    { guardMode: "editable", ignoreWhenOverlayOpen: true, ignoreDefaultPrevented: true },
  );
  useInkadeHotkey(
    appHotkeys["open-shortcuts-help"],
    (event) => {
      event.preventDefault();
      props.onOpenShortcuts();
    },
    { guardMode: "editable", ignoreWhenOverlayOpen: true, ignoreDefaultPrevented: true },
  );
  useInkadeHotkey(appHotkeys["go-daily"], (e) => { e.preventDefault(); props.onNavigate(WORKSPACE_NAV_ROUTE_MAP.daily); }, { guardMode: "editable", ignoreWhenOverlayOpen: true, ignoreDefaultPrevented: true });
  useInkadeHotkey(appHotkeys["go-inbox"], (e) => { e.preventDefault(); props.onNavigate(WORKSPACE_NAV_ROUTE_MAP.inbox); }, { guardMode: "editable", ignoreWhenOverlayOpen: true, ignoreDefaultPrevented: true });
  useInkadeHotkey(appHotkeys["go-tasks"], (e) => { e.preventDefault(); props.onNavigate(WORKSPACE_NAV_ROUTE_MAP.tasks); }, { guardMode: "editable", ignoreWhenOverlayOpen: true, ignoreDefaultPrevented: true });
  useInkadeHotkey(appHotkeys["go-projects"], (e) => { e.preventDefault(); props.onNavigate(WORKSPACE_NAV_ROUTE_MAP.projects); }, { guardMode: "editable", ignoreWhenOverlayOpen: true, ignoreDefaultPrevented: true });
  useInkadeHotkey(appHotkeys["go-library"], (e) => { e.preventDefault(); props.onNavigate(WORKSPACE_NAV_ROUTE_MAP.library); }, { guardMode: "editable", ignoreWhenOverlayOpen: true, ignoreDefaultPrevented: true });
  useInkadeHotkey(appHotkeys["go-graph"], (e) => { e.preventDefault(); props.onNavigate(WORKSPACE_NAV_ROUTE_MAP.graph); }, { guardMode: "editable", ignoreWhenOverlayOpen: true, ignoreDefaultPrevented: true });

  return (
    <HotkeysProvider enabled={tabsEnabled} scope="shell-tabs">
      <DesktopTabHotkeys onNavigateRawPath={props.onNavigateRawPath} />
    </HotkeysProvider>
  );
}
