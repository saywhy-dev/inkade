import { asDocumentId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { useCallback } from "react";
import { createClipperSdkClient } from "../../core/connection.ts";
import { syncHighlightToInkade, syncSelectionClipToInkade } from "../../core/sync.ts";
import { CLIPPER_MESSAGES } from "../../shared/runtime-protocol.ts";
import { formatErrorMessage } from "../../shared/webext.ts";
import { statusError, statusSuccess } from "../shared/clipper-ui-helpers.ts";
import { runClipperBgOrDirect } from "../shared/runClipperBgOrDirect.ts";
import { usePopupStore } from "../stores/popup-store.ts";
import { useClipperSettingsStore } from "../stores/settings-store.ts";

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
      await runClipperBgOrDirect<
        {
          readonly ok: boolean;
          readonly documentId?: string;
          readonly queued?: boolean;
          readonly message?: string;
          readonly error?: string;
          readonly snapshot?: unknown;
        },
        Awaited<ReturnType<typeof syncHighlightToInkade>>
      >({
        message: { type: CLIPPER_MESSAGES.bgSyncHighlight, ...payload },
        fallbackError: t("common.unknownError"),
        onBgSuccess: (res) => {
          if (res.queued) {
            // Project the background's authoritative snapshot; never add one by hand.
            applyOfflineQueueSnapshotAck(res.snapshot);
            patch({
              status: statusSuccess(
                res.message || t("clipper.clipQueuedOffline", { title: payload.title }),
              ),
            });
          } else {
            patch({
              highlightNote: "",
              status: statusSuccess(
                res.message || t("clipper.highlightSuccess", { title: payload.title }),
                res.documentId ? asDocumentId(res.documentId) : undefined,
              ),
            });
            discardDraft();
            scheduleAutoCloseIfEnabled();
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
          patch({
            highlightNote: "",
            status: statusSuccess(
              result.createdClip
                ? t("clipper.highlightSuccessCreated", { title: result.document.title })
                : t("clipper.highlightSuccess", { title: result.document.title }),
              result.document.id,
            ),
          });
          discardDraft();
        },
      });
    } catch (error) {
      patch({
        status: statusError(
          t("clipper.highlightFailed", { error: formatErrorMessage(error, t("common.unknownError")) }),
        ),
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
    const state = usePopupStore.getState();
    if (!state.selection || state.submittingHighlight) return;
    patch({ submittingHighlight: true, status: null });
    const extractedArticle =
      state.extraction.status === "ready" ? state.extraction.article : undefined;
    const targetUrl = state.selection.url || extractedArticle?.url || "";
    const targetTitle = state.title.trim() || extractedArticle?.title || state.selection.title;
    const md = state.selectionMarkdown || state.selection.quote;

    try {
      await runClipperBgOrDirect<
        {
          readonly ok: boolean;
          readonly documentId?: string;
          readonly queued?: boolean;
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
          if (res.queued) applyOfflineQueueSnapshotAck(res.snapshot);
          patch({
            status: statusSuccess(
              res.message || t("clipper.clipSuccess", { title: targetTitle, images: 0 }),
              res.documentId ? asDocumentId(res.documentId) : undefined,
            ),
          });
          scheduleAutoCloseIfEnabled();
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
          patch({
            status: statusSuccess(t("clipper.clipSuccess", { title: doc.title, images: 0 }), doc.id),
          });
        },
      });
    } catch (error) {
      patch({
        status: statusError(
          t("clipper.clipFailed", { error: formatErrorMessage(error, t("common.unknownError")) }),
        ),
      });
    } finally {
      patch({ submittingHighlight: false });
    }
  }, [applyOfflineQueueSnapshotAck, patch, scheduleAutoCloseIfEnabled, settings, t]);

  return {
    handleSyncHighlight,
    handleClipSelectionOnly,
  };
}
