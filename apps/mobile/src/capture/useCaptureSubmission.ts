import {
  MOBILE_CAPTURE_MORPH_MODES,
  parseTagListInput,
  type IngestClipUrlInput,
  type Space,
} from "@inkade/core";
import { MOBILE_CAPTURE_TARGETS } from "@inkade/core/pure";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeInvalidations } from "@inkade/sdk";
import {
  useInkadeMutation,
  type LocalFirstCreateDocumentInput,
  type LocalFirstCreateTaskInput,
  type LocalFirstDailyAppendInput,
  type LocalFirstOutlineBatchInput,
  type LocalFirstOutlineBatchResult,
  type WorkspaceDataAdapter,
} from "@inkade/client-runtime";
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
  isCaptureTarget,
  type CaptureIncomingParams,
  type CaptureMorphMode,
  type CaptureTarget,
} from "../lib/capture-intent.ts";
import { triggerSelectionHaptic } from "../lib/haptics.ts";
import { resolveDefaultCaptureSpaceId, selectActiveSpaces } from "../lib/view-models.ts";
import {
  useMobileWorkspaceDataAdapter,
  useOptionalLocalVaultSession,
  useWorkspaceAdapterValue,
} from "../providers/MobileSdkSyncProvider.tsx";
import { ActivitySurfaceContext } from "../shell/activity-recovery.ts";
import { useAppStore } from "../store/app-store.ts";
import type { CaptureUploadedAttachment } from "./capture-media-executors.ts";
import { useCaptureFailedItems } from "./capture-retry-state.ts";
import { isExternalShareCaptureParams } from "./capture-source-meta.ts";
import type { CaptureSubmitMutations } from "./capture-submit-runner.ts";
import {
  resolveCaptureMediaAdapter,
  type CaptureMediaAction,
  type CaptureMediaAdapter,
  type NativeVoiceRecording,
} from "./native-media-adapter.ts";
import {
  registerActiveCaptureComposer,
  type QueuedVoiceCaptureRecord,
} from "./offline-voice-queue.ts";
import { useCaptureFormState, type CaptureFormState } from "./useCaptureFormState.ts";
import {
  readQueuedVoiceCaptureSafely,
  useCaptureMediaHandlers,
  type LatestVoiceCaptureContext,
} from "./useCaptureMediaHandlers.ts";
import { useCaptureSubmitFlow, type CommittedBindTarget } from "./useCaptureSubmitFlow.ts";

export type { CaptureFormState };

export interface UseCaptureSubmissionOptions {
  readonly mediaAdapter?: Partial<CaptureMediaAdapter> | undefined;
}

const EMPTY_SPACES: readonly Space[] = [];

function readActiveCaptureSpaces(adapter: WorkspaceDataAdapter): Promise<readonly Space[]> {
  return adapter.spaces.list({ includeArchived: false });
}

function requireCaptureAdapter(adapter: WorkspaceDataAdapter | null): WorkspaceDataAdapter {
  if (!adapter) {
    throw new Error("Workspace data adapter unavailable");
  }
  return adapter;
}

function useCaptureMutations(adapter: WorkspaceDataAdapter | null): CaptureSubmitMutations {
  const queryClient = useQueryClient();
  const ingestClip = useInkadeMutation({
    mutationFn: (sdkClient, input: IngestClipUrlInput) => sdkClient.clips.ingestUrl(input),
    onSuccessInvalidate: ({ data, queryClient: qc }) =>
      inkadeInvalidations.documentChanged(qc, {
        documentId: data.document.id,
        kind: data.document.kind,
      }),
  });
  return useMemo<CaptureSubmitMutations>(
    () => ({
      createDoc: {
        mutateAsync: async (vars: LocalFirstCreateDocumentInput) => {
          const active = requireCaptureAdapter(adapter);
          const doc = await active.documents.create(vars);
          if (active.mode === "connected") {
            void Promise.allSettled(
              inkadeInvalidations.documentChanged(queryClient, {
                documentId: doc.id,
                kind: doc.kind,
              }),
            );
          }
          return { document: doc };
        },
      },
      outlineBatch: {
        mutateAsync: async (vars: LocalFirstOutlineBatchInput): Promise<LocalFirstOutlineBatchResult> => {
          const active = requireCaptureAdapter(adapter);
          const res = await active.outlineNodes.batch(
            vars.documentId,
            vars.operations,
            vars.dailyDate ? { dailyDate: vars.dailyDate } : undefined,
          );
          if (active.mode === "connected") {
            void Promise.allSettled(inkadeInvalidations.outlineChanged(queryClient, vars.documentId));
          }
          return {
            documentId: res.documentId,
            nodes: res.nodes,
            tempIdMap: res.tempIdMap,
            mutationIds: [],
          };
        },
      },
      dailyAppend: {
        mutateAsync: async (vars: LocalFirstDailyAppendInput) => {
          const active = requireCaptureAdapter(adapter);
          const res = await active.daily.append(vars.date, vars.input);
          if (active.mode === "connected") {
            void Promise.allSettled(inkadeInvalidations.outlineChanged(queryClient, res.document.id));
          }
          return res;
        },
      },
      taskMutations: {
        create: {
          mutateAsync: async (vars: LocalFirstCreateTaskInput) => {
            const active = requireCaptureAdapter(adapter);
            const task = await active.tasks.create(vars.input);
            if (active.mode === "connected") {
              void Promise.allSettled(inkadeInvalidations.taskChanged(queryClient, task.id));
            }
            return { task };
          },
        },
      },
      ingestClip,
    }),
    [adapter, ingestClip, queryClient],
  );
}

function useStagedShareToastEffect(
  activeShareHandle: string | undefined,
  formState: ReturnType<typeof useCaptureFormState>,
  showToast: ReturnType<typeof useAppStore.getState>["showToast"],
  t: ReturnType<typeof useInkadeTranslation>["t"],
): void {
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
}

function useCaptureFormActions(
  formState: ReturnType<typeof useCaptureFormState>,
  hapticsEnabled: boolean,
  t: ReturnType<typeof useInkadeTranslation>["t"],
) {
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
      mode: MOBILE_CAPTURE_MORPH_MODES.byKey.Note,
      target: MOBILE_CAPTURE_TARGETS.byKey.Clip,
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
  return { setField, selectMorphMode, applyClipboardUrl, appendContent, handleSelectTemplate };
}

export function useCaptureSubmission(
  params: CaptureIncomingParams,
  options: UseCaptureSubmissionOptions = {},
) {
  const router = useRouter();
  const navigation = useNavigation();
  const { t } = useInkadeTranslation();
  const client = useInkadeClient();
  const adapter = useMobileWorkspaceDataAdapter();
  const localVaultSession = useOptionalLocalVaultSession();
  const connection = useAppStore((s) => s.connection);
  const sessionExpired = useAppStore((s) => s.sessionExpired);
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
  const committedBindTargetRef = useRef<CommittedBindTarget | null>(null);

  const dismissCapture = useCallback(() => {
    committedBindTargetRef.current = null;
    const resolvedTarget = isCaptureTarget(params.target) ? params.target : null;
    const targetFallback =
      resolvedTarget === MOBILE_CAPTURE_TARGETS.byKey.Inbox ||
      resolvedTarget === MOBILE_CAPTURE_TARGETS.byKey.Clip
        ? "/(tabs)/inbox"
        : "/(tabs)/daily";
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
  useStagedShareToastEffect(activeShareHandle, formState, showToast, t);

  const isMountedRef = useRef(true);
  const [pendingAttachments, setPendingAttachments] = useState<readonly CaptureUploadedAttachment[]>([]);
  const pendingAttachmentsRef = useRef(pendingAttachments);
  const { failedItems, upsertFailedItem, handleDismissFailedItem, handleRetryFailedItem } =
    useCaptureFailedItems();
  const mutations = useCaptureMutations(adapter);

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

  const whoamiSpaces =
    connection.status === "connected" ? connection.whoami.visibleSpaces : EMPTY_SPACES;
  const spacesQueryEnabled =
    adapter !== null && (adapter.mode === "local_only" || connection.status === "connected");
  const adapterSpaces = useWorkspaceAdapterValue(
    adapter,
    spacesQueryEnabled,
    readActiveCaptureSpaces,
    EMPTY_SPACES,
    "capture-spaces",
  );
  const visibleSpaces = useMemo(
    () =>
      selectActiveSpaces(
        adapterSpaces.data.length > 0 ? adapterSpaces.data : whoamiSpaces,
      ),
    [adapterSpaces.data, whoamiSpaces],
  );
  const canSubmitInSession =
    adapter?.mode === "local_only" || (connection.status === "connected" && !sessionExpired);
  const supportsClipUrl = adapter?.mode !== "local_only";
  const defaultSpaceId = useMemo(
    () => resolveDefaultCaptureSpaceId(formState.selectedSpaceId, visibleSpaces),
    [formState.selectedSpaceId, visibleSpaces],
  );

  useLayoutEffect(() => {
    if (!surface || !focused) return;
    const idle = localInput && !submitting && !voiceSession && !mediaBusyAction && pendingAttachments.length === 0;
    surface.remember(idle ? { form: formState.form, selectedSpaceId: defaultSpaceId } : null);
  }, [
    surface, focused, localInput, submitting, voiceSession, mediaBusyAction,
    pendingAttachments.length, formState.form, defaultSpaceId,
  ]);

  const latestVoiceContextRef = useRef<LatestVoiceCaptureContext>({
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

  const { setField, selectMorphMode, applyClipboardUrl, appendContent, handleSelectTemplate } =
    useCaptureFormActions(formState, hapticsEnabled, t);

  const media = useCaptureMediaHandlers({
    mediaAdapter,
    adapter,
    client,
    isOnline,
    localVaultSession,
    defaultSpaceId,
    tagsRaw: formState.form.tagsRaw,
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
  });

  const { handleSubmit } = useCaptureSubmitFlow({
    activeShareHandle,
    formState,
    adapter,
    connectionStatus: connection.status,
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
    stopActiveVoiceRecording: media.stopActiveVoiceRecording,
    runVoiceTranscription: media.runVoiceTranscription,
  });

  return useMemo(
    () => ({
      form: formState.form, setField, selectMorphMode,
      clipboardUrl: formState.clipboardUrl, applyClipboardUrl,
      visibleSpaces, defaultSpaceId, setSelectedSpaceId: formState.setSelectedSpaceId,
      submitting,
      canSubmitInSession,
      supportsClipUrl,
      hasIncomingUrl: Boolean(formState.parsedIncoming.url),
      hasIncomingText: Boolean(formState.parsedIncoming.content),
      hasStagedShareAttachment: Boolean(formState.stagedShareAttachment),
      handleSubmit, dismissCapture, handleSelectTemplate,
      handlePickPhoto: media.handlePickPhoto,
      handlePickFile: media.handlePickFile,
      handleToggleVoice: media.handleToggleVoice,
      handleDiscardQueuedVoice: media.handleDiscardQueuedVoice,
      handleRetryFailedItem, handleDismissFailedItem, failedItems, mediaBusyAction,
      isVoiceRecording: voiceSession !== null, hasQueuedVoice: queuedVoice !== null,
    }),
    [
      applyClipboardUrl, defaultSpaceId, dismissCapture, failedItems,
      formState.clipboardUrl, formState.form, formState.parsedIncoming.content,
      formState.parsedIncoming.url, formState.setSelectedSpaceId, formState.stagedShareAttachment,
      handleDismissFailedItem, handleRetryFailedItem, handleSelectTemplate, handleSubmit,
      media.handleDiscardQueuedVoice, media.handlePickFile, media.handlePickPhoto,
      media.handleToggleVoice, mediaBusyAction, queuedVoice, selectMorphMode, setField,
      submitting, canSubmitInSession, supportsClipUrl, visibleSpaces, voiceSession,
    ],
  );
}
