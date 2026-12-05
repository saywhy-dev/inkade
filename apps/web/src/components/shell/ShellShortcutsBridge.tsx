import type { WorkspaceRightRailKind } from "../../features/shell/route-meta.ts";
import {
  hasActiveOverlayInDom,
  isEditableEventTarget,
  isImeEvent,
  isInsideOutlineEditor,
} from "../../lib/shortcuts.ts";
import { useWorkspaceTabsStore } from "../../features/shell/workspace-tabs-store.ts";
import type React from "react";
import { useCallback, useEffect } from "react";
import { tinykeys } from "tinykeys";
import { useEventListener } from "usehooks-ts";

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
    return tinykeys(window, {
      "$mod+k": (e) => {
        if (!isImeEvent(e)) {
          e.preventDefault();
          onToggleCommandPalette();
        }
      },
      "$mod+.": (e) => {
        if (!isImeEvent(e) && !isInsideOutlineEditor(e.target)) {
          e.preventDefault();
          onToggleRightRail("inspector");
        }
      },
      "$mod+Backslash": (e) => {
        if (!isImeEvent(e)) {
          e.preventDefault();
          onSetSidebarCollapsed(!sidebarCollapsed);
        }
      },
      "$mod+Comma": (e) => {
        if (!isImeEvent(e)) {
          e.preventDefault();
          if (!isSettingsRoute) onToggleSettingsModal();
        }
      },
      "g d": (e) => {
        if (!e.defaultPrevented && !hasActiveOverlayInDom() && !isImeEvent(e) && !isEditableEventTarget(e.target)) {
          e.preventDefault();
          onNavigate("/daily");
        }
      },
      "g i": (e) => {
        if (!e.defaultPrevented && !hasActiveOverlayInDom() && !isImeEvent(e) && !isEditableEventTarget(e.target)) {
          e.preventDefault();
          onNavigate("/inbox");
        }
      },
      "g l": (e) => {
        if (!e.defaultPrevented && !hasActiveOverlayInDom() && !isImeEvent(e) && !isEditableEventTarget(e.target)) {
          e.preventDefault();
          onNavigate("/library");
        }
      },
      "g g": (e) => {
        if (!e.defaultPrevented && !hasActiveOverlayInDom() && !isImeEvent(e) && !isEditableEventTarget(e.target)) {
          e.preventDefault();
          onNavigate("/graph");
        }
      },
      "g t": (e) => {
        if (!e.defaultPrevented && !hasActiveOverlayInDom() && !isImeEvent(e) && !isEditableEventTarget(e.target)) {
          e.preventDefault();
          onNavigate("/threads");
        }
      },
      "g k": (e) => {
        if (!e.defaultPrevented && !hasActiveOverlayInDom() && !isImeEvent(e) && !isEditableEventTarget(e.target)) {
          e.preventDefault();
          onNavigate("/tasks");
        }
      },
      "g a": (e) => {
        if (!e.defaultPrevented && !hasActiveOverlayInDom() && !isImeEvent(e) && !isEditableEventTarget(e.target)) {
          e.preventDefault();
          onNavigate("/ask");
        }
      },
      "g c": (e) => {
        if (!e.defaultPrevented && !hasActiveOverlayInDom() && !isImeEvent(e) && !isEditableEventTarget(e.target)) {
          e.preventDefault();
          onNavigate("/connect");
        }
      },
      c: (e) => {
        if (
          hideQuickCapture ||
          e.defaultPrevented ||
          hasActiveOverlayInDom() ||
          isImeEvent(e) ||
          isEditableEventTarget(e.target) ||
          e.metaKey ||
          e.ctrlKey ||
          e.altKey
        ) {
          return;
        }
        e.preventDefault();
        onOpenQuickCapture();
      },
    });
  }, [
    hideQuickCapture,
    isSettingsRoute,
    onNavigate,
    onOpenQuickCapture,
    onSetSidebarCollapsed,
    onToggleCommandPalette,
    onToggleRightRail,
    onToggleSettingsModal,
    sidebarCollapsed,
  ]);

  const onGlobalShortcut = useCallback(
    (e: KeyboardEvent) => {
      if (isImeEvent(e)) {
        return;
      }
      if ((e.metaKey || e.ctrlKey) && isDesktop && enableWorkspaceTabs) {
        const keyLower = e.key.toLowerCase();
        if (!e.shiftKey && !e.altKey && keyLower === "w") {
          const store = useWorkspaceTabsStore.getState();
          if (store.tabs.length > 0) {
            e.preventDefault();
            const currentFull = searchStr ? `${pathname}${searchStr}` : pathname;
            const next = store.closeTab();
            if (next && next.path !== currentFull) {
              onNavigateRawPath(next.path);
            }
            return;
          }
        }
        if (e.shiftKey && !e.altKey && keyLower === "t") {
          e.preventDefault();
          const restored = useWorkspaceTabsStore.getState().reopenLastClosedTab();
          if (restored) {
            onNavigateRawPath(restored.path);
          }
          return;
        }
        if (!e.shiftKey && !e.altKey && /^[1-9]$/.test(e.key)) {
          const store = useWorkspaceTabsStore.getState();
          const idx = Number(e.key) - 1;
          if (store.tabs.length > 1) {
            e.preventDefault();
            const target = store.switchToTabIndex(idx);
            if (target) {
              onNavigateRawPath(target.path);
            }
            return;
          }
        }
      }
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && !e.altKey && e.key.toLowerCase() === "j") {
        e.preventDefault();
        onToggleRightRail("ask");
        return;
      }
      if (
        e.defaultPrevented ||
        hasActiveOverlayInDom() ||
        isEditableEventTarget(e.target) ||
        e.metaKey ||
        e.ctrlKey ||
        e.altKey
      ) {
        return;
      }
      if (e.key === "?") {
        e.preventDefault();
        onOpenShortcuts();
      }
    },
    [
      enableWorkspaceTabs,
      isDesktop,
      onNavigateRawPath,
      onOpenShortcuts,
      onToggleRightRail,
      pathname,
      searchStr,
    ],
  );

  useEventListener("keydown", onGlobalShortcut);

  return null;
}
