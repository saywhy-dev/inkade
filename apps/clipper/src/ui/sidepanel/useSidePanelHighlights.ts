import type { CommentColor, EntityCommentId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { useCallback, useRef, useState, type MutableRefObject } from "react";
import { createClipperSdkClient } from "../../core/connection.ts";
import { isTextQuoteComment } from "../../shared/comment-helpers.ts";
import { CLIPPER_MESSAGES } from "../../shared/runtime-protocol.ts";
import { formatLocalizedClipperError } from "../../shared/error-format.ts";
import { sendMessageEnsuringScript } from "../../shared/webext.ts";
import { statusError, statusSuccess } from "../shared/clipper-ui-helpers.ts";
import { useClipperSettingsStore } from "../stores/settings-store.ts";
import { useSidePanelStore, type NoteSaveState } from "../stores/sidepanel-store.ts";
import { resolveSidePanelScopeKey } from "./sidepanel-draft-isolation.ts";
import { useSidePanelHighlightDelete } from "./useSidePanelHighlightDelete.ts";
import {
  useSidePanelHighlightNotes,
  type PendingHighlightNoteEntry,
} from "./useSidePanelHighlightNotes.ts";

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

  const {
    broadcastHighlightsToTab,
    commitPendingDeleteImmediately,
    clearPendingDeleteTimer,
    handleDeleteHighlightWithUndo,
    handleUndoDeleteHighlight,
  } = useSidePanelHighlightDelete({ isConfigured, activeContextKeyRef });

  const clearNoteError = useCallback((highlightId: EntityCommentId) => {
    if (!mountedRef.current) return;
    setNoteSaveErrors((prev) => {
      if (!(highlightId in prev)) return prev;
      const next = { ...prev };
      delete next[highlightId];
      return next;
    });
  }, []);

  const clearAllNoteErrors = useCallback(() => {
    if (mountedRef.current) setNoteSaveErrors({});
  }, []);

  const handleLocateHighlight = useCallback(
    async (highlightId: EntityCommentId) => {
      const state = useSidePanelStore.getState();
      const target = state.lookup?.comments.find((h) => h.id === highlightId);
      if (target && !isTextQuoteComment(target)) return;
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
          { type: CLIPPER_MESSAGES.scrollToHighlight, commentId: highlightId },
        );
        if (activeContextKeyRef && activeContextKeyRef.current !== startedKey) return;
        const prevDrifted = useSidePanelStore.getState().driftedHighlightIds;
        if (res && res.found === false) {
          patch({
            driftedHighlightIds: prevDrifted.includes(highlightId)
              ? prevDrifted
              : [...prevDrifted, highlightId],
            status: statusError(t("clipper.sidePanelHighlightDriftedToast")),
          });
        } else if (prevDrifted.includes(highlightId)) {
          patch({ driftedHighlightIds: prevDrifted.filter((id) => id !== highlightId) });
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
      const startedScopeKey = resolveSidePanelScopeKey(startedSettings.serverUrl, startedSettings.token);
      if (!isConfigured || !state.lookup) {
        if (patchInput.bodyMarkdown !== undefined) {
          dirtyNoteIdsRef.current.add(highlightId);
          setNoteSaveErrors((prev) => ({
            ...prev,
            [highlightId]: t("clipper.sidePanelDisconnectedTitle"),
          }));
          patch({ noteSaveStates: { ...state.noteSaveStates, [highlightId]: "dirty" } });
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
        return (
          resolveSidePanelScopeKey(latestSettings.serverUrl, latestSettings.token) === startedScopeKey &&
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
        const updated = await createClipperSdkClient(startedSettings).comments.update(
          highlightId,
          patchInput,
        );
        if (!updated?.id) throw new Error("Empty comment update acknowledgement");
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
            const nextComments = currentLookup.comments.map((h) => (h.id === highlightId ? updated : h));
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
          if (!opts?.silentToast) patch({ status: statusSuccess(t("clipper.highlightUpdated")) });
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
          patch({ status: statusError(t("clipper.highlightFailed", { error: errMsg })) });
        }
      } finally {
        if (isCurrentContext() && useSidePanelStore.getState().busyHlId === highlightId) {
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

  const notes = useSidePanelHighlightNotes({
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
  });

  return {
    noteSaveErrors,
    handleLocateHighlight,
    handleUpdateHighlight,
    ...notes,
    handleDeleteHighlightWithUndo,
    handleUndoDeleteHighlight,
  };
}
