import { BUILTIN_CLIPPER_TEMPLATES } from "@inkade/clipper-core/templates/presets";
import { ADE_THREAD_STATUSES, asDocumentId } from "@inkade/core";
import { ignoreExpectedError } from "@inkade/core/pure";
import { useInkadeTranslation } from "@inkade/i18n";
import { useCallback, useEffect, useRef, type MutableRefObject } from "react";
import { createClipperSdkClient } from "../../core/connection.ts";
import { withOfflineFallback } from "../../core/offline-fallback.ts";
import { enqueueOfflineActionViaBackground } from "../../core/offline-queue.ts";
import { dispatchClipToAde } from "../../core/sync.ts";
import type { ExecuteUnifiedClipResult } from "../../core/unified-clip.ts";
import {
  buildClipPayload,
  submitClipWithFeedback,
} from "../../shared/clip-submission.ts";
import { CLIPPER_MESSAGES } from "../../shared/runtime-protocol.ts";
import { clearAdeDraft, saveAdeDraft } from "../../shared/storage/popup-draft.ts";
import { loadStoredClipperTemplates } from "../../shared/storage/templates.ts";
import type { ClipperSettings } from "../../shared/storage/types.ts";
import { formatLocalizedClipperError } from "../../shared/error-format.ts";
import { getAdeHostLabel, statusError, statusSuccess } from "../shared/clipper-ui-helpers.ts";
import { submitClipViaBackground } from "../shared/submitClipViaBackground.ts";
import { useClipperSettingsStore } from "../stores/settings-store.ts";
import { useSidePanelStore } from "../stores/sidepanel-store.ts";

function readContextKey(ref?: MutableRefObject<string>): string {
  return ref ? ref.current : "";
}

export function useSidePanelAdeActions(options: {
  readonly isConfigured: boolean;
  readonly refreshContext: (
    overrideSettings?: ClipperSettings,
    opts?: { readonly lookupOnly?: boolean },
  ) => Promise<void>;
  readonly activeContextKeyRef?: MutableRefObject<string>;
  readonly onSavedCaptureDraft?: ((targetKey: string, mode: "clip" | "meta" | "highlight") => void) | undefined;
}) {
  const { isConfigured, refreshContext, activeContextKeyRef, onSavedCaptureDraft } = options;
  const { t } = useInkadeTranslation();
  const settings = useClipperSettingsStore((s) => s.settings);
  const applyOfflineQueueSnapshotAck = useClipperSettingsStore(
    (s) => s.applyOfflineQueueSnapshotAck,
  );
  const store = useSidePanelStore();
  const { patch } = store;

  const docId = store.lookup?.document?.id;
  const currentUrl = store.extracted?.url || store.activeTab?.url || "";
  const adePrompt = store.adePrompt;
  const latestAdeDraftRef = useRef<{ readonly url: string; readonly prompt: string } | null>(null);

  const hasPendingBindings = Boolean(
    store.lookup?.threadBindings.some(
      (b) => b.status === ADE_THREAD_STATUSES.byKey.Queued || b.status === ADE_THREAD_STATUSES.byKey.Running || b.status === ADE_THREAD_STATUSES.byKey.WaitingInput,
    ),
  );

  // Persist URL-scoped ADE draft with debounce + flush on unmount/pagehide
  useEffect(() => {
    if (!currentUrl) {
      latestAdeDraftRef.current = null;
      return;
    }
    latestAdeDraftRef.current = { url: currentUrl, prompt: adePrompt };
    const timer = setTimeout(() => {
      void saveAdeDraft(currentUrl, adePrompt);
    }, 350);
    return () => clearTimeout(timer);
  }, [adePrompt, currentUrl]);

  useEffect(() => {
    const flushAde = () => {
      const latest = latestAdeDraftRef.current;
      if (latest?.url) {
        void saveAdeDraft(latest.url, latest.prompt);
      }
    };
    const onVisibility = () => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") {
        flushAde();
      }
    };
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", onVisibility);
    }
    if (typeof window !== "undefined") {
      window.addEventListener("pagehide", flushAde);
    }
    return () => {
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onVisibility);
      }
      if (typeof window !== "undefined") {
        window.removeEventListener("pagehide", flushAde);
      }
      flushAde();
    };
  }, []);

  useEffect(() => {
    if (store.sectionTab !== "ade" || !isConfigured || !docId || !hasPendingBindings) return;

    let disposed = false;
    let inFlight = false;
    const controller = new AbortController();
    const timer = setInterval(() => {
      if (disposed || inFlight) return;
      inFlight = true;
      void (async () => {
        try {
          const client = createClipperSdkClient({
            serverUrl: settings.serverUrl,
            token: settings.token,
          });
          const latest = await client.threadBindings.list({
            targetType: "document",
            targetId: docId,
          });
          if (disposed || controller.signal.aborted) return;
          const currentLookup = useSidePanelStore.getState().lookup;
          if (currentLookup && currentLookup.document?.id === docId) {
            patch({ lookup: { ...currentLookup, threadBindings: latest } });
          }
        } catch (err) {
          if (
            disposed ||
            controller.signal.aborted ||
            (err instanceof Error && err.name === "AbortError")
          ) {
            ignoreExpectedError(err, "abort_cancelled");
            return;
          }
          console.warn("[Inkade Clipper] Transient ADE binding poll failed:", err);
        } finally {
          inFlight = false;
        }
      })();
    }, 4000);
    return () => {
      disposed = true;
      controller.abort();
      clearInterval(timer);
    };
  }, [docId, hasPendingBindings, isConfigured, patch, settings.serverUrl, settings.token, store.sectionTab]);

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
            (message, snapshot) => {
              applyOfflineQueueSnapshotAck(snapshot);
              if (!isSameContext()) return;
              patch({ status: statusSuccess(message) });
            },
            t("clipper.clipQueuedOffline", { title: clipPayload.extracted.title }),
            // Single writer: queue writes happen only in the background worker.
            enqueueOfflineActionViaBackground,
          ),
        onBgSuccess: async (res) => {
          if (res.queued) applyOfflineQueueSnapshotAck(res.snapshot);
          if (!isSameContext()) return;
          onSavedCaptureDraft?.(startedKey, "clip");
          patch({
            status: statusSuccess(
              res.message ||
                t("clipper.clipSuccess", { title: clipPayload.extracted.title, images: 0 }),
              res.document?.id ? asDocumentId(res.document.id) : undefined,
            ),
          });
          if (!res.queued) {
            await refreshContext(settings, { lookupOnly: true });
          }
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
                error: formatLocalizedClipperError(error, { fallback: t("common.unknownError"), isWriteOperation: true, t }),
              }),
            ),
          });
        },
      });
    } finally {
      if (isSameContext()) {
        patch({ clipping: false });
      }
    }
  }, [activeContextKeyRef, applyOfflineQueueSnapshotAck, isConfigured, onSavedCaptureDraft, patch, refreshContext, settings, t]);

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
            t("clipper.clipFailed", { error: formatLocalizedClipperError(err, { fallback: t("common.unknownError"), isWriteOperation: true, t }) }),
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
          t("clipper.highlightFailed", { error: formatLocalizedClipperError(err, { fallback: t("common.unknownError"), isWriteOperation: true, t }) }),
        ),
      });
    } finally {
      if (isSameContext()) {
        patch({ creatingHighlight: false });
      }
    }
  }, [activeContextKeyRef, applyOfflineQueueSnapshotAck, isConfigured, onSavedCaptureDraft, patch, refreshContext, settings, t]);

  const handleDispatchAde = useCallback(async () => {
    const state = useSidePanelStore.getState();
    const startedKey = readContextKey(activeContextKeyRef);
    const isSameContext = () => !activeContextKeyRef || activeContextKeyRef.current === startedKey;
    if (!isConfigured || state.adeSubmitting) return;
    const targetUrl = state.extracted?.url || state.activeTab?.url;
    if (!targetUrl) return;
    const targetTitle = state.extracted?.title || state.activeTab?.title || targetUrl;
    const promptText = state.adePrompt.trim() || t("clipper.adePresetSummarize");

    patch({ adeSubmitting: true, status: null });
    const adePayload = {
      url: targetUrl,
      title: targetTitle,
      spaceId: state.spaceId || settings.defaultSpaceId || undefined,
      tags: [...settings.defaultTags],
      extracted: state.extracted ?? undefined,
      existingDocumentId: state.lookup?.document?.id,
      adeKind: state.adeKind,
      prompt: promptText,
      selectionAnchor: state.adeIncludeSelection && state.selection ? state.selection : undefined,
      appendToDaily: state.adeAppendDaily,
    };

    try {
      await withOfflineFallback(
        async () => {
          const res = await dispatchClipToAde(createClipperSdkClient(settings), adePayload);
          if (latestAdeDraftRef.current?.url === targetUrl) {
            latestAdeDraftRef.current = { url: targetUrl, prompt: "" };
          }
          void clearAdeDraft(targetUrl);
          if (!isSameContext()) return;
          patch({
            adePrompt: "",
            adeUndoPreviousPrompt: null,
            status: statusSuccess(
              t("clipper.sidePanelAdeDispatched", { ade: getAdeHostLabel(t, state.adeKind) }),
              res.document.id,
            ),
          });
          await refreshContext(settings, { lookupOnly: true });
        },
        { kind: "dispatch-ade", label: targetTitle, payload: adePayload },
        (message, snapshot) => {
          applyOfflineQueueSnapshotAck(snapshot);
          if (!isSameContext()) return;
          patch({ status: statusSuccess(message) });
        },
        t("clipper.clipQueuedOffline", { title: targetTitle }),
        enqueueOfflineActionViaBackground,
      );
    } catch (err) {
      if (!isSameContext()) return;
      patch({
        status: statusError(
          t("clipper.clipFailed", { error: formatLocalizedClipperError(err, { fallback: t("common.unknownError"), isWriteOperation: true, t }) }),
        ),
      });
    } finally {
      if (isSameContext()) {
        patch({ adeSubmitting: false });
      }
    }
  }, [activeContextKeyRef, applyOfflineQueueSnapshotAck, isConfigured, patch, refreshContext, settings, t]);

  return {
    handleQuickClip,
    handleSaveClipMeta,
    handleQuickCreateHighlight,
    handleDispatchAde,
  };
}
