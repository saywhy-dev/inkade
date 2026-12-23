import {
  AUDIO_TRANSCRIBE_MODES,
  MOBILE_CAPTURE_TARGETS,
  parseTagListInput,
  type DocumentId,
  type IngestClipUrlInput,
  type WorkspaceId,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeInvalidations, inkadeQueryKeys } from "@inkade/sdk";
import {
  useInkadeMutation,
  useInkadeSpaces,
  useLocalFirstCreateDocument,
  useLocalFirstDailyAppend,
  useLocalFirstOutlineBatch,
  useLocalFirstTaskMutations,
  useOptionalSyncEngine,
} from "@inkade/sdk/react";
import { useQueryClient } from "@tanstack/react-query";
import { useIsFocused, useNavigation, useRouter } from "expo-router";
import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { BackHandler, Platform } from "react-native";
import { useInkadeClient } from "../api/client.ts";
import {
  applyCaptureTemplate,
  type CaptureTemplateId,
} from "../features/capture/capture-templates.ts";
import {
  isCaptureClipUrlMode,
  type CaptureIncomingParams,
  type CaptureMorphMode,
  type CaptureTarget,
} from "../lib/capture-intent.ts";
import { consumeStagedShareIntentOnce } from "../lib/staged-share-intent.ts";
import { applyStagedShareAttachmentToForm } from "./staged-share-attachment.ts";
import { ActivitySurfaceContext } from "../shell/activity-recovery.ts";
import { buildMobileDocumentRoutePath } from "../shell/deep-link-mapper.ts";
import { formatErrorMessage } from "../lib/errors.ts";
import { triggerOutcomeHaptic, triggerSelectionHaptic } from "../lib/haptics.ts";
import { resolveDefaultCaptureSpaceId } from "../lib/view-models.ts";
import { useOptionalLocalVaultSession } from "../providers/MobileSdkSyncProvider.tsx";
import { guardLocalOnlyCapability } from "../shell/local-only-capability-ui.ts";
import {
  handleLocalVaultCaptureSubmit,
  pickLocalVaultMediaAttachment,
  useLocalVaultCaptureBridge,
} from "./local-vault-capture.ts";
import { useAppStore } from "../store/app-store.ts";
import {
  bindCaptureAttachments,
  pickAndImportFile,
  pickAndUploadPhoto,
  resolveVoiceTranscribePayloadOptions,
  resolveVoiceTranscribeTarget,
  startVoiceRecording,
  transcribeVoiceCapture,
  type CaptureUploadedAttachment,
} from "./capture-media-executors.ts";
import {
  claimOfflineVoiceCaptureFlight,
  cleanupQueuedVoiceAssetIfUnreferenced,
  createVoiceUploadAbortController,
  discardQueuedVoiceCapture,
  enqueueQueuedVoiceCapture,
  getQueuedVoiceCaptureForCurrentSession,
  getVoicePurgeEpoch,
  invalidateCachesAfterVoiceIngest,
  OfflineVoiceQueueCorruptError,
  registerActiveCaptureComposer,
  releaseOfflineVoiceCaptureFlight,
  updateQueuedVoiceCaptureSnapshot,
  type QueuedVoiceCaptureRecord,
  type QueuedVoiceCaptureSnapshot,
} from "./offline-voice-queue.ts";
import { runCaptureSubmit } from "./capture-submit-runner.ts";
import {
  isExternalShareCaptureParams,
  resolveMobileCaptureClient,
} from "./capture-source-meta.ts";
import {
  CaptureMediaTooLargeError,
  resolveCaptureMediaAdapter,
  type CaptureMediaAction,
  type CaptureMediaAdapter,
  type NativeMediaAsset,
  type NativeVoiceRecording,
} from "./native-media-adapter.ts";

import {
  buildCaptureBindRetryItem,
  makeFailedMediaItem,
  useCaptureFailedItems,
} from "./capture-retry-state.ts";
import { useCaptureFormState, type CaptureFormState } from "./useCaptureFormState.ts";

export type { CaptureFormState };

export interface UseCaptureSubmissionOptions {
  readonly mediaAdapter?: Partial<CaptureMediaAdapter> | undefined;
}

function useCaptureMutations() {
  const createDoc = useLocalFirstCreateDocument();
  const outlineBatch = useLocalFirstOutlineBatch();
  const dailyAppend = useLocalFirstDailyAppend();
  const taskMutations = useLocalFirstTaskMutations();
  const ingestClip = useInkadeMutation({
    mutationFn: (sdkClient, input: IngestClipUrlInput) => sdkClient.clips.ingestUrl(input),
    onSuccessInvalidate: ({ data, queryClient }) =>
      inkadeInvalidations.documentChanged(queryClient, {
        documentId: data.document.id,
        kind: data.document.kind,
      }),
  });
  return useMemo(
    () => ({ createDoc, outlineBatch, dailyAppend, taskMutations, ingestClip }),
    [createDoc, dailyAppend, ingestClip, outlineBatch, taskMutations],
  );
}

function readQueuedVoiceCaptureSafely(): ReturnType<typeof getQueuedVoiceCaptureForCurrentSession> {
  try {
    return getQueuedVoiceCaptureForCurrentSession();
  } catch (err) {
    if (err instanceof OfflineVoiceQueueCorruptError) {
      console.warn("[mobile-capture] pending voice queue is corrupt; refusing to treat as empty", err.diagnostic);
      return null;
    }
    throw err;
  }
}

export function useCaptureSubmission(
  params: CaptureIncomingParams,
  options: UseCaptureSubmissionOptions = {},
) {
  const router = useRouter();
  const navigation = useNavigation();
  const { t } = useInkadeTranslation();
  const client = useInkadeClient();
  const queryClient = useQueryClient();
  const syncCtx = useOptionalSyncEngine();
  const localVaultSession = useOptionalLocalVaultSession();
  const connection = useAppStore((s) => s.connection);
  const isLocalOnly = useAppStore((s) => s.sessionMode === "local_only");
  const isOnline = useAppStore((s) => s.isOnline);
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  const showToast = useAppStore((s) => s.showToast);

  const mediaAdapter = resolveCaptureMediaAdapter(options.mediaAdapter);
  const activeShareHandle = params.shareHandle?.trim() || undefined;
  const isShareCapture = useMemo(
    () =>
      isExternalShareCaptureParams({
        url: params.url,
        text: params.text,
        title: params.title,
        shareHandle: activeShareHandle,
      }),
    [activeShareHandle, params.text, params.title, params.url],
  );
  const [submitting, setSubmitting] = useState(false);
  const [mediaBusyAction, setMediaBusyAction] = useState<CaptureMediaAction | null>(null);
  const mediaBusyRef = useRef<CaptureMediaAction | null>(null);
  const [voiceSession, setVoiceSession] = useState<NativeVoiceRecording | null>(null);
  const voiceSessionRef = useRef<NativeVoiceRecording | null>(null);
  const [queuedVoice, setQueuedVoice] = useState<QueuedVoiceCaptureRecord | null>(
    () => readQueuedVoiceCaptureSafely()?.record ?? null,
  );
  const surface = useContext(ActivitySurfaceContext);
  const focused = useIsFocused();
  // Query the screen-scoped navigation handle rather than Expo's module-global router ref,
  // which can detach across Android Activity configuration recreations.
  const committedBindTargetRef = useRef<{
    readonly entityType: "document" | "task";
    readonly entityId: string;
    readonly openDocumentId?: DocumentId | undefined;
  } | null>(null);

  const dismissCapture = useCallback(() => {
    committedBindTargetRef.current = null;
    const targetFallback =
      params.target === "inbox" || params.target === "clip" ? "/(tabs)/inbox" : "/(tabs)/daily";
    const fallback = surface?.hasCommittedRoute ? surface.returnRoute : targetFallback;
    surface?.clear();
    if (navigation.canGoBack()) navigation.goBack();
    else router.replace(fallback);
  }, [navigation, params.target, router, surface]);

  useEffect(() => {
    if (Platform.OS !== "android" || !focused) return;
    const sub = BackHandler.addEventListener("hardwareBackPress", () => {
      dismissCapture();
      return true;
    });
    return () => sub.remove();
  }, [dismissCapture, focused]);
  const localInput = !isShareCapture && !activeShareHandle && !queuedVoice && !params.spaceId && !params.target;
  const formState = useCaptureFormState(params, localInput ? surface?.initialInput ?? null : null);
  useEffect(() => {
    if (!activeShareHandle) return;
    const status = formState.stagedShareStatus;
    if (status === "loading") {
      showToast({ message: t("mobile.capture.shareStagingLoading"), tone: "default" });
    } else if (status === "ready" && formState.stagedShareAttachmentName) {
      showToast({
        message: t("mobile.capture.shareAttachmentNotice", {
          name: formState.stagedShareAttachmentName,
        }),
        tone: "default",
      });
    } else if (status === "already_consumed") {
      showToast({ message: t("mobile.capture.shareAlreadyConsumed"), tone: "warning" });
    } else if (status === "expired") {
      showToast({ message: t("mobile.capture.shareExpired"), tone: "warning" });
    } else if (status === "invalid" || status === "not_found") {
      showToast({ message: t("mobile.capture.shareInvalid"), tone: "warning" });
    }
  }, [activeShareHandle, formState.stagedShareAttachmentName, formState.stagedShareStatus, showToast, t]);
  const autoAttemptedQueueIdsRef = useRef<Set<string>>(new Set());
  const isMountedRef = useRef(true);
  const [pendingAttachments, setPendingAttachments] = useState<readonly CaptureUploadedAttachment[]>([]);
  const pendingAttachmentsRef = useRef(pendingAttachments);
  const { failedItems, upsertFailedItem, handleDismissFailedItem, handleRetryFailedItem } =
    useCaptureFailedItems();
  const mutations = useCaptureMutations();

  useEffect(() => {
    isMountedRef.current = true;
    const unregisterComposer = registerActiveCaptureComposer();
    return () => {
      isMountedRef.current = false;
      unregisterComposer();
      const activeVoice = voiceSessionRef.current;
      voiceSessionRef.current = null;
      if (activeVoice) {
        void activeVoice.cancel().catch(() => {
          /* Best-effort cleanup of active voice recorder on unmount. */
        });
      }
    };
  }, []);

  const whoami = connection.status === "connected" ? connection.whoami : null;
  const spacesQuery = useInkadeSpaces({
    includeArchived: false,
    enabled: !isLocalOnly && connection.status === "connected",
  });
  const { visibleSpaces } = useLocalVaultCaptureBridge({
    localVaultSession,
    isLocalOnly,
    remoteSpaces: spacesQuery.data ?? whoami?.visibleSpaces ?? [],
  });
  const defaultSpaceId = useMemo(
    () => resolveDefaultCaptureSpaceId(formState.selectedSpaceId, visibleSpaces),
    [formState.selectedSpaceId, visibleSpaces],
  );

  useLayoutEffect(() => {
    if (!surface || !focused) return;
    const idle = localInput && !submitting && !voiceSession && !mediaBusyAction && pendingAttachments.length === 0;
    surface.remember(idle ? { form: formState.form, selectedSpaceId: defaultSpaceId } : null);
  }, [surface, focused, localInput, submitting, voiceSession, mediaBusyAction, pendingAttachments.length,
    formState.form, defaultSpaceId]);

  const latestVoiceContextRef = useRef({
    client,
    isOnline,
    target: formState.form.target,
    captureMorphMode: formState.form.mode,
    spaceId: defaultSpaceId,
    title: formState.form.title.trim() || undefined,
    tags: parseTagListInput(formState.form.tagsRaw),
    userNotesMarkdown: formState.form.content.trim() || undefined,
    hapticsEnabled,
    hasAttachments: pendingAttachments.length > 0,
  });

  useLayoutEffect(() => {
    pendingAttachmentsRef.current = pendingAttachments;
    latestVoiceContextRef.current = {
      client,
      isOnline,
      target: formState.form.target,
      captureMorphMode: formState.form.mode,
      spaceId: defaultSpaceId,
      title: formState.form.title.trim() || undefined,
      tags: parseTagListInput(formState.form.tagsRaw),
      userNotesMarkdown: formState.form.content.trim() || undefined,
      hapticsEnabled,
      hasAttachments: pendingAttachments.length > 0,
    };
  });

  const setField = useCallback(
    <K extends keyof CaptureFormState>(field: K, value: CaptureFormState[K]) => {
      formState.setForm((prev) => ({ ...prev, [field]: value }));
    },
    [formState],
  );

  const selectMorphMode = useCallback(
    (nextMode: CaptureMorphMode) => {
      void triggerSelectionHaptic(hapticsEnabled);
      setField("mode", nextMode);
    },
    [hapticsEnabled, setField],
  );

  const applyClipboardUrl = useCallback(() => {
    if (!formState.clipboardUrl) return;
    formState.setForm((prev) => ({
      ...prev,
      mode: "note",
      target: "clip",
      url: formState.clipboardUrl ?? "",
    }));
  }, [formState]);

  const appendContent = useCallback(
    (markdown: string): void => {
      const clean = markdown.trim();
      if (!clean) return;
      formState.setForm((prev) => {
        const nextContent =
          prev.content.trim().length > 0 ? `${prev.content.trimEnd()}\n\n${clean}` : clean;
        const nextTarget =
          isCaptureClipUrlMode(prev.mode, prev.target) ? ("inbox" as CaptureTarget) : prev.target;
        return { ...prev, content: nextContent, target: nextTarget };
      });
    },
    [formState],
  );

  const handleSelectTemplate = useCallback(
    (templateId: CaptureTemplateId) => {
      void triggerSelectionHaptic(hapticsEnabled);
      formState.setForm((prev) => ({
        ...prev,
        content: applyCaptureTemplate(prev.content, templateId, t),
      }));
    },
    [formState, hapticsEnabled, t],
  );

  const handlePickPhoto = useCallback(async (): Promise<void> => {
    if (mediaBusyAction !== null || voiceSession !== null) return;
    setMediaBusyAction("photo");
    try {
      const result = isLocalOnly && localVaultSession
        ? await pickLocalVaultMediaAttachment({ kind: "photo", adapter: mediaAdapter.photo, session: localVaultSession, showToast, t })
        : await pickAndUploadPhoto({ adapter: mediaAdapter.photo, client, isOnline, showToast, t });
      if (result.ok && result.markdown) {
        if (!isMountedRef.current) return;
        handleDismissFailedItem("photo");
        appendContent(result.markdown);
        if (result.attachment) setPendingAttachments((prev) => [...prev, result.attachment as CaptureUploadedAttachment]);
        void triggerOutcomeHaptic(hapticsEnabled, "success");
      } else if (!result.cancelled && isMountedRef.current) {
        upsertFailedItem(makeFailedMediaItem({ id: "photo", kind: "photo", isOnline, retry: () => { void handlePickPhoto(); } }));
      }
    } finally {
      if (isMountedRef.current) setMediaBusyAction(null);
    }
  }, [appendContent, client, handleDismissFailedItem, hapticsEnabled, isLocalOnly, isOnline, localVaultSession, mediaAdapter.photo, mediaBusyAction, showToast, t, upsertFailedItem, voiceSession]);

  const handlePickFile = useCallback(async (): Promise<void> => {
    if (mediaBusyAction !== null || voiceSession !== null) return;
    setMediaBusyAction("file");
    try {
      if (isLocalOnly && localVaultSession) {
        const localRes = await pickLocalVaultMediaAttachment({ kind: "file", adapter: mediaAdapter.file, session: localVaultSession, showToast, t });
        if (localRes.ok && localRes.markdown && isMountedRef.current) {
          handleDismissFailedItem("file");
          appendContent(localRes.markdown);
          if (localRes.attachment) setPendingAttachments((prev) => [...prev, localRes.attachment as CaptureUploadedAttachment]);
          void triggerOutcomeHaptic(hapticsEnabled, "success");
        } else if (!localRes.cancelled && isMountedRef.current) {
          upsertFailedItem(makeFailedMediaItem({ id: "file", kind: "file", isOnline, retry: () => { void handlePickFile(); } }));
        }
        return;
      }
      const result = await pickAndImportFile({ adapter: mediaAdapter.file, client, isOnline, spaceId: defaultSpaceId, tags: parseTagListInput(formState.form.tagsRaw), showToast, t });
      if (result.ok) {
        handleDismissFailedItem("file");
        await Promise.all(inkadeInvalidations.documentChanged(queryClient)).catch(() => { /* Best-effort cache invalidation after file import commit. */ });
        if (!isMountedRef.current) return;
        useAppStore.getState().bumpWebRefresh();
        showToast({ message: t("mobile.capture.savedInboxToast"), tone: "success" });
        void triggerOutcomeHaptic(hapticsEnabled, "success");
      } else if (!result.cancelled && isMountedRef.current) {
        upsertFailedItem(makeFailedMediaItem({ id: "file", kind: "file", isOnline, retry: () => { void handlePickFile(); } }));
      }
    } finally {
      if (isMountedRef.current) setMediaBusyAction(null);
    }
  }, [appendContent, client, defaultSpaceId, formState.form.tagsRaw, handleDismissFailedItem, hapticsEnabled, isLocalOnly, isOnline, localVaultSession, mediaAdapter.file, mediaBusyAction, queryClient, showToast, t, upsertFailedItem, voiceSession]);

  const runVoiceTranscription = useCallback(
    async (
      asset: NativeMediaAsset,
      existingQueued?: QueuedVoiceCaptureRecord | null,
    ): Promise<{ readonly ok: boolean; readonly queuedOffline: boolean }> => {
      if (mediaBusyRef.current !== null || voiceSessionRef.current !== null || !isMountedRef.current) {
        return { ok: false, queuedOffline: false };
      }
      mediaBusyRef.current = "voice";
      if (isMountedRef.current) setMediaBusyAction("voice");
      const startPurgeEpoch = getVoicePurgeEpoch();
      const uploadAbort = createVoiceUploadAbortController();
      try {
        const latest = latestVoiceContextRef.current;
        const rawNotes = latest.userNotesMarkdown ?? existingQueued?.snapshot.userNotesMarkdown;
        const mergeOpts = resolveVoiceTranscribePayloadOptions({
          mode: existingQueued?.snapshot.mode,
          userNotesMarkdown: rawNotes,
        });
        const activeSnapshot: QueuedVoiceCaptureSnapshot = {
          target: latest.target,
          captureMorphMode: latest.captureMorphMode,
          spaceId: latest.spaceId,
          title: latest.title,
          tags: latest.tags,
          userNotesMarkdown: mergeOpts.userNotesMarkdown,
          mode: mergeOpts.mode,
          captureSource: existingQueued?.snapshot.captureSource ?? "mobile_voice",
          captureClient: existingQueued?.snapshot.captureClient ?? resolveMobileCaptureClient(),
        };
        const result = await transcribeVoiceCapture({
          asset,
          client: latest.client,
          isOnline: latest.isOnline,
          target: activeSnapshot.target,
          captureMorphMode: activeSnapshot.captureMorphMode,
          mode: activeSnapshot.mode,
          userNotesMarkdown: activeSnapshot.userNotesMarkdown,
          spaceId: activeSnapshot.spaceId,
          title: activeSnapshot.title,
          tags: activeSnapshot.tags,
          captureSource: activeSnapshot.captureSource,
          captureClient: activeSnapshot.captureClient,
          showToast,
          t,
          cleanupAsset: (targetAsset) =>
            cleanupQueuedVoiceAssetIfUnreferenced(targetAsset, {
              ...(existingQueued ? { excludeId: existingQueued.id } : {}),
            }),
          onRetry: () => {
            void runVoiceTranscription(asset, existingQueued);
          },
          signal: uploadAbort.controller.signal,
          isStale: () => !isMountedRef.current || getVoicePurgeEpoch() !== startPurgeEpoch,
        });
        if (getVoicePurgeEpoch() !== startPurgeEpoch) {
          return { ok: false, queuedOffline: false };
        }
        if (result.ok && result.result) {
          if (existingQueued) {
            await discardQueuedVoiceCapture(existingQueued.id, { deleteFile: false });
            if (getVoicePurgeEpoch() !== startPurgeEpoch) return { ok: false, queuedOffline: false };
            if (isMountedRef.current) setQueuedVoice(null);
          }
          const resolvedTarget = resolveVoiceTranscribeTarget(
            activeSnapshot.target,
            activeSnapshot.captureMorphMode,
            result.mode === AUDIO_TRANSCRIBE_MODES.byKey.MergeNotes,
          );
          await invalidateCachesAfterVoiceIngest({
            queryClient,
            resolvedTarget,
            result: result.result,
          });
          if (getVoicePurgeEpoch() !== startPurgeEpoch || !isMountedRef.current) {
            return { ok: getVoicePurgeEpoch() === startPurgeEpoch, queuedOffline: false };
          }
          useAppStore.getState().bumpWebRefresh();

          const docId = result.result.document?.id;
          let boundPendingAll = false;
          if (docId && resolvedTarget === MOBILE_CAPTURE_TARGETS.byKey.Clip && pendingAttachmentsRef.current.length > 0 && latest.client) {
            const workspaceId = queryClient.getQueryData<{ readonly workspaceId?: WorkspaceId }>(
              inkadeQueryKeys.whoami(),
            )?.workspaceId;
            const bindOutcome = await bindCaptureAttachments({
              client: latest.client,
              isOnline: true,
              target: { entityType: "document", entityId: docId },
              attachments: pendingAttachmentsRef.current,
              showToast,
              t,
              syncEngine: syncCtx?.engine,
              replicaStore: syncCtx?.replicaStore,
              spaceId: activeSnapshot.spaceId ?? defaultSpaceId,
              workspaceId,
            });
            if (getVoicePurgeEpoch() !== startPurgeEpoch) return { ok: false, queuedOffline: false };
            if (bindOutcome.failureCount === 0 && isMountedRef.current) {
              setPendingAttachments([]);
              boundPendingAll = true;
            }
          }

          let toastMessage = t("mobile.capture.savedInboxToast");
          if (result.mode === AUDIO_TRANSCRIBE_MODES.byKey.MergeNotes) {
            toastMessage = t("mobile.capture.voiceMergedToast");
          } else if (resolvedTarget === MOBILE_CAPTURE_TARGETS.byKey.Daily) {
            toastMessage = t("mobile.capture.savedDailyToast");
          }
          showToast({ message: toastMessage, tone: "success" });
          void triggerOutcomeHaptic(latest.hapticsEnabled, "success");

          const currentLatest = latestVoiceContextRef.current;
          const hasUnmergedNewDraft =
            Boolean(currentLatest.userNotesMarkdown) &&
            currentLatest.userNotesMarkdown !== activeSnapshot.userNotesMarkdown;
          const hasRemainingAttachments = currentLatest.hasAttachments && !boundPendingAll;
          if (!hasUnmergedNewDraft && !hasRemainingAttachments) {
            if (
              (activeSnapshot.captureMorphMode === "article" ||
                activeSnapshot.captureMorphMode === "outline") &&
              resolvedTarget === MOBILE_CAPTURE_TARGETS.byKey.Clip &&
              docId
            ) {
              router.replace(buildMobileDocumentRoutePath(docId, { mode: "edit" }));
            } else {
              dismissCapture();
            }
          }
          return { ok: true, queuedOffline: false };
        }

        if (!result.ok && !result.persistedAsset && existingQueued) {
          await discardQueuedVoiceCapture(existingQueued.id, { deleteFile: false });
          if (getVoicePurgeEpoch() !== startPurgeEpoch) return { ok: false, queuedOffline: false };
          if (isMountedRef.current) setQueuedVoice(null);
          return { ok: false, queuedOffline: false };
        }

        if (result.persistedAsset && (!latest.isOnline || !latest.client)) {
          if (queuedVoice && (!existingQueued || existingQueued.id !== queuedVoice.id)) {
            await discardQueuedVoiceCapture(queuedVoice.id, {
              deleteFile: queuedVoice.asset.uri !== result.persistedAsset.uri,
            });
            if (getVoicePurgeEpoch() !== startPurgeEpoch) return { ok: false, queuedOffline: false };
          }
          const saved = existingQueued
            ? updateQueuedVoiceCaptureSnapshot(existingQueued.id, activeSnapshot)
            : enqueueQueuedVoiceCapture(result.persistedAsset, activeSnapshot);
          if (isMountedRef.current) setQueuedVoice(saved);
          return { ok: false, queuedOffline: true };
        }
        const failedVoiceAsset = result.persistedAsset;
        if (failedVoiceAsset && isMountedRef.current) {
          upsertFailedItem(
            makeFailedMediaItem({
              id: "voice",
              kind: "voice",
              isOnline: true,
              retry: () => {
                void runVoiceTranscription(failedVoiceAsset, existingQueued);
              },
            }),
          );
        }
        return { ok: false, queuedOffline: false };
      } finally {
        uploadAbort.release();
        mediaBusyRef.current = null;
        if (isMountedRef.current) setMediaBusyAction(null);
      }
    },
    [router, dismissCapture, defaultSpaceId, queryClient, queuedVoice, showToast, syncCtx?.engine, syncCtx?.replicaStore, t, upsertFailedItem],
  );

  useEffect(() => {
    if (!isOnline) {
      autoAttemptedQueueIdsRef.current.clear();
    }
  }, [isOnline]);

  useEffect(() => {
    if (!isOnline || !client || mediaBusyAction !== null || voiceSession !== null || !queuedVoice) {
      return;
    }
    if (autoAttemptedQueueIdsRef.current.has(queuedVoice.id)) return;
    if (!claimOfflineVoiceCaptureFlight(queuedVoice.id)) return;
    autoAttemptedQueueIdsRef.current.add(queuedVoice.id);
    const entry = readQueuedVoiceCaptureSafely();
    if (!entry || entry.record.id !== queuedVoice.id) {
      releaseOfflineVoiceCaptureFlight(queuedVoice.id);
      setQueuedVoice(entry?.record ?? null);
      return;
    }
    void runVoiceTranscription(entry.asset, entry.record).finally(() => {
      releaseOfflineVoiceCaptureFlight(queuedVoice.id);
    });
  }, [client, isOnline, mediaBusyAction, queuedVoice, runVoiceTranscription, voiceSession]);

  const handleDiscardQueuedVoice = useCallback(async (): Promise<void> => {
    if (!queuedVoice) return;
    await discardQueuedVoiceCapture(queuedVoice.id, { deleteFile: true });
    if (isMountedRef.current) setQueuedVoice(null);
  }, [queuedVoice]);

  const stopActiveVoiceRecording = useCallback(async (): Promise<NativeMediaAsset | null> => {
    const activeSession = voiceSessionRef.current;
    if (!activeSession) return null;
    mediaBusyRef.current = "voice";
    setMediaBusyAction("voice");
    try {
      const asset = await activeSession.stop();
      voiceSessionRef.current = null;
      if (isMountedRef.current) setVoiceSession(null);
      return asset;
    } catch (error) {
      voiceSessionRef.current = null;
      if (isMountedRef.current) {
        setVoiceSession(null);
        showToast({
          message:
            error instanceof CaptureMediaTooLargeError
              ? t("mobile.capture.voiceTooLarge")
              : t("mobile.capture.voiceFailed"),
          tone: "error",
        });
      }
      console.warn("[mobile-capture] voice recording stop failed", error);
      return null;
    } finally {
      mediaBusyRef.current = null;
      if (isMountedRef.current) setMediaBusyAction(null);
    }
  }, [showToast, t]);

  const handleToggleVoice = useCallback(async (): Promise<void> => {
    if (!guardLocalOnlyCapability("cloud_transcription", { t, onOpenConnect: () => router.push("/connect") })) return;
    if (mediaBusyAction !== null || mediaBusyRef.current !== null) return;

    if (voiceSession) {
      const asset = await stopActiveVoiceRecording();
      if (asset && isMountedRef.current) {
        await runVoiceTranscription(asset);
      }
      return;
    }

    mediaBusyRef.current = "voice";
    setMediaBusyAction("voice");
    try {
      const session = await startVoiceRecording({
        adapter: mediaAdapter.voice,
        showToast,
        t,
      });
      if (session) {
        if (!isMountedRef.current) {
          void session.cancel().catch(() => {
            /* Recorder resolved after screen unmount; cancel immediately. */
          });
          return;
        }
        voiceSessionRef.current = session;
        setVoiceSession(session);
        void triggerSelectionHaptic(hapticsEnabled);
      }
    } finally {
      mediaBusyRef.current = null;
      if (isMountedRef.current) setMediaBusyAction(null);
    }
  }, [
    hapticsEnabled,
    mediaAdapter.voice,
    mediaBusyAction,
    router,
    runVoiceTranscription,
    showToast,
    stopActiveVoiceRecording,
    t,
    voiceSession,
  ]);

  const finishCommittedCapture = useCallback(
    (openDocumentId?: DocumentId) => {
      committedBindTargetRef.current = null;
      handleDismissFailedItem("bind");
      if (activeShareHandle) {
        void consumeStagedShareIntentOnce(activeShareHandle);
      }
      if (!isMountedRef.current) return;
      setPendingAttachments([]);
      if (openDocumentId) {
        surface?.clear();
        router.replace(buildMobileDocumentRoutePath(openDocumentId, { mode: "edit" }));
        return;
      }
      dismissCapture();
    },
    [activeShareHandle, dismissCapture, handleDismissFailedItem, router, surface],
  );

  const attemptCommittedBind = useCallback(
    async (
      target: {
        readonly entityType: "document" | "task";
        readonly entityId: string;
        readonly openDocumentId?: DocumentId | undefined;
      },
      attachments: readonly CaptureUploadedAttachment[],
    ): Promise<boolean> => {
      const workspaceId = queryClient.getQueryData<{ readonly workspaceId?: WorkspaceId }>(
        inkadeQueryKeys.whoami(),
      )?.workspaceId;
      const bindOutcome = await bindCaptureAttachments({
        client,
        isOnline: useAppStore.getState().isOnline,
        target: { entityType: target.entityType, entityId: target.entityId },
        attachments,
        showToast,
        t,
        syncEngine: syncCtx?.engine,
        replicaStore: syncCtx?.replicaStore,
        spaceId: defaultSpaceId,
        workspaceId,
      });
      if (bindOutcome.failureCount === 0) {
        finishCommittedCapture(target.openDocumentId);
        return true;
      }
      if (isMountedRef.current) {
        committedBindTargetRef.current = target;
        const scheduleBindRetry = (retryAttachments: readonly CaptureUploadedAttachment[]) => {
          if (!isMountedRef.current) return;
          upsertFailedItem(
            buildCaptureBindRetryItem({
              isOnline: useAppStore.getState().isOnline,
              attachments: retryAttachments,
              retryBind: async (currentAttachments) => {
                const res = await bindCaptureAttachments({
                  client,
                  isOnline: useAppStore.getState().isOnline,
                  target: { entityType: target.entityType, entityId: target.entityId },
                  attachments: currentAttachments,
                  showToast,
                  t,
                  syncEngine: syncCtx?.engine,
                  replicaStore: syncCtx?.replicaStore,
                  spaceId: defaultSpaceId,
                  workspaceId,
                });
                return res.failureCount === 0;
              },
              onSucceeded: () => finishCommittedCapture(target.openDocumentId),
              onFailed: (failedAttachments) => scheduleBindRetry(failedAttachments),
            }),
          );
        };
        scheduleBindRetry(attachments);
      }
      return false;
    },
    [
      client,
      defaultSpaceId,
      finishCommittedCapture,
      queryClient,
      showToast,
      syncCtx?.engine,
      syncCtx?.replicaStore,
      t,
      upsertFailedItem,
    ],
  );

  const handleSubmit = useCallback(async () => {
    if (submitting || (!isLocalOnly && connection.status !== "connected")) return;
    if (activeShareHandle && formState.stagedShareStatus === "already_consumed") {
      showToast({ message: t("mobile.capture.shareAlreadyConsumed"), tone: "warning" });
      return;
    }
    if (isLocalOnly) {
      setSubmitting(true);
      try {
        const prepared = await applyStagedShareAttachmentToForm({
          activeShareHandle, stagedShareAttachment: formState.stagedShareAttachment,
          form: formState.form, pendingAttachments, isLocalOnly: true,
          localVaultSession, client, isOnline, showToast, t,
          onAttachmentsUpdated: setPendingAttachments,
          onContentUpdated: (nextContent) => formState.setForm((prev) => ({ ...prev, content: nextContent })),
          onClearStagedAttachment: () => formState.setStagedShareAttachment(null),
        });
        if (!prepared.ok) return;
        const localForm = { ...formState.form, content: prepared.content };
        await handleLocalVaultCaptureSubmit({
          session: localVaultSession, form: localForm, tagsRaw: localForm.tagsRaw,
          selectedSpaceId: formState.selectedSpaceId ?? null, pendingAttachments: prepared.attachments,
          clipUrlMode: isCaptureClipUrlMode(localForm.mode, localForm.target),
          hapticsEnabled, showToast, t, onOpenConnect: () => router.push("/connect"),
          onGuardClip: guardLocalOnlyCapability,
          onDone: async () => {
            if (activeShareHandle) await consumeStagedShareIntentOnce(activeShareHandle);
            if (isMountedRef.current) { setPendingAttachments([]); dismissCapture(); }
          },
          formatError: (err) => formatErrorMessage(err, t),
        });
      } finally { if (isMountedRef.current) setSubmitting(false); }
      return;
    }
    const existingCommittedTarget = committedBindTargetRef.current;
    if (existingCommittedTarget) {
      if (pendingAttachments.length === 0) {
        finishCommittedCapture(existingCommittedTarget.openDocumentId);
        return;
      }
      setSubmitting(true);
      try {
        await attemptCommittedBind(existingCommittedTarget, pendingAttachments);
      } catch (error) {
        if (isMountedRef.current) {
          showToast({ message: formatErrorMessage(error, t), tone: "error" });
        }
      } finally {
        if (isMountedRef.current) setSubmitting(false);
      }
      return;
    }
    const clipUrlMode = isCaptureClipUrlMode(formState.form.mode, formState.form.target);
    const cleanContent = formState.form.content.trim();

    if (voiceSessionRef.current) {
      setSubmitting(true);
      try {
        const stoppedAsset = await stopActiveVoiceRecording();
        if (stoppedAsset && isMountedRef.current) {
          const outcome = await runVoiceTranscription(stoppedAsset);
          if (outcome.queuedOffline && isMountedRef.current) {
            dismissCapture();
          }
        }
      } finally {
        if (isMountedRef.current) setSubmitting(false);
      }
      return;
    }

    if (queuedVoice) {
      const tags = parseTagListInput(formState.form.tagsRaw);
      const mergeOpts = resolveVoiceTranscribePayloadOptions({
        mode: queuedVoice.snapshot.mode,
        userNotesMarkdown: cleanContent || queuedVoice.snapshot.userNotesMarkdown,
      });
      const updatedSnapshot: QueuedVoiceCaptureSnapshot = {
        target: formState.form.target,
        captureMorphMode: formState.form.mode,
        spaceId: defaultSpaceId,
        title: formState.form.title.trim() || undefined,
        tags,
        userNotesMarkdown: mergeOpts.userNotesMarkdown,
        mode: mergeOpts.mode,
        captureSource: queuedVoice.snapshot.captureSource ?? "mobile_voice",
        captureClient: queuedVoice.snapshot.captureClient ?? resolveMobileCaptureClient(),
      };
      const updatedRecord = updateQueuedVoiceCaptureSnapshot(queuedVoice.id, updatedSnapshot) ?? queuedVoice;
      if (!isOnline || !client) {
        showToast({
          message:
            mergeOpts.mode === AUDIO_TRANSCRIBE_MODES.byKey.MergeNotes
              ? t("mobile.capture.voiceOfflineQueuedMerge")
              : t("mobile.capture.voiceOfflineQueued"),
          tone: "warning",
        });
        dismissCapture();
        return;
      }
      const entry = readQueuedVoiceCaptureSafely();
      if (entry) {
        setSubmitting(true);
        try {
          await runVoiceTranscription(entry.asset, updatedRecord);
        } finally {
          if (isMountedRef.current) setSubmitting(false);
        }
        return;
      }
    }

    if (!clipUrlMode && !cleanContent && !formState.stagedShareAttachment) {
      showToast({ message: t("mobile.capture.emptyError"), tone: "warning" });
      return;
    }

    setSubmitting(true);
    try {
      const prepared = await applyStagedShareAttachmentToForm({
        activeShareHandle, stagedShareAttachment: formState.stagedShareAttachment,
        form: formState.form, pendingAttachments, isLocalOnly: false,
        localVaultSession, client, isOnline, showToast, t,
        onAttachmentsUpdated: setPendingAttachments,
        onContentUpdated: (nextContent) => formState.setForm((prev) => ({ ...prev, content: nextContent })),
        onClearStagedAttachment: () => formState.setStagedShareAttachment(null),
      });
      if (!prepared.ok) return;
      const submitForm = { ...formState.form, content: prepared.content };
      const submitAttachments = prepared.attachments;
      const outcome = await runCaptureSubmit({
        form: submitForm, cleanContent: prepared.content, tags: parseTagListInput(submitForm.tagsRaw),
        isShareCapture, hasPhotoAttachments: submitAttachments.length > 0,
        defaultSpaceId, client, isOnline, hapticsEnabled, showToast, t, mutations,
      });

      if (outcome.done && submitAttachments.length > 0) {
        const docId = outcome.documentId ?? outcome.bindDocumentId;
        let bindTarget: {
          readonly entityType: "document" | "task";
          readonly entityId: string;
          readonly openDocumentId?: DocumentId | undefined;
        } | null = null;
        if (docId) {
          bindTarget = { entityType: "document", entityId: docId, openDocumentId: outcome.documentId };
        } else if (outcome.taskId) {
          bindTarget = { entityType: "task", entityId: outcome.taskId };
        }
        if (bindTarget) {
          const bound = await attemptCommittedBind(bindTarget, submitAttachments);
          if (bound && activeShareHandle) await consumeStagedShareIntentOnce(activeShareHandle);
          return;
        }
      }
      if (outcome.done && activeShareHandle) await consumeStagedShareIntentOnce(activeShareHandle);

      if (!isMountedRef.current) return;
      if (outcome.documentId) {
        finishCommittedCapture(outcome.documentId);
        return;
      }
      if (outcome.done) dismissCapture();
    } catch (error) {
      if (isMountedRef.current) {
        showToast({ message: formatErrorMessage(error, t), tone: "error" });
      }
    } finally {
      if (isMountedRef.current) setSubmitting(false);
    }
  }, [
    activeShareHandle,
    attemptCommittedBind,
    dismissCapture,
    finishCommittedCapture,
    client,
    connection.status,
    defaultSpaceId,
    formState,
    hapticsEnabled,
    isOnline,
    isLocalOnly,
    isShareCapture,
    localVaultSession,
    mutations,
    pendingAttachments,
    queuedVoice,
    router,
    runVoiceTranscription,
    showToast,
    stopActiveVoiceRecording,
    submitting,
    t,
  ]);

  return useMemo(
    () => ({
      form: formState.form, setField, selectMorphMode,
      clipboardUrl: formState.clipboardUrl, applyClipboardUrl,
      visibleSpaces, defaultSpaceId, setSelectedSpaceId: formState.setSelectedSpaceId,
      submitting,
      hasIncomingUrl: Boolean(formState.parsedIncoming.url),
      hasIncomingText: Boolean(formState.parsedIncoming.content),
      hasStagedShareAttachment: Boolean(formState.stagedShareAttachment),
      handleSubmit, dismissCapture, handleSelectTemplate,
      handlePickPhoto, handlePickFile, handleToggleVoice, handleDiscardQueuedVoice,
      handleRetryFailedItem, handleDismissFailedItem, failedItems, mediaBusyAction,
      isVoiceRecording: voiceSession !== null, hasQueuedVoice: queuedVoice !== null,
    }),
    [
      applyClipboardUrl, dismissCapture, defaultSpaceId, failedItems,
      formState.clipboardUrl, formState.form, formState.parsedIncoming.content,
      formState.parsedIncoming.url, formState.setSelectedSpaceId, formState.stagedShareAttachment,
      handleDiscardQueuedVoice, handleDismissFailedItem, handlePickFile, handlePickPhoto,
      handleRetryFailedItem, handleSelectTemplate, handleSubmit, handleToggleVoice,
      mediaBusyAction, queuedVoice, selectMorphMode, setField, submitting,
      visibleSpaces, voiceSession,
    ],
  );
}
