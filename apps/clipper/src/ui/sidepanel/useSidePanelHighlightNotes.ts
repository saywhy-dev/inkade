import type { CommentColor, EntityCommentId } from "@inkade/core";
import { useCallback, useEffect, type MutableRefObject } from "react";
import { useClipperSettingsStore } from "../stores/settings-store.ts";
import { useSidePanelStore } from "../stores/sidepanel-store.ts";
import { resolveSidePanelScopeKey } from "./sidepanel-draft-isolation.ts";

export interface PendingHighlightNoteEntry {
  readonly bodyMarkdown: string;
  readonly contextKey: string;
  readonly scopeKey: string;
}

function readContextKey(ref?: MutableRefObject<string>): string {
  return ref ? ref.current : "";
}

export function useSidePanelHighlightNotes(options: {
  readonly mountedRef: MutableRefObject<boolean>;
  readonly dirtyNoteIdsRef: MutableRefObject<Set<string>>;
  readonly noteSaveTimersRef: MutableRefObject<Map<EntityCommentId, ReturnType<typeof setTimeout>>>;
  readonly savedClearTimersRef: MutableRefObject<Map<EntityCommentId, ReturnType<typeof setTimeout>>>;
  readonly pendingNotesRef: MutableRefObject<Map<EntityCommentId, PendingHighlightNoteEntry>>;
  readonly flushPendingNotesRef?: MutableRefObject<((contextKey?: string) => void) | null> | undefined;
  readonly activeContextKeyRef?: MutableRefObject<string> | undefined;
  readonly commitBeforeSwitchRef?: MutableRefObject<(() => void) | null> | undefined;
  readonly clearNoteError: (highlightId: EntityCommentId) => void;
  readonly clearAllNoteErrors: () => void;
  readonly commitPendingDeleteImmediately: () => Promise<void>;
  readonly clearPendingDeleteTimer: () => void;
  readonly handleUpdateHighlight: (
    highlightId: EntityCommentId,
    patchInput: { readonly color?: CommentColor; readonly bodyMarkdown?: string },
    opts?: { readonly silentToast?: boolean },
  ) => Promise<void>;
}) {
  const {
    mountedRef,
    dirtyNoteIdsRef,
    noteSaveTimersRef,
    savedClearTimersRef,
    pendingNotesRef,
    flushPendingNotesRef,
    activeContextKeyRef,
    commitBeforeSwitchRef,
    clearNoteError,
    clearAllNoteErrors,
    commitPendingDeleteImmediately,
    clearPendingDeleteTimer,
    handleUpdateHighlight,
  } = options;
  const patch = useSidePanelStore((s) => s.patch);

  const flushAllPendingNotes = useCallback(
    (explicitContextKey?: string) => {
      if (pendingNotesRef.current.size === 0) return;
      const cfg = useClipperSettingsStore.getState().settings;
      // Check credentials before cancelling debounce timers so offline/disconnected timers stay alive.
      if (!cfg.serverUrl || !cfg.token) return;
      for (const timer of noteSaveTimersRef.current.values()) clearTimeout(timer);
      noteSaveTimersRef.current.clear();

      const currentScopeKey = resolveSidePanelScopeKey(cfg.serverUrl, cfg.token);
      const targetContextKey = explicitContextKey ?? readContextKey(activeContextKeyRef);
      const entries = [...pendingNotesRef.current.entries()];
      for (const [highlightId, entry] of entries) {
        if (
          entry.scopeKey !== currentScopeKey ||
          (activeContextKeyRef && entry.contextKey !== targetContextKey)
        ) {
          pendingNotesRef.current.delete(highlightId);
          continue;
        }
        void (async () => {
          await handleUpdateHighlight(
            highlightId,
            { bodyMarkdown: entry.bodyMarkdown },
            { silentToast: true },
          );
          const latestPending = pendingNotesRef.current.get(highlightId);
          if (
            latestPending &&
            latestPending.contextKey === entry.contextKey &&
            latestPending.scopeKey === entry.scopeKey &&
            !dirtyNoteIdsRef.current.has(highlightId)
          ) {
            pendingNotesRef.current.delete(highlightId);
          }
        })();
      }
    },
    [activeContextKeyRef, dirtyNoteIdsRef, handleUpdateHighlight, noteSaveTimersRef, pendingNotesRef],
  );

  useEffect(() => {
    mountedRef.current = true;
    const savedClearTimers = savedClearTimersRef.current;
    if (flushPendingNotesRef) flushPendingNotesRef.current = flushAllPendingNotes;
    if (commitBeforeSwitchRef) {
      commitBeforeSwitchRef.current = () => {
        for (const timer of noteSaveTimersRef.current.values()) clearTimeout(timer);
        noteSaveTimersRef.current.clear();
        for (const timer of savedClearTimers.values()) clearTimeout(timer);
        savedClearTimers.clear();
        pendingNotesRef.current.clear();
        clearAllNoteErrors();
        void commitPendingDeleteImmediately();
      };
    }
    const onVisibility = () => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") {
        flushAllPendingNotes();
      }
    };
    const onPageHide = () => {
      flushAllPendingNotes();
      void commitPendingDeleteImmediately();
    };
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", onVisibility);
    }
    if (typeof window !== "undefined") {
      window.addEventListener("pagehide", onPageHide);
    }
    return () => {
      mountedRef.current = false;
      if (flushPendingNotesRef) flushPendingNotesRef.current = null;
      if (commitBeforeSwitchRef) commitBeforeSwitchRef.current = null;
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onVisibility);
      }
      if (typeof window !== "undefined") {
        window.removeEventListener("pagehide", onPageHide);
      }
      flushAllPendingNotes();
      clearPendingDeleteTimer();
      for (const timer of savedClearTimers.values()) clearTimeout(timer);
      savedClearTimers.clear();
    };
  }, [
    clearAllNoteErrors,
    clearPendingDeleteTimer,
    commitBeforeSwitchRef,
    commitPendingDeleteImmediately,
    flushAllPendingNotes,
    flushPendingNotesRef,
    mountedRef,
    noteSaveTimersRef,
    pendingNotesRef,
    savedClearTimersRef,
  ]);

  const handleNoteInputChange = useCallback(
    (highlightId: EntityCommentId, nextValue: string) => {
      const state = useSidePanelStore.getState();
      const cfg = useClipperSettingsStore.getState().settings;
      const startedContextKey = readContextKey(activeContextKeyRef);
      const startedScopeKey = resolveSidePanelScopeKey(cfg.serverUrl, cfg.token);
      dirtyNoteIdsRef.current.add(highlightId);
      pendingNotesRef.current.set(highlightId, {
        bodyMarkdown: nextValue,
        contextKey: startedContextKey,
        scopeKey: startedScopeKey,
      });
      clearNoteError(highlightId);
      patch({
        noteDrafts: { ...state.noteDrafts, [highlightId]: nextValue },
        noteSaveStates: { ...state.noteSaveStates, [highlightId]: "dirty" },
      });

      const prior = noteSaveTimersRef.current.get(highlightId);
      if (prior) clearTimeout(prior);
      const timer = setTimeout(() => {
        noteSaveTimersRef.current.delete(highlightId);
        if (activeContextKeyRef && activeContextKeyRef.current !== startedContextKey) return;
        void handleUpdateHighlight(highlightId, { bodyMarkdown: nextValue }, { silentToast: true });
      }, 700);
      noteSaveTimersRef.current.set(highlightId, timer);
    },
    [activeContextKeyRef, clearNoteError, dirtyNoteIdsRef, handleUpdateHighlight, noteSaveTimersRef, patch, pendingNotesRef],
  );

  const flushHighlightNoteNow = useCallback(
    (highlightId: EntityCommentId) => {
      const pendingTimer = noteSaveTimersRef.current.get(highlightId);
      if (pendingTimer) {
        clearTimeout(pendingTimer);
        noteSaveTimersRef.current.delete(highlightId);
      }
      if (!dirtyNoteIdsRef.current.has(highlightId) && !pendingNotesRef.current.has(highlightId)) {
        return;
      }
      const cfg = useClipperSettingsStore.getState().settings;
      const bodyMarkdown = useSidePanelStore.getState().noteDrafts[highlightId] ?? "";
      pendingNotesRef.current.set(highlightId, {
        bodyMarkdown,
        contextKey: readContextKey(activeContextKeyRef),
        scopeKey: resolveSidePanelScopeKey(cfg.serverUrl, cfg.token),
      });
      void handleUpdateHighlight(highlightId, { bodyMarkdown }, { silentToast: true });
    },
    [activeContextKeyRef, dirtyNoteIdsRef, handleUpdateHighlight, noteSaveTimersRef, pendingNotesRef],
  );

  return { flushAllPendingNotes, handleNoteInputChange, flushHighlightNoteNow };
}
