import { useInkadeTranslation } from "@inkade/i18n";
import { useCallback, useRef, useState, type MutableRefObject } from "react";
import { createClipperSdkClient } from "../../core/connection.ts";
import { withOfflineFallback } from "../../core/offline-fallback.ts";
import { enqueueOfflineActionViaBackground } from "../../core/offline-queue.ts";
import { dispatchClipToAde } from "../../core/sync.ts";
import { clearAdeDraft } from "../../shared/storage/popup-draft.ts";
import type { ClipperSettings } from "../../shared/storage/types.ts";
import { formatLocalizedClipperError } from "../../shared/error-format.ts";
import { getAdeHostLabel, statusError, statusSuccess } from "../shared/clipper-ui-helpers.ts";
import { isClipperAuthExpiredError } from "../shared/clipper-auth-repair.ts";
import { useClipperSettingsStore } from "../stores/settings-store.ts";
import { useSidePanelStore } from "../stores/sidepanel-store.ts";
import {
  isBrowserOffline,
  readLiveContextKey,
  readLiveScopeKey,
  type SidePanelOutboundConfirmPayload,
} from "./sidepanel-ade-helpers.ts";
import { useSidePanelAdeBindingActions } from "./useSidePanelAdeBindingActions.ts";

function isAdeConnectionOffline(state: {
  readonly connectionStatus: string;
  readonly connectionError: string;
}): boolean {
  return (
    isBrowserOffline() ||
    (state.connectionStatus === "error" && !isClipperAuthExpiredError(state.connectionError))
  );
}

function buildQueuedAdePatch(
  t: ReturnType<typeof useInkadeTranslation>["t"],
  targetTitle: string,
  authRequired: boolean,
  fallbackMessage?: string,
) {
  const finalMessage = authRequired
    ? t("clipper.clipQueuedAuthRequired", { title: targetTitle })
    : (fallbackMessage ?? t("clipper.clipQueuedAwaitConfirm", { title: targetTitle }));
  return {
    status: authRequired ? statusError(finalMessage) : statusSuccess(finalMessage),
    ...(authRequired
      ? {
          connectionStatus: "error" as const,
          connectionError: t("clipper.errorUnauthorized"),
        }
      : {}),
  };
}

export function useSidePanelAdeDispatch(options: {
  readonly isConfigured: boolean;
  readonly refreshContext: (
    overrideSettings?: ClipperSettings,
    opts?: { readonly lookupOnly?: boolean },
  ) => Promise<void>;
  readonly activeContextKeyRef?: MutableRefObject<string> | undefined;
  readonly activeScopeKeyRef?: MutableRefObject<string> | undefined;
  readonly latestAdeDraftRef: MutableRefObject<{ readonly url: string; readonly prompt: string } | null>;
}) {
  const { isConfigured, refreshContext, activeContextKeyRef, activeScopeKeyRef, latestAdeDraftRef } =
    options;
  const { t } = useInkadeTranslation();
  const applyOfflineQueueSnapshotAck = useClipperSettingsStore(
    (s) => s.applyOfflineQueueSnapshotAck,
  );
  const patch = useSidePanelStore((s) => s.patch);

  const [adeIncludeFullPage, setAdeIncludeFullPage] = useState(false);
  const [confirmPayload, setConfirmPayloadState] =
    useState<SidePanelOutboundConfirmPayload | null>(null);
  const confirmPayloadRef = useRef<SidePanelOutboundConfirmPayload | null>(null);

  const bindingActions = useSidePanelAdeBindingActions({
    isConfigured,
    adeIncludeFullPage,
    activeContextKeyRef,
    activeScopeKeyRef,
  });

  const setConfirmPayload = useCallback((next: SidePanelOutboundConfirmPayload | null) => {
    confirmPayloadRef.current = next;
    setConfirmPayloadState(next);
  }, []);

  const resetOutboundContext = useCallback(() => {
    setAdeIncludeFullPage(false);
    setConfirmPayload(null);
  }, [setConfirmPayload]);

  const buildHandoffScopeSummary = useCallback(() => {
    const state = useSidePanelStore.getState();
    const promptText = state.adePrompt.trim() || t("clipper.adePresetSummarize");
    let rawQuote = "";
    if (state.adeIncludeSelection && state.selection?.quote) {
      rawQuote = state.selection.quote.trim();
    }
    let quoteSummary = t("clipper.sidePanelHandoffNoSelection");
    if (rawQuote) {
      quoteSummary = rawQuote.length > 60 ? `“${rawQuote.slice(0, 60)}…”` : `“${rawQuote}”`;
    }
    return [
      promptText.length > 80 ? `${promptText.slice(0, 80)}…` : promptText,
      quoteSummary,
      adeIncludeFullPage && state.extracted?.markdown
        ? t("clipper.sidePanelHandoffFullPageIncluded", { count: state.extracted.markdown.length })
        : t("clipper.sidePanelHandoffFullPageExcluded"),
    ].join(" · ");
  }, [adeIncludeFullPage, t]);

  const requestDispatchAde = useCallback(() => {
    const state = useSidePanelStore.getState();
    const liveSettings = useClipperSettingsStore.getState().settings;
    if (!isConfigured || state.adeSubmitting) return;
    const targetUrl = state.extracted?.url || state.activeTab?.url;
    if (!targetUrl) return;
    let targetTitle = targetUrl;
    if (state.extracted?.title) targetTitle = state.extracted.title;
    else if (state.activeTab?.title) targetTitle = state.activeTab.title;
    const promptText = state.adePrompt.trim() || t("clipper.adePresetSummarize");
    const selectedText =
      state.adeIncludeSelection && state.selection ? state.selection.quote.trim() : "";
    const fullText =
      adeIncludeFullPage && state.extracted?.markdown ? state.extracted.markdown : "";
    const offline = isAdeConnectionOffline(state);
    setConfirmPayload(
      Object.freeze({
        contextKey: readLiveContextKey(activeContextKeyRef, state),
        scopeKey: readLiveScopeKey(activeScopeKeyRef, liveSettings.serverUrl, liveSettings.token),
        includeFullPage: adeIncludeFullPage,
        selectedText,
        fullText,
        target: state.adeKind,
        preset: promptText,
        targetUrl,
        targetTitle,
        spaceId: state.spaceId || liveSettings.defaultSpaceId || undefined,
        tags: Object.freeze([...liveSettings.defaultTags]),
        extracted: adeIncludeFullPage && state.extracted ? state.extracted : null,
        selection: state.adeIncludeSelection && state.selection ? state.selection : null,
        existingDocumentId: state.lookup?.document?.id,
        appendToDaily: state.adeAppendDaily,
        offline,
        serverUrl: liveSettings.serverUrl,
        token: liveSettings.token,
        actionLabel: offline
          ? t("clipper.sidePanelAdeQueueOnOfflineBtn")
          : t("clipper.sidePanelAdeSubmitBtn"),
        recipient: getAdeHostLabel(t, state.adeKind),
        scopeSummary: buildHandoffScopeSummary(),
        warningText: offline
          ? t("clipper.sidePanelHandoffOfflineNotice")
          : t("clipper.sidePanelHandoffDesc"),
      }),
    );
  }, [activeContextKeyRef, activeScopeKeyRef, adeIncludeFullPage, buildHandoffScopeSummary, isConfigured, setConfirmPayload, t]);

  const cancelDispatchConfirm = useCallback(() => {
    if (useSidePanelStore.getState().adeSubmitting) return;
    setConfirmPayload(null);
  }, [setConfirmPayload]);

  const handleDispatchAde = useCallback(async () => {
    const state = useSidePanelStore.getState();
    const liveSettings = useClipperSettingsStore.getState().settings;
    const snapshot = confirmPayloadRef.current;
    if (!isConfigured || state.adeSubmitting || !snapshot) return;

    const currentContextKey = readLiveContextKey(activeContextKeyRef, state);
    const currentScopeKey = readLiveScopeKey(
      activeScopeKeyRef,
      liveSettings.serverUrl,
      liveSettings.token,
    );
    if (currentContextKey !== snapshot.contextKey || currentScopeKey !== snapshot.scopeKey) {
      resetOutboundContext();
      patch({ status: statusError(t("clipper.sidePanelHandoffContextChanged")) });
      return;
    }

    const isSameContext = () => {
      const curState = useSidePanelStore.getState();
      const curSettings = useClipperSettingsStore.getState().settings;
      return (
        readLiveContextKey(activeContextKeyRef, curState) === snapshot.contextKey &&
        readLiveScopeKey(activeScopeKeyRef, curSettings.serverUrl, curSettings.token) === snapshot.scopeKey
      );
    };

    const isAuthExpired = isClipperAuthExpiredError(state.connectionError);
    const offline = snapshot.offline || isBrowserOffline();
    setConfirmPayload(null);
    patch({ adeSubmitting: true, status: null });
    const adePayload = {
      url: snapshot.targetUrl,
      title: snapshot.targetTitle,
      spaceId: snapshot.spaceId,
      tags: [...snapshot.tags],
      ...(snapshot.includeFullPage && snapshot.extracted ? { extracted: snapshot.extracted } : {}),
      existingDocumentId: snapshot.existingDocumentId,
      adeKind: snapshot.target,
      prompt: snapshot.preset,
      selectionAnchor: snapshot.selection ?? undefined,
      appendToDaily: snapshot.appendToDaily,
    };
    const snapshotClient = createClipperSdkClient({
      serverUrl: snapshot.serverUrl,
      token: snapshot.token,
    });
    const snapshotSettings: ClipperSettings = {
      ...liveSettings,
      serverUrl: snapshot.serverUrl,
      token: snapshot.token,
    };

    try {
      if (offline) {
        const queuedSnapshot = await enqueueOfflineActionViaBackground({
          kind: "dispatch-ade",
          label: snapshot.targetTitle,
          payload: adePayload,
          error: new Error("Offline: queued awaiting confirmation"),
        });
        applyOfflineQueueSnapshotAck(queuedSnapshot);
        if (!isSameContext()) return;
        patch(buildQueuedAdePatch(t, snapshot.targetTitle, isAuthExpired));
        return;
      }

      await withOfflineFallback(
        async () => {
          const res = await dispatchClipToAde(snapshotClient, adePayload);
          if (latestAdeDraftRef.current?.url === snapshot.targetUrl) {
            latestAdeDraftRef.current = { url: snapshot.targetUrl, prompt: "" };
          }
          void clearAdeDraft(snapshot.targetUrl);
          if (!isSameContext()) return;
          setAdeIncludeFullPage(false);
          patch({
            adePrompt: "",
            adeUndoPreviousPrompt: null,
            connectionStatus: "connected",
            connectionError: "",
            status: statusSuccess(
              t("clipper.sidePanelAdeDispatched", { ade: getAdeHostLabel(t, snapshot.target) }),
              res.document.id,
            ),
          });
          await refreshContext(snapshotSettings, { lookupOnly: true });
        },
        { kind: "dispatch-ade", label: snapshot.targetTitle, payload: adePayload },
        (message, ackSnapshot, authRequired) => {
          applyOfflineQueueSnapshotAck(ackSnapshot);
          if (!isSameContext()) return;
          patch(buildQueuedAdePatch(t, snapshot.targetTitle, authRequired, message));
        },
        t("clipper.clipQueuedAwaitConfirm", { title: snapshot.targetTitle }),
        enqueueOfflineActionViaBackground,
      );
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
      if (isSameContext()) patch({ adeSubmitting: false });
    }
  }, [activeContextKeyRef, activeScopeKeyRef, applyOfflineQueueSnapshotAck, isConfigured, latestAdeDraftRef, patch, refreshContext, resetOutboundContext, setConfirmPayload, t]);

  return {
    adeIncludeFullPage,
    setAdeIncludeFullPage,
    confirmPayload,
    resetOutboundContext,
    requestDispatchAde,
    cancelDispatchConfirm,
    handleDispatchAde,
    ...bindingActions,
  };
}
