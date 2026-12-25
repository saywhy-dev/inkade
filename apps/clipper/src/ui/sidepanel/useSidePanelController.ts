import { useCallback, useEffect, useRef, useState } from "react";
import type { ClipperSettings } from "../../shared/storage/types.ts";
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

  const refreshContextOnSettingsChangeRef = useRef<
    ((next: ClipperSettings) => void) | null
  >(null);
  const lastSyncedCredsRef = useRef<string>(`${settings.serverUrl}\0${settings.token}`);
  const handleExternalSettingsChange = useCallback((next: ClipperSettings) => {
    refreshContextOnSettingsChangeRef.current?.(next);
  }, []);

  useClipperThemeAndStorageSync({
    onSettingsExternalChange: handleExternalSettingsChange,
  });

  const [handoffOpen, setHandoffOpen] = useState(false);
  const openHandoff = useCallback((options?: { readonly includeSelection?: boolean }) => {
    if (options?.includeSelection) {
      patch({ adeIncludeSelection: true });
    }
    setHandoffOpen(true);
  }, [patch]);
  const closeHandoff = useCallback(() => {
    setHandoffOpen(false);
    if (useSidePanelStore.getState().sectionTab === "ade") {
      patch({ sectionTab: "capture" });
    }
  }, [patch]);

  const dirtyNoteIdsRef = useRef<Set<string>>(new Set());
  const flushPendingNotesRef = useRef<((contextKey?: string) => void) | null>(null);
  const activeContextKeyRef = useRef<string>("");
  const activeScopeKeyRef = useRef<string>("");
  const commitBeforeSwitchRef = useRef<(() => void) | null>(null);
  const onContextSwitchRef = useRef<(() => void) | null>(null);
  const isConfigured = Boolean(settings.serverUrl && settings.token);

  const contextSync = useSidePanelContextSync(
    dirtyNoteIdsRef,
    flushPendingNotesRef,
    activeContextKeyRef,
    commitBeforeSwitchRef,
    onContextSwitchRef,
    activeScopeKeyRef,
  );
  const handleFlushOffline = useFlushOfflineQueue(patch);
  const related = useSidePanelRelatedSearch(isConfigured, () => openHandoff());
  const highlights = useSidePanelHighlights({
    isConfigured,
    dirtyNoteIdsRef,
    flushPendingNotesRef,
    activeContextKeyRef,
    commitBeforeSwitchRef,
    onBackgroundNoteSaveFailed: contextSync.retainFailedNoteDraft,
  });
  const ade = useSidePanelAdeActions({
    isConfigured,
    isHandoffOpen: handoffOpen,
    refreshContext: contextSync.refreshContext,
    activeContextKeyRef,
    activeScopeKeyRef,
    onSavedCaptureDraft: contextSync.clearSavedCaptureDraft,
  });

  useEffect(() => {
    onContextSwitchRef.current = ade.resetOutboundContext;
    return () => {
      onContextSwitchRef.current = null;
    };
  }, [ade.resetOutboundContext]);

  const { refreshContext } = contextSync;
  useEffect(() => {
    lastSyncedCredsRef.current = `${settings.serverUrl}\0${settings.token}`;
  }, [settings.serverUrl, settings.token]);

  useEffect(() => {
    refreshContextOnSettingsChangeRef.current = (next: ClipperSettings) => {
      const nextCreds = `${next.serverUrl}\0${next.token}`;
      if (nextCreds !== lastSyncedCredsRef.current) {
        lastSyncedCredsRef.current = nextCreds;
        void refreshContext(next, { lookupOnly: true });
      }
    };
    return () => {
      refreshContextOnSettingsChangeRef.current = null;
    };
  }, [refreshContext]);

  return {
    isConfigured,
    handoffOpen,
    openHandoff,
    closeHandoff,
    ...contextSync,
    handleFlushOffline,
    ...related,
    ...highlights,
    ...ade,
  };
}
