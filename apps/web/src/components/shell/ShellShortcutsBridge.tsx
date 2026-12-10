import type React from "react";
import { useEffect } from "react";
import { tinykeys } from "tinykeys";
import type { WorkspaceRightRailKind } from "../../features/shell/route-meta.ts";
import {
  WORKSPACE_NAV_ITEMS,
  WORKSPACE_SHORTCUT_SPECS,
} from "../../features/shell/workspace-commands.ts";
import { useWorkspaceTabsStore } from "../../features/shell/workspace-tabs-store.ts";
import {
  hasActiveOverlayInDom,
  isEditableEventTarget,
  isImeEvent,
  isInsideOutlineEditor,
} from "../../lib/shortcuts.ts";
import { WORKSPACE_NAV_ROUTE_MAP } from "./route-meta-resolver.ts";

export interface ShellShortcutsBridgeProps {
  readonly pathname: string;
  readonly searchStr: string;
  readonly isDesktop: boolean;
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
  readonly onNavigateRawPath: (rawPath: string) => void;
}

const TINYKEYS_BY_SPEC_ID = new Map(
  WORKSPACE_SHORTCUT_SPECS.flatMap((spec) =>
    spec.tinykeysBinding ? ([[spec.id, spec.tinykeysBinding]] as const) : [],
  ),
);

function resolveTinykeysBinding(specId: string, fallback: string): string {
  return TINYKEYS_BY_SPEC_ID.get(specId) ?? fallback;
}

function canRunChordShortcut(event: KeyboardEvent): boolean {
  return (
    !event.defaultPrevented &&
    !hasActiveOverlayInDom() &&
    !isImeEvent(event) &&
    !isEditableEventTarget(event.target)
  );
}

function registerWorkspaceTabShortcuts(
  keymap: Record<string, (event: KeyboardEvent) => void>,
  pathname: string,
  searchStr: string,
  onNavigateRawPath: (rawPath: string) => void,
): void {
  keymap["$mod+w"] = (event) => {
    if (isImeEvent(event)) return;
    const store = useWorkspaceTabsStore.getState();
    if (store.tabs.length === 0) return;
    event.preventDefault();
    const currentFull = searchStr ? `${pathname}${searchStr}` : pathname;
    const next = store.closeTab();
    if (next && next.path !== currentFull) onNavigateRawPath(next.path);
  };
  keymap["$mod+Shift+t"] = (event) => {
    if (isImeEvent(event)) return;
    event.preventDefault();
    const restored = useWorkspaceTabsStore.getState().reopenLastClosedTab();
    if (restored) onNavigateRawPath(restored.path);
  };
  for (let tabNumber = 1; tabNumber <= 9; tabNumber += 1) {
    keymap[`$mod+${tabNumber}`] = (event) => {
      if (isImeEvent(event)) return;
      const store = useWorkspaceTabsStore.getState();
      if (store.tabs.length <= 1) return;
      event.preventDefault();
      const target = store.switchToTabIndex(tabNumber - 1);
      if (target) onNavigateRawPath(target.path);
    };
  }
}

function buildShellShortcutKeymap(
  props: ShellShortcutsBridgeProps,
): Record<string, (event: KeyboardEvent) => void> {
  const keymap: Record<string, (event: KeyboardEvent) => void> = {
    [resolveTinykeysBinding("cmd-k", "$mod+k")]: (event) => {
      if (isImeEvent(event)) return;
      event.preventDefault();
      props.onToggleCommandPalette();
    },
    [resolveTinykeysBinding("cmd-dot", "$mod+.")]: (event) => {
      if (isImeEvent(event) || isInsideOutlineEditor(event.target)) return;
      event.preventDefault();
      props.onToggleRightRail("inspector");
    },
    [resolveTinykeysBinding("toggle-sidebar", "$mod+Backslash")]: (event) => {
      if (isImeEvent(event)) return;
      event.preventDefault();
      props.onSetSidebarCollapsed(!props.sidebarCollapsed);
    },
    [resolveTinykeysBinding("open-settings", "$mod+Comma")]: (event) => {
      if (isImeEvent(event)) return;
      event.preventDefault();
      if (!props.isSettingsRoute) props.onToggleSettingsModal();
    },
    "$mod+Shift+j": (event) => {
      if (isImeEvent(event)) return;
      event.preventDefault();
      props.onToggleRightRail("ask");
    },
    [resolveTinykeysBinding("quick-capture", "c")]: (event) => {
      if (props.hideQuickCapture || !canRunChordShortcut(event)) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      event.preventDefault();
      props.onOpenQuickCapture();
    },
  };
  const handleOpenShortcuts = (event: KeyboardEvent): void => {
    if (!canRunChordShortcut(event)) return;
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    event.preventDefault();
    props.onOpenShortcuts();
  };
  keymap["Shift+?"] = handleOpenShortcuts;
  keymap["?"] = handleOpenShortcuts;
  keymap["$mod+Slash"] = (event) => {
    if (isImeEvent(event)) return;
    event.preventDefault();
    props.onOpenShortcuts();
  };
  for (const item of WORKSPACE_NAV_ITEMS) {
    if (item.id === "settings" || !item.tinykeysBinding) continue;
    const targetRoute = WORKSPACE_NAV_ROUTE_MAP[item.id];
    keymap[item.tinykeysBinding] = (event) => {
      if (!canRunChordShortcut(event)) return;
      event.preventDefault();
      props.onNavigate(targetRoute);
    };
  }
  if (props.isDesktop && props.enableWorkspaceTabs) {
    registerWorkspaceTabShortcuts(keymap, props.pathname, props.searchStr, props.onNavigateRawPath);
  }
  return keymap;
}

export function ShellShortcutsBridge(props: ShellShortcutsBridgeProps): React.ReactNode {
  const {
    enableWorkspaceTabs, hideQuickCapture, isDesktop, isSettingsRoute, onNavigate, onNavigateRawPath,
    onOpenQuickCapture, onOpenShortcuts, onSetSidebarCollapsed, onToggleCommandPalette,
    onToggleRightRail, onToggleSettingsModal, pathname, searchStr, sidebarCollapsed,
  } = props;

  useEffect(() => {
    const keymap = buildShellShortcutKeymap({
      enableWorkspaceTabs, hideQuickCapture, isDesktop, isSettingsRoute, onNavigate, onNavigateRawPath,
      onOpenQuickCapture, onOpenShortcuts, onSetSidebarCollapsed, onToggleCommandPalette,
      onToggleRightRail, onToggleSettingsModal, pathname, searchStr, sidebarCollapsed,
    });
    return tinykeys(window, keymap);
  }, [
    enableWorkspaceTabs, hideQuickCapture, isDesktop, isSettingsRoute, onNavigate, onNavigateRawPath,
    onOpenQuickCapture, onOpenShortcuts, onSetSidebarCollapsed, onToggleCommandPalette,
    onToggleRightRail, onToggleSettingsModal, pathname, searchStr, sidebarCollapsed,
  ]);

  return null;
}
