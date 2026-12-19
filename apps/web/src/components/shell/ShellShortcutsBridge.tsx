import { detectTauriRuntime } from "@inkade/desktop/bridge";
import { HotkeysProvider, useAppHotkeys } from "@tanstack/react-hotkeys";
import { useRouter } from "@tanstack/react-router";
import { type ReactNode, useEffect } from "react";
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

function DesktopTabHotkeys({
  pathname,
  searchStr,
  onNavigateRawPath,
}: Pick<ShellShortcutsBridgeProps, "pathname" | "searchStr" | "onNavigateRawPath">): null {
  const appHotkeys = useAppHotkeys();

  const handleSwitchTab = (event: KeyboardEvent, index: number): void => {
    const store = useWorkspaceTabsStore.getState();
    if (store.tabs.length <= 1) return;
    event.preventDefault();
    const target = store.switchToTabIndex(index);
    if (target) onNavigateRawPath(target.path, { replace: true });
  };

  useInkadeHotkey(
    appHotkeys["tab-close"],
    (event) => {
      const store = useWorkspaceTabsStore.getState();
      if (store.tabs.length === 0) return;
      event.preventDefault();
      const currentFull = searchStr ? `${pathname}${searchStr}` : pathname;
      store.requestCloseTab(undefined, {
        currentPath: currentFull,
        onNavigatePath: (nextPath) => onNavigateRawPath(nextPath, { replace: true }),
      });
    },
    { guardMode: "editable", ignoreWhenOverlayOpen: false, ignoreDefaultPrevented: false },
  );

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
  const isTauriDesktop = props.isTauriDesktop ?? detectTauriRuntime() !== null;
  const tabsEnabled = isTauriDesktop && props.isDesktop && props.enableWorkspaceTabs;

  useEffect(() => registerShellDirtyTabCloseGuard(), []);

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
      <DesktopTabHotkeys
        onNavigateRawPath={props.onNavigateRawPath}
        pathname={props.pathname}
        searchStr={props.searchStr}
      />
    </HotkeysProvider>
  );
}
