import {
  AUDIO_TRANSCRIBE_MODES,
  MOBILE_CAPTURE_MORPH_MODES,
  parseTagListInput,
  type DocumentId,
  type EntityType,
  type SpaceId,
  type WorkspaceId,
  CORE_ENTITY_TYPES,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeQueryKeys, type InkadeClient } from "@inkade/sdk";
import { useOptionalSyncEngine } from "@inkade/client-runtime";
import { useQueryClient } from "@tanstack/react-query";
import { useRouter } from "expo-router";
import type React from "react";
import { useCallback, useContext } from "react";
import type { LocalVaultSession } from "../api/local-vault-session.ts";
import { isCaptureClipUrlMode } from "../lib/capture-intent.ts";
import { formatErrorMessage } from "../lib/errors.ts";
import { consumeStagedShareIntentOnce } from "../lib/staged-share-intent.ts";
import { ActivitySurfaceContext } from "../shell/activity-recovery.ts";
import { buildMobileDocumentRoutePath } from "../shell/deep-link-mapper.ts";
import { guardLocalOnlyCapability } from "../shell/local-only-capability-ui.ts";
import { useAppStore } from "../store/app-store.ts";
import {
  bindCaptureAttachments,
  resolveVoiceTranscribePayloadOptions,
  type CaptureUploadedAttachment,
} from "./capture-media-executors.ts";
import { buildCaptureBindRetryItem, type CaptureFailedItem } from "./capture-retry-state.ts";
import { resolveMobileCaptureClient } from "./capture-source-meta.ts";
import { runCaptureSubmit, type CaptureSubmitMutations } from "./capture-submit-runner.ts";
import { handleLocalVaultCaptureSubmit } from "./local-vault-capture.ts";
import type { NativeMediaAsset, NativeVoiceRecording } from "./native-media-adapter.ts";
import {
  updateQueuedVoiceCaptureSnapshot,
  type QueuedVoiceCaptureRecord,
  type QueuedVoiceCaptureSnapshot,
} from "./offline-voice-queue.ts";
import { applyStagedShareAttachmentToForm } from "./staged-share-attachment.ts";
import type { useCaptureFormState } from "./useCaptureFormState.ts";
import { readQueuedVoiceCaptureSafely } from "./useCaptureMediaHandlers.ts";

export interface CommittedBindTarget {
  readonly entityType: Extract<EntityType, "document"> | Extract<EntityType, "task">;
  readonly entityId: string;
  readonly openDocumentId?: DocumentId | undefined;
}

export interface UseCaptureSubmitFlowParams {
  readonly activeShareHandle: string | undefined;
  readonly formState: ReturnType<typeof useCaptureFormState>;
  readonly isLocalOnly: boolean;
  readonly connectionStatus: ReturnType<typeof useAppStore.getState>["connection"]["status"];
  readonly isOnline: boolean;
  readonly isShareCapture: boolean;
  readonly defaultSpaceId: SpaceId | undefined;
  readonly localVaultSession: LocalVaultSession | null;
  readonly client: InkadeClient | null;
  readonly hapticsEnabled: boolean;
  readonly showToast: ReturnType<typeof useAppStore.getState>["showToast"];
  readonly mutations: CaptureSubmitMutations;
  readonly submitting: boolean;
  readonly setSubmitting: React.Dispatch<React.SetStateAction<boolean>>;
  readonly pendingAttachments: readonly CaptureUploadedAttachment[];
  readonly setPendingAttachments: React.Dispatch<
    React.SetStateAction<readonly CaptureUploadedAttachment[]>
  >;
  readonly queuedVoice: QueuedVoiceCaptureRecord | null;
  readonly voiceSessionRef: React.MutableRefObject<NativeVoiceRecording | null>;
  readonly committedBindTargetRef: React.MutableRefObject<CommittedBindTarget | null>;
  readonly isMountedRef: React.MutableRefObject<boolean>;
  readonly dismissCapture: () => void;
  readonly upsertFailedItem: (item: CaptureFailedItem) => void;
  readonly handleDismissFailedItem: (id: string) => void;
  readonly stopActiveVoiceRecording: () => Promise<NativeMediaAsset | null>;
  readonly runVoiceTranscription: (
    asset: NativeMediaAsset,
    existingQueued?: QueuedVoiceCaptureRecord | null,
  ) => Promise<{ readonly ok: boolean; readonly queuedOffline: boolean }>;
}

export function useCaptureSubmitFlow(params: UseCaptureSubmitFlowParams) {
  const {
    activeShareHandle,
    formState,
    isLocalOnly,
    connectionStatus,
    isOnline,
    isShareCapture,
    defaultSpaceId,
    localVaultSession,
    client,
    hapticsEnabled,
    showToast,
    mutations,
    submitting,
    setSubmitting,
    pendingAttachments,
    setPendingAttachments,
    queuedVoice,
    voiceSessionRef,
    committedBindTargetRef,
    isMountedRef,
    dismissCapture,
    upsertFailedItem,
    handleDismissFailedItem,
    stopActiveVoiceRecording,
    runVoiceTranscription,
  } = params;
  const router = useRouter();
  const { t } = useInkadeTranslation();
  const queryClient = useQueryClient();
  const syncCtx = useOptionalSyncEngine();
  const surface = useContext(ActivitySurfaceContext);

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
    [
      activeShareHandle,
      committedBindTargetRef,
      dismissCapture,
      handleDismissFailedItem,
      isMountedRef,
      router,
      setPendingAttachments,
      surface,
    ],
  );

  const attemptCommittedBind = useCallback(
    async (
      target: CommittedBindTarget,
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
      committedBindTargetRef,
      defaultSpaceId,
      finishCommittedCapture,
      isMountedRef,
      queryClient,
      showToast,
      syncCtx?.engine,
      syncCtx?.replicaStore,
      t,
      upsertFailedItem,
    ],
  );

  const submitLocalVault = useCallback(async () => {
    setSubmitting(true);
    try {
      const prepared = await applyStagedShareAttachmentToForm({
        activeShareHandle,
        stagedShareAttachment: formState.stagedShareAttachment,
        form: formState.form,
        pendingAttachments,
        isLocalOnly: true,
        localVaultSession,
        client,
        isOnline,
        showToast,
        t,
        onAttachmentsUpdated: setPendingAttachments,
        onContentUpdated: (nextContent) =>
          formState.setForm((prev) => ({ ...prev, content: nextContent })),
        onClearStagedAttachment: () => formState.setStagedShareAttachment(null),
      });
      if (!prepared.ok) return;
      const localForm = { ...formState.form, content: prepared.content };
      await handleLocalVaultCaptureSubmit({
        session: localVaultSession,
        form: localForm,
        tagsRaw: localForm.tagsRaw,
        selectedSpaceId: formState.selectedSpaceId ?? null,
        pendingAttachments: prepared.attachments,
        clipUrlMode: isCaptureClipUrlMode(localForm.mode, localForm.target),
        hapticsEnabled,
        showToast,
        t,
        onOpenConnect: () => router.push("/connect"),
        onGuardClip: guardLocalOnlyCapability,
        onDone: async () => {
          if (activeShareHandle) await consumeStagedShareIntentOnce(activeShareHandle);
          if (isMountedRef.current) {
            setPendingAttachments([]);
            dismissCapture();
          }
        },
        formatError: (err) => formatErrorMessage(err, t),
      });
    } finally {
      if (isMountedRef.current) setSubmitting(false);
    }
  }, [
    activeShareHandle,
    client,
    dismissCapture,
    formState,
    hapticsEnabled,
    isMountedRef,
    isOnline,
    localVaultSession,
    pendingAttachments,
    router,
    setPendingAttachments,
    setSubmitting,
    showToast,
    t,
  ]);

  const submitQueuedVoice = useCallback(
    async (record: QueuedVoiceCaptureRecord, cleanContent: string) => {
      const tags = parseTagListInput(formState.form.tagsRaw);
      const mergeOpts = resolveVoiceTranscribePayloadOptions({
        mode: record.snapshot.mode,
        userNotesMarkdown: cleanContent || record.snapshot.userNotesMarkdown,
      });
      const updatedSnapshot: QueuedVoiceCaptureSnapshot = {
        target: formState.form.target,
        captureMorphMode: formState.form.mode,
        spaceId: defaultSpaceId,
        title: formState.form.title.trim() || undefined,
        tags,
        userNotesMarkdown: mergeOpts.userNotesMarkdown,
        mode: mergeOpts.mode,
        captureSource: record.snapshot.captureSource ?? "mobile_voice",
        captureClient: record.snapshot.captureClient ?? resolveMobileCaptureClient(),
      };
      const updatedRecord =
        updateQueuedVoiceCaptureSnapshot(record.id, updatedSnapshot) ?? record;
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
      if (!entry) return;
      setSubmitting(true);
      try {
        await runVoiceTranscription(entry.asset, updatedRecord);
      } finally {
        if (isMountedRef.current) setSubmitting(false);
      }
    },
    [
      client,
      defaultSpaceId,
      dismissCapture,
      formState.form,
      isMountedRef,
      isOnline,
      runVoiceTranscription,
      setSubmitting,
      showToast,
      t,
    ],
  );

  const handleSubmit = useCallback(async () => {
    if (submitting || (!isLocalOnly && connectionStatus !== "connected")) return;
    if (activeShareHandle && formState.stagedShareStatus === "already_consumed") {
      showToast({ message: t("mobile.capture.shareAlreadyConsumed"), tone: "warning" });
      return;
    }
    if (isLocalOnly) {
      await submitLocalVault();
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
    if (voiceSessionRef.current) {
      setSubmitting(true);
      try {
        const stoppedAsset = await stopActiveVoiceRecording();
        if (stoppedAsset && isMountedRef.current) {
          const outcome = await runVoiceTranscription(stoppedAsset);
          if (outcome.queuedOffline && isMountedRef.current) dismissCapture();
        }
      } finally {
        if (isMountedRef.current) setSubmitting(false);
      }
      return;
    }
    const cleanContent = formState.form.content.trim();
    if (queuedVoice) {
      await submitQueuedVoice(queuedVoice, cleanContent);
      return;
    }
    const clipUrlMode = isCaptureClipUrlMode(formState.form.mode, formState.form.target);
    const hasTaskTitle =
      formState.form.mode === MOBILE_CAPTURE_MORPH_MODES.byKey.Task &&
      formState.form.title.trim().length > 0;
    if (!clipUrlMode && !cleanContent && !hasTaskTitle && !formState.stagedShareAttachment) {
      showToast({ message: t("mobile.capture.emptyError"), tone: "warning" });
      return;
    }
    setSubmitting(true);
    try {
      const prepared = await applyStagedShareAttachmentToForm({
        activeShareHandle,
        stagedShareAttachment: formState.stagedShareAttachment,
        form: formState.form,
        pendingAttachments,
        isLocalOnly: false,
        localVaultSession,
        client,
        isOnline,
        showToast,
        t,
        onAttachmentsUpdated: setPendingAttachments,
        onContentUpdated: (nextContent) =>
          formState.setForm((prev) => ({ ...prev, content: nextContent })),
        onClearStagedAttachment: () => formState.setStagedShareAttachment(null),
      });
      if (!prepared.ok) return;
      const submitForm = { ...formState.form, content: prepared.content };
      const submitAttachments = prepared.attachments;
      const outcome = await runCaptureSubmit({
        form: submitForm,
        cleanContent: prepared.content,
        tags: parseTagListInput(submitForm.tagsRaw),
        isShareCapture,
        hasPhotoAttachments: submitAttachments.length > 0,
        defaultSpaceId,
        client,
        isOnline,
        hapticsEnabled,
        showToast,
        t,
        mutations,
      });
      if (outcome.done && submitAttachments.length > 0) {
        const docId = outcome.documentId ?? outcome.bindDocumentId;
        let bindTarget: CommittedBindTarget | null = null;
        if (docId) {
          bindTarget = { entityType: CORE_ENTITY_TYPES.byKey.Document, entityId: docId, openDocumentId: outcome.documentId };
        } else if (outcome.taskId) {
          bindTarget = { entityType: CORE_ENTITY_TYPES.byKey.Task, entityId: outcome.taskId };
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
    client,
    committedBindTargetRef,
    connectionStatus,
    defaultSpaceId,
    dismissCapture,
    finishCommittedCapture,
    formState,
    hapticsEnabled,
    isLocalOnly,
    isMountedRef,
    isOnline,
    isShareCapture,
    localVaultSession,
    mutations,
    pendingAttachments,
    queuedVoice,
    runVoiceTranscription,
    setPendingAttachments,
    setSubmitting,
    showToast,
    stopActiveVoiceRecording,
    submitLocalVault,
    submitQueuedVoice,
    submitting,
    t,
    voiceSessionRef,
  ]);

  return { handleSubmit };
}
