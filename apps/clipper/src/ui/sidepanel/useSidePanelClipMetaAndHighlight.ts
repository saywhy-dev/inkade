import { asDocumentId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { useCallback, type MutableRefObject } from "react";
import { createClipperSdkClient } from "../../core/connection.ts";
import { CLIPPER_MESSAGES } from "../../shared/runtime-protocol.ts";
import type { ClipperSettings } from "../../shared/storage/types.ts";
import { formatLocalizedClipperError } from "../../shared/error-format.ts";
import { statusError, statusSuccess } from "../shared/clipper-ui-helpers.ts";
import { submitClipViaBackground } from "../shared/submitClipViaBackground.ts";
import { useClipperSettingsStore } from "../stores/settings-store.ts";
import { useSidePanelStore } from "../stores/sidepanel-store.ts";
import { readContextKey } from "./sidepanel-ade-helpers.ts";

export function useSidePanelClipMetaAndHighlight(options: {
  readonly isConfigured: boolean;
  readonly settings: ClipperSettings;
  readonly refreshContext: (
    overrideSettings?: ClipperSettings,
    opts?: { readonly lookupOnly?: boolean },
  ) => Promise<void>;
  readonly activeContextKeyRef?: MutableRefObject<string> | undefined;
  readonly onSavedCaptureDraft?:
    | ((targetKey: string, mode: "clip" | "meta" | "highlight") => void)
    | undefined;
}) {
  const { isConfigured, settings, refreshContext, activeContextKeyRef, onSavedCaptureDraft } =
    options;
  const { t } = useInkadeTranslation();
  const applyOfflineQueueSnapshotAck = useClipperSettingsStore(
    (s) => s.applyOfflineQueueSnapshotAck,
  );
  const patch = useSidePanelStore((s) => s.patch);

  const handleSaveClipMeta = useCallback(
    async (flushedTags?: readonly string[]) => {
      const state = useSidePanelStore.getState();
      const startedKey = readContextKey(activeContextKeyRef);
      const isSameContext = () => !activeContextKeyRef || activeContextKeyRef.current === startedKey;
      const targetDoc = state.lookup?.document;
      if (!isConfigured || !targetDoc || state.savingMeta) return;
      const nextTags = flushedTags ? [...flushedTags] : state.clipTagsDraft;
      const nextTitle = state.clipTitleDraft.trim() || targetDoc.title;
      patch({ savingMeta: true, status: null, clipTagsDraft: nextTags });
      try {
        const client = createClipperSdkClient(settings);
        const updated = await client.documents.update(targetDoc.id, {
          title: nextTitle,
          tags: nextTags,
          ...(state.spaceId ? { spaceId: state.spaceId } : {}),
          changeSummary: t("clipper.changeSummaryClipMetadataSavedSidePanel"),
        });
        onSavedCaptureDraft?.(startedKey, "meta");
        if (!isSameContext()) return;
        const currentLookup = useSidePanelStore.getState().lookup;
        if (currentLookup && currentLookup.document?.id === targetDoc.id) {
          patch({
            lookup: { ...currentLookup, document: updated },
            clipTitleDraft: updated.title,
            clipTagsDraft: [...updated.tags],
          });
        }
        patch({ status: statusSuccess(t("clipper.sidePanelMetaSaved"), updated.id) });
      } catch (err) {
        if (!isSameContext()) return;
        patch({
          status: statusError(
            t("clipper.clipFailed", {
              error: formatLocalizedClipperError(err, {
                fallback: t("common.unknownError"),
                isWriteOperation: true,
                t,
              }),
            }),
          ),
        });
      } finally {
        if (isSameContext()) {
          patch({ savingMeta: false });
        }
      }
    },
    [activeContextKeyRef, isConfigured, onSavedCaptureDraft, patch, settings, t],
  );

  const handleQuickCreateHighlight = useCallback(async () => {
    const state = useSidePanelStore.getState();
    const startedKey = readContextKey(activeContextKeyRef);
    const isSameContext = () => !activeContextKeyRef || activeContextKeyRef.current === startedKey;
    if (!state.selection || !isConfigured || state.creatingHighlight) return;
    patch({ creatingHighlight: true, status: null });
    try {
      const res = await submitClipViaBackground<{
        readonly ok: boolean;
        readonly documentId?: string;
        readonly queued?: boolean;
        readonly authRequired?: boolean;
        readonly message?: string;
        readonly error?: string;
        readonly snapshot?: unknown;
      }>(
        {
          type: CLIPPER_MESSAGES.bgSyncHighlight,
          tabId: state.activeTab?.id,
          article: state.extracted ?? undefined,
          title: state.extracted?.title ?? state.selection.title,
          spaceId: state.spaceId || settings.defaultSpaceId || undefined,
          tags: [...settings.defaultTags],
          existingDocumentId: state.lookup?.document?.id,
          anchor: state.selection,
          color: state.selectionHighlightColor,
          bodyMarkdown: state.selectionHighlightNote.trim(),
        },
        t("common.unknownError"),
      );
      if (res) {
        if (res.queued) applyOfflineQueueSnapshotAck(res.snapshot);
        if (res.authRequired) {
          if (!isSameContext()) return;
          patch({
            status: statusError(
              res.message ||
                t("clipper.clipQueuedAuthRequired", {
                  title: state.extracted?.title ?? state.selection.title,
                }),
            ),
            connectionStatus: "error",
            connectionError: t("clipper.errorUnauthorized"),
          });
          return;
        }
        onSavedCaptureDraft?.(startedKey, "highlight");
        if (!isSameContext()) return;
        patch({
          selectionHighlightNote: "",
          status: statusSuccess(
            res.message || t("clipper.highlightSuccess", { title: state.extracted?.title ?? "" }),
            res.documentId ? asDocumentId(res.documentId) : undefined,
          ),
        });
        await refreshContext(settings, { lookupOnly: true });
      }
    } catch (err) {
      if (!isSameContext()) return;
      patch({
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
    } finally {
      if (isSameContext()) {
        patch({ creatingHighlight: false });
      }
    }
  }, [activeContextKeyRef, applyOfflineQueueSnapshotAck, isConfigured, onSavedCaptureDraft, patch, refreshContext, settings, t]);

  return { handleSaveClipMeta, handleQuickCreateHighlight };
}
