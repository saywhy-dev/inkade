import type { EntityCommentRecord } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { useCallback, useRef, type MutableRefObject } from "react";
import { createClipperSdkClient } from "../../core/connection.ts";
import { CLIPPER_MESSAGES } from "../../shared/runtime-protocol.ts";
import { formatLocalizedClipperError } from "../../shared/error-format.ts";
import { sendMessageEnsuringScript } from "../../shared/webext.ts";
import { statusError } from "../shared/clipper-ui-helpers.ts";
import { useClipperSettingsStore } from "../stores/settings-store.ts";
import { useSidePanelStore } from "../stores/sidepanel-store.ts";
import { resolveSidePanelScopeKey } from "./sidepanel-draft-isolation.ts";

function readContextKey(ref?: MutableRefObject<string>): string {
  return ref ? ref.current : "";
}

export function useSidePanelHighlightDelete(options: {
  readonly isConfigured: boolean;
  readonly activeContextKeyRef?: MutableRefObject<string> | undefined;
}) {
  const { isConfigured, activeContextKeyRef } = options;
  const { t } = useInkadeTranslation();
  const patch = useSidePanelStore((s) => s.patch);

  const pendingDeleteTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingDeleteRef = useRef<{
    readonly highlight: EntityCommentRecord;
    readonly contextKey: string;
    readonly scopeKey: string;
    readonly docId: string | undefined;
  } | null>(null);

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

  const clearPendingDeleteTimer = useCallback(() => {
    if (pendingDeleteTimerRef.current) {
      clearTimeout(pendingDeleteTimerRef.current);
      pendingDeleteTimerRef.current = null;
    }
  }, []);

  return {
    broadcastHighlightsToTab,
    commitPendingDeleteImmediately,
    clearPendingDeleteTimer,
    handleDeleteHighlightWithUndo,
    handleUndoDeleteHighlight,
  };
}
