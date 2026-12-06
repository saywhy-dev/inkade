import type { OutlineNodeId } from "@inkade/core";
import { useCallback, useEffect, useState } from "react";
import type { KanbanGroupMode } from "../shared/task-presenters.ts";
import { useUserPreferences } from "../shell/preferences-store.ts";
import { useWorkspaceShellStore } from "../shell/workspace-shell-store.ts";
import type { DailyOutlineViewProps, DailyViewMode } from "./types.ts";

interface ScopedState<T> {
  readonly scopeKey: string;
  readonly value: T;
}

export function useDailyPreferencesAndUi({
  activeDate,
  focusNodeId,
  urlState,
  onUrlStateChange,
}: {
  readonly activeDate: string;
  readonly focusNodeId?: OutlineNodeId | undefined;
  readonly urlState?: DailyOutlineViewProps["urlState"] | undefined;
  readonly onUrlStateChange?: DailyOutlineViewProps["onUrlStateChange"] | undefined;
}) {
  const { preferences, updatePreferences } = useUserPreferences();
  const readerMeasure = preferences.reader.measure;
  const viewMode: DailyViewMode = urlState?.view ?? preferences.daily.viewMode;
  const kanbanGroupBy: KanbanGroupMode = urlState?.kanbanGroup ?? preferences.daily.kanbanGroupBy;
  const streamMode = preferences.daily.streamMode;
  const activeRightRail = useWorkspaceShellStore((s) => s.activeRightRail);
  const focusRailOpen = activeRightRail === "focus";
  const todosExpanded = preferences.daily.todosExpanded;

  const setViewMode = useCallback(
    (updater: DailyViewMode | ((prev: DailyViewMode) => DailyViewMode)) => {
      const current = urlState?.view ?? preferences.daily.viewMode;
      const next = typeof updater === "function" ? updater(current) : updater;
      updatePreferences({ daily: { viewMode: next } });
      onUrlStateChange?.({ view: next });
    },
    [onUrlStateChange, preferences.daily.viewMode, updatePreferences, urlState?.view],
  );

  const setKanbanGroupBy = useCallback(
    (next: KanbanGroupMode) => {
      updatePreferences({ daily: { kanbanGroupBy: next } });
      onUrlStateChange?.({ kanbanGroup: next });
    },
    [onUrlStateChange, updatePreferences],
  );

  const setStreamMode = useCallback(
    (updater: boolean | ((prev: boolean) => boolean)) => {
      const next = typeof updater === "function" ? updater(preferences.daily.streamMode) : updater;
      updatePreferences({ daily: { streamMode: next } });
    },
    [preferences.daily.streamMode, updatePreferences],
  );

  const setFocusRailOpen = useCallback(
    (updater: boolean | ((prev: boolean) => boolean)) => {
      const shellStore = useWorkspaceShellStore.getState();
      const current = shellStore.activeRightRail === "focus";
      const next = typeof updater === "function" ? updater(current) : updater;
      updatePreferences({ daily: { focusRailOpen: next } });
      shellStore.setActiveRightRail(
        next ? "focus" : shellStore.activeRightRail === "focus" ? null : shellStore.activeRightRail,
      );
    },
    [updatePreferences],
  );

  const setTodosExpanded = useCallback(
    (updater: boolean | ((prev: boolean) => boolean)) => {
      const next = typeof updater === "function" ? updater(preferences.daily.todosExpanded) : updater;
      updatePreferences({ daily: { todosExpanded: next } });
    },
    [preferences.daily.todosExpanded, updatePreferences],
  );

  const scopeKey = `${activeDate}|${focusNodeId ?? ""}`;
  const defaultHighlightedNodeId = focusNodeId ?? null;

  const [streamCount, setStreamCount] = useState(3);
  const [focusRootState, setFocusRootState] = useState<ScopedState<OutlineNodeId | null>>({
    scopeKey,
    value: null,
  });
  const [highlightedNodeState, setHighlightedNodeState] = useState<
    ScopedState<OutlineNodeId | null>
  >({
    scopeKey,
    value: defaultHighlightedNodeId,
  });
  const [datePickerOpen, setDatePickerOpen] = useState(false);
  const [dateDraftState, setDateDraftState] = useState<ScopedState<string>>({
    scopeKey: activeDate,
    value: activeDate,
  });
  const [composerOpen, setComposerOpen] = useState(false);

  const focusRootId = focusRootState.scopeKey === scopeKey ? focusRootState.value : null;
  const setFocusRootId = useCallback(
    (updater: OutlineNodeId | null | ((prev: OutlineNodeId | null) => OutlineNodeId | null)) => {
      setFocusRootState((prev) => {
        const base = prev.scopeKey === scopeKey ? prev.value : null;
        return { scopeKey, value: typeof updater === "function" ? updater(base) : updater };
      });
    },
    [scopeKey],
  );

  const highlightedNodeId =
    highlightedNodeState.scopeKey === scopeKey
      ? highlightedNodeState.value
      : defaultHighlightedNodeId;
  const setHighlightedNodeId = useCallback(
    (updater: OutlineNodeId | null | ((prev: OutlineNodeId | null) => OutlineNodeId | null)) => {
      setHighlightedNodeState((prev) => {
        const base = prev.scopeKey === scopeKey ? prev.value : defaultHighlightedNodeId;
        return { scopeKey, value: typeof updater === "function" ? updater(base) : updater };
      });
    },
    [defaultHighlightedNodeId, scopeKey],
  );

  const dateDraft = dateDraftState.scopeKey === activeDate ? dateDraftState.value : activeDate;
  const setDateDraft = useCallback(
    (updater: string | ((prev: string) => string)) => {
      setDateDraftState((prev) => {
        const base = prev.scopeKey === activeDate ? prev.value : activeDate;
        return {
          scopeKey: activeDate,
          value: typeof updater === "function" ? updater(base) : updater,
        };
      });
    },
    [activeDate],
  );

  useEffect(() => {
    const shellStore = useWorkspaceShellStore.getState();
    if (preferences.daily.focusRailOpen && !shellStore.activeRightRail) {
      shellStore.setActiveRightRail("focus");
    }
    // Initial focus-rail hydration only needs to run once on mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return {
    updatePreferences,
    readerMeasure,
    viewMode,
    setViewMode,
    kanbanGroupBy,
    setKanbanGroupBy,
    streamMode,
    setStreamMode,
    focusRailOpen,
    setFocusRailOpen,
    todosExpanded,
    setTodosExpanded,
    streamCount,
    setStreamCount,
    focusRootId,
    setFocusRootId,
    highlightedNodeId,
    setHighlightedNodeId,
    datePickerOpen,
    setDatePickerOpen,
    dateDraft,
    setDateDraft,
    composerOpen,
    setComposerOpen,
  };
}
