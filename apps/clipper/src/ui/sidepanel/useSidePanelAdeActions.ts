import type { ExtractedArticle, ExtractedHighlightAnchor } from "@inkade/clipper-core/utils";
import { BUILTIN_CLIPPER_TEMPLATES } from "@inkade/clipper-core/templates/presets";
import { ADE_THREAD_STATUSES, asDocumentId, type DocumentId, type SpaceId, type ThreadBindingId } from "@inkade/core";
import { ignoreExpectedError } from "@inkade/core/pure";
import { useInkadeTranslation } from "@inkade/i18n";
import { useCallback, useEffect, useRef, useState, type MutableRefObject } from "react";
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
import type { OutboundConfirmPayload } from "../popup/OutboundConfirmDialog.tsx";
import { getAdeHostLabel, statusError, statusSuccess } from "../shared/clipper-ui-helpers.ts";
import { submitClipViaBackground } from "../shared/submitClipViaBackground.ts";
import { useClipperSettingsStore } from "../stores/settings-store.ts";
import { useSidePanelStore } from "../stores/sidepanel-store.ts";
import { normalizeSidePanelUrl, resolveSidePanelScopeKey } from "./sidepanel-draft-isolation.ts";

export interface SidePanelOutboundConfirmPayload extends OutboundConfirmPayload {
  readonly contextKey: string;
  readonly scopeKey: string;
  readonly includeFullPage: boolean;
  readonly selectedText: string;
  readonly fullText: string;
  readonly target: string;
  readonly preset: string;
  readonly targetUrl: string;
  readonly targetTitle: string;
  readonly spaceId: SpaceId | undefined;
  readonly tags: readonly string[];
  readonly extracted: ExtractedArticle | null;
  readonly selection: ExtractedHighlightAnchor | null;
  readonly existingDocumentId: DocumentId | undefined;
  readonly appendToDaily: boolean;
  readonly offline: boolean;
  readonly serverUrl: string;
  readonly token: string;
}

function readContextKey(ref?: MutableRefObject<string>): string {
  return ref ? ref.current : "";
}

function readLiveContextKey(
  ref: MutableRefObject<string> | undefined,
  state: ReturnType<typeof useSidePanelStore.getState>,
): string {
  if (ref) return ref.current;
  const tabId = state.activeTab?.id;
  let rawUrl = "";
  if (state.extracted?.url) {
    rawUrl = state.extracted.url;
  } else if (state.activeTab?.url) {
    rawUrl = state.activeTab.url;
  }
  return `${tabId === undefined ? "none" : String(tabId)}|${normalizeSidePanelUrl(rawUrl)}`;
}

function readLiveScopeKey(
  ref: MutableRefObject<string> | undefined,
  serverUrl: string,
  token: string,
): string {
  const fromSettings = resolveSidePanelScopeKey(serverUrl, token);
  if (serverUrl.trim() || token.trim()) {
    return fromSettings;
  }
  if (ref?.current) return ref.current;
  return fromSettings;
}

function isBrowserOffline(): boolean {
  return typeof navigator !== "undefined" && navigator.onLine === false;
}

export function buildHandoffContextText(input: {
  readonly prompt: string;
  readonly url: string;
  readonly title: string;
  readonly quote?: string | undefined;
  readonly includeFullPage?: boolean | undefined;
  readonly fullPageMarkdown?: string | undefined;
}): string {
  const parts: string[] = [];
  if (input.prompt.trim()) parts.push(input.prompt.trim());
  if (input.title || input.url) {
    parts.push(`Source: ${input.title ? `${input.title} (${input.url})` : input.url}`);
  }
  if (input.quote?.trim()) {
    parts.push(`> ${input.quote.trim().replace(/\n/g, "\n> ")}`);
  }
  if (input.includeFullPage && input.fullPageMarkdown?.trim()) {
    parts.push(input.fullPageMarkdown.trim());
  }
  return parts.join("\n\n");
}

export function useSidePanelAdeActions(options: {
  readonly isConfigured: boolean;
  readonly isHandoffOpen?: boolean | undefined;
  readonly refreshContext: (
    overrideSettings?: ClipperSettings,
    opts?: { readonly lookupOnly?: boolean },
  ) => Promise<void>;
  readonly activeContextKeyRef?: MutableRefObject<string>;
  readonly activeScopeKeyRef?: MutableRefObject<string>;
  readonly onSavedCaptureDraft?: ((targetKey: string, mode: "clip" | "meta" | "highlight") => void) | undefined;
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

  const [adeIncludeFullPage, setAdeIncludeFullPage] = useState(false);
  const [confirmPayload, setConfirmPayloadState] = useState<SidePanelOutboundConfirmPayload | null>(null);
  const confirmPayloadRef = useRef<SidePanelOutboundConfirmPayload | null>(null);
  const [cancelingBindingId, setCancelingBindingId] = useState<ThreadBindingId | null>(null);

  const setConfirmPayload = useCallback((next: SidePanelOutboundConfirmPayload | null) => {
    confirmPayloadRef.current = next;
    setConfirmPayloadState(next);
  }, []);

  const resetOutboundContext = useCallback(() => {
    setAdeIncludeFullPage(false);
    setConfirmPayload(null);
  }, [setConfirmPayload]);

  const liveScopeKey = readLiveScopeKey(activeScopeKeyRef, settings.serverUrl, settings.token);
  const liveContextKey = readLiveContextKey(activeContextKeyRef, store);
  const observedIdentityKey = `${liveContextKey}\0${liveScopeKey}`;
  const lastObservedIdentityRef = useRef<string>(observedIdentityKey);

  useEffect(() => {
    if (lastObservedIdentityRef.current !== observedIdentityKey) {
      lastObservedIdentityRef.current = observedIdentityKey;
      resetOutboundContext();
    }
  }, [observedIdentityKey, resetOutboundContext]);

  const docId = store.lookup?.document?.id;
  const currentUrl = store.extracted?.url || store.activeTab?.url || "";
  const adePrompt = store.adePrompt;
  const latestAdeDraftRef = useRef<{ readonly url: string; readonly prompt: string } | null>(null);
  const pollingActive = isHandoffOpen || store.sectionTab === "ade";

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
    if (!pollingActive || !isConfigured || !docId || !hasPendingBindings) return;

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
  }, [docId, hasPendingBindings, isConfigured, patch, pollingActive, settings.serverUrl, settings.token]);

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

  const buildHandoffScopeSummary = useCallback(() => {
    const state = useSidePanelStore.getState();
    const promptText = state.adePrompt.trim() || t("clipper.adePresetSummarize");
    const rawQuote = state.adeIncludeSelection ? state.selection?.quote.trim() ?? "" : "";
    let quoteSummary = t("clipper.sidePanelHandoffNoSelection");
    if (rawQuote) {
      quoteSummary = rawQuote.length > 60 ? `“${rawQuote.slice(0, 60)}…”` : `“${rawQuote}”`;
    }
    const parts: string[] = [
      promptText.length > 80 ? `${promptText.slice(0, 80)}…` : promptText,
      quoteSummary,
      adeIncludeFullPage && state.extracted?.markdown
        ? t("clipper.sidePanelHandoffFullPageIncluded", {
            count: state.extracted.markdown.length,
          })
        : t("clipper.sidePanelHandoffFullPageExcluded"),
    ];
    return parts.join(" · ");
  }, [adeIncludeFullPage, t]);

  const requestDispatchAde = useCallback(() => {
    const state = useSidePanelStore.getState();
    const liveSettings = useClipperSettingsStore.getState().settings;
    if (!isConfigured || state.adeSubmitting) return;
    const targetUrl = state.extracted?.url || state.activeTab?.url;
    if (!targetUrl) return;
    let targetTitle = targetUrl;
    if (state.extracted?.title) {
      targetTitle = state.extracted.title;
    } else if (state.activeTab?.title) {
      targetTitle = state.activeTab.title;
    }
    const trimmedPrompt = state.adePrompt.trim();
    const promptText = trimmedPrompt ? trimmedPrompt : t("clipper.adePresetSummarize");
    let selectedText = "";
    if (state.adeIncludeSelection && state.selection) {
      selectedText = state.selection.quote.trim();
    }
    let fullText = "";
    if (adeIncludeFullPage && state.extracted?.markdown) {
      fullText = state.extracted.markdown;
    }
    const offline = isBrowserOffline() || state.connectionStatus === "error";
    const snapshot: SidePanelOutboundConfirmPayload = Object.freeze({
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
    });
    setConfirmPayload(snapshot);
  }, [activeContextKeyRef, activeScopeKeyRef, adeIncludeFullPage, buildHandoffScopeSummary, isConfigured, setConfirmPayload, t]);

  const cancelDispatchConfirm = useCallback(() => {
    if (useSidePanelStore.getState().adeSubmitting) return;
    setConfirmPayload(null);
  }, [setConfirmPayload]);

  const handleCopyHandoffContext = useCallback(async () => {
    const state = useSidePanelStore.getState();
    const targetUrl = state.extracted?.url || state.activeTab?.url || "";
    const targetTitle = state.extracted?.title || state.activeTab?.title || targetUrl;
    const promptText = state.adePrompt.trim() || t("clipper.adePresetSummarize");
    const text = buildHandoffContextText({
      prompt: promptText,
      url: targetUrl,
      title: targetTitle,
      quote: state.adeIncludeSelection ? state.selection?.quote : undefined,
      includeFullPage: adeIncludeFullPage,
      fullPageMarkdown: state.extracted?.markdown,
    });
    try {
      await navigator.clipboard.writeText(text);
      patch({ status: statusSuccess(t("clipper.sidePanelContextCopiedToast")) });
    } catch (err) {
      patch({
        status: statusError(
          formatLocalizedClipperError(err, { fallback: t("common.unknownError"), t }),
        ),
      });
    }
  }, [adeIncludeFullPage, patch, t]);

  const handleCancelBinding = useCallback(
    async (bindingId: ThreadBindingId) => {
      if (!isConfigured || cancelingBindingId) return;
      const startedState = useSidePanelStore.getState();
      const startedSettings = useClipperSettingsStore.getState().settings;
      const startedContextKey = readLiveContextKey(activeContextKeyRef, startedState);
      const startedScopeKey = readLiveScopeKey(
        activeScopeKeyRef,
        startedSettings.serverUrl,
        startedSettings.token,
      );
      const isSameContext = () => {
        const curState = useSidePanelStore.getState();
        const curSettings = useClipperSettingsStore.getState().settings;
        return (
          readLiveContextKey(activeContextKeyRef, curState) === startedContextKey &&
          readLiveScopeKey(activeScopeKeyRef, curSettings.serverUrl, curSettings.token) === startedScopeKey
        );
      };
      setCancelingBindingId(bindingId);
      try {
        const client = createClipperSdkClient({
          serverUrl: startedSettings.serverUrl,
          token: startedSettings.token,
        });
        const updated = await client.threadBindings.cancel(bindingId);
        if (!isSameContext()) return;
        const currentLookup = useSidePanelStore.getState().lookup;
        if (currentLookup) {
          patch({
            lookup: {
              ...currentLookup,
              threadBindings: currentLookup.threadBindings.map((b) =>
                b.id === updated.id ? updated : b,
              ),
            },
            status: statusSuccess(t("clipper.sidePanelBindingStoppedToast")),
          });
        }
      } catch (err) {
        if (!isSameContext()) return;
        patch({
          status: statusError(
            formatLocalizedClipperError(err, {
              fallback: t("common.unknownError"),
              isWriteOperation: true,
              t,
            }),
          ),
        });
      } finally {
        setCancelingBindingId((prev) => (prev === bindingId ? null : prev));
      }
    },
    [activeContextKeyRef, activeScopeKeyRef, cancelingBindingId, isConfigured, patch, t],
  );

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

    const offline = snapshot.offline || isBrowserOffline();
    setConfirmPayload(null);
    patch({ adeSubmitting: true, status: null });
    // Strictly send from the immutable confirmation snapshot — never re-read mutable state/settings.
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
        patch({
          status: statusSuccess(t("clipper.clipQueuedAwaitConfirm", { title: snapshot.targetTitle })),
        });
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
            status: statusSuccess(
              t("clipper.sidePanelAdeDispatched", { ade: getAdeHostLabel(t, snapshot.target) }),
              res.document.id,
            ),
          });
          await refreshContext(snapshotSettings, { lookupOnly: true });
        },
        { kind: "dispatch-ade", label: snapshot.targetTitle, payload: adePayload },
        (message, ackSnapshot) => {
          applyOfflineQueueSnapshotAck(ackSnapshot);
          if (!isSameContext()) return;
          patch({ status: statusSuccess(message) });
        },
        t("clipper.clipQueuedAwaitConfirm", { title: snapshot.targetTitle }),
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
  }, [activeContextKeyRef, activeScopeKeyRef, applyOfflineQueueSnapshotAck, isConfigured, patch, refreshContext, resetOutboundContext, setConfirmPayload, t]);

  return {
    adeIncludeFullPage,
    setAdeIncludeFullPage,
    confirmPayload,
    cancelingBindingId,
    resetOutboundContext,
    requestDispatchAde,
    cancelDispatchConfirm,
    handleCopyHandoffContext,
    handleCancelBinding,
    handleQuickClip,
    handleSaveClipMeta,
    handleQuickCreateHighlight,
    handleDispatchAde,
  };
}
