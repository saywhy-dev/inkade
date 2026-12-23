import type { CommentColor, EntityCommentId, EntityCommentRecord } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { useCallback, useEffect, useRef, useState, type MutableRefObject } from "react";
import { createClipperSdkClient } from "../../core/connection.ts";
import { isTextQuoteComment } from "../../shared/comment-helpers.ts";
import { CLIPPER_MESSAGES } from "../../shared/runtime-protocol.ts";
import { formatLocalizedClipperError } from "../../shared/error-format.ts";
import { sendMessageEnsuringScript } from "../../shared/webext.ts";
import { statusError, statusSuccess } from "../shared/clipper-ui-helpers.ts";
import { useClipperSettingsStore } from "../stores/settings-store.ts";
import { useSidePanelStore, type NoteSaveState } from "../stores/sidepanel-store.ts";
import { resolveSidePanelScopeKey } from "./sidepanel-draft-isolation.ts";

interface PendingHighlightNoteEntry {
  readonly bodyMarkdown: string;
  readonly contextKey: string;
  readonly scopeKey: string;
}

function readContextKey(ref?: MutableRefObject<string>): string {
  return ref ? ref.current : "";
}

export function useSidePanelHighlights(options: {
  readonly isConfigured: boolean;
  readonly dirtyNoteIdsRef: MutableRefObject<Set<string>>;
  readonly flushPendingNotesRef?: MutableRefObject<((contextKey?: string) => void) | null>;
  readonly activeContextKeyRef?: MutableRefObject<string>;
  readonly commitBeforeSwitchRef?: MutableRefObject<(() => void) | null>;
  readonly onBackgroundNoteSaveFailed?: (
    contextKey: string,
    highlightId: EntityCommentId,
    bodyMarkdown: string,
  ) => void;
}) {
  const {
    isConfigured,
    dirtyNoteIdsRef,
    flushPendingNotesRef,
    activeContextKeyRef,
    commitBeforeSwitchRef,
    onBackgroundNoteSaveFailed,
  } = options;
  const { t } = useInkadeTranslation();
  const patch = useSidePanelStore((s) => s.patch);

  const [noteSaveErrors, setNoteSaveErrors] = useState<Readonly<Record<string, string>>>({});
  const mountedRef = useRef(true);
  const noteSaveTimersRef = useRef<Map<EntityCommentId, ReturnType<typeof setTimeout>>>(new Map());
  const savedClearTimersRef = useRef<Map<EntityCommentId, ReturnType<typeof setTimeout>>>(new Map());
  const noteSaveSeqRef = useRef<Map<EntityCommentId, number>>(new Map());
  const pendingNotesRef = useRef<Map<EntityCommentId, PendingHighlightNoteEntry>>(new Map());
  const pendingDeleteTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingDeleteRef = useRef<{
    readonly highlight: EntityCommentRecord;
    readonly contextKey: string;
    readonly scopeKey: string;
    readonly docId: string | undefined;
  } | null>(null);

  const clearNoteError = useCallback((highlightId: EntityCommentId) => {
    if (!mountedRef.current) return;
    setNoteSaveErrors((prev) => {
      if (!(highlightId in prev)) return prev;
      const next = { ...prev };
      delete next[highlightId];
      return next;
    });
  }, []);

  const commitPendingDeleteImmediately = useCallback(async () => {
    const pending = pendingDeleteRef.current;
    if (!pending) return;
    pendingDeleteRef.current = null;
    if (pendingDeleteTimerRef.current) {
      clearTimeout(pendingDeleteTimerRef.current);
      pendingDeleteTimerRef.current = null;
    }
    if (!activeContextKeyRef || activeContextKeyRef.current === pending.contextKey) {
      patch({ pendingDeleteHl: null });
    }
    const cfg = useClipperSettingsStore.getState().settings;
    if (!cfg.serverUrl || !cfg.token) return;
    if (resolveSidePanelScopeKey(cfg.serverUrl, cfg.token) !== pending.scopeKey) return;
    try {
      await createClipperSdkClient(cfg).comments.delete(pending.highlight.id);
    } catch (err) {
      console.warn("[Inkade Clipper] Failed to finalize highlight delete:", err);
      const stillSameContext =
        (!activeContextKeyRef || activeContextKeyRef.current === pending.contextKey) &&
        useSidePanelStore.getState().lookup?.document?.id === pending.docId;
      if (stillSameContext) {
        const currentLookup = useSidePanelStore.getState().lookup;
        if (currentLookup && !currentLookup.comments.some((c) => c.id === pending.highlight.id)) {
          patch({
            lookup: {
              ...currentLookup,
              comments: [pending.highlight, ...currentLookup.comments],
            },
            status: statusError(
              t("clipper.highlightFailed", {
                error: formatLocalizedClipperError(err, {
                  fallback: t("common.unknownError"),
                  isWriteOperation: true,
                  t,
                }),
              }),
            ),
          });
        }
      }
    }
  }, [activeContextKeyRef, patch, t]);

  const broadcastHighlightsToTab = useCallback(
    async (docId: string | undefined, items: readonly EntityCommentRecord[]) => {
      const tabId = useSidePanelStore.getState().activeTab?.id;
      if (!tabId) return;
      try {
        await sendMessageEnsuringScript(tabId, "content-page-ui.js", {
          type: CLIPPER_MESSAGES.renderHighlights,
          documentId: docId,
          comments: items,
        });
      } catch (err) {
        console.warn("[Inkade Clipper] Failed to sync highlights to tab:", err);
      }
    },
    [],
  );

  const handleLocateHighlight = useCallback(
    async (highlightId: EntityCommentId) => {
      const state = useSidePanelStore.getState();
      const target = state.lookup?.comments.find((h) => h.id === highlightId);
      if (target && !isTextQuoteComment(target)) {
        return;
      }
      const tabId = state.activeTab?.id;
      const startedKey = readContextKey(activeContextKeyRef);
      if (!tabId) return;
      try {
        if (state.lookup?.comments) {
          await sendMessageEnsuringScript(tabId, "content-page-ui.js", {
            type: CLIPPER_MESSAGES.renderHighlights,
            documentId: state.lookup.document?.id,
            comments: state.lookup.comments,
          });
        }
        const res = await sendMessageEnsuringScript<{ readonly ok?: boolean; readonly found?: boolean }>(
          tabId,
          "content-page-ui.js",
          {
            type: CLIPPER_MESSAGES.scrollToHighlight,
            commentId: highlightId,
          },
        );
        if (activeContextKeyRef && activeContextKeyRef.current !== startedKey) return;
        if (res && res.found === false) {
          const prevDrifted = useSidePanelStore.getState().driftedHighlightIds;
          const nextDrifted = prevDrifted.includes(highlightId)
            ? prevDrifted
            : [...prevDrifted, highlightId];
          patch({
            driftedHighlightIds: nextDrifted,
            status: statusError(t("clipper.sidePanelHighlightDriftedToast")),
          });
        } else {
          const prevDrifted = useSidePanelStore.getState().driftedHighlightIds;
          if (prevDrifted.includes(highlightId)) {
            patch({ driftedHighlightIds: prevDrifted.filter((id) => id !== highlightId) });
          }
        }
      } catch (err) {
        console.warn("[Inkade Clipper] Failed to scroll to highlight in tab:", err);
      }
    },
    [activeContextKeyRef, patch, t],
  );

  const handleUpdateHighlight = useCallback(
    async (
      highlightId: EntityCommentId,
      patchInput: { readonly color?: CommentColor; readonly bodyMarkdown?: string },
      opts?: { readonly silentToast?: boolean },
    ) => {
      const state = useSidePanelStore.getState();
      const startedKey = readContextKey(activeContextKeyRef);
      const startedDocId = state.lookup?.document?.id;
      const startedSettings = useClipperSettingsStore.getState().settings;
      const startedScopeKey = resolveSidePanelScopeKey(
        startedSettings.serverUrl,
        startedSettings.token,
      );
      if (!isConfigured || !state.lookup) {
        if (patchInput.bodyMarkdown !== undefined) {
          dirtyNoteIdsRef.current.add(highlightId);
          setNoteSaveErrors((prev) => ({
            ...prev,
            [highlightId]: t("clipper.sidePanelDisconnectedTitle"),
          }));
          patch({
            noteSaveStates: { ...state.noteSaveStates, [highlightId]: "dirty" },
          });
        }
        return;
      }
      const seq = (noteSaveSeqRef.current.get(highlightId) ?? 0) + 1;
      noteSaveSeqRef.current.set(highlightId, seq);
      const prevSavedTimer = savedClearTimersRef.current.get(highlightId);
      if (prevSavedTimer) {
        clearTimeout(prevSavedTimer);
        savedClearTimersRef.current.delete(highlightId);
      }
      const isCurrentContext = () => {
        const latestSettings = useClipperSettingsStore.getState().settings;
        const latestScopeKey = resolveSidePanelScopeKey(
          latestSettings.serverUrl,
          latestSettings.token,
        );
        return (
          latestScopeKey === startedScopeKey &&
          (!activeContextKeyRef || activeContextKeyRef.current === startedKey) &&
          useSidePanelStore.getState().lookup?.document?.id === startedDocId
        );
      };
      const setSaveState = (next: NoteSaveState) => {
        if (!isCurrentContext()) return;
        patch({
          noteSaveStates: { ...useSidePanelStore.getState().noteSaveStates, [highlightId]: next },
        });
      };
      patch({ busyHlId: highlightId });
      if (patchInput.bodyMarkdown !== undefined) {
        clearNoteError(highlightId);
        setSaveState("saving");
      }
      try {
        const client = createClipperSdkClient(startedSettings);
        const updated = await client.comments.update(highlightId, patchInput);
        if (!updated?.id) {
          throw new Error("Empty comment update acknowledgement");
        }
        const stillLatest = noteSaveSeqRef.current.get(highlightId) === seq;
        if (patchInput.bodyMarkdown !== undefined && stillLatest) {
          const pendingEntry = pendingNotesRef.current.get(highlightId);
          if (pendingEntry && pendingEntry.contextKey === startedKey && pendingEntry.scopeKey === startedScopeKey) {
            pendingNotesRef.current.delete(highlightId);
          }
        }
        if (isCurrentContext()) {
          const currentLookup = useSidePanelStore.getState().lookup;
          if (currentLookup) {
            const nextComments = currentLookup.comments.map((h) =>
              h.id === highlightId ? updated : h,
            );
            patch({ lookup: { ...currentLookup, comments: nextComments } });
            await broadcastHighlightsToTab(currentLookup.document?.id, nextComments);
          }
          if (patchInput.bodyMarkdown !== undefined && stillLatest) {
            dirtyNoteIdsRef.current.delete(highlightId);
            clearNoteError(highlightId);
            setSaveState("saved");
            const clearTimer = setTimeout(() => {
              savedClearTimersRef.current.delete(highlightId);
              if (!isCurrentContext()) return;
              const latest = useSidePanelStore.getState().noteSaveStates;
              if (latest[highlightId] === "saved") {
                const nextStates = { ...latest };
                delete nextStates[highlightId];
                patch({ noteSaveStates: nextStates });
              }
            }, 2000);
            savedClearTimersRef.current.set(highlightId, clearTimer);
          }
          if (!opts?.silentToast) {
            patch({ status: statusSuccess(t("clipper.highlightUpdated")) });
          }
        }
      } catch (err) {
        const errMsg = formatLocalizedClipperError(err, {
          fallback: t("common.unknownError"),
          isWriteOperation: true,
          t,
        });
        const stillLatest = noteSaveSeqRef.current.get(highlightId) === seq;
        if (patchInput.bodyMarkdown !== undefined && stillLatest) {
          if (isCurrentContext()) {
            dirtyNoteIdsRef.current.add(highlightId);
            pendingNotesRef.current.set(highlightId, {
              bodyMarkdown: patchInput.bodyMarkdown,
              contextKey: startedKey,
              scopeKey: startedScopeKey,
            });
            if (mountedRef.current) {
              setNoteSaveErrors((prev) => ({ ...prev, [highlightId]: errMsg }));
              setSaveState("dirty");
            }
          } else if (startedKey) {
            onBackgroundNoteSaveFailed?.(startedKey, highlightId, patchInput.bodyMarkdown);
          }
        }
        if (isCurrentContext()) {
          patch({
            status: statusError(t("clipper.highlightFailed", { error: errMsg })),
          });
        }
      } finally {
        if (isCurrentContext()) {
          patch({ busyHlId: null });
        }
      }
    },
    [
      activeContextKeyRef,
      broadcastHighlightsToTab,
      clearNoteError,
      dirtyNoteIdsRef,
      isConfigured,
      onBackgroundNoteSaveFailed,
      patch,
      t,
    ],
  );

  const flushAllPendingNotes = useCallback((explicitContextKey?: string) => {
    for (const timer of noteSaveTimersRef.current.values()) {
      clearTimeout(timer);
    }
    noteSaveTimersRef.current.clear();
    if (pendingNotesRef.current.size === 0) return;
    const cfg = useClipperSettingsStore.getState().settings;
    if (!cfg.serverUrl || !cfg.token) return;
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
      // The dirty/pending entry stays until the request resolves: clearing it up front meant the
      // last ≤700 ms of typing was lost on close (the browser cancels in-flight fetches) and the
      // cleared dirty state guaranteed nothing retried it when the panel reopened.
      void (async () => {
        await handleUpdateHighlight(
          highlightId,
          { bodyMarkdown: entry.bodyMarkdown },
          { silentToast: true },
        );
        // `handleUpdateHighlight` keeps the id dirty when the request failed, so a failed flush
        // stays pending for the next attempt instead of being silently dropped.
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
  }, [activeContextKeyRef, dirtyNoteIdsRef, handleUpdateHighlight]);

  useEffect(() => {
    mountedRef.current = true;
    const savedClearTimers = savedClearTimersRef.current;
    if (flushPendingNotesRef) {
      flushPendingNotesRef.current = flushAllPendingNotes;
    }
    if (commitBeforeSwitchRef) {
      commitBeforeSwitchRef.current = () => {
        for (const timer of noteSaveTimersRef.current.values()) clearTimeout(timer);
        noteSaveTimersRef.current.clear();
        for (const timer of savedClearTimers.values()) clearTimeout(timer);
        savedClearTimers.clear();
        pendingNotesRef.current.clear();
        if (mountedRef.current) setNoteSaveErrors({});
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
      if (flushPendingNotesRef) {
        flushPendingNotesRef.current = null;
      }
      if (commitBeforeSwitchRef) {
        commitBeforeSwitchRef.current = null;
      }
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onVisibility);
      }
      if (typeof window !== "undefined") {
        window.removeEventListener("pagehide", onPageHide);
      }
      flushAllPendingNotes();
      if (pendingDeleteTimerRef.current) clearTimeout(pendingDeleteTimerRef.current);
      for (const timer of savedClearTimers.values()) clearTimeout(timer);
      savedClearTimers.clear();
    };
  }, [commitBeforeSwitchRef, commitPendingDeleteImmediately, flushAllPendingNotes, flushPendingNotesRef]);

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
    [activeContextKeyRef, clearNoteError, dirtyNoteIdsRef, handleUpdateHighlight, patch],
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
    [activeContextKeyRef, dirtyNoteIdsRef, handleUpdateHighlight],
  );

  const handleDeleteHighlightWithUndo = useCallback(
    async (hl: EntityCommentRecord) => {
      const state = useSidePanelStore.getState();
      if (!isConfigured || !state.lookup) return;
      await commitPendingDeleteImmediately();

      const currentLookup = useSidePanelStore.getState().lookup;
      if (!currentLookup) return;
      const remaining = currentLookup.comments.filter((item) => item.id !== hl.id);
      const cfg = useClipperSettingsStore.getState().settings;
      pendingDeleteRef.current = {
        highlight: hl,
        contextKey: readContextKey(activeContextKeyRef),
        scopeKey: resolveSidePanelScopeKey(cfg.serverUrl, cfg.token),
        docId: currentLookup.document?.id,
      };
      patch({
        lookup: { ...currentLookup, comments: remaining },
        pendingDeleteHl: hl,
      });
      await broadcastHighlightsToTab(currentLookup.document?.id, remaining);

      pendingDeleteTimerRef.current = setTimeout(() => {
        void commitPendingDeleteImmediately();
      }, 5000);
    },
    [activeContextKeyRef, broadcastHighlightsToTab, commitPendingDeleteImmediately, isConfigured, patch],
  );

  const handleUndoDeleteHighlight = useCallback(async () => {
    const pending = pendingDeleteRef.current;
    const currentLookup = useSidePanelStore.getState().lookup;
    if (!pending || !currentLookup) return;
    if (activeContextKeyRef && activeContextKeyRef.current !== pending.contextKey) return;
    pendingDeleteRef.current = null;
    if (pendingDeleteTimerRef.current) {
      clearTimeout(pendingDeleteTimerRef.current);
      pendingDeleteTimerRef.current = null;
    }
    const restored = [pending.highlight, ...currentLookup.comments];
    patch({
      pendingDeleteHl: null,
      lookup: { ...currentLookup, comments: restored },
    });
    await broadcastHighlightsToTab(currentLookup.document?.id, restored);
  }, [activeContextKeyRef, broadcastHighlightsToTab, patch]);

  return {
    noteSaveErrors,
    handleLocateHighlight,
    handleUpdateHighlight,
    handleNoteInputChange,
    flushHighlightNoteNow,
    flushAllPendingNotes,
    handleDeleteHighlightWithUndo,
    handleUndoDeleteHighlight,
  };
}
