import { useAppHotkeys } from "@tanstack/react-hotkeys";
import type React from "react";
import { createContext, useContext, useEffect, useMemo, useRef } from "react";
import { useInkadeHotkey } from "../../lib/shortcuts.ts";

interface SearchShortcutOwnerRegistry {
  readonly register: (focus: () => void) => () => void;
}

const SearchShortcutOwnerContext = createContext<SearchShortcutOwnerRegistry | null>(null);

/**
 * Single owner for the workspace `/` search-focus shortcut (`workspace-search-focus`).
 * Mount once inside `<HotkeysProvider scope="workspace">` in `AppShell`. Maintains a LIFO
 * registration stack so multiple mounted `WorkspaceSearchInput` bars never register duplicate
 * `/` listeners.
 */
export function SearchShortcutOwnerProvider({
  children,
}: {
  readonly children: React.ReactNode;
}): React.ReactElement {
  const appHotkeys = useAppHotkeys();
  const stackRef = useRef<Map<symbol, () => void>>(new Map());

  const registry = useMemo<SearchShortcutOwnerRegistry>(
    () => ({
      register: (focus) => {
        const token = Symbol("search-shortcut-owner");
        stackRef.current.set(token, focus);
        return () => {
          stackRef.current.delete(token);
        };
      },
    }),
    [],
  );

  useInkadeHotkey(
    appHotkeys["workspace-search-focus"],
    (event) => {
      const entries = [...stackRef.current.values()];
      const activeFocus = entries[entries.length - 1];
      if (!activeFocus) return;
      event.preventDefault();
      activeFocus();
    },
    {
      guardMode: "editable",
      ignoreWhenOverlayOpen: true,
      shouldHandle: (event) => !event.metaKey && !event.ctrlKey && !event.altKey,
    },
  );

  return (
    <SearchShortcutOwnerContext.Provider value={registry}>
      {children}
    </SearchShortcutOwnerContext.Provider>
  );
}

/**
 * Registers a focus callback with the single workspace `/` search-focus owner.
 * Safely no-ops when rendered outside `AppShell` (e.g. isolated component unit tests).
 */
export function useRegisterSearchFocusHandler(
  focus: () => void,
  enabled: boolean,
): void {
  const registry = useContext(SearchShortcutOwnerContext);
  const focusRef = useRef(focus);
  useEffect(() => {
    focusRef.current = focus;
  }, [focus]);

  useEffect(() => {
    if (!enabled || !registry) return;
    return registry.register(() => focusRef.current());
  }, [enabled, registry]);
}
