import type { ClipLookupResult } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { useCallback } from "react";
import { createClipperSdkClient } from "../../core/connection.ts";
import { withOfflineFallback } from "../../core/offline-fallback.ts";
import { enqueueOfflineActionViaBackground } from "../../core/offline-queue.ts";
import { executeUnifiedClip, resolveTemplatePlanForArticle } from "../../core/unified-clip.ts";
import { CLIPPER_MESSAGES } from "../../shared/runtime-protocol.ts";
import { formatErrorMessage } from "../../shared/webext.ts";
import { formatSummaryAsCallout, statusError, statusSuccess } from "../shared/clipper-ui-helpers.ts";
import { runClipperBgOrDirect } from "../shared/runClipperBgOrDirect.ts";
import { usePopupStore } from "../stores/popup-store.ts";
import { useClipperSettingsStore } from "../stores/settings-store.ts";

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
      let resolved: Awaited<ReturnType<typeof resolveTemplatePlanForArticle>> | {
        readonly plan: null;
        readonly template: null;
      };
      try {
        resolved = updateMetadataOnly
          ? { plan: null, template: null }
          : await resolveTemplatePlanForArticle({
              article,
              templates: state.templates,
              aiProvider: settings.aiProvider,
              client: sdkClient,
              selection: state.selection,
              selectionMarkdown: state.selectionMarkdown,
              comments: state.existingLookup?.comments,
              templateIdOverride: state.selectedTemplateId || undefined,
            });
      } catch (error) {
        patch({
          status: statusError(
            t("clipper.clipFailed", {
              error: formatErrorMessage(error, t("common.unknownError")),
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

      const clipPayload = {
        extracted: article,
        tabId: state.activeTab?.id,
        spaceId: state.spaceId || undefined,
        title: state.title.trim() || resolved.plan?.title || article.title,
        markdownOverride: finalMarkdown,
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
      };

      const finishClip = (
        doc: ClipLookupResult["document"] | undefined,
        images: number,
        messageOverride?: string,
      ) => {
        patch({
          ...(doc
            ? { existingLookup: buildUpdatedLookup(state.existingLookup, article.url, doc) }
            : {}),
          status: statusSuccess(
            messageOverride ||
              (updateMetadataOnly
                ? t("clipper.sidePanelMetaSaved")
                : t("clipper.clipSuccess", { title: doc?.title ?? clipPayload.title, images })),
            doc?.id,
          ),
        });
        discardDraft();
        scheduleAutoCloseIfEnabled();
      };

      try {
        await withOfflineFallback(
          () =>
            runClipperBgOrDirect<
              {
                readonly ok: boolean;
                readonly document?: ClipLookupResult["document"];
                readonly mirroredImages?: number;
                readonly queued?: boolean;
                readonly message?: string;
                readonly error?: string;
                readonly snapshot?: unknown;
              },
              Awaited<ReturnType<typeof executeUnifiedClip>>
            >({
              message: { type: CLIPPER_MESSAGES.bgClipPage, ...clipPayload },
              fallbackError: t("common.unknownError"),
              onBgSuccess: (res) => {
                if (res.queued) {
                  // Project the background's authoritative snapshot; never add one by hand.
                  applyOfflineQueueSnapshotAck(res.snapshot);
                  patch({
                    status: statusSuccess(
                      res.message || t("clipper.clipQueuedOffline", { title: clipPayload.title }),
                    ),
                  });
                } else {
                  finishClip(res.document, res.mirroredImages ?? 0, res.message);
                }
              },
              runDirect: () => executeUnifiedClip(createClipperSdkClient(settings), clipPayload),
              onDirectSuccess: (result) => finishClip(result.document, result.mirroredImages),
            }),
          { kind: "clip-page", label: clipPayload.title, payload: clipPayload },
          (message, snapshot) => {
            applyOfflineQueueSnapshotAck(snapshot);
            patch({ status: statusSuccess(message) });
          },
          t("clipper.clipQueuedOffline", { title: clipPayload.title }),
          // Single writer: the queue lives behind the background worker, so a concurrent
          // background flush can no longer overwrite this freshly queued clip.
          enqueueOfflineActionViaBackground,
        );
      } catch (error) {
        patch({
          status: statusError(
            t("clipper.clipFailed", { error: formatErrorMessage(error, t("common.unknownError")) }),
          ),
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
