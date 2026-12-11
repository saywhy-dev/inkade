import type { DocumentHighlight, HighlightColor, HighlightId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { useCallback, useEffect, useRef, type MutableRefObject } from "react";
import { createClipperSdkClient } from "../../core/connection.ts";
import { CLIPPER_MESSAGES } from "../../shared/runtime-protocol.ts";
import { formatErrorMessage, sendMessageEnsuringScript } from "../../shared/webext.ts";
import { statusError, statusSuccess } from "../shared/clipper-ui-helpers.ts";
import { useClipperSettingsStore } from "../stores/settings-store.ts";
import { useSidePanelStore, type NoteSaveState } from "../stores/sidepanel-store.ts";

export function useSidePanelHighlights(options: {
  readonly isConfigured: boolean;
  readonly dirtyNoteIdsRef: MutableRefObject<Set<string>>;
  readonly flushPendingNotesRef?: MutableRefObject<(() => void) | null>;
}) {
  const { isConfigured, dirtyNoteIdsRef, flushPendingNotesRef } = options;
  const { t } = useInkadeTranslation();
  const settings = useClipperSettingsStore((s) => s.settings);
  const patch = useSidePanelStore((s) => s.patch);

  const noteSaveTimersRef = useRef<Map<HighlightId, ReturnType<typeof setTimeout>>>(new Map());
  const pendingNotesRef = useRef<Map<HighlightId, string>>(new Map());
  const pendingDeleteTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingDeleteRef = useRef<DocumentHighlight | null>(null);

  const commitPendingDeleteImmediately = useCallback(async () => {
    const hl = pendingDeleteRef.current;
    if (!hl) return;
    pendingDeleteRef.current = null;
    if (pendingDeleteTimerRef.current) {
      clearTimeout(pendingDeleteTimerRef.current);
      pendingDeleteTimerRef.current = null;
    }
    patch({ pendingDeleteHl: null });
    const cfg = useClipperSettingsStore.getState().settings;
    if (!cfg.serverUrl || !cfg.token) return;
    try {
      await createClipperSdkClient(cfg).highlights.delete(hl.id);
    } catch (err) {
      console.warn("[Inkade Clipper] Failed to finalize highlight delete:", err);
    }
  }, [patch]);

  const broadcastHighlightsToTab = useCallback(
    async (docId: string | undefined, items: readonly DocumentHighlight[]) => {
      const tabId = useSidePanelStore.getState().activeTab?.id;
      if (!tabId) return;
      try {
        await sendMessageEnsuringScript(tabId, "content-page-ui.js", {
          type: CLIPPER_MESSAGES.renderHighlights,
          documentId: docId,
          highlights: items,
        });
      } catch (err) {
        console.warn("[Inkade Clipper] Failed to sync highlights to tab:", err);
      }
    },
    [],
  );

  const handleLocateHighlight = useCallback(
    async (highlightId: HighlightId) => {
      const state = useSidePanelStore.getState();
      const target = state.lookup?.highlights.find((h) => h.id === highlightId);
      if (target && (target.anchorKind === "document" || target.quote.trim().length === 0)) {
        return;
      }
      const tabId = state.activeTab?.id;
      if (!tabId) return;
      try {
        if (state.lookup?.highlights) {
          await sendMessageEnsuringScript(tabId, "content-page-ui.js", {
            type: CLIPPER_MESSAGES.renderHighlights,
            documentId: state.lookup.document?.id,
            highlights: state.lookup.highlights,
          });
        }
        const res = await sendMessageEnsuringScript<{ readonly ok?: boolean; readonly found?: boolean }>(
          tabId,
          "content-page-ui.js",
          {
            type: CLIPPER_MESSAGES.scrollToHighlight,
            highlightId,
          },
        );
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
    [patch, t],
  );

  const handleUpdateHighlight = useCallback(
    async (
      highlightId: HighlightId,
      patchInput: { readonly color?: HighlightColor; readonly noteMarkdown?: string },
      opts?: { readonly silentToast?: boolean },
    ) => {
      const state = useSidePanelStore.getState();
      if (!isConfigured || !state.lookup) return;
      const setSaveState = (next: NoteSaveState) =>
        patch({
          noteSaveStates: { ...useSidePanelStore.getState().noteSaveStates, [highlightId]: next },
        });
      patch({ busyHlId: highlightId });
      if (patchInput.noteMarkdown !== undefined) setSaveState("saving");
      try {
        const client = createClipperSdkClient(settings);
        const updated = await client.highlights.update(highlightId, patchInput);
        const currentLookup = useSidePanelStore.getState().lookup;
        if (currentLookup) {
          const nextHighlights = currentLookup.highlights.map((h) =>
            h.id === highlightId ? updated : h,
          );
          patch({ lookup: { ...currentLookup, highlights: nextHighlights } });
          await broadcastHighlightsToTab(currentLookup.document?.id, nextHighlights);
        }
        if (patchInput.noteMarkdown !== undefined) {
          dirtyNoteIdsRef.current.delete(highlightId);
          pendingNotesRef.current.delete(highlightId);
          setSaveState("saved");
          window.setTimeout(() => {
            const latest = useSidePanelStore.getState().noteSaveStates;
            if (latest[highlightId] === "saved") {
              const nextStates = { ...latest };
              delete nextStates[highlightId];
              patch({ noteSaveStates: nextStates });
            }
          }, 2000);
        }
        if (!opts?.silentToast) {
          patch({ status: statusSuccess(t("clipper.highlightUpdated")) });
        }
      } catch (err) {
        if (patchInput.noteMarkdown !== undefined) setSaveState("dirty");
        patch({
          status: statusError(
            t("clipper.highlightFailed", { error: formatErrorMessage(err, t("common.unknownError")) }),
          ),
        });
      } finally {
        patch({ busyHlId: null });
      }
    },
    [broadcastHighlightsToTab, dirtyNoteIdsRef, isConfigured, patch, settings, t],
  );

  const flushAllPendingNotes = useCallback(() => {
    for (const timer of noteSaveTimersRef.current.values()) {
      clearTimeout(timer);
    }
    noteSaveTimersRef.current.clear();
    if (pendingNotesRef.current.size === 0) return;
    const cfg = useClipperSettingsStore.getState().settings;
    if (!cfg.serverUrl || !cfg.token) return;
    const entries = [...pendingNotesRef.current.entries()];
    for (const [highlightId, noteMarkdown] of entries) {
      // The dirty/pending entry stays until the request resolves: clearing it up front meant the
      // last ≤700 ms of typing was lost on close (the browser cancels in-flight fetches) and the
      // cleared dirty state guaranteed nothing retried it when the panel reopened.
      void (async () => {
        await handleUpdateHighlight(highlightId, { noteMarkdown }, { silentToast: true });
        // `handleUpdateHighlight` keeps the id dirty when the request failed, so a failed flush
        // stays pending for the next attempt instead of being silently dropped.
        if (!dirtyNoteIdsRef.current.has(highlightId)) {
          pendingNotesRef.current.delete(highlightId);
        }
      })();
    }
  }, [dirtyNoteIdsRef, handleUpdateHighlight]);

  useEffect(() => {
    if (flushPendingNotesRef) {
      flushPendingNotesRef.current = flushAllPendingNotes;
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
      if (flushPendingNotesRef) {
        flushPendingNotesRef.current = null;
      }
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onVisibility);
      }
      if (typeof window !== "undefined") {
        window.removeEventListener("pagehide", onPageHide);
      }
      flushAllPendingNotes();
      if (pendingDeleteTimerRef.current) clearTimeout(pendingDeleteTimerRef.current);
    };
  }, [commitPendingDeleteImmediately, flushAllPendingNotes, flushPendingNotesRef]);

  const handleNoteInputChange = useCallback(
    (highlightId: HighlightId, nextValue: string) => {
      const state = useSidePanelStore.getState();
      dirtyNoteIdsRef.current.add(highlightId);
      pendingNotesRef.current.set(highlightId, nextValue);
      patch({
        noteDrafts: { ...state.noteDrafts, [highlightId]: nextValue },
        noteSaveStates: { ...state.noteSaveStates, [highlightId]: "dirty" },
      });

      const prior = noteSaveTimersRef.current.get(highlightId);
      if (prior) clearTimeout(prior);
      const timer = setTimeout(() => {
        noteSaveTimersRef.current.delete(highlightId);
        pendingNotesRef.current.delete(highlightId);
        void handleUpdateHighlight(highlightId, { noteMarkdown: nextValue }, { silentToast: true });
      }, 700);
      noteSaveTimersRef.current.set(highlightId, timer);
    },
    [dirtyNoteIdsRef, handleUpdateHighlight, patch],
  );

  const flushHighlightNoteNow = useCallback(
    (highlightId: HighlightId) => {
      const pendingTimer = noteSaveTimersRef.current.get(highlightId);
      if (pendingTimer) {
        clearTimeout(pendingTimer);
        noteSaveTimersRef.current.delete(highlightId);
      }
      if (!dirtyNoteIdsRef.current.has(highlightId) && !pendingNotesRef.current.has(highlightId)) {
        return;
      }
      pendingNotesRef.current.delete(highlightId);
      const noteMarkdown = useSidePanelStore.getState().noteDrafts[highlightId] ?? "";
      void handleUpdateHighlight(highlightId, { noteMarkdown }, { silentToast: true });
    },
    [dirtyNoteIdsRef, handleUpdateHighlight],
  );

  const handleDeleteHighlightWithUndo = useCallback(
    async (hl: DocumentHighlight) => {
      const state = useSidePanelStore.getState();
      if (!isConfigured || !state.lookup) return;
      await commitPendingDeleteImmediately();

      const currentLookup = useSidePanelStore.getState().lookup;
      if (!currentLookup) return;
      const remaining = currentLookup.highlights.filter((item) => item.id !== hl.id);
      pendingDeleteRef.current = hl;
      patch({
        lookup: { ...currentLookup, highlights: remaining },
        pendingDeleteHl: hl,
      });
      await broadcastHighlightsToTab(currentLookup.document?.id, remaining);

      pendingDeleteTimerRef.current = setTimeout(() => {
        void commitPendingDeleteImmediately();
      }, 5000);
    },
    [broadcastHighlightsToTab, commitPendingDeleteImmediately, isConfigured, patch],
  );

  const handleUndoDeleteHighlight = useCallback(async () => {
    const hl = pendingDeleteRef.current;
    const currentLookup = useSidePanelStore.getState().lookup;
    if (!hl || !currentLookup) return;
    pendingDeleteRef.current = null;
    if (pendingDeleteTimerRef.current) {
      clearTimeout(pendingDeleteTimerRef.current);
      pendingDeleteTimerRef.current = null;
    }
    const restored = [hl, ...currentLookup.highlights];
    patch({
      pendingDeleteHl: null,
      lookup: { ...currentLookup, highlights: restored },
    });
    await broadcastHighlightsToTab(currentLookup.document?.id, restored);
  }, [broadcastHighlightsToTab, patch]);

  return {
    handleLocateHighlight,
    handleUpdateHighlight,
    handleNoteInputChange,
    flushHighlightNoteNow,
    flushAllPendingNotes,
    handleDeleteHighlightWithUndo,
    handleUndoDeleteHighlight,
  };
}
