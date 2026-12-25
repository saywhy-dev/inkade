import type { ClipLookupResult } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { useCallback } from "react";
import { createClipperSdkClient } from "../../core/connection.ts";
import { withOfflineFallback } from "../../core/offline-fallback.ts";
import { enqueueOfflineActionViaBackground } from "../../core/offline-queue.ts";
import type {
  ExecuteUnifiedClipResult,
  UnifiedClipTemplateResolution,
} from "../../core/unified-clip.ts";
import {
  buildClipPayload,
  submitClipWithFeedback,
} from "../../shared/clip-submission.ts";
import { CLIPPER_MESSAGES } from "../../shared/runtime-protocol.ts";
import { formatLocalizedClipperError } from "../../shared/error-format.ts";
import { formatSummaryAsCallout, statusError, statusSuccess } from "../shared/clipper-ui-helpers.ts";
import { usePopupStore } from "../stores/popup-store.ts";
import { useClipperSettingsStore } from "../stores/settings-store.ts";
import { completePopupSuccess } from "./popup-success-completion.ts";

function buildUpdatedLookup(
  prev: ClipLookupResult | null,
  fallbackUrl: string,
  document: NonNullable<ClipLookupResult["document"]>,
): ClipLookupResult {
  return {
    found: true,
    normalizedUrl: prev?.normalizedUrl ?? fallbackUrl,
    document,
    comments: prev?.comments ?? [],
    threadBindings: prev?.threadBindings ?? [],
  };
}

export function usePopupClipActions(options: {
  readonly discardDraft: () => void;
  readonly scheduleAutoCloseIfEnabled: () => void;
  readonly flushPendingTags?: (() => string[]) | undefined;
}) {
  const { discardDraft, scheduleAutoCloseIfEnabled, flushPendingTags } = options;
  const { t } = useInkadeTranslation();
  const settings = useClipperSettingsStore((s) => s.settings);
  const applyOfflineQueueSnapshotAck = useClipperSettingsStore(
    (s) => s.applyOfflineQueueSnapshotAck,
  );
  const patch = usePopupStore((s) => s.patch);

  return useCallback(
    async (action: "create-new" | "update-body" | "update-meta") => {
      const flushedTags = flushPendingTags?.();
      const state = usePopupStore.getState();
      if (state.extraction.status !== "ready" || state.submittingClip) return;
      const effectiveTags = flushedTags ?? state.tagsList;
      const article = state.extraction.article;
      patch({ submittingClip: true, status: null, tagsList: effectiveTags });

      const updateExisting = action !== "create-new";
      const updateMetadataOnly = action === "update-meta";
      const sdkClient =
        settings.serverUrl.trim() && settings.token.trim()
          ? createClipperSdkClient({
              serverUrl: settings.serverUrl.trim(),
              token: settings.token.trim(),
            })
          : undefined;
      // Template rendering runs LiquidJS and throws on a malformed saved template. Resolve it
      // inside the guard so the failure surfaces as an error toast and always releases the
      // submit lock instead of wedging the Clip/Update buttons for the popup's lifetime.
      let resolved: UnifiedClipTemplateResolution | {
        readonly plan: null;
        readonly template: null;
      };
      try {
        resolved = updateMetadataOnly
          ? { plan: null, template: null }
          : await import("../../core/unified-clip.ts").then(({ resolveTemplatePlanForArticle }) =>
              resolveTemplatePlanForArticle({
                article,
                templates: state.templates,
                aiProvider: settings.aiProvider,
                client: sdkClient,
                selection: state.selection,
                selectionMarkdown: state.selectionMarkdown,
                comments: state.existingLookup?.comments,
                templateIdOverride: state.selectedTemplateId || undefined,
              }),
            );
      } catch (error) {
        patch({
          status: statusError(
            t("clipper.clipFailed", {
              error: formatLocalizedClipperError(error, { fallback: t("common.unknownError"), t }),
            }),
          ),
          submittingClip: false,
        });
        return;
      }

      const notePrefix = state.personalNote.trim();
      const callout = formatSummaryAsCallout(state.aiSummaryText);
      const bodyBase =
        state.bodyEditedManually && state.bodyOverride.trim()
          ? state.bodyOverride
          : (resolved.plan?.contentMarkdown ?? article.markdown);
      const composedPrefix = [notePrefix, callout].filter(Boolean).join("\n\n");
      const finalMarkdown = updateMetadataOnly
        ? undefined
        : composedPrefix
          ? `${composedPrefix}\n\n${bodyBase}`
          : state.bodyEditedManually && state.bodyOverride.trim()
            ? state.bodyOverride
            : resolved.plan?.contentMarkdown;

      const effectiveBodyText = (finalMarkdown ?? article.markdown ?? "").trim();
      if (
        !updateMetadataOnly &&
        state.clipMode === "client-dom" &&
        effectiveBodyText.length === 0 &&
        notePrefix.length === 0 &&
        article.imageUrls.length === 0
      ) {
        patch({
          status: statusError(t("clipper.clipEmptyBodyError")),
          submittingClip: false,
        });
        return;
      }

      const clipPayload = buildClipPayload({
        kind: "page",
        extracted: article,
        tabId: state.activeTab?.id,
        spaceId: state.spaceId,
        title: state.title || resolved.plan?.title,
        markdownOverride: finalMarkdown,
        personalNote: notePrefix || undefined,
        tags: effectiveTags,
        properties: resolved.plan?.properties,
        existingDocumentId: updateExisting ? state.existingLookup?.document?.id : undefined,
        updateMetadataOnly,
        mode: state.clipMode,
        mirrorImages: state.mirrorImages,
        saveHtmlSnapshot: state.saveSnapshot,
        appendToDaily: state.appendToDaily,
        dailyLineOverride: resolved.plan?.dailyLine,
        templateBehavior: updateExisting ? "append-existing" : resolved.template?.behavior,
      });

      const successActions = { patch, discardDraft, scheduleAutoCloseIfEnabled };
      const finishClip = (
        doc: ClipLookupResult["document"] | undefined,
        images: number,
        messageOverride?: string,
      ) => {
        completePopupSuccess(successActions, {
          status: statusSuccess(
            messageOverride ||
              (updateMetadataOnly
                ? t("clipper.sidePanelMetaSaved")
                : t("clipper.clipSuccess", { title: doc?.title ?? clipPayload.title, images })),
            doc?.id,
          ),
          queuedOffline: false,
          existingLookup: doc
            ? buildUpdatedLookup(state.existingLookup, article.url, doc)
            : undefined,
        });
      };
      const finishQueuedClip = (message: string, authRequired = false) => {
        if (authRequired) {
          patch({
            status: statusError(message),
            connection: { status: "error", error: t("clipper.errorUnauthorized") },
          });
          return;
        }
        completePopupSuccess(successActions, {
          status: statusSuccess(message, undefined, { queuedOffline: true }),
          queuedOffline: true,
        });
      };
      const offlineQueuedMessage =
        state.clipMode === "server-ingest"
          ? t("clipper.clipQueuedAwaitConfirm", { title: clipPayload.title })
          : t("clipper.clipQueuedOffline", { title: clipPayload.title });

      try {
        await submitClipWithFeedback<
          {
            readonly ok: boolean;
            readonly document?: ClipLookupResult["document"];
            readonly mirroredImages?: number;
            readonly queued?: boolean;
            readonly authRequired?: boolean;
            readonly message?: string;
            readonly error?: string;
            readonly snapshot?: unknown;
          },
          ExecuteUnifiedClipResult
        >({
          message: { type: CLIPPER_MESSAGES.bgClipPage, ...clipPayload },
          fallbackError: t("common.unknownError"),
          withOffline: (run) =>
            withOfflineFallback(
              run,
              { kind: "clip-page", label: clipPayload.title, payload: clipPayload },
              (message, snapshot, authRequired) => {
                applyOfflineQueueSnapshotAck(snapshot);
                finishQueuedClip(
                  authRequired
                    ? t("clipper.clipQueuedAuthRequired", { title: clipPayload.title })
                    : message,
                  authRequired,
                );
              },
              offlineQueuedMessage,
              // Single writer: the queue lives behind the background worker, so a concurrent
              // background flush can no longer overwrite this freshly queued clip.
              enqueueOfflineActionViaBackground,
            ),
          onBgSuccess: (res) => {
            if (res.queued || res.authRequired) {
              if (res.queued) applyOfflineQueueSnapshotAck(res.snapshot);
              finishQueuedClip(
                res.message ||
                  (res.authRequired
                    ? t("clipper.clipQueuedAuthRequired", { title: clipPayload.title })
                    : offlineQueuedMessage),
                res.authRequired === true,
              );
            } else {
              finishClip(res.document, res.mirroredImages ?? 0, res.message);
            }
          },
          runDirect: async () => {
            const { executeUnifiedClip } = await import("../../core/unified-clip.ts");
            return executeUnifiedClip(createClipperSdkClient(settings), clipPayload);
          },
          onDirectSuccess: (result) => finishClip(result.document, result.mirroredImages),
          onError: (error) => {
            patch({
              status: statusError(
                t("clipper.clipFailed", {
                  error: formatLocalizedClipperError(error, {
                    fallback: t("common.unknownError"),
                    isWriteOperation: true,
                    t,
                  }),
                }),
              ),
            });
          },
        });
      } finally {
        patch({ submittingClip: false });
      }
    },
    [
      applyOfflineQueueSnapshotAck,
      discardDraft,
      flushPendingTags,
      patch,
      scheduleAutoCloseIfEnabled,
      settings,
      t,
    ],
  );
}
