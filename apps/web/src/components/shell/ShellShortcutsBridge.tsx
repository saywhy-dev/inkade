import { detectTauriRuntime } from "@inkade/desktop/bridge";
import { useRouter } from "@tanstack/react-router";
import { type ReactNode, useCallback, useEffect, useMemo, useRef } from "react";
import {
  type AppHistoryRouter,
  getAppHistoryService,
} from "../../features/shell/app-history.ts";
import type { WorkspaceRightRailKind } from "../../features/shell/route-meta.ts";
import {
  WORKSPACE_NAV_ITEMS,
  WORKSPACE_SHORTCUT_SPECS,
} from "../../features/shell/workspace-commands.ts";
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
  isEditableEventTarget,
  isInsideOutlineEditor,
  type ShortcutBindingMap,
  useAppShortcut,
  useShortcutScopeClaim,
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

const TINYKEYS_BY_SPEC_ID = new Map(
  WORKSPACE_SHORTCUT_SPECS.flatMap((spec) =>
    spec.tinykeysBinding ? ([[spec.id, spec.tinykeysBinding]] as const) : [],
  ),
);

function resolveTinykeysBinding(specId: string, fallback: string): string {
  return TINYKEYS_BY_SPEC_ID.get(specId) ?? fallback;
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

function registerWorkspaceTabShortcuts(
  keymap: ShortcutBindingMap,
  pathname: string,
  searchStr: string,
  onNavigateRawPath: (rawPath: string, options?: WorkspacePathNavigationOptions) => void,
): void {
  keymap["$mod+w"] = (event) => {
    if (isEditableEventTarget(event.target)) return;
    const store = useWorkspaceTabsStore.getState();
    if (store.tabs.length === 0) return;
    event.preventDefault();
    const currentFull = searchStr ? `${pathname}${searchStr}` : pathname;
    store.requestCloseTab(undefined, {
      currentPath: currentFull,
      onNavigatePath: (nextPath) => onNavigateRawPath(nextPath, { replace: true }),
    });
  };
  keymap["$mod+Shift+t"] = (event) => {
    event.preventDefault();
    const restored = useWorkspaceTabsStore.getState().reopenLastClosedTab();
    if (restored) onNavigateRawPath(restored.path);
  };
  for (let tabNumber = 1; tabNumber <= 9; tabNumber += 1) {
    keymap[`$mod+${tabNumber}`] = (event) => {
      const store = useWorkspaceTabsStore.getState();
      if (store.tabs.length <= 1) return;
      event.preventDefault();
      const target = store.switchToTabIndex(tabNumber - 1);
      if (target) onNavigateRawPath(target.path, { replace: true });
    };
  }
}

function buildAlwaysOnModBindings(props: ShellShortcutsBridgeProps): ShortcutBindingMap {
  const keymap: ShortcutBindingMap = {
    [resolveTinykeysBinding("cmd-k", "$mod+k")]: (event) => {
      event.preventDefault();
      props.onToggleCommandPalette();
    },
    [resolveTinykeysBinding("cmd-dot", "$mod+.")]: (event) => {
      if (isInsideOutlineEditor(event.target)) return;
      event.preventDefault();
      props.onToggleRightRail("inspector");
    },
    [resolveTinykeysBinding("toggle-sidebar", "$mod+Backslash")]: (event) => {
      event.preventDefault();
      props.onSetSidebarCollapsed(!props.sidebarCollapsed);
    },
    [resolveTinykeysBinding("open-settings", "$mod+Comma")]: (event) => {
      event.preventDefault();
      if (!props.isSettingsRoute) props.onToggleSettingsModal();
    },
    [resolveTinykeysBinding("editor-save", "$mod+s")]: (event) => {
      event.preventDefault();
      flushActiveSaveHandlers();
    },
    "$mod+Slash": (event) => {
      event.preventDefault();
      props.onOpenShortcuts();
    },
  };
  const isTauriDesktop = props.isTauriDesktop ?? detectTauriRuntime() !== null;
  if (isTauriDesktop && props.isDesktop && props.enableWorkspaceTabs) {
    registerWorkspaceTabShortcuts(keymap, props.pathname, props.searchStr, props.onNavigateRawPath);
  }
  return keymap;
}

function buildChordBindings(props: ShellShortcutsBridgeProps): ShortcutBindingMap {
  const keymap: ShortcutBindingMap = {
    [resolveTinykeysBinding("quick-capture", "c")]: (event) => {
      if (props.hideQuickCapture) return;
      event.preventDefault();
      props.onOpenQuickCapture();
    },
  };
  const handleOpenShortcuts = (event: KeyboardEvent): void => {
    event.preventDefault();
    props.onOpenShortcuts();
  };
  keymap["Shift+?"] = handleOpenShortcuts;
  keymap["?"] = handleOpenShortcuts;

  for (const item of WORKSPACE_NAV_ITEMS) {
    if (item.id === "settings" || !item.tinykeysBinding) continue;
    const targetRoute = WORKSPACE_NAV_ROUTE_MAP[item.id];
    keymap[item.tinykeysBinding] = (event) => {
      event.preventDefault();
      props.onNavigate(targetRoute);
    };
  }
  return keymap;
}

const NAV_CHORD_TIMEOUT_MS = 1000;
const NAV_CHORD_PRIORITY = 20;
const NAV_CHORD_FOLLOWUP_KEYS = [
  "d",
  "k",
  "p",
  "i",
  "l",
  "t",
  "g",
  "c",
  "w",
  "m",
  "a",
  "3",
  "5",
] as const;

function isModifierOnlyKey(key: string): boolean {
  return key === "Shift" || key === "Control" || key === "Meta" || key === "Alt";
}

function isUnmodifiedKey(event: KeyboardEvent): boolean {
  return !event.metaKey && !event.ctrlKey && !event.altKey;
}

export function ShellShortcutsBridge(props: ShellShortcutsBridgeProps): ReactNode {
  const router = useRouter({ warn: false }) as AppHistoryRouter | undefined;
  const navChordDeadlineRef = useRef(0);
  const navChordStartEventRef = useRef<KeyboardEvent | null>(null);
  const navChordSuppressedEventRef = useRef<KeyboardEvent | null>(null);

  useEffect(() => {
    const unregisterGuard = registerShellDirtyTabCloseGuard();
    return () => {
      unregisterGuard();
      navChordDeadlineRef.current = 0;
      navChordStartEventRef.current = null;
      navChordSuppressedEventRef.current = null;
    };
  }, []);

  const isNavChordActive = useCallback((event: KeyboardEvent): boolean => {
    if (!isUnmodifiedKey(event)) return false;
    if (navChordStartEventRef.current === event) return false;
    if (navChordSuppressedEventRef.current === event) return true;
    if (navChordDeadlineRef.current === 0) return false;
    if (Date.now() > navChordDeadlineRef.current) {
      navChordDeadlineRef.current = 0;
      return false;
    }
    if (isModifierOnlyKey(event.key) || isEditableEventTarget(event.target)) {
      return false;
    }
    navChordSuppressedEventRef.current = event;
    navChordDeadlineRef.current = 0;
    return true;
  }, []);

  const handleNavChordTracker = useCallback((event: KeyboardEvent): void => {
    if (event.defaultPrevented || isModifierOnlyKey(event.key)) return;
    if (navChordStartEventRef.current === event || navChordSuppressedEventRef.current === event) {
      return;
    }
    if (navChordDeadlineRef.current > 0 && Date.now() <= navChordDeadlineRef.current) {
      if (isUnmodifiedKey(event) && !isEditableEventTarget(event.target)) {
        navChordSuppressedEventRef.current = event;
      }
      navChordDeadlineRef.current = 0;
      return;
    }
    if (
      !isEditableEventTarget(event.target) &&
      !event.shiftKey &&
      isUnmodifiedKey(event) &&
      event.key.toLowerCase() === "g"
    ) {
      navChordStartEventRef.current = event;
      navChordDeadlineRef.current = Date.now() + NAV_CHORD_TIMEOUT_MS;
    } else {
      navChordDeadlineRef.current = 0;
    }
  }, []);

  useShortcutScopeClaim({
    enabled: true,
    keys: NAV_CHORD_FOLLOWUP_KEYS,
    priority: NAV_CHORD_PRIORITY,
    isActive: isNavChordActive,
  });

  useAppShortcut({
    capture: true,
    ignoreTargets: "none",
    ignoreWhenOverlayOpen: true,
    onKeyDown: handleNavChordTracker,
    priority: 0,
  });

  const alwaysOnModBindings = buildAlwaysOnModBindings(props);
  const chordBindings = buildChordBindings(props);
  const historyBindings = useMemo<ShortcutBindingMap>(() => {
    const handleBack = (event: KeyboardEvent): void => {
      event.preventDefault();
      getAppHistoryService(router)?.goBack();
    };
    const handleForward = (event: KeyboardEvent): void => {
      event.preventDefault();
      getAppHistoryService(router)?.goForward();
    };
    return {
      [resolveTinykeysBinding("history-back", "$mod+[")]: handleBack,
      [resolveTinykeysBinding("history-forward", "$mod+]")]: handleForward,
      "Alt+ArrowLeft": handleBack,
      "Alt+ArrowRight": handleForward,
    };
  }, [router]);

  useAppShortcut({
    bindings: alwaysOnModBindings,
    ignoreTargets: "none",
    ignoreWhenOverlayOpen: false,
    skipDefaultPrevented: false,
  });

  useAppShortcut({
    bindings: historyBindings,
    ignoreTargets: "text-editable",
    ignoreWhenOverlayOpen: true,
    skipDefaultPrevented: true,
  });

  useAppShortcut({
    bindings: chordBindings,
    priority: 0,
    ignoreTargets: "editable",
    ignoreWhenOverlayOpen: true,
    shouldHandle: isUnmodifiedKey,
  });

  return null;
}
