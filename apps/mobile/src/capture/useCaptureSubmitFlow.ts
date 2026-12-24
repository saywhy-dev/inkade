import {
  asSpaceId,
  asWorkflowStateId,
  AUDIO_TRANSCRIBE_MODES,
  buildOutlineBatchOpsFromMarkdown,
  CORE_ENTITY_TYPES,
  DOCUMENT_KINDS,
  MOBILE_CAPTURE_MORPH_MODES,
  parseTagListInput,
  TASK_PRIORITIES,
  todayLocalDateString,
  type DocumentId,
  type EntityType,
  type SpaceId,
  type WorkspaceId,
} from "@inkade/core";
import { MOBILE_CAPTURE_TARGETS } from "@inkade/core/pure";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeQueryKeys, type InkadeClient } from "@inkade/sdk";
import { useOptionalSyncEngine, type WorkspaceDataAdapter } from "@inkade/client-runtime";
import { useQueryClient } from "@tanstack/react-query";
import { useRouter } from "expo-router";
import type React from "react";
import { useCallback, useContext } from "react";
import type { LocalVaultSession } from "../api/local-vault-session.ts";
import { isCaptureClipUrlMode, resolveCaptureDocumentKind } from "../lib/capture-intent.ts";
import { formatErrorMessage } from "../lib/errors.ts";
import { triggerOutcomeHaptic } from "../lib/haptics.ts";
import { consumeStagedShareIntentOnce } from "../lib/staged-share-intent.ts";
import { isStrictHttpUrl } from "../lib/url.ts";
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
import {
  runCaptureSubmit,
  type CaptureSubmitMutations,
  type CaptureSubmitOutcome,
} from "./capture-submit-runner.ts";
import type { NativeMediaAsset, NativeVoiceRecording } from "./native-media-adapter.ts";
import {
  updateQueuedVoiceCaptureSnapshot,
  type QueuedVoiceCaptureRecord,
  type QueuedVoiceCaptureSnapshot,
} from "./offline-voice-queue.ts";
import { applyStagedShareAttachmentToForm } from "./staged-share-attachment.ts";
import type { useCaptureFormState, CaptureFormState } from "./useCaptureFormState.ts";
import { readQueuedVoiceCaptureSafely } from "./useCaptureMediaHandlers.ts";

type TranslateFn = ReturnType<typeof useInkadeTranslation>["t"];
type ShowToastFn = ReturnType<typeof useAppStore.getState>["showToast"];

export interface CommittedBindTarget {
  readonly entityType: Extract<EntityType, "document"> | Extract<EntityType, "task">;
  readonly entityId: string;
  readonly openDocumentId?: DocumentId | undefined;
}

export interface UseCaptureSubmitFlowParams {
  readonly activeShareHandle: string | undefined;
  readonly formState: ReturnType<typeof useCaptureFormState>;
  readonly adapter: WorkspaceDataAdapter | null;
  readonly connectionStatus: ReturnType<typeof useAppStore.getState>["connection"]["status"];
  readonly isOnline: boolean;
  readonly isShareCapture: boolean;
  readonly defaultSpaceId: SpaceId | undefined;
  readonly localVaultSession: LocalVaultSession | null;
  readonly client: InkadeClient | null;
  readonly hapticsEnabled: boolean;
  readonly showToast: ShowToastFn;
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

const LOCAL_DEFAULT_SPACE_ID = asSpaceId("spc_local_inbox");

async function resolveAdapterTargetSpaceId(
  adapter: WorkspaceDataAdapter,
  selectedSpaceId: SpaceId | null,
  defaultSpaceName: string,
): Promise<SpaceId> {
  if (selectedSpaceId) return selectedSpaceId;
  const activeSpaces = await adapter.spaces.list({ includeArchived: false });
  const preferred =
    activeSpaces.find((sp) => sp.slug === "inbox") ??
    activeSpaces.find((sp) => sp.id === LOCAL_DEFAULT_SPACE_ID) ??
    activeSpaces[0];
  if (preferred) return preferred.id;
  const created = await adapter.spaces.create({
    id: LOCAL_DEFAULT_SPACE_ID,
    slug: "inbox",
    name: defaultSpaceName,
    defaultKind: DOCUMENT_KINDS.byKey.Article,
    sortOrder: 0,
  });
  return created.id;
}

async function bindLocalSidecarAttachments(
  session: LocalVaultSession | null,
  entityType: Extract<EntityType, "document"> | Extract<EntityType, "task">,
  entityId: string | undefined,
  attachments: readonly CaptureUploadedAttachment[],
): Promise<void> {
  if (!session || !entityId || attachments.length === 0) return;
  for (const attachment of attachments) {
    await session.blobs.bindBlobToEntity(attachment.attachmentId, entityType, entityId);
  }
}

async function runLocalAdapterCaptureWrite(params: {
  readonly adapter: WorkspaceDataAdapter;
  readonly localVaultSession: LocalVaultSession | null;
  readonly form: CaptureFormState;
  readonly cleanContent: string;
  readonly tags: readonly string[];
  readonly selectedSpaceId: SpaceId | null;
  readonly attachments: readonly CaptureUploadedAttachment[];
  readonly hapticsEnabled: boolean;
  readonly showToast: ShowToastFn;
  readonly t: TranslateFn;
}): Promise<CaptureSubmitOutcome> {
  const { adapter, localVaultSession, form, cleanContent, tags, attachments, hapticsEnabled, showToast, t } = params;
  const spaceId = await resolveAdapterTargetSpaceId(
    adapter,
    params.selectedSpaceId,
    t("mobile.localVault.defaultSpaceName"),
  );
  if (form.mode === MOBILE_CAPTURE_MORPH_MODES.byKey.Task) {
    const trimmedTitle = form.title.trim();
    const task = await adapter.tasks.create({
      spaceId,
      title: trimmedTitle || cleanContent.split("\n")[0]?.trim() || cleanContent,
      descriptionMarkdown: trimmedTitle ? cleanContent : "",
      tags: [...tags],
      statusId: asWorkflowStateId("todo"),
      priority: TASK_PRIORITIES.byKey.None,
    });
    await bindLocalSidecarAttachments(localVaultSession, CORE_ENTITY_TYPES.byKey.Task, task.id, attachments);
    void triggerOutcomeHaptic(hapticsEnabled, "success");
    showToast({ message: t("mobile.capture.createdTaskToast"), tone: "success" });
    return { done: true, taskId: task.id };
  }
  const trimmedUrl = form.url.trim();
  const safeUrl = isStrictHttpUrl(trimmedUrl) ? trimmedUrl : undefined;
  if (
    form.mode === MOBILE_CAPTURE_MORPH_MODES.byKey.Article ||
    form.mode === MOBILE_CAPTURE_MORPH_MODES.byKey.Outline
  ) {
    const kind = resolveCaptureDocumentKind(form.mode);
    const title = form.title.trim() || cleanContent.split("\n")[0]?.trim() || t("document.untitledPlaceholder");
    const doc = await adapter.documents.create({
      spaceId,
      kind,
      title,
      contentMarkdown: kind === DOCUMENT_KINDS.byKey.Article ? cleanContent : "",
      ...(safeUrl ? { sourceUrl: safeUrl } : {}),
      tags: [...tags],
    });
    if (kind === DOCUMENT_KINDS.byKey.Outline) {
      const ops = buildOutlineBatchOpsFromMarkdown(cleanContent, { tempIdPrefix: "cap_nod_" });
      if (ops.length > 0) await adapter.outlineNodes.batch(doc.id, ops);
    }
    await bindLocalSidecarAttachments(localVaultSession, CORE_ENTITY_TYPES.byKey.Document, doc.id, attachments);
    void triggerOutcomeHaptic(hapticsEnabled, "success");
    showToast({
      message: t(
        kind === DOCUMENT_KINDS.byKey.Article
          ? "mobile.capture.createdArticleToast"
          : "mobile.capture.createdOutlineToast",
      ),
      tone: "success",
    });
    return { done: true, documentId: doc.id };
  }
  if (form.target === MOBILE_CAPTURE_TARGETS.byKey.Daily) {
    const dailyRes = await adapter.daily.append(todayLocalDateString(), { contentMarkdown: cleanContent });
    await bindLocalSidecarAttachments(localVaultSession, CORE_ENTITY_TYPES.byKey.Document, dailyRes.document.id, attachments);
    void triggerOutcomeHaptic(hapticsEnabled, "success");
    showToast({ message: t("mobile.capture.savedDailyToast"), tone: "success" });
    return { done: true, bindDocumentId: dailyRes.document.id };
  }
  const title = form.title.trim() || cleanContent.split("\n")[0]?.trim() || t("document.untitledPlaceholder");
  const doc = await adapter.documents.create({
    spaceId,
    kind: DOCUMENT_KINDS.byKey.Article,
    title,
    contentMarkdown: cleanContent,
    ...(safeUrl ? { sourceUrl: safeUrl } : {}),
    tags: [...tags],
  });
  await bindLocalSidecarAttachments(localVaultSession, CORE_ENTITY_TYPES.byKey.Document, doc.id, attachments);
  void triggerOutcomeHaptic(hapticsEnabled, "success");
  showToast({ message: t("mobile.capture.savedInboxToast"), tone: "success" });
  return { done: true, bindDocumentId: doc.id };
}

function resolveBindTargetFromOutcome(outcome: CaptureSubmitOutcome): CommittedBindTarget | null {
  const docId = outcome.documentId ?? outcome.bindDocumentId;
  if (docId) {
    return { entityType: CORE_ENTITY_TYPES.byKey.Document, entityId: docId, openDocumentId: outcome.documentId };
  }
  if (outcome.taskId) {
    return { entityType: CORE_ENTITY_TYPES.byKey.Task, entityId: outcome.taskId };
  }
  return null;
}

function hasNonEmptyCaptureInput(formState: ReturnType<typeof useCaptureFormState>, cleanContent: string): boolean {
  const clipUrlMode = isCaptureClipUrlMode(formState.form.mode, formState.form.target);
  const hasTaskTitle =
    formState.form.mode === MOBILE_CAPTURE_MORPH_MODES.byKey.Task &&
    formState.form.title.trim().length > 0;
  return clipUrlMode || Boolean(cleanContent) || hasTaskTitle || Boolean(formState.stagedShareAttachment);
}

async function runWithSubmitting(
  setSubmitting: React.Dispatch<React.SetStateAction<boolean>>,
  isMountedRef: React.MutableRefObject<boolean>,
  task: () => Promise<void>,
  onError?: (error: unknown) => void,
): Promise<void> {
  setSubmitting(true);
  try {
    await task();
  } catch (error) {
    if (onError) {
      onError(error);
    } else {
      throw error;
    }
  } finally {
    if (isMountedRef.current) setSubmitting(false);
  }
}

async function runConnectedSubmitPipeline(params: {
  readonly activeShareHandle: string | undefined;
  readonly formState: ReturnType<typeof useCaptureFormState>;
  readonly adapter: WorkspaceDataAdapter | null;
  readonly localVaultSession: LocalVaultSession | null;
  readonly client: InkadeClient | null;
  readonly isOnline: boolean;
  readonly isShareCapture: boolean;
  readonly defaultSpaceId: SpaceId | undefined;
  readonly hapticsEnabled: boolean;
  readonly showToast: ShowToastFn;
  readonly mutations: CaptureSubmitMutations;
  readonly pendingAttachments: readonly CaptureUploadedAttachment[];
  readonly setPendingAttachments: React.Dispatch<React.SetStateAction<readonly CaptureUploadedAttachment[]>>;
  readonly isMountedRef: React.MutableRefObject<boolean>;
  readonly attemptCommittedBind: (target: CommittedBindTarget, attachments: readonly CaptureUploadedAttachment[]) => Promise<boolean>;
  readonly finishCommittedCapture: (openDocumentId?: DocumentId) => void;
  readonly dismissCapture: () => void;
  readonly t: TranslateFn;
}): Promise<void> {
  const prepared = await applyStagedShareAttachmentToForm({
    activeShareHandle: params.activeShareHandle,
    stagedShareAttachment: params.formState.stagedShareAttachment,
    form: params.formState.form,
    pendingAttachments: params.pendingAttachments,
    adapter: params.adapter,
    localVaultSession: params.localVaultSession,
    client: params.client,
    isOnline: params.isOnline,
    showToast: params.showToast,
    t: params.t,
    onAttachmentsUpdated: params.setPendingAttachments,
    onContentUpdated: (nextContent) =>
      params.formState.setForm((prev) => ({ ...prev, content: nextContent })),
    onClearStagedAttachment: () => params.formState.setStagedShareAttachment(null),
  });
  if (!prepared.ok) return;
  const submitForm = { ...params.formState.form, content: prepared.content };
  const outcome = await runCaptureSubmit({
    form: submitForm,
    cleanContent: prepared.content,
    tags: parseTagListInput(submitForm.tagsRaw),
    isShareCapture: params.isShareCapture,
    hasPhotoAttachments: prepared.attachments.length > 0,
    defaultSpaceId: params.defaultSpaceId,
    client: params.client,
    isOnline: params.isOnline,
    hapticsEnabled: params.hapticsEnabled,
    showToast: params.showToast,
    t: params.t,
    mutations: params.mutations,
  });
  if (outcome.done && prepared.attachments.length > 0) {
    const bindTarget = resolveBindTargetFromOutcome(outcome);
    if (bindTarget) {
      const bound = await params.attemptCommittedBind(bindTarget, prepared.attachments);
      if (bound && params.activeShareHandle) {
        await consumeStagedShareIntentOnce(params.activeShareHandle);
      }
      return;
    }
  }
  if (outcome.done && params.activeShareHandle) {
    await consumeStagedShareIntentOnce(params.activeShareHandle);
  }
  if (!params.isMountedRef.current) return;
  if (outcome.documentId) {
    params.finishCommittedCapture(outcome.documentId);
    return;
  }
  if (outcome.done) params.dismissCapture();
}

export function useCaptureSubmitFlow(params: UseCaptureSubmitFlowParams) {
  const {
    activeShareHandle, formState, adapter, connectionStatus, isOnline, isShareCapture,
    defaultSpaceId, localVaultSession, client, hapticsEnabled, showToast, mutations,
    submitting, setSubmitting, pendingAttachments, setPendingAttachments, queuedVoice,
    voiceSessionRef, committedBindTargetRef, isMountedRef, dismissCapture, upsertFailedItem,
    handleDismissFailedItem, stopActiveVoiceRecording, runVoiceTranscription,
  } = params;
  const router = useRouter();
  const { t } = useInkadeTranslation();
  const queryClient = useQueryClient();
  const syncCtx = useOptionalSyncEngine();
  const surface = useContext(ActivitySurfaceContext);
  const localMode = adapter?.mode === "local_only";

  const finishCommittedCapture = useCallback(
    (openDocumentId?: DocumentId) => {
      committedBindTargetRef.current = null;
      handleDismissFailedItem("bind");
      if (activeShareHandle) void consumeStagedShareIntentOnce(activeShareHandle);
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
      activeShareHandle, committedBindTargetRef, dismissCapture, handleDismissFailedItem,
      isMountedRef, router, setPendingAttachments, surface,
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
      client, committedBindTargetRef, defaultSpaceId, finishCommittedCapture, isMountedRef,
      queryClient, showToast, syncCtx?.engine, syncCtx?.replicaStore, t, upsertFailedItem,
    ],
  );

  const submitLocalVault = useCallback(async () => {
    await runWithSubmitting(setSubmitting, isMountedRef, async () => {
      const prepared = await applyStagedShareAttachmentToForm({
        activeShareHandle,
        stagedShareAttachment: formState.stagedShareAttachment,
        form: formState.form,
        pendingAttachments,
        adapter,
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
      if (isCaptureClipUrlMode(localForm.mode, localForm.target)) {
        guardLocalOnlyCapability("web_clip_ingest", { t, onOpenConnect: () => router.push("/connect") });
        return;
      }
      const hasTaskTitle =
        localForm.mode === MOBILE_CAPTURE_MORPH_MODES.byKey.Task &&
        localForm.title.trim().length > 0;
      if ((!prepared.content && !hasTaskTitle) || !adapter) {
        showToast({ message: t("mobile.capture.emptyError"), tone: "warning" });
        return;
      }
      let outcome: CaptureSubmitOutcome;
      try {
        outcome = await runLocalAdapterCaptureWrite({
          adapter,
          localVaultSession,
          form: localForm,
          cleanContent: prepared.content,
          tags: parseTagListInput(localForm.tagsRaw),
          selectedSpaceId: formState.selectedSpaceId ?? null,
          attachments: prepared.attachments,
          hapticsEnabled,
          showToast,
          t,
        });
      } catch (error) {
        showToast({ message: formatErrorMessage(error, t), tone: "error" });
        return;
      }
      if (!outcome.done) return;
      if (activeShareHandle) await consumeStagedShareIntentOnce(activeShareHandle);
      if (isMountedRef.current) {
        setPendingAttachments([]);
        dismissCapture();
      }
    });
  }, [
    activeShareHandle, adapter, client, dismissCapture, formState, hapticsEnabled,
    isMountedRef, isOnline, localVaultSession, pendingAttachments, router,
    setPendingAttachments, setSubmitting, showToast, t,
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
      await runWithSubmitting(setSubmitting, isMountedRef, async () => {
        await runVoiceTranscription(entry.asset, updatedRecord);
      });
    },
    [
      client, defaultSpaceId, dismissCapture, formState.form, isMountedRef, isOnline,
      runVoiceTranscription, setSubmitting, showToast, t,
    ],
  );

  const submitCommittedTarget = useCallback(
    async (target: CommittedBindTarget) => {
      if (pendingAttachments.length === 0) {
        finishCommittedCapture(target.openDocumentId);
        return;
      }
      await runWithSubmitting(
        setSubmitting,
        isMountedRef,
        async () => {
          await attemptCommittedBind(target, pendingAttachments);
        },
        (error) => {
          if (isMountedRef.current) showToast({ message: formatErrorMessage(error, t), tone: "error" });
        },
      );
    },
    [attemptCommittedBind, finishCommittedCapture, isMountedRef, pendingAttachments, setSubmitting, showToast, t],
  );

  const submitActiveVoice = useCallback(async () => {
    await runWithSubmitting(setSubmitting, isMountedRef, async () => {
      const stoppedAsset = await stopActiveVoiceRecording();
      if (!stoppedAsset || !isMountedRef.current) return;
      const outcome = await runVoiceTranscription(stoppedAsset);
      if (outcome.queuedOffline && isMountedRef.current) dismissCapture();
    });
  }, [dismissCapture, isMountedRef, runVoiceTranscription, setSubmitting, stopActiveVoiceRecording]);

  const handleSubmit = useCallback(async () => {
    if (submitting || (!localMode && connectionStatus !== "connected")) return;
    if (activeShareHandle && formState.stagedShareStatus === "already_consumed") {
      showToast({ message: t("mobile.capture.shareAlreadyConsumed"), tone: "warning" });
      return;
    }
    if (localMode) {
      await submitLocalVault();
      return;
    }
    if (committedBindTargetRef.current) {
      await submitCommittedTarget(committedBindTargetRef.current);
      return;
    }
    if (voiceSessionRef.current) {
      await submitActiveVoice();
      return;
    }
    const cleanContent = formState.form.content.trim();
    if (queuedVoice) {
      await submitQueuedVoice(queuedVoice, cleanContent);
      return;
    }
    if (!hasNonEmptyCaptureInput(formState, cleanContent)) {
      showToast({ message: t("mobile.capture.emptyError"), tone: "warning" });
      return;
    }
    await runWithSubmitting(
      setSubmitting,
      isMountedRef,
      () =>
        runConnectedSubmitPipeline({
          activeShareHandle, formState, adapter, localVaultSession, client, isOnline,
          isShareCapture, defaultSpaceId, hapticsEnabled, showToast, mutations,
          pendingAttachments, setPendingAttachments, isMountedRef,
          attemptCommittedBind, finishCommittedCapture, dismissCapture, t,
        }),
      (error) => {
        if (isMountedRef.current) showToast({ message: formatErrorMessage(error, t), tone: "error" });
      },
    );
  }, [
    activeShareHandle, adapter, attemptCommittedBind, client, committedBindTargetRef,
    connectionStatus, defaultSpaceId, dismissCapture, finishCommittedCapture, formState,
    hapticsEnabled, isMountedRef, isOnline, isShareCapture, localMode, localVaultSession,
    mutations, pendingAttachments, queuedVoice, setPendingAttachments, setSubmitting,
    showToast, submitActiveVoice, submitCommittedTarget, submitLocalVault,
    submitQueuedVoice, submitting, t, voiceSessionRef,
  ]);

  return { handleSubmit };
}
