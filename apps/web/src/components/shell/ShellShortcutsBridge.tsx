import type { WorkspaceRightRailKind } from "@inkade/views";
import {
  isEditableEventTarget,
  isImeEvent,
  isInsideOutlineEditor,
} from "@inkade/views/lib/shortcuts";
import { useWorkspaceTabsStore } from "@inkade/views/lib/workspace-tabs-store";
import type React from "react";
import { useCallback, useEffect } from "react";
import { tinykeys } from "tinykeys";
import { useEventListener } from "usehooks-ts";
import type { SettingsSectionId } from "../../pages/settings/types.ts";
import type { DigitalGardenPresetSource } from "../DigitalGardenDialog.tsx";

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
  readonly onOpenSettingsModal: (section?: SettingsSectionId) => void;
  readonly onToggleRightRail: (kind: WorkspaceRightRailKind) => void;
  readonly onSetRightRail: (kind: WorkspaceRightRailKind | null) => void;
  readonly onOpenShortcuts: () => void;
  readonly onOpenQuickCapture: () => void;
  readonly onOpenSplitFromEvent: (docId: string) => void;
  readonly onOpenGardenDialog: (preset: DigitalGardenPresetSource | null) => void;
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
  onOpenSettingsModal,
  onToggleRightRail,
  onSetRightRail,
  onOpenShortcuts,
  onOpenQuickCapture,
  onOpenSplitFromEvent,
  onOpenGardenDialog,
  onNavigate,
  onNavigateRawPath,
}: ShellShortcutsBridgeProps): React.ReactNode {
  useEffect(() => {
    const onOpenSettings = (event: Event) => {
      const custom = event as CustomEvent<{ readonly section?: SettingsSectionId | undefined }>;
      onOpenSettingsModal(custom.detail?.section);
    };
    const onSplitEvent = (event: Event) => {
      const custom = event as CustomEvent<{ readonly documentId?: string | undefined }>;
      if (custom.detail?.documentId && custom.detail.documentId.trim().length > 0) {
        onOpenSplitFromEvent(custom.detail.documentId);
      }
    };
    const onOpenGarden = (event: Event) => {
      const custom = event as CustomEvent<DigitalGardenPresetSource | undefined>;
      onOpenGardenDialog(custom.detail ?? null);
    };
    window.addEventListener("inkade:open-settings-modal", onOpenSettings);
    window.addEventListener("inkade:open-split-doc", onSplitEvent);
    window.addEventListener("inkade:open-garden-dialog", onOpenGarden);
    return () => {
      window.removeEventListener("inkade:open-settings-modal", onOpenSettings);
      window.removeEventListener("inkade:open-split-doc", onSplitEvent);
      window.removeEventListener("inkade:open-garden-dialog", onOpenGarden);
    };
  }, [onOpenGardenDialog, onOpenSettingsModal, onOpenSplitFromEvent]);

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
        if (!isImeEvent(e) && !isEditableEventTarget(e.target)) {
          e.preventDefault();
          onNavigate("/daily");
        }
      },
      "g i": (e) => {
        if (!isImeEvent(e) && !isEditableEventTarget(e.target)) {
          e.preventDefault();
          onNavigate("/inbox");
        }
      },
      "g l": (e) => {
        if (!isImeEvent(e) && !isEditableEventTarget(e.target)) {
          e.preventDefault();
          onNavigate("/library");
        }
      },
      "g g": (e) => {
        if (!isImeEvent(e) && !isEditableEventTarget(e.target)) {
          e.preventDefault();
          onNavigate("/graph");
        }
      },
      "g t": (e) => {
        if (!isImeEvent(e) && !isEditableEventTarget(e.target)) {
          e.preventDefault();
          onNavigate("/threads");
        }
      },
      "g k": (e) => {
        if (!isImeEvent(e) && !isEditableEventTarget(e.target)) {
          e.preventDefault();
          onNavigate("/tasks");
        }
      },
      "g a": (e) => {
        if (!isImeEvent(e) && !isEditableEventTarget(e.target)) {
          e.preventDefault();
          onNavigate("/ask");
        }
      },
      "g c": (e) => {
        if (!isImeEvent(e) && !isEditableEventTarget(e.target)) {
          e.preventDefault();
          onNavigate("/connect");
        }
      },
      c: (e) => {
        if (
          hideQuickCapture ||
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
    onSetRightRail,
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
      if (isEditableEventTarget(e.target) || e.metaKey || e.ctrlKey || e.altKey) {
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
