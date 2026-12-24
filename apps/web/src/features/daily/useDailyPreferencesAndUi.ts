import type { EntityCommentId, OutlineNodeId } from "@inkade/core";
import { useCallback, useEffect, useState } from "react";
import { useUserPreferences } from "../shell/preferences-store.ts";
import {
  openRightRailWithMutualExclusion,
  useWorkspaceShellStore,
} from "../shell/workspace-shell-store.ts";
import type { DailyOutlineViewProps, DailyViewMode } from "./types.ts";

interface ScopedState<T> {
  readonly scopeKey: string;
  readonly value: T;
}

function useScopedValue<T>(scopeKey: string, defaultValue: T) {
  const [state, setState] = useState<ScopedState<T>>({ scopeKey, value: defaultValue });
  const value = state.scopeKey === scopeKey ? state.value : defaultValue;
  const setValue = useCallback(
    (updater: T | ((prev: T) => T)) => {
      setState((prev) => {
        const base = prev.scopeKey === scopeKey ? prev.value : defaultValue;
        return { scopeKey, value: typeof updater === "function" ? (updater as (p: T) => T)(base) : updater };
      });
    },
    [defaultValue, scopeKey],
  );
  return [value, setValue] as const;
}

export function useDailyPreferencesAndUi({
  activeDate,
  focusNodeId,
  focusCommentId,
  focusHeading,
  urlState,
  onUrlStateChange,
}: {
  readonly activeDate: string;
  readonly focusNodeId?: OutlineNodeId | undefined;
  readonly focusCommentId?: EntityCommentId | undefined;
  readonly focusHeading?: string | undefined;
  readonly urlState?: DailyOutlineViewProps["urlState"] | undefined;
  readonly onUrlStateChange?: DailyOutlineViewProps["onUrlStateChange"] | undefined;
}) {
  const { preferences, updatePreferences } = useUserPreferences();
  const readerMeasure = preferences.reader.measure;
  const viewMode: DailyViewMode = urlState?.view ?? preferences.daily.viewMode;
  const activeRightRail = useWorkspaceShellStore((s) => s.activeRightRail);
  const focusRailOpen = activeRightRail === "focus";

  const setViewMode = useCallback(
    (updater: DailyViewMode | ((prev: DailyViewMode) => DailyViewMode)) => {
      const current = urlState?.view ?? preferences.daily.viewMode;
      const next = typeof updater === "function" ? updater(current) : updater;
      updatePreferences({ daily: { viewMode: next } });
      onUrlStateChange?.({ view: next });
    },
    [onUrlStateChange, preferences.daily.viewMode, updatePreferences, urlState?.view],
  );
  const setFocusRailOpen = useCallback(
    (updater: boolean | ((prev: boolean) => boolean)) => {
      const shellStore = useWorkspaceShellStore.getState();
      const next = typeof updater === "function" ? updater(shellStore.activeRightRail === "focus") : updater;
      updatePreferences({ daily: { focusRailOpen: next } });
      if (next) {
        openRightRailWithMutualExclusion("focus");
      } else {
        shellStore.setActiveRightRail(
          shellStore.activeRightRail === "focus" ? null : shellStore.activeRightRail,
        );
      }
    },
    [updatePreferences],
  );

  const scopeKey = `${activeDate}|${focusNodeId ?? ""}|${focusCommentId ?? ""}|${focusHeading ?? ""}`;
  const [focusRootId, setFocusRootId] = useScopedValue<OutlineNodeId | null>(scopeKey, null);
  const [highlightedNodeId, setHighlightedNodeId] = useScopedValue<OutlineNodeId | null>(scopeKey, focusNodeId ?? null);
  const [datePickerOpen, setDatePickerOpen] = useState(false);
  const [dateDraft, setDateDraft] = useScopedValue<string>(activeDate, activeDate);
  const [voiceOpen, setVoiceOpen] = useScopedValue<boolean>(activeDate, false);

  useEffect(() => {
    const shellStore = useWorkspaceShellStore.getState();
    if (preferences.daily.focusRailOpen && !shellStore.activeRightRail) {
      shellStore.setActiveRightRail("focus");
    }
    // Initial focus-rail hydration only needs to run once on mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return {
    readerMeasure,
    viewMode,
    setViewMode,
    focusRailOpen,
    setFocusRailOpen,
    focusRootId,
    setFocusRootId,
    highlightedNodeId,
    setHighlightedNodeId,
    datePickerOpen,
    setDatePickerOpen,
    dateDraft,
    setDateDraft,
    voiceOpen,
    setVoiceOpen,
  };
}
