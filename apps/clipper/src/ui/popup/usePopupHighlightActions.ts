import { asDocumentId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { useCallback } from "react";
import { createClipperSdkClient } from "../../core/connection.ts";
import { syncHighlightToInkade, syncSelectionClipToInkade } from "../../core/sync.ts";
import { submitClipWithFeedback } from "../../shared/clip-submission.ts";
import { CLIPPER_MESSAGES } from "../../shared/runtime-protocol.ts";
import { formatLocalizedClipperError } from "../../shared/error-format.ts";
import { statusError, statusSuccess } from "../shared/clipper-ui-helpers.ts";
import { usePopupStore } from "../stores/popup-store.ts";
import { useClipperSettingsStore } from "../stores/settings-store.ts";
import { completePopupSuccess } from "./popup-success-completion.ts";

export function usePopupHighlightActions(options: {
  readonly discardDraft: () => void;
  readonly scheduleAutoCloseIfEnabled: () => void;
}) {
  const { discardDraft, scheduleAutoCloseIfEnabled } = options;
  const { t } = useInkadeTranslation();
  const settings = useClipperSettingsStore((s) => s.settings);
  const applyOfflineQueueSnapshotAck = useClipperSettingsStore(
    (s) => s.applyOfflineQueueSnapshotAck,
  );
  const patch = usePopupStore((s) => s.patch);

  const handleSyncHighlight = useCallback(async () => {
    const successActions = { patch, discardDraft, scheduleAutoCloseIfEnabled };
    const state = usePopupStore.getState();
    if (!state.selection || state.submittingHighlight) return;
    patch({ submittingHighlight: true, status: null });

    const extractedArticle =
      state.extraction.status === "ready" ? state.extraction.article : undefined;
    const payload = {
      tabId: state.activeTab?.id,
      article: extractedArticle,
      title: state.title.trim() || extractedArticle?.title || state.selection.title,
      spaceId: state.spaceId || undefined,
      tags: state.tagsList,
      existingDocumentId: state.existingLookup?.document?.id,
      mirrorImages: state.mirrorImages,
      saveHtmlSnapshot: state.saveSnapshot,
      anchor: {
        url: state.selection.url || extractedArticle?.url || "",
        title: state.selection.title || extractedArticle?.title || "",
        quote: state.selection.quote,
        prefixContext: state.selection.prefixContext,
        suffixContext: state.selection.suffixContext,
      },
      color: state.highlightColor,
      bodyMarkdown: state.highlightNote.trim(),
    };

    try {
      await submitClipWithFeedback<
        {
          readonly ok: boolean;
          readonly documentId?: string;
          readonly queued?: boolean;
          readonly authRequired?: boolean;
          readonly message?: string;
          readonly error?: string;
          readonly snapshot?: unknown;
        },
        Awaited<ReturnType<typeof syncHighlightToInkade>>
      >({
        message: { type: CLIPPER_MESSAGES.bgSyncHighlight, ...payload },
        fallbackError: t("common.unknownError"),
        onBgSuccess: (res) => {
          if (res.authRequired) {
            if (res.queued) applyOfflineQueueSnapshotAck(res.snapshot);
            patch({
              status: statusError(
                res.message || t("clipper.clipQueuedAuthRequired", { title: payload.title }),
              ),
              connection: { status: "error", error: t("clipper.errorUnauthorized") },
            });
            return;
          }
          if (res.queued) {
            // Project the background's authoritative snapshot; never add one by hand.
            applyOfflineQueueSnapshotAck(res.snapshot);
            completePopupSuccess(successActions, {
              status: statusSuccess(
                res.message || t("clipper.clipQueuedOffline", { title: payload.title }),
                undefined,
                { queuedOffline: true },
              ),
              queuedOffline: true,
              highlightNote: "",
            });
          } else {
            completePopupSuccess(successActions, {
              status: statusSuccess(
                res.message || t("clipper.highlightSuccess", { title: payload.title }),
                res.documentId ? asDocumentId(res.documentId) : undefined,
              ),
              queuedOffline: false,
              highlightNote: "",
            });
          }
        },
        runDirect: () =>
          syncHighlightToInkade(createClipperSdkClient(settings), {
            url: payload.anchor.url,
            title: payload.title,
            spaceId: payload.spaceId,
            tags: payload.tags,
            extracted: payload.article,
            existingDocumentId: payload.existingDocumentId,
            mirrorImages: payload.mirrorImages,
            saveHtmlSnapshot: payload.saveHtmlSnapshot,
            compressWebp: settings.compressImagesToWebp,
            anchor: payload.anchor,
            color: payload.color,
            bodyMarkdown: payload.bodyMarkdown,
          }),
        onDirectSuccess: (result) => {
          completePopupSuccess(successActions, {
            status: statusSuccess(
              result.createdClip
                ? t("clipper.highlightSuccessCreated", { title: result.document.title })
                : t("clipper.highlightSuccess", { title: result.document.title }),
              result.document.id,
            ),
            queuedOffline: false,
            highlightNote: "",
          });
        },
        onError: (error) => {
          patch({
            status: statusError(
              t("clipper.highlightFailed", { error: formatLocalizedClipperError(error, { fallback: t("common.unknownError"), isWriteOperation: true, t }) }),
            ),
          });
        },
      });
    } finally {
      patch({ submittingHighlight: false });
    }
  }, [
    applyOfflineQueueSnapshotAck,
    discardDraft,
    patch,
    scheduleAutoCloseIfEnabled,
    settings,
    t,
  ]);

  const handleClipSelectionOnly = useCallback(async () => {
    const successActions = { patch, discardDraft, scheduleAutoCloseIfEnabled };
    const state = usePopupStore.getState();
    if (!state.selection || state.submittingHighlight) return;
    patch({ submittingHighlight: true, status: null });
    const extractedArticle =
      state.extraction.status === "ready" ? state.extraction.article : undefined;
    const targetUrl = state.selection.url || extractedArticle?.url || "";
    const targetTitle = state.title.trim() || extractedArticle?.title || state.selection.title;
    const md = state.selectionMarkdown || state.selection.quote;

    try {
      await submitClipWithFeedback<
        {
          readonly ok: boolean;
          readonly documentId?: string;
          readonly queued?: boolean;
          readonly authRequired?: boolean;
          readonly message?: string;
          readonly error?: string;
          readonly snapshot?: unknown;
        },
        Awaited<ReturnType<typeof syncSelectionClipToInkade>>
      >({
        message: {
          type: CLIPPER_MESSAGES.bgClipSelection,
          tabId: state.activeTab?.id,
          url: targetUrl,
          title: targetTitle,
          selectionMarkdown: md,
          spaceId: state.spaceId || undefined,
          tags: state.tagsList,
        },
        fallbackError: t("common.unknownError"),
        onBgSuccess: (res) => {
          if (res.authRequired) {
            if (res.queued) applyOfflineQueueSnapshotAck(res.snapshot);
            patch({
              status: statusError(
                res.message || t("clipper.clipQueuedAuthRequired", { title: targetTitle }),
              ),
              connection: { status: "error", error: t("clipper.errorUnauthorized") },
            });
            return;
          }
          if (res.queued) applyOfflineQueueSnapshotAck(res.snapshot);
          completePopupSuccess(successActions, {
            status: statusSuccess(
              res.message || t("clipper.clipSuccess", { title: targetTitle, images: 0 }),
              res.documentId ? asDocumentId(res.documentId) : undefined,
              res.queued ? { queuedOffline: true } : undefined,
            ),
            queuedOffline: Boolean(res.queued),
          });
        },
        runDirect: () =>
          syncSelectionClipToInkade(createClipperSdkClient(settings), {
            url: targetUrl,
            title: targetTitle,
            selectionMarkdown: md,
            spaceId: state.spaceId || undefined,
            tags: state.tagsList,
          }),
        onDirectSuccess: (doc) => {
          completePopupSuccess(successActions, {
            status: statusSuccess(t("clipper.clipSuccess", { title: doc.title, images: 0 }), doc.id),
            queuedOffline: false,
          });
        },
        onError: (error) => {
          patch({
            status: statusError(
              t("clipper.clipFailed", { error: formatLocalizedClipperError(error, { fallback: t("common.unknownError"), isWriteOperation: true, t }) }),
            ),
          });
        },
      });
    } finally {
      patch({ submittingHighlight: false });
    }
  }, [applyOfflineQueueSnapshotAck, discardDraft, patch, scheduleAutoCloseIfEnabled, settings, t]);

  return {
    handleSyncHighlight,
    handleClipSelectionOnly,
  };
}
