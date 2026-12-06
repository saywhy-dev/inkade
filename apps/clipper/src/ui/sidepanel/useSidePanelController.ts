import { useRef } from "react";
import { useFlushOfflineQueue } from "../shared/useFlushOfflineQueue.ts";
import { useClipperThemeAndStorageSync } from "../shared/useSettingsSync.ts";
import { useClipperSettingsStore } from "../stores/settings-store.ts";
import { useSidePanelStore } from "../stores/sidepanel-store.ts";
import { useSidePanelAdeActions } from "./useSidePanelAdeActions.ts";
import { useSidePanelContextSync } from "./useSidePanelContextSync.ts";
import { useSidePanelHighlights } from "./useSidePanelHighlights.ts";
import { useSidePanelRelatedSearch } from "./useSidePanelRelatedSearch.ts";

export function useSidePanelController() {
  const settings = useClipperSettingsStore((s) => s.settings);
  const patch = useSidePanelStore((s) => s.patch);

  useClipperThemeAndStorageSync();

  const dirtyNoteIdsRef = useRef<Set<string>>(new Set());
  const flushPendingNotesRef = useRef<(() => void) | null>(null);
  const isConfigured = Boolean(settings.serverUrl && settings.token);

  const { refreshContext } = useSidePanelContextSync(dirtyNoteIdsRef, flushPendingNotesRef);
  const handleFlushOffline = useFlushOfflineQueue(patch);
  const related = useSidePanelRelatedSearch(isConfigured);
  const highlights = useSidePanelHighlights({
    isConfigured,
    dirtyNoteIdsRef,
    flushPendingNotesRef,
  });
  const ade = useSidePanelAdeActions({ isConfigured, refreshContext });

  return {
    isConfigured,
    refreshContext,
    handleFlushOffline,
    ...related,
    ...highlights,
    ...ade,
  };
}
