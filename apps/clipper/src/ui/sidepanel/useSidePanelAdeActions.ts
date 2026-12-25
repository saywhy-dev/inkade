import { BUILTIN_CLIPPER_TEMPLATES } from "@inkade/clipper-core/templates/presets";
import { asDocumentId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { useCallback, useEffect, useRef, type MutableRefObject } from "react";
import { createClipperSdkClient } from "../../core/connection.ts";
import { withOfflineFallback } from "../../core/offline-fallback.ts";
import { enqueueOfflineActionViaBackground } from "../../core/offline-queue.ts";
import type { ExecuteUnifiedClipResult } from "../../core/unified-clip.ts";
import { buildClipPayload, submitClipWithFeedback } from "../../shared/clip-submission.ts";
import { CLIPPER_MESSAGES } from "../../shared/runtime-protocol.ts";
import { loadStoredClipperTemplates } from "../../shared/storage/templates.ts";
import type { ClipperSettings } from "../../shared/storage/types.ts";
import { formatLocalizedClipperError } from "../../shared/error-format.ts";
import { statusError, statusSuccess } from "../shared/clipper-ui-helpers.ts";
import { useClipperSettingsStore } from "../stores/settings-store.ts";
import { useSidePanelStore } from "../stores/sidepanel-store.ts";
import {
  buildHandoffContextText,
  readContextKey,
  readLiveContextKey,
  readLiveScopeKey,
  type SidePanelOutboundConfirmPayload,
} from "./sidepanel-ade-helpers.ts";
import { useSidePanelAdeDispatch } from "./useSidePanelAdeDispatch.ts";
import { useSidePanelAdePolling } from "./useSidePanelAdePolling.ts";
import { useSidePanelClipMetaAndHighlight } from "./useSidePanelClipMetaAndHighlight.ts";

export { buildHandoffContextText, type SidePanelOutboundConfirmPayload };

export function useSidePanelAdeActions(options: {
  readonly isConfigured: boolean;
  readonly isHandoffOpen?: boolean | undefined;
  readonly refreshContext: (
    overrideSettings?: ClipperSettings,
    opts?: { readonly lookupOnly?: boolean },
  ) => Promise<void>;
  readonly activeContextKeyRef?: MutableRefObject<string>;
  readonly activeScopeKeyRef?: MutableRefObject<string>;
  readonly onSavedCaptureDraft?:
    | ((targetKey: string, mode: "clip" | "meta" | "highlight") => void)
    | undefined;
}) {
  const {
    isConfigured,
    isHandoffOpen = false,
    refreshContext,
    activeContextKeyRef,
    activeScopeKeyRef,
    onSavedCaptureDraft,
  } = options;
  const { t } = useInkadeTranslation();
  const settings = useClipperSettingsStore((s) => s.settings);
  const applyOfflineQueueSnapshotAck = useClipperSettingsStore(
    (s) => s.applyOfflineQueueSnapshotAck,
  );
  const store = useSidePanelStore();
  const { patch } = store;

  const docId = store.lookup?.document?.id;
  const currentUrl = store.extracted?.url || store.activeTab?.url || "";
  const latestAdeDraftRef = useSidePanelAdePolling({
    isConfigured,
    isHandoffOpen,
    serverUrl: settings.serverUrl,
    token: settings.token,
    docId,
    currentUrl,
    adePrompt: store.adePrompt,
  });

  const dispatch = useSidePanelAdeDispatch({
    isConfigured,
    refreshContext,
    activeContextKeyRef,
    activeScopeKeyRef,
    latestAdeDraftRef,
  });

  const metaAndHighlight = useSidePanelClipMetaAndHighlight({
    isConfigured,
    settings,
    refreshContext,
    activeContextKeyRef,
    onSavedCaptureDraft,
  });

  const liveScopeKey = readLiveScopeKey(activeScopeKeyRef, settings.serverUrl, settings.token);
  const liveContextKey = readLiveContextKey(activeContextKeyRef, store);
  const observedIdentityKey = `${liveContextKey}\0${liveScopeKey}`;
  const lastObservedIdentityRef = useRef<string>(observedIdentityKey);
  const resetOutboundContext = dispatch.resetOutboundContext;

  useEffect(() => {
    if (lastObservedIdentityRef.current !== observedIdentityKey) {
      lastObservedIdentityRef.current = observedIdentityKey;
      resetOutboundContext();
    }
  }, [observedIdentityKey, resetOutboundContext]);

  const handleQuickClip = useCallback(async () => {
    const state = useSidePanelStore.getState();
    const startedKey = readContextKey(activeContextKeyRef);
    const isSameContext = () => !activeContextKeyRef || activeContextKeyRef.current === startedKey;
    if (!state.extracted || !isConfigured || state.clipping) return;
    patch({ clipping: true, status: null });
    const clipPayload = buildClipPayload({
      kind: "page",
      extracted: state.extracted,
      tabId: state.activeTab?.id,
      spaceId: state.spaceId || settings.defaultSpaceId,
      tags: [...settings.defaultTags],
      existingDocumentId: state.lookup?.document?.id,
      preserveExistingTags: Boolean(state.lookup?.found),
      mode: settings.clipMode,
      appendToDaily: state.appendToDaily,
    });

    try {
      await submitClipWithFeedback<
        {
          readonly ok: boolean;
          readonly document?: { readonly id: string; readonly title?: string };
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
            { kind: "clip-page", label: clipPayload.extracted.title, payload: clipPayload },
            (message, snapshot, authRequired) => {
              applyOfflineQueueSnapshotAck(snapshot);
              if (!isSameContext()) return;
              const finalMessage = authRequired
                ? t("clipper.clipQueuedAuthRequired", { title: clipPayload.extracted.title })
                : message;
              patch({
                status: authRequired ? statusError(finalMessage) : statusSuccess(finalMessage),
                ...(authRequired
                  ? {
                      connectionStatus: "error" as const,
                      connectionError: t("clipper.errorUnauthorized"),
                    }
                  : {}),
              });
            },
            t("clipper.clipQueuedOffline", { title: clipPayload.extracted.title }),
            enqueueOfflineActionViaBackground,
          ),
        onBgSuccess: async (res) => {
          if (res.queued) applyOfflineQueueSnapshotAck(res.snapshot);
          if (!isSameContext()) return;
          if (res.authRequired) {
            patch({
              status: statusError(
                res.message ||
                  t("clipper.clipQueuedAuthRequired", { title: clipPayload.extracted.title }),
              ),
              connectionStatus: "error",
              connectionError: t("clipper.errorUnauthorized"),
            });
            return;
          }
          onSavedCaptureDraft?.(startedKey, "clip");
          const finalMessage =
            res.message ||
            t("clipper.clipSuccess", { title: clipPayload.extracted.title, images: 0 });
          patch({
            status: statusSuccess(
              finalMessage,
              res.document?.id ? asDocumentId(res.document.id) : undefined,
            ),
          });
          if (!res.queued) await refreshContext(settings, { lookupOnly: true });
        },
        runDirect: async () => {
          const [{ executeUnifiedClip }, storedTemplates] = await Promise.all([
            import("../../core/unified-clip.ts"),
            loadStoredClipperTemplates(),
          ]);
          const templates =
            storedTemplates && storedTemplates.length > 0
              ? storedTemplates
              : BUILTIN_CLIPPER_TEMPLATES;
          return executeUnifiedClip(createClipperSdkClient(settings), {
            ...clipPayload,
            templates,
            preferTemplateDefaults: true,
            aiProvider: settings.aiProvider,
          });
        },
        onDirectSuccess: async (result) => {
          if (!isSameContext()) return;
          onSavedCaptureDraft?.(startedKey, "clip");
          patch({
            status: statusSuccess(
              t("clipper.clipSuccess", {
                title: result.document?.title ?? clipPayload.extracted.title,
                images: result.mirroredImages,
              }),
              result.document?.id,
            ),
          });
          await refreshContext(settings, { lookupOnly: true });
        },
        onError: (error) => {
          if (!isSameContext()) return;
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
      if (isSameContext()) patch({ clipping: false });
    }
  }, [activeContextKeyRef, applyOfflineQueueSnapshotAck, isConfigured, onSavedCaptureDraft, patch, refreshContext, settings, t]);

  return {
    ...dispatch,
    handleQuickClip,
    ...metaAndHighlight,
  };
}
