import {
  AUDIO_TRANSCRIBE_MODES,
  MOBILE_CAPTURE_MORPH_MODES,
  parseTagListInput,
  type DocumentId,
  type SpaceId,
  type WorkspaceId,
  CORE_ENTITY_TYPES,
} from "@inkade/core";
import { MOBILE_CAPTURE_TARGETS } from "@inkade/core/pure";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeInvalidations, inkadeQueryKeys, type InkadeClient } from "@inkade/sdk";
import { useOptionalSyncEngine, type WorkspaceDataAdapter } from "@inkade/client-runtime";
import { useQueryClient } from "@tanstack/react-query";
import { useRouter } from "expo-router";
import type React from "react";
import { useCallback, useEffect, useRef } from "react";
import type { LocalVaultSession } from "../api/local-vault-session.ts";
import { triggerOutcomeHaptic, triggerSelectionHaptic } from "../lib/haptics.ts";
import { guardLocalOnlyCapability } from "../shell/local-only-capability-ui.ts";
import { buildMobileDocumentRoutePath } from "../shell/deep-link-mapper.ts";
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
import { makeFailedMediaItem, type CaptureFailedItem } from "./capture-retry-state.ts";
import { resolveMobileCaptureClient } from "./capture-source-meta.ts";
import { pickLocalVaultMediaAttachment } from "./local-vault-capture.ts";
import {
  CaptureMediaTooLargeError,
  type CaptureMediaAction,
  type CaptureMediaAdapter,
  type NativeMediaAsset,
  type NativeVoiceRecording,
} from "./native-media-adapter.ts";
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
  releaseOfflineVoiceCaptureFlight,
  updateQueuedVoiceCaptureSnapshot,
  type QueuedVoiceCaptureRecord,
  type QueuedVoiceCaptureSnapshot,
} from "./offline-voice-queue.ts";
import type { CaptureFormState } from "./useCaptureFormState.ts";

export interface LatestVoiceCaptureContext {
  readonly client: InkadeClient | null;
  readonly isOnline: boolean;
  readonly target: CaptureFormState["target"];
  readonly captureMorphMode: CaptureFormState["mode"];
  readonly spaceId: SpaceId | undefined;
  readonly title: string | undefined;
  readonly tags: readonly string[];
  readonly userNotesMarkdown: string | undefined;
  readonly hapticsEnabled: boolean;
  readonly hasAttachments: boolean;
}

export function readQueuedVoiceCaptureSafely(): ReturnType<typeof getQueuedVoiceCaptureForCurrentSession> {
  try {
    return getQueuedVoiceCaptureForCurrentSession();
  } catch (err) {
    if (err instanceof OfflineVoiceQueueCorruptError) {
      console.warn(
        "[mobile-capture] pending voice queue is corrupt; refusing to treat as empty",
        err.diagnostic,
      );
      return null;
    }
    throw err;
  }
}

export interface UseCaptureMediaHandlersParams {
  readonly mediaAdapter: CaptureMediaAdapter;
  readonly adapter: WorkspaceDataAdapter | null;
  readonly client: InkadeClient | null;
  readonly isOnline: boolean;
  readonly localVaultSession: LocalVaultSession | null;
  readonly defaultSpaceId: SpaceId | undefined;
  readonly tagsRaw: string;
  readonly hapticsEnabled: boolean;
  readonly showToast: ReturnType<typeof useAppStore.getState>["showToast"];
  readonly mediaBusyAction: CaptureMediaAction | null;
  readonly setMediaBusyAction: React.Dispatch<React.SetStateAction<CaptureMediaAction | null>>;
  readonly mediaBusyRef: React.MutableRefObject<CaptureMediaAction | null>;
  readonly voiceSession: NativeVoiceRecording | null;
  readonly setVoiceSession: React.Dispatch<React.SetStateAction<NativeVoiceRecording | null>>;
  readonly voiceSessionRef: React.MutableRefObject<NativeVoiceRecording | null>;
  readonly queuedVoice: QueuedVoiceCaptureRecord | null;
  readonly setQueuedVoice: React.Dispatch<React.SetStateAction<QueuedVoiceCaptureRecord | null>>;
  readonly pendingAttachmentsRef: React.MutableRefObject<readonly CaptureUploadedAttachment[]>;
  readonly setPendingAttachments: React.Dispatch<
    React.SetStateAction<readonly CaptureUploadedAttachment[]>
  >;
  readonly latestVoiceContextRef: React.MutableRefObject<LatestVoiceCaptureContext>;
  readonly isMountedRef: React.MutableRefObject<boolean>;
  readonly appendContent: (markdown: string) => void;
  readonly dismissCapture: () => void;
  readonly upsertFailedItem: (item: CaptureFailedItem) => void;
  readonly handleDismissFailedItem: (id: string) => void;
}

export function useCaptureMediaHandlers(params: UseCaptureMediaHandlersParams) {
  const {
    mediaAdapter,
    adapter,
    client,
    isOnline,
    localVaultSession,
    defaultSpaceId,
    tagsRaw,
    hapticsEnabled,
    showToast,
    mediaBusyAction,
    setMediaBusyAction,
    mediaBusyRef,
    voiceSession,
    setVoiceSession,
    voiceSessionRef,
    queuedVoice,
    setQueuedVoice,
    pendingAttachmentsRef,
    setPendingAttachments,
    latestVoiceContextRef,
    isMountedRef,
    appendContent,
    dismissCapture,
    upsertFailedItem,
    handleDismissFailedItem,
  } = params;
  const router = useRouter();
  const { t } = useInkadeTranslation();
  const queryClient = useQueryClient();
  const syncCtx = useOptionalSyncEngine();
  const autoAttemptedQueueIdsRef = useRef<Set<string>>(new Set());

  const handlePickPhoto = useCallback(async (): Promise<void> => {
    if (mediaBusyAction !== null || voiceSession !== null) return;
    setMediaBusyAction("photo");
    try {
      const result =
        adapter?.mode === "local_only" && localVaultSession
          ? await pickLocalVaultMediaAttachment({
              kind: "photo",
              adapter: mediaAdapter.photo,
              session: localVaultSession,
              showToast,
              t,
            })
          : await pickAndUploadPhoto({ adapter: mediaAdapter.photo, client, isOnline, showToast, t });
      if (result.ok && result.markdown) {
        if (!isMountedRef.current) return;
        handleDismissFailedItem("photo");
        appendContent(result.markdown);
        if (result.attachment) {
          setPendingAttachments((prev) => [...prev, result.attachment as CaptureUploadedAttachment]);
        }
        void triggerOutcomeHaptic(hapticsEnabled, "success");
      } else if (!result.cancelled && isMountedRef.current) {
        upsertFailedItem(
          makeFailedMediaItem({
            id: "photo",
            kind: "photo",
            isOnline,
            retry: () => {
              void handlePickPhoto();
            },
          }),
        );
      }
    } finally {
      if (isMountedRef.current) setMediaBusyAction(null);
    }
  }, [
    appendContent,
    adapter,
    client,
    handleDismissFailedItem,
    hapticsEnabled,
    isMountedRef,
    isOnline,
    localVaultSession,
    mediaAdapter.photo,
    mediaBusyAction,
    setMediaBusyAction,
    setPendingAttachments,
    showToast,
    t,
    upsertFailedItem,
    voiceSession,
  ]);

  const handlePickFile = useCallback(async (): Promise<void> => {
    if (mediaBusyAction !== null || voiceSession !== null) return;
    setMediaBusyAction("file");
    try {
      if (adapter?.mode === "local_only" && localVaultSession) {
        const localRes = await pickLocalVaultMediaAttachment({
          kind: "file",
          adapter: mediaAdapter.file,
          session: localVaultSession,
          showToast,
          t,
        });
        if (localRes.ok && localRes.markdown && isMountedRef.current) {
          handleDismissFailedItem("file");
          appendContent(localRes.markdown);
          if (localRes.attachment) {
            setPendingAttachments((prev) => [
              ...prev,
              localRes.attachment as CaptureUploadedAttachment,
            ]);
          }
          void triggerOutcomeHaptic(hapticsEnabled, "success");
        } else if (!localRes.cancelled && isMountedRef.current) {
          upsertFailedItem(
            makeFailedMediaItem({
              id: "file",
              kind: "file",
              isOnline,
              retry: () => {
                void handlePickFile();
              },
            }),
          );
        }
        return;
      }
      const result = await pickAndImportFile({
        adapter: mediaAdapter.file,
        client,
        isOnline,
        spaceId: defaultSpaceId,
        tags: parseTagListInput(tagsRaw),
        showToast,
        t,
      });
      if (result.ok) {
        handleDismissFailedItem("file");
        await Promise.all(inkadeInvalidations.documentChanged(queryClient)).catch(() => {
          /* Best-effort cache invalidation after file import commit. */
        });
        if (!isMountedRef.current) return;
        useAppStore.getState().bumpWebRefresh();
        showToast({ message: t("mobile.capture.savedInboxToast"), tone: "success" });
        void triggerOutcomeHaptic(hapticsEnabled, "success");
      } else if (!result.cancelled && isMountedRef.current) {
        upsertFailedItem(
          makeFailedMediaItem({
            id: "file",
            kind: "file",
            isOnline,
            retry: () => {
              void handlePickFile();
            },
          }),
        );
      }
    } finally {
      if (isMountedRef.current) setMediaBusyAction(null);
    }
  }, [
    appendContent,
    adapter,
    client,
    defaultSpaceId,
    handleDismissFailedItem,
    hapticsEnabled,
    isMountedRef,
    isOnline,
    localVaultSession,
    mediaAdapter.file,
    mediaBusyAction,
    queryClient,
    setMediaBusyAction,
    setPendingAttachments,
    showToast,
    t,
    tagsRaw,
    upsertFailedItem,
    voiceSession,
  ]);

  const finishVoiceSuccess = useCallback(
    async (args: {
      readonly startPurgeEpoch: number;
      readonly activeSnapshot: QueuedVoiceCaptureSnapshot;
      readonly latest: LatestVoiceCaptureContext;
      readonly result: NonNullable<Awaited<ReturnType<typeof transcribeVoiceCapture>>["result"]>;
      readonly resultMode: Awaited<ReturnType<typeof transcribeVoiceCapture>>["mode"];
      readonly existingQueued?: QueuedVoiceCaptureRecord | null | undefined;
    }): Promise<{ readonly ok: boolean; readonly queuedOffline: boolean }> => {
      const { startPurgeEpoch, activeSnapshot, latest, result, resultMode, existingQueued } = args;
      if (existingQueued) {
        await discardQueuedVoiceCapture(existingQueued.id, { deleteFile: false });
        if (getVoicePurgeEpoch() !== startPurgeEpoch) return { ok: false, queuedOffline: false };
        if (isMountedRef.current) setQueuedVoice(null);
      }
      const resolvedTarget = resolveVoiceTranscribeTarget(
        activeSnapshot.target,
        activeSnapshot.captureMorphMode,
        resultMode === AUDIO_TRANSCRIBE_MODES.byKey.MergeNotes,
      );
      await invalidateCachesAfterVoiceIngest({ queryClient, resolvedTarget, result });
      if (getVoicePurgeEpoch() !== startPurgeEpoch || !isMountedRef.current) {
        return { ok: getVoicePurgeEpoch() === startPurgeEpoch, queuedOffline: false };
      }
      useAppStore.getState().bumpWebRefresh();

      const docId: DocumentId | undefined = result.document?.id;
      let boundPendingAll = false;
      if (
        docId &&
        resolvedTarget === MOBILE_CAPTURE_TARGETS.byKey.Clip &&
        pendingAttachmentsRef.current.length > 0 &&
        latest.client
      ) {
        const workspaceId = queryClient.getQueryData<{ readonly workspaceId?: WorkspaceId }>(
          inkadeQueryKeys.whoami(),
        )?.workspaceId;
        const bindOutcome = await bindCaptureAttachments({
          client: latest.client,
          isOnline: true,
          target: { entityType: CORE_ENTITY_TYPES.byKey.Document, entityId: docId },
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
      if (resultMode === AUDIO_TRANSCRIBE_MODES.byKey.MergeNotes) {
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
          (activeSnapshot.captureMorphMode === MOBILE_CAPTURE_MORPH_MODES.byKey.Article ||
            activeSnapshot.captureMorphMode === MOBILE_CAPTURE_MORPH_MODES.byKey.Outline) &&
          resolvedTarget === MOBILE_CAPTURE_TARGETS.byKey.Clip &&
          docId
        ) {
          router.replace(buildMobileDocumentRoutePath(docId, { mode: "edit" }));
        } else {
          dismissCapture();
        }
      }
      return { ok: true, queuedOffline: false };
    },
    [
      defaultSpaceId,
      dismissCapture,
      isMountedRef,
      latestVoiceContextRef,
      pendingAttachmentsRef,
      queryClient,
      router,
      setPendingAttachments,
      setQueuedVoice,
      showToast,
      syncCtx?.engine,
      syncCtx?.replicaStore,
      t,
    ],
  );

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
          return finishVoiceSuccess({
            startPurgeEpoch,
            activeSnapshot,
            latest,
            result: result.result,
            resultMode: result.mode,
            existingQueued,
          });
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
    [
      finishVoiceSuccess,
      isMountedRef,
      latestVoiceContextRef,
      mediaBusyRef,
      queuedVoice,
      setMediaBusyAction,
      setQueuedVoice,
      showToast,
      t,
      upsertFailedItem,
      voiceSessionRef,
    ],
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
  }, [client, isOnline, mediaBusyAction, queuedVoice, runVoiceTranscription, setQueuedVoice, voiceSession]);

  const handleDiscardQueuedVoice = useCallback(async (): Promise<void> => {
    if (!queuedVoice) return;
    await discardQueuedVoiceCapture(queuedVoice.id, { deleteFile: true });
    if (isMountedRef.current) setQueuedVoice(null);
  }, [isMountedRef, queuedVoice, setQueuedVoice]);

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
  }, [isMountedRef, mediaBusyRef, setMediaBusyAction, setVoiceSession, showToast, t, voiceSessionRef]);

  const handleToggleVoice = useCallback(async (): Promise<void> => {
    if (
      !guardLocalOnlyCapability("cloud_transcription", {
        t,
        onOpenConnect: () => router.push("/connect"),
      })
    ) {
      return;
    }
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
      const session = await startVoiceRecording({ adapter: mediaAdapter.voice, showToast, t });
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
    isMountedRef,
    mediaAdapter.voice,
    mediaBusyAction,
    mediaBusyRef,
    router,
    runVoiceTranscription,
    setMediaBusyAction,
    setVoiceSession,
    showToast,
    stopActiveVoiceRecording,
    t,
    voiceSession,
    voiceSessionRef,
  ]);

  return {
    handlePickPhoto,
    handlePickFile,
    runVoiceTranscription,
    handleDiscardQueuedVoice,
    stopActiveVoiceRecording,
    handleToggleVoice,
  };
}
