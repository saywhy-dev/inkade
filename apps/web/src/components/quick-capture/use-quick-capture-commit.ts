import {
  asProjectId,
  asSpaceId,
  asWorkflowStateId,
  QUICK_CAPTURE_DESTINATIONS,
  QUICK_CAPTURE_INTENTS,
  type CreateTaskInput,
  type EntityRef,
  type ProjectRecord,
  type Space,
  type SpaceId,
  CORE_ENTITY_TYPES,
} from "@inkade/core";
import type { RichMarkdownComposerHandle } from "@inkade/editor/composer";
import { useInkadeTranslation } from "@inkade/i18n";
import { useInkadeClient } from "@inkade/sdk/react";
import { useLocalFirstTaskMutations, type useLocalFirstCreateDocument } from "@inkade/client-runtime";
import { presentUserFacingError } from "@inkade/ui";
import type React from "react";
import { useCallback, useRef } from "react";
import {
  type DrawerCaptureSubmission,
  inferCaptureTitle,
  parseCaptureTags,
} from "../../features/capture/quick-capture-core.ts";
import { clearQuickCaptureDraft } from "../../features/capture/quick-capture-storage.ts";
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

function useQuickCaptureTaskCreation(params: Pick<
  UseQuickCaptureCommitParams,
  | "getValues"
  | "defaultWritableSpaceId"
  | "spaces"
  | "activeProjects"
  | "isOffline"
  | "getReadyAttachments"
  | "bindReadyAttachments"
  | "clearAttachments"
  | "expandInFlightRef"
  | "navigation"
  | "openDispatchAdeDialog"
  | "onClose"
  | "getDismissedTaskTokenIds"
> & { readonly readLiveMarkdown: () => string; readonly confirmEmptyDraft: () => void }) {
  const { t } = useInkadeTranslation();
  const {
    getValues, readLiveMarkdown, defaultWritableSpaceId, spaces, activeProjects, isOffline,
    confirmEmptyDraft, getReadyAttachments, bindReadyAttachments, clearAttachments,
    expandInFlightRef, navigation, openDispatchAdeDialog, onClose, getDismissedTaskTokenIds,
  } = params;

  const localFirstTasks = useLocalFirstTaskMutations();

  const runTaskCreate = useCallback(async (intent: QuickCaptureCreateIntent): Promise<void> => {
    const values = getValues();
    const liveMarkdown = readLiveMarkdown();
    const readyAttachments = getReadyAttachments();
    const descriptionMarkdown = mergeNoteWithAttachments(liveMarkdown, readyAttachments);
    const fallbackTitle = readyAttachments[0]?.filename ?? t("dialogs.defaultCaptureTitle");
    const rawTitle = values.title.trim() || inferCaptureTitle(liveMarkdown, undefined, fallbackTitle, 120);
    if (!rawTitle.trim() && !descriptionMarkdown.trim()) { confirmEmptyDraft(); return; }
    const targetSpaceId = values.spaceId.trim() ? asSpaceId(values.spaceId.trim()) : defaultWritableSpaceId;
    // One shared pipeline with the inline composer: the saved title is already clean and every
    // structured field is explicit, so `parseQuickSyntax` is off and the server can never diverge.
    const payload = buildQuickCaptureTaskPayload({
      values: {
        title: rawTitle,
        priority: values.priority,
        scheduledDate: values.scheduledDate,
        scheduledSlot: values.scheduledSlot,
        tagsText: values.tagsText,
      },
      referenceDate: getTodayDailyDate(),
      ...(values.projectId.trim() ? { projectId: asProjectId(values.projectId.trim()) } : {}),
      dismissedTokenIds: getDismissedTaskTokenIds(),
      fallbackTitle,
      descriptionMarkdown,
      bodyMarkdown: liveMarkdown,
      tagsText: values.tagsText,
    });
    const input: CreateTaskInput = {
      spaceId: targetSpaceId,
      ...(values.statusId.trim() ? { statusId: asWorkflowStateId(values.statusId.trim()) } : {}),
      ...payload.input,
    };
    try {
      const res = await localFirstTasks.create.mutateAsync({ input });
      let bindOutcome: AttachmentBindOutcome | null = null;
      if (res.task && readyAttachments.length > 0) {
        bindOutcome = await bindReadyAttachments(
          { entityType: CORE_ENTITY_TYPES.byKey.Task, entityId: res.task.id },
          readyAttachments,
          res.task.spaceId,
        );
      }
      const projectName = input.projectId
        ? activeProjects.find((project) => project.id === input.projectId)?.name
        : undefined;
      const receipt = buildQuickCaptureReceipt({
        targetKind: "task",
        spaceId: res.task?.spaceId ?? targetSpaceId,
        spaces,
        projectName,
        isOffline,
        attachmentFailureCount: bindOutcome?.failures.length ?? 0,
        documentTitle: res.task?.title || input.title,
        t,
      });
      const openTarget = (): void =>
        navigation.openTasks(res.task ? { taskId: res.task.id } : undefined);
      if (receipt.partial) {
        notifyCaptureReceipt(receipt, openTarget);
        return;
      }
      clearQuickCaptureDraft();
      clearAttachments();
      notifyCaptureReceipt(receipt, openTarget);
      if (intent === "open" || intent === "dispatch") {
        expandInFlightRef.current = true;
        onClose();
        openTarget();
        if (intent === "dispatch" && res.task) {
          openDispatchAdeDialog({
            target: { entityType: CORE_ENTITY_TYPES.byKey.Task, entityId: res.task.id },
            spaceId: res.task.spaceId,
            title: res.task.title,
            excerpt: descriptionMarkdown.slice(0, 240) || res.task.title,
          });
        }
        return;
      }
      onClose();
    } catch (err) {
      inkadeNotifier.error(t("composer.taskCreateFailed"), err);
    }
  }, [activeProjects, bindReadyAttachments, clearAttachments, confirmEmptyDraft, defaultWritableSpaceId, expandInFlightRef, getDismissedTaskTokenIds, getReadyAttachments, getValues, isOffline, localFirstTasks.create, navigation, onClose, openDispatchAdeDialog, readLiveMarkdown, spaces, t]);

  return { taskPending: localFirstTasks.create.isPending, runTaskCreate };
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
  | "expandInFlightRef"
  | "navigation"
  | "openDispatchAdeDialog"
  | "onClose"
  | "spaces"
  | "isOffline"
> & { readonly readLiveMarkdown: () => string }) {
  const { t } = useInkadeTranslation();
  const client = useInkadeClient();
  const {
    getValues, readLiveMarkdown, defaultInboxSpaceId, defaultWritableSpaceId,
    localFirstCreateDoc, getReadyAttachments, bindReadyAttachments, clearAttachments,
    expandInFlightRef, navigation, openDispatchAdeDialog, onClose, spaces, isOffline,
  } = params;

  const createDocumentInline = useCallback(async (
    intent: QuickCaptureCreateIntent,
    values: QuickCaptureFormValues,
    liveMarkdown: string,
  ): Promise<void> => {
    const readyAttachments = getReadyAttachments();
    const fallbackTitle = readyAttachments[0]?.filename ?? t("dialogs.defaultCaptureTitle");
    const title = values.title.trim() || inferCaptureTitle(liveMarkdown, undefined, fallbackTitle, 120);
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
      clearQuickCaptureDraft();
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
  }, [bindReadyAttachments, clearAttachments, defaultInboxSpaceId, defaultWritableSpaceId, expandInFlightRef, getReadyAttachments, isOffline, localFirstCreateDoc, navigation, onClose, openDispatchAdeDialog, spaces, t]);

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
    clearQuickCaptureDraft();
    clearAttachments();
    expandInFlightRef.current = true;
    onClose();
    navigation.openNewDocument?.({ draftKey, spaceId: targetSpaceId, kind: values.docKind });
  }, [clearAttachments, client, defaultWritableSpaceId, expandInFlightRef, getReadyAttachments, getValues, navigation, onClose, readLiveMarkdown]);

  return { createDocumentInline, handleExpandToFullDraft };
}

/** Single commit & composer-action funnel for QuickCapture. */
export function useQuickCaptureCommit(params: UseQuickCaptureCommitParams) {
  const { t } = useInkadeTranslation();
  const { form, getValues, setValue, composerRef, titleInputRef, composerTemplates, expandInFlightRef, onResetUiAfterCreate, clearAttachments, attachmentsUploading, hasPendingAttachmentRecovery, importingPdf, submitPending, submitCapture, toSubmission, getReadyAttachments, navigation } = params;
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

  const confirmEmptyDraft = useCallback(() => {
    form.setError("text", { type: "required", message: t("dialogs.quickCaptureEmptyError") });
    presentUserFacingError(undefined, {
      notifier: inkadeNotifier,
      title: t("dialogs.quickCaptureFailed"),
      fallbackDescription: t("dialogs.quickCaptureEmptyError"),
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
    composerRef.current?.setContent("");
    form.reset({ ...values, title: "", text: "", sourceUrl: "", templateId: "" });
    clearAttachments();
    onResetUiAfterCreate();
    refocusComposerAfterReset(values.intent, values.destination, titleInputRef, composerRef);
  }, [clearAttachments, composerRef, form, getValues, onResetUiAfterCreate, t, titleInputRef, triggerFeedback]);

  const { taskPending, runTaskCreate } = useQuickCaptureTaskCreation({ ...params, readLiveMarkdown, confirmEmptyDraft });
  const { createDocumentInline, handleExpandToFullDraft } = useQuickCaptureDocumentCreation({ ...params, readLiveMarkdown });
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
  }, [attachmentsUploading, confirmEmptyDraft, createDocumentInline, expandInFlightRef, getReadyAttachments, getValues, hasPendingAttachmentRecovery, importingPdf, navigation, params, readLiveMarkdown, runTaskCreate, submitCapture, submitPending, t, taskPending, toSubmission]);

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
