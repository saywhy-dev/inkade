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

/**
 * Single tinykeys-backed global keyboard shortcut listener driven directly by
 * `WORKSPACE_SHORTCUT_SPECS` and `WORKSPACE_NAV_ITEMS`.
 */
export function ShellShortcutsBridge({
  pathname,
  searchStr,
  isDesktop,
  isSettingsRoute,
  enableWorkspaceTabs,
  hideQuickCapture,
  sidebarCollapsed,
  onSetSidebarCollapsed,
  onToggleCommandPalette,
  onToggleSettingsModal,
  onToggleRightRail,
  onOpenShortcuts,
  onOpenQuickCapture,
  onNavigate,
  onNavigateRawPath,
}: ShellShortcutsBridgeProps): React.ReactNode {
  useEffect(() => {
    const keymap: Record<string, (event: KeyboardEvent) => void> = {
      [resolveTinykeysBinding("cmd-k", "$mod+k")]: (event) => {
        if (isImeEvent(event)) return;
        event.preventDefault();
        onToggleCommandPalette();
      },
      [resolveTinykeysBinding("cmd-dot", "$mod+.")]: (event) => {
        if (isImeEvent(event) || isInsideOutlineEditor(event.target)) return;
        event.preventDefault();
        onToggleRightRail("inspector");
      },
      [resolveTinykeysBinding("toggle-sidebar", "$mod+Backslash")]: (event) => {
        if (isImeEvent(event)) return;
        event.preventDefault();
        onSetSidebarCollapsed(!sidebarCollapsed);
      },
      [resolveTinykeysBinding("open-settings", "$mod+Comma")]: (event) => {
        if (isImeEvent(event)) return;
        event.preventDefault();
        if (!isSettingsRoute) onToggleSettingsModal();
      },
      "$mod+Shift+j": (event) => {
        if (isImeEvent(event)) return;
        event.preventDefault();
        onToggleRightRail("ask");
      },
      [resolveTinykeysBinding("quick-capture", "c")]: (event) => {
        if (hideQuickCapture || !canRunChordShortcut(event)) return;
        if (event.metaKey || event.ctrlKey || event.altKey) return;
        event.preventDefault();
        onOpenQuickCapture();
      },
    };

    const handleOpenShortcuts = (event: KeyboardEvent): void => {
      if (!canRunChordShortcut(event)) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      event.preventDefault();
      onOpenShortcuts();
    };
    keymap["Shift+?"] = handleOpenShortcuts;
    keymap["?"] = handleOpenShortcuts;

    for (const item of WORKSPACE_NAV_ITEMS) {
      if (item.id === "settings" || !item.tinykeysBinding) continue;
      const targetRoute = WORKSPACE_NAV_ROUTE_MAP[item.id];
      keymap[item.tinykeysBinding] = (event) => {
        if (!canRunChordShortcut(event)) return;
        event.preventDefault();
        onNavigate(targetRoute);
      };
    }

    if (isDesktop && enableWorkspaceTabs) {
      keymap["$mod+w"] = (event) => {
        if (isImeEvent(event)) return;
        const store = useWorkspaceTabsStore.getState();
        if (store.tabs.length === 0) return;
        event.preventDefault();
        const currentFull = searchStr ? `${pathname}${searchStr}` : pathname;
        const next = store.closeTab();
        if (next && next.path !== currentFull) {
          onNavigateRawPath(next.path);
        }
      };
      keymap["$mod+Shift+t"] = (event) => {
        if (isImeEvent(event)) return;
        event.preventDefault();
        const restored = useWorkspaceTabsStore.getState().reopenLastClosedTab();
        if (restored) {
          onNavigateRawPath(restored.path);
        }
      };
      for (let tabNumber = 1; tabNumber <= 9; tabNumber += 1) {
        keymap[`$mod+${tabNumber}`] = (event) => {
          if (isImeEvent(event)) return;
          const store = useWorkspaceTabsStore.getState();
          if (store.tabs.length <= 1) return;
          event.preventDefault();
          const target = store.switchToTabIndex(tabNumber - 1);
          if (target) {
            onNavigateRawPath(target.path);
          }
        };
      }
    }

    return tinykeys(window, keymap);
  }, [
    enableWorkspaceTabs,
    hideQuickCapture,
    isDesktop,
    isSettingsRoute,
    onNavigate,
    onNavigateRawPath,
    onOpenQuickCapture,
    onOpenShortcuts,
    onSetSidebarCollapsed,
    onToggleCommandPalette,
    onToggleRightRail,
    onToggleSettingsModal,
    pathname,
    searchStr,
    sidebarCollapsed,
  ]);

  return null;
}
