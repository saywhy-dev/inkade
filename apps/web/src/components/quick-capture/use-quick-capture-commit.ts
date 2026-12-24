import {
  asDocumentId,
  asProjectId,
  asSpaceId,
  asWorkflowStateId,
  CORE_ENTITY_TYPES,
  ENTITY_LINK_RELATION_KINDS,
  QUICK_CAPTURE_DESTINATIONS,
  QUICK_CAPTURE_INTENTS,
  type CreateTaskInput,
  type DocumentId,
  type DocumentRecord,
  type EntityRef,
  type ProjectRecord,
  type Space,
  type SpaceId,
  type TaskId,
  type TaskRecord,
} from "@inkade/core";
import { DOCUMENT_TITLE_MAX_LENGTH, TASK_TITLE_MAX_LENGTH } from "@inkade/core/validators";
import type { RichMarkdownComposerHandle } from "@inkade/editor/composer";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeInvalidations, inkadeQueryKeys } from "@inkade/sdk";
import { useInkadeClient } from "@inkade/sdk/react";
import { useLocalFirstTaskMutations, type useLocalFirstCreateDocument } from "@inkade/client-runtime";
import { presentUserFacingError } from "@inkade/ui";
import { useQueryClient } from "@tanstack/react-query";
import type React from "react";
import { useCallback, useRef } from "react";
import {
  type DrawerCaptureSubmission,
  inferCaptureTitle,
  parseCaptureTags,
} from "../../features/capture/quick-capture-core.ts";
import { buildQuickCaptureReceipt } from "../../features/capture/quick-capture-receipt.ts";
import { getTodayDailyDate } from "../../features/shell/dates.ts";
import type { useAppNavigation } from "../../features/shell/navigation.ts";
import { resolveNewDocWorkspaceScope, writeStoredNewDocDraft } from "../../features/shell/new-doc-draft.ts";
import { inkadeNotifier } from "../../features/shell/notifier.ts";
import type { DispatchThreadTarget } from "../../features/shell/workspace-shell-store.ts";
import {
  type AttachmentBindOutcome,
  type QuickCaptureCreateIntent,
  type QuickCaptureFormValues,
  type QuickCaptureTemplateOption,
  type ReadyComposerAttachment,
} from "./quick-capture-types.ts";
import type { useQuickCaptureFormState } from "./use-quick-capture-form-state.ts";
import {
  mergeNoteWithAttachments,
  refocusComposerAfterReset,
  useCreatedFeedback,
} from "./quick-capture-commit-helpers.ts";
import { buildQuickCaptureTaskPayload } from "./quick-capture-task-intent.ts";

type FormApi = ReturnType<typeof useQuickCaptureFormState>;

export interface UseQuickCaptureCommitParams {
  readonly form: FormApi["form"];
  readonly getValues: FormApi["getValues"];
  readonly setValue: FormApi["setValue"];
  readonly composerRef: React.RefObject<RichMarkdownComposerHandle | null>;
  readonly titleInputRef: React.RefObject<HTMLInputElement | null>;
  readonly composerTemplates: readonly QuickCaptureTemplateOption[];
  readonly spaces: readonly Space[];
  readonly activeProjects: readonly ProjectRecord[];
  readonly targetDailyDate: string;
  readonly isOffline: boolean;
  readonly defaultInboxSpaceId: SpaceId;
  readonly defaultWritableSpaceId: SpaceId;
  readonly localFirstCreateDoc: ReturnType<typeof useLocalFirstCreateDocument>;
  readonly navigation: ReturnType<typeof useAppNavigation>;
  readonly openDispatchAdeDialog: (target: DispatchThreadTarget) => void;
  readonly expandInFlightRef: React.MutableRefObject<boolean>;
  readonly onResetUiAfterCreate: () => void;
  readonly onClose: () => void;
  readonly getReadyAttachments: () => readonly ReadyComposerAttachment[];
  readonly bindReadyAttachments: (
    target: EntityRef,
    list?: readonly ReadyComposerAttachment[],
    spaceId?: SpaceId,
  ) => Promise<AttachmentBindOutcome>;
  readonly clearAttachments: () => void;
  readonly clearDraftAfterCommit: () => void;
  readonly suppressDraftForValues: (values: QuickCaptureFormValues) => void;
  readonly attachmentsUploading: boolean;
  readonly hasPendingAttachmentRecovery: () => boolean;
  readonly importingPdf: boolean;
  readonly submitPending: boolean;
  readonly submitCapture: (values: DrawerCaptureSubmission) => Promise<void>;
  readonly toSubmission: (liveMarkdown: string) => DrawerCaptureSubmission;
  readonly flushPendingTags?: (() => void) | undefined;
  readonly getDismissedTaskTokenIds: () => readonly string[];
}

function notifyCaptureReceipt(receipt: ReturnType<typeof buildQuickCaptureReceipt>, openTarget: () => void): void {
  inkadeNotifier.withAction({
    title: receipt.title,
    description: receipt.description,
    actionLabel: receipt.actionLabel,
    onAction: openTarget,
    type: receipt.severity,
    ...(receipt.partial ? { timeout: 8000 } : {}),
  });
}

function resolveQuickCaptureTaskSchedule(
  values: QuickCaptureFormValues,
  targetDailyDate: string,
): {
  readonly effectiveScheduledDate: string;
  readonly effectiveScheduledSlot: QuickCaptureFormValues["scheduledSlot"];
  readonly referenceDate: string;
} {
  const explicitScheduledDate = values.scheduledDate.trim();
  if (explicitScheduledDate) {
    return {
      effectiveScheduledDate: explicitScheduledDate,
      effectiveScheduledSlot: values.scheduledSlot,
      referenceDate: explicitScheduledDate,
    };
  }
  if (values.unscheduled) {
    return {
      effectiveScheduledDate: "",
      effectiveScheduledSlot: "",
      referenceDate: getTodayDailyDate(),
    };
  }
  const effectiveScheduledDate = values.dailyTaskMode ? targetDailyDate : "";
  const referenceDate = effectiveScheduledDate.length > 0 ? effectiveScheduledDate : getTodayDailyDate();
  return {
    effectiveScheduledDate,
    effectiveScheduledSlot: values.scheduledSlot,
    referenceDate,
  };
}

function finalizeTaskCreationCaches(params: {
  readonly queryClient: ReturnType<typeof useQueryClient>;
  readonly values: QuickCaptureFormValues;
  readonly linkedDocId: DocumentId | null;
  readonly queuedOfflineMutation: boolean;
  readonly taskId: TaskId | undefined;
}): void {
  const { queryClient, values, linkedDocId, queuedOfflineMutation, taskId } = params;
  if (values.dailyTaskMode) {
    void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.dailyPrefix() });
    if (!queuedOfflineMutation) {
      void inkadeInvalidations.taskChanged(queryClient, taskId);
    }
  }
  if (linkedDocId && !queuedOfflineMutation) {
    void inkadeInvalidations.entityLinkChanged(queryClient, linkedDocId);
  }
}

function useQuickCaptureTaskCreation(params: Pick<
  UseQuickCaptureCommitParams,
  | "form"
  | "getValues"
  | "defaultWritableSpaceId"
  | "spaces"
  | "activeProjects"
  | "targetDailyDate"
  | "isOffline"
  | "getReadyAttachments"
  | "bindReadyAttachments"
  | "clearAttachments"
  | "clearDraftAfterCommit"
  | "expandInFlightRef"
  | "navigation"
  | "openDispatchAdeDialog"
  | "onClose"
  | "getDismissedTaskTokenIds"
> & {
  readonly readLiveMarkdown: () => string;
  readonly confirmEmptyDraft: (field?: "title" | "text") => void;
  readonly rejectTitleTooLong: (maxLen: number, title: string) => void;
}) {
  const { t } = useInkadeTranslation();
  const queryClient = useQueryClient();
  const {
    getValues, readLiveMarkdown, defaultWritableSpaceId, spaces, activeProjects, targetDailyDate, isOffline,
    confirmEmptyDraft, rejectTitleTooLong, getReadyAttachments, bindReadyAttachments, clearAttachments,
    clearDraftAfterCommit, expandInFlightRef, navigation, openDispatchAdeDialog, onClose, getDismissedTaskTokenIds,
  } = params;

  const localFirstTasks = useLocalFirstTaskMutations();

  const runTaskCreate = useCallback(async (intent: QuickCaptureCreateIntent): Promise<void> => {
    const values = getValues();
    const liveMarkdown = readLiveMarkdown();
    const readyAttachments = getReadyAttachments();
    const descriptionMarkdown = mergeNoteWithAttachments(liveMarkdown, readyAttachments);
    const attachmentFallback = readyAttachments[0]?.filename ?? "";
    const rawTitle = values.title.trim() || inferCaptureTitle(liveMarkdown, undefined, attachmentFallback, 120);
    if (!rawTitle.trim() && !descriptionMarkdown.trim()) { confirmEmptyDraft("title"); return; }
    if (rawTitle.length > TASK_TITLE_MAX_LENGTH) {
      rejectTitleTooLong(TASK_TITLE_MAX_LENGTH, t("composer.taskCreateFailed"));
      return;
    }
    const targetSpaceId = values.spaceId.trim() ? asSpaceId(values.spaceId.trim()) : defaultWritableSpaceId;
    const { effectiveScheduledDate, effectiveScheduledSlot, referenceDate } =
      resolveQuickCaptureTaskSchedule(values, targetDailyDate);
    // One shared pipeline with the inline composer: the saved title is already clean and every
    // structured field is explicit, so `parseQuickSyntax` is off and the server can never diverge.
    const payload = buildQuickCaptureTaskPayload({
      values: {
        title: rawTitle,
        priority: values.priority,
        scheduledDate: effectiveScheduledDate,
        scheduledSlot: effectiveScheduledSlot,
        tagsText: values.tagsText,
      },
      referenceDate,
      ...(values.projectId.trim() ? { projectId: asProjectId(values.projectId.trim()) } : {}),
      dismissedTokenIds: getDismissedTaskTokenIds(),
      descriptionMarkdown,
      bodyMarkdown: liveMarkdown,
      tagsText: values.tagsText,
    });
    const input: CreateTaskInput = {
      spaceId: targetSpaceId,
      ...(values.statusId.trim() ? { statusId: asWorkflowStateId(values.statusId.trim()) } : {}),
      ...payload.input,
    };
    const linkedDocId = values.linkedDocumentId.trim()
      ? asDocumentId(values.linkedDocumentId.trim())
      : null;
    const cachedLinkedDoc = linkedDocId
      ? queryClient.getQueryData<DocumentRecord>(inkadeQueryKeys.document(linkedDocId))
      : undefined;
    try {
      let createdTask: TaskRecord | null = null;
      let queuedOfflineMutation = false;
      if (linkedDocId) {
        const promoted = await localFirstTasks.promoteChecklistWithLink.mutateAsync({
          sourceDocumentId: linkedDocId,
          sourceSpaceId: cachedLinkedDoc ? cachedLinkedDoc.spaceId : targetSpaceId,
          relationKind: ENTITY_LINK_RELATION_KINDS.byKey.DerivedFrom,
          input,
        });
        createdTask = promoted.task;
        queuedOfflineMutation = promoted.mutationIds.length > 0;
      } else {
        const created = await localFirstTasks.create.mutateAsync({ input });
        createdTask = created.task;
        queuedOfflineMutation = created.mutationId !== null;
      }
      finalizeTaskCreationCaches({
        queryClient,
        values,
        linkedDocId,
        queuedOfflineMutation,
        taskId: createdTask?.id,
      });
      let bindOutcome: AttachmentBindOutcome | null = null;
      if (createdTask && readyAttachments.length > 0) {
        bindOutcome = await bindReadyAttachments(
          { entityType: CORE_ENTITY_TYPES.byKey.Task, entityId: createdTask.id },
          readyAttachments,
          createdTask.spaceId,
        );
      }
      const projectName = input.projectId
        ? activeProjects.find((project) => project.id === input.projectId)?.name
        : undefined;
      const receipt = buildQuickCaptureReceipt({
        targetKind: "task",
        spaceId: createdTask?.spaceId ?? targetSpaceId,
        spaces,
        projectName,
        isOffline,
        attachmentFailureCount: bindOutcome?.failures.length ?? 0,
        documentTitle: createdTask?.title || input.title,
        t,
      });
      const openTarget = (): void =>
        navigation.openTasks(createdTask ? { taskId: createdTask.id } : undefined);
      if (receipt.partial) {
        notifyCaptureReceipt(receipt, openTarget);
        return;
      }
      clearDraftAfterCommit();
      clearAttachments();
      notifyCaptureReceipt(receipt, openTarget);
      if (intent === "open" || intent === "dispatch") {
        expandInFlightRef.current = true;
        onClose();
        openTarget();
        if (intent === "dispatch" && createdTask) {
          openDispatchAdeDialog({
            target: { entityType: CORE_ENTITY_TYPES.byKey.Task, entityId: createdTask.id },
            spaceId: createdTask.spaceId,
            title: createdTask.title,
            excerpt: descriptionMarkdown.slice(0, 240) || createdTask.title,
          });
        }
        return;
      }
      onClose();
    } catch (err) {
      inkadeNotifier.error(t("composer.taskCreateFailed"), err);
    }
  }, [activeProjects, bindReadyAttachments, clearAttachments, clearDraftAfterCommit, confirmEmptyDraft, defaultWritableSpaceId, expandInFlightRef, getDismissedTaskTokenIds, getReadyAttachments, getValues, isOffline, localFirstTasks.create, localFirstTasks.promoteChecklistWithLink, navigation, onClose, openDispatchAdeDialog, queryClient, readLiveMarkdown, rejectTitleTooLong, spaces, targetDailyDate, t]);

  return {
    taskPending:
      localFirstTasks.create.isPending || localFirstTasks.promoteChecklistWithLink.isPending,
    runTaskCreate,
  };
}

function useQuickCaptureDocumentCreation(params: Pick<
  UseQuickCaptureCommitParams,
  | "getValues"
  | "defaultInboxSpaceId"
  | "defaultWritableSpaceId"
  | "localFirstCreateDoc"
  | "getReadyAttachments"
  | "bindReadyAttachments"
  | "clearAttachments"
  | "clearDraftAfterCommit"
  | "expandInFlightRef"
  | "navigation"
  | "openDispatchAdeDialog"
  | "onClose"
  | "spaces"
  | "isOffline"
> & {
  readonly readLiveMarkdown: () => string;
  readonly rejectTitleTooLong: (maxLen: number, title: string) => void;
}) {
  const { t } = useInkadeTranslation();
  const client = useInkadeClient();
  const {
    getValues, readLiveMarkdown, defaultInboxSpaceId, defaultWritableSpaceId,
    localFirstCreateDoc, getReadyAttachments, bindReadyAttachments, clearAttachments,
    clearDraftAfterCommit, expandInFlightRef, navigation, openDispatchAdeDialog, onClose,
    spaces, isOffline, rejectTitleTooLong,
  } = params;

  const createDocumentInline = useCallback(async (
    intent: QuickCaptureCreateIntent,
    values: QuickCaptureFormValues,
    liveMarkdown: string,
  ): Promise<void> => {
    const readyAttachments = getReadyAttachments();
    const fallbackTitle = readyAttachments[0]?.filename ?? t("dialogs.defaultCaptureTitle");
    const title = values.title.trim() || inferCaptureTitle(liveMarkdown, undefined, fallbackTitle, 120);
    if (title.length > DOCUMENT_TITLE_MAX_LENGTH) {
      rejectTitleTooLong(DOCUMENT_TITLE_MAX_LENGTH, t("dialogs.quickCaptureFailed"));
      return;
    }
    const isInboxNote =
      values.intent === QUICK_CAPTURE_INTENTS.byKey.Note &&
      values.destination === QUICK_CAPTURE_DESTINATIONS.byKey.Inbox;
    const targetSpaceId = isInboxNote ? defaultInboxSpaceId : values.spaceId.trim() ? asSpaceId(values.spaceId.trim()) : defaultWritableSpaceId;
    const body = liveMarkdown.trim();
    if (!body && !title && readyAttachments.length === 0) return;
    try {
      const created = await localFirstCreateDoc.mutateAsync({
        spaceId: targetSpaceId,
        kind: isInboxNote ? "clip" : values.docKind,
        title,
        contentMarkdown: body,
        tags: parseCaptureTags(values.tagsText, body),
        ...(isInboxNote && values.sourceUrl.trim() ? { sourceUrl: values.sourceUrl.trim() } : {}),
      });
      const bindOutcome = await bindReadyAttachments(
        { entityType: CORE_ENTITY_TYPES.byKey.Document, entityId: created.document.id },
        readyAttachments,
        created.document.spaceId,
      );
      const receipt = buildQuickCaptureReceipt({
        targetKind: isInboxNote ? "clip" : "document",
        spaceId: created.document.spaceId,
        spaces,
        isInbox: isInboxNote,
        isOffline,
        attachmentFailureCount: bindOutcome.failures.length,
        documentTitle: created.document.title || title,
        t,
      });
      const openTarget = (): void => navigation.openDocument(created.document.id);
      if (receipt.partial) {
        // The body is committed: keep the draft, attachments and drawer so the recovery CTA can
        // rebind without ever creating a second document.
        notifyCaptureReceipt(receipt, openTarget);
        return;
      }
      clearDraftAfterCommit();
      clearAttachments();
      expandInFlightRef.current = true;
      onClose();
      openTarget();
      notifyCaptureReceipt(receipt, openTarget);
      if (intent === "dispatch") {
        openDispatchAdeDialog({
          target: { entityType: CORE_ENTITY_TYPES.byKey.Document, entityId: created.document.id },
          spaceId: created.document.spaceId,
          title: created.document.title || title,
          excerpt: (body || title).slice(0, 240),
        });
      }
    } catch (err) {
      inkadeNotifier.error(t("dialogs.quickCaptureFailed"), err);
    }
  }, [bindReadyAttachments, clearAttachments, clearDraftAfterCommit, defaultInboxSpaceId, defaultWritableSpaceId, expandInFlightRef, getReadyAttachments, isOffline, localFirstCreateDoc, navigation, onClose, openDispatchAdeDialog, rejectTitleTooLong, spaces, t]);

  const handleExpandToFullDraft = useCallback(() => {
    const values = getValues();
    if (values.intent !== QUICK_CAPTURE_INTENTS.byKey.Note || values.destination !== QUICK_CAPTURE_DESTINATIONS.byKey.Space) return;
    const liveMarkdown = readLiveMarkdown();
    const readyAttachments = getReadyAttachments();
    const targetSpaceId = values.spaceId.trim() ? asSpaceId(values.spaceId.trim()) : defaultWritableSpaceId;
    const urlNote = values.sourceUrl.trim() ? `\n\n${values.sourceUrl.trim()}` : "";
    const titleLine = values.title.trim() ? `# ${values.title.trim()}\n\n` : "";
    const bodyWithAttachments = mergeNoteWithAttachments(liveMarkdown, readyAttachments);
    const draftKey = `qc_${Date.now().toString(36)}`;
    const scope = resolveNewDocWorkspaceScope(client.getConnectionConfig().baseUrl);
    writeStoredNewDocDraft(scope, {
      draftKey, kind: values.docKind, spaceId: targetSpaceId, title: values.title.trim(),
      contentMarkdown: `${titleLine}${bodyWithAttachments}${urlNote}`.trim(),
      tags: parseCaptureTags(values.tagsText, liveMarkdown), properties: null, updatedAt: new Date().toISOString(),
    });
    clearDraftAfterCommit();
    clearAttachments();
    expandInFlightRef.current = true;
    onClose();
    navigation.openNewDocument?.({ draftKey, spaceId: targetSpaceId, kind: values.docKind });
  }, [clearAttachments, clearDraftAfterCommit, client, defaultWritableSpaceId, expandInFlightRef, getReadyAttachments, getValues, navigation, onClose, readLiveMarkdown]);

  return { createDocumentInline, handleExpandToFullDraft };
}

/** Single commit & composer-action funnel for QuickCapture. */
export function useQuickCaptureCommit(params: UseQuickCaptureCommitParams) {
  const { t } = useInkadeTranslation();
  const { form, getValues, setValue, composerRef, titleInputRef, composerTemplates, expandInFlightRef, onResetUiAfterCreate, clearAttachments, clearDraftAfterCommit, suppressDraftForValues, attachmentsUploading, hasPendingAttachmentRecovery, importingPdf, submitPending, submitCapture, toSubmission, getReadyAttachments, navigation } = params;
  const { createdFeedback, triggerFeedback } = useCreatedFeedback();

  const insertMarkdownAtCursor = useCallback((snippet: string) => {
    if (composerRef.current) {
      composerRef.current.insertText(snippet);
      setValue("text", composerRef.current.flushMarkdown(), { shouldDirty: true, shouldValidate: true });
      return;
    }
    const prev = getValues("text");
    setValue("text", prev ? `${prev}\n${snippet}` : snippet, { shouldDirty: true, shouldValidate: true });
  }, [composerRef, getValues, setValue]);

  const readLiveMarkdown = useCallback((): string => {
    const live = composerRef.current?.flushMarkdown();
    return live ?? getValues("text");
  }, [composerRef, getValues]);

  const applyTemplate = useCallback((templateId: string) => {
    const template = composerTemplates.find((tpl) => tpl.id === templateId);
    if (!template) return;
    setValue("templateId", templateId);
    const prev = readLiveMarkdown();
    const next = prev.trim() ? `${template.contentMarkdown}\n\n${prev}` : template.contentMarkdown;
    composerRef.current?.setContent(next);
    setValue("text", next, { shouldDirty: true, shouldValidate: true });
    inkadeNotifier.success(t("composer.templateApplied"), template.name);
  }, [composerRef, composerTemplates, readLiveMarkdown, setValue, t]);

  const confirmEmptyDraft = useCallback((field: "title" | "text" = "text") => {
    form.setError(field, { type: "required", message: t("dialogs.quickCaptureEmptyError") });
    presentUserFacingError(undefined, {
      notifier: inkadeNotifier,
      title: t("dialogs.quickCaptureFailed"),
      fallbackDescription: t("dialogs.quickCaptureEmptyError"),
    });
  }, [form, t]);

  const rejectTitleTooLong = useCallback((maxLen: number, title: string) => {
    const message = t("validation.maxLength", { max: maxLen });
    form.setError("title", { type: "max", message });
    presentUserFacingError(undefined, {
      notifier: inkadeNotifier,
      title,
      fallbackDescription: message,
    });
  }, [form, t]);

  const consumeExpandInFlight = useCallback((): boolean => {
    const pending = expandInFlightRef.current;
    expandInFlightRef.current = false;
    return pending;
  }, [expandInFlightRef]);

  const resetAfterCreate = useCallback(() => {
    triggerFeedback();
    inkadeNotifier.success(t("composer.createMoreDone"));
    const values = getValues();
    const nextValues: QuickCaptureFormValues = {
      ...values,
      title: "",
      text: "",
      sourceUrl: "",
      templateId: "",
    };
    clearDraftAfterCommit();
    composerRef.current?.setContent("");
    form.reset(nextValues);
    suppressDraftForValues(nextValues);
    clearAttachments();
    onResetUiAfterCreate();
    refocusComposerAfterReset(values.intent, values.destination, titleInputRef, composerRef);
  }, [clearAttachments, clearDraftAfterCommit, composerRef, form, getValues, onResetUiAfterCreate, suppressDraftForValues, t, titleInputRef, triggerFeedback]);

  const { taskPending, runTaskCreate } = useQuickCaptureTaskCreation({ ...params, readLiveMarkdown, confirmEmptyDraft, rejectTitleTooLong });
  const { createDocumentInline, handleExpandToFullDraft } = useQuickCaptureDocumentCreation({ ...params, readLiveMarkdown, rejectTitleTooLong });
  const submitInFlightRef = useRef(false);

  const handleCreateIntent = useCallback(async (intent: QuickCaptureCreateIntent): Promise<void> => {
    if (submitInFlightRef.current || submitPending || taskPending || attachmentsUploading || importingPdf) return;
    if (hasPendingAttachmentRecovery()) {
      inkadeNotifier.error(t("dialogs.attachmentBindRetryRequired"));
      return;
    }
    submitInFlightRef.current = true;
    try {
      params.flushPendingTags?.();
      const values = getValues();
      const liveMarkdown = readLiveMarkdown();
      if (values.intent === QUICK_CAPTURE_INTENTS.byKey.Task) { await runTaskCreate(intent); return; }
      const isDaily = values.destination === QUICK_CAPTURE_DESTINATIONS.byKey.Daily;
      if (!liveMarkdown.trim() && !values.title.trim() && getReadyAttachments().length === 0) { confirmEmptyDraft(); return; }
      if (!isDaily && values.title.trim().length > DOCUMENT_TITLE_MAX_LENGTH) {
        rejectTitleTooLong(DOCUMENT_TITLE_MAX_LENGTH, t("dialogs.quickCaptureFailed"));
        return;
      }
      if ((intent === "open" || intent === "dispatch") && !isDaily) {
        await createDocumentInline(intent, values, liveMarkdown);
        return;
      }
      await submitCapture(toSubmission(liveMarkdown));
      if (intent === "open" && isDaily) {
        expandInFlightRef.current = true;
        navigation.openDaily(params.targetDailyDate);
      }
    } finally {
      submitInFlightRef.current = false;
    }
  }, [attachmentsUploading, confirmEmptyDraft, createDocumentInline, expandInFlightRef, getReadyAttachments, getValues, hasPendingAttachmentRecovery, importingPdf, navigation, params, readLiveMarkdown, rejectTitleTooLong, runTaskCreate, submitCapture, submitPending, t, taskPending, toSubmission]);

  const handleCaptureSubmit = form.handleSubmit(() => { void handleCreateIntent("create"); });

  return {
    createdFeedback,
    taskPending,
    insertMarkdownAtCursor,
    readLiveMarkdown,
    applyTemplate,
    handleCreateIntent,
    handleCaptureSubmit,
    handleExpandToFullDraft,
    resetAfterCreate,
    consumeExpandInFlight,
  };
}
