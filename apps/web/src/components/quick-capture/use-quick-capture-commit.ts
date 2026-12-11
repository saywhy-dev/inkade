import { asSpaceId, type DocumentId, type SpaceId, type TaskPriority, type TaskScheduleSlot } from "@inkade/core";
import type { RichMarkdownComposerHandle } from "@inkade/editor/composer";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeInvalidations } from "@inkade/sdk";
import { useInkadeClient, useInkadeMutation, type useLocalFirstCreateDocument } from "@inkade/sdk/react";
import type React from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  type DrawerCaptureSubmission,
  inferCaptureTitle,
  parseCaptureTags,
} from "../../features/capture/quick-capture-core.ts";
import { clearQuickCaptureDraft } from "../../features/capture/quick-capture-storage.ts";
import { getTodayDailyDate } from "../../features/shell/dates.ts";
import type { useAppNavigation } from "../../features/shell/navigation.ts";
import { resolveNewDocWorkspaceScope, writeStoredNewDocDraft } from "../../features/shell/new-doc-draft.ts";
import { inkadeNotifier } from "../../features/shell/notifier.ts";
import {
  formatUninsertedAttachmentLinks,
  type QuickCaptureCreateIntent,
  type QuickCaptureFormValues,
  type QuickCaptureTemplateOption,
  type ReadyComposerAttachment,
} from "./quick-capture-types.ts";
import { publishQuickCaptureResetting } from "./quick-capture-context.tsx";
import type { useQuickCaptureFormState } from "./use-quick-capture-form-state.ts";

type FormApi = ReturnType<typeof useQuickCaptureFormState>;

const CREATED_FEEDBACK_MS = 650;
const CREATE_MORE_RESET_MS = 120;

interface TaskCreateInput {
  readonly title: string;
  readonly noteMarkdown: string;
  readonly spaceId: SpaceId;
  readonly priority: TaskPriority;
  readonly scheduledDate: string;
  readonly scheduledSlot: TaskScheduleSlot | "";
}

export interface UseQuickCaptureCommitParams {
  readonly form: FormApi["form"];
  readonly getValues: FormApi["getValues"];
  readonly setValue: FormApi["setValue"];
  readonly composerRef: React.RefObject<RichMarkdownComposerHandle | null>;
  readonly titleInputRef: React.RefObject<HTMLInputElement | null>;
  readonly composerTemplates: readonly QuickCaptureTemplateOption[];
  readonly defaultInboxSpaceId: SpaceId;
  readonly defaultWritableSpaceId: SpaceId;
  readonly localFirstCreateDoc: ReturnType<typeof useLocalFirstCreateDocument>;
  readonly navigation: ReturnType<typeof useAppNavigation>;
  readonly openDispatchAdeDialog: (target: {
    readonly documentId: DocumentId;
    readonly documentTitle: string;
    readonly excerpt: string;
  }) => void;
  readonly expandInFlightRef: React.MutableRefObject<boolean>;
  readonly onResetUiAfterCreate: () => void;
  readonly onClose: () => void;
  readonly getReadyAttachments: () => readonly ReadyComposerAttachment[];
  readonly bindReadyAttachments: (docId: DocumentId, list?: readonly ReadyComposerAttachment[]) => Promise<void>;
  readonly clearAttachments: () => void;
  readonly attachmentsUploading: boolean;
  readonly importingPdf: boolean;
  readonly submitPending: boolean;
  readonly submitCapture: (values: DrawerCaptureSubmission) => Promise<void>;
  readonly toSubmission: (liveMarkdown: string) => DrawerCaptureSubmission;
}

function useCreatedFeedback() {
  const [createdFeedback, setCreatedFeedback] = useState(false);
  const timerRef = useRef<number | null>(null);
  useEffect(() => () => { if (timerRef.current !== null) window.clearTimeout(timerRef.current); }, []);
  const triggerFeedback = useCallback(() => {
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    setCreatedFeedback(true);
    timerRef.current = window.setTimeout(() => { timerRef.current = null; setCreatedFeedback(false); }, CREATED_FEEDBACK_MS);
  }, []);
  return { createdFeedback, triggerFeedback };
}

function mergeNoteWithAttachments(liveMarkdown: string, readyAttachments: readonly ReadyComposerAttachment[]): string {
  const trimmed = liveMarkdown.trim();
  const links = formatUninsertedAttachmentLinks(readyAttachments);
  if (!links) return trimmed;
  return trimmed ? `${trimmed}\n\n${links}` : links;
}

function refocusComposerAfterReset(
  mode: QuickCaptureFormValues["mode"],
  titleInputRef: React.RefObject<HTMLInputElement | null>,
  composerRef: React.RefObject<RichMarkdownComposerHandle | null>,
): void {
  const isTitleMode = mode === "note" || mode === "task";
  if (isTitleMode) titleInputRef.current?.focus();
  else composerRef.current?.focus();
  if (typeof requestAnimationFrame === "function") {
    requestAnimationFrame(() => {
      if (isTitleMode) {
        if (titleInputRef.current?.isConnected) titleInputRef.current.focus();
      } else {
        composerRef.current?.focus();
      }
    });
  }
}

function useQuickCaptureTaskCreation(params: Pick<
  UseQuickCaptureCommitParams,
  | "getValues"
  | "defaultWritableSpaceId"
  | "getReadyAttachments"
  | "bindReadyAttachments"
  | "clearAttachments"
  | "expandInFlightRef"
  | "navigation"
  | "openDispatchAdeDialog"
  | "onClose"
> & { readonly readLiveMarkdown: () => string; readonly confirmEmptyDraft: () => void }) {
  const { t } = useInkadeTranslation();
  const {
    getValues, readLiveMarkdown, defaultWritableSpaceId, confirmEmptyDraft,
    getReadyAttachments, bindReadyAttachments, clearAttachments,
    expandInFlightRef, navigation, openDispatchAdeDialog, onClose,
  } = params;

  const createTaskMutation = useInkadeMutation(
    {
      mutationFn: (client, input: TaskCreateInput) =>
        client.tasks.create({
          title: input.title,
          ...(input.noteMarkdown.trim() ? { noteMarkdown: input.noteMarkdown.trim().slice(0, 20000) } : {}),
          spaceId: input.spaceId,
          priority: input.priority === "none" ? null : input.priority,
          scheduledDate: input.scheduledDate ? input.scheduledDate : null,
          scheduledSlot: input.scheduledSlot ? input.scheduledSlot : null,
          parseQuickSyntax: false,
          ...(input.scheduledDate ? { referenceDate: input.scheduledDate } : {}),
        }),
      onSuccessInvalidate: ({ queryClient }) => inkadeInvalidations.taskChanged(queryClient),
    },
    { onError: (err) => inkadeNotifier.error(t("composer.taskCreateFailed"), err) },
  );

  const runTaskCreate = useCallback(async (intent: QuickCaptureCreateIntent): Promise<void> => {
    const values = getValues();
    const liveMarkdown = readLiveMarkdown();
    const readyAttachments = getReadyAttachments();
    const noteMarkdown = mergeNoteWithAttachments(liveMarkdown, readyAttachments);
    const fallbackTitle = readyAttachments[0]?.filename ?? t("dialogs.defaultCaptureTitle");
    const rawTitle = values.title.trim() || inferCaptureTitle(liveMarkdown, undefined, fallbackTitle, 120);
    if (!rawTitle.trim() && !noteMarkdown.trim()) { confirmEmptyDraft(); return; }
    try {
      const res = await createTaskMutation.mutateAsync({
        title: rawTitle.trim() || fallbackTitle,
        noteMarkdown,
        spaceId: values.spaceId.trim() ? asSpaceId(values.spaceId.trim()) : defaultWritableSpaceId,
        priority: values.priority,
        scheduledDate: values.scheduledDate,
        scheduledSlot: values.scheduledSlot,
      });
      if (res.document?.id && readyAttachments.length > 0) await bindReadyAttachments(res.document.id, readyAttachments);
      clearQuickCaptureDraft();
      clearAttachments();
      inkadeNotifier.success(t("composer.taskCreated"), rawTitle.trim() || fallbackTitle);
      if (intent === "open" || intent === "dispatch") {
        expandInFlightRef.current = true;
        onClose();
        if (res.document?.id) {
          navigation.openDocument(res.document.id);
          if (intent === "dispatch") {
            openDispatchAdeDialog({ documentId: res.document.id, documentTitle: rawTitle.trim() || fallbackTitle, excerpt: noteMarkdown.slice(0, 240) });
          }
        }
        return;
      }
      onClose();
    } catch {
      // `createTaskMutation` already surfaces the error toast.
    }
  }, [bindReadyAttachments, clearAttachments, confirmEmptyDraft, createTaskMutation, defaultWritableSpaceId, expandInFlightRef, getReadyAttachments, getValues, navigation, onClose, openDispatchAdeDialog, readLiveMarkdown, t]);

  return { taskPending: createTaskMutation.isPending, runTaskCreate };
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
> & { readonly readLiveMarkdown: () => string }) {
  const { t } = useInkadeTranslation();
  const client = useInkadeClient();
  const {
    getValues, readLiveMarkdown, defaultInboxSpaceId, defaultWritableSpaceId,
    localFirstCreateDoc, getReadyAttachments, bindReadyAttachments, clearAttachments,
    expandInFlightRef, navigation, openDispatchAdeDialog, onClose,
  } = params;

  const createDocumentInline = useCallback(async (
    intent: QuickCaptureCreateIntent,
    values: QuickCaptureFormValues,
    liveMarkdown: string,
  ): Promise<void> => {
    const readyAttachments = getReadyAttachments();
    const fallbackTitle = readyAttachments[0]?.filename ?? t("dialogs.defaultCaptureTitle");
    const title = values.title.trim() || inferCaptureTitle(liveMarkdown, undefined, fallbackTitle, 120);
    const targetSpaceId = values.mode === "inbox" ? defaultInboxSpaceId : values.spaceId.trim() ? asSpaceId(values.spaceId.trim()) : defaultWritableSpaceId;
    const body = liveMarkdown.trim();
    if (!body && !title && readyAttachments.length === 0) return;
    try {
      const created = await localFirstCreateDoc.mutateAsync({
        spaceId: targetSpaceId,
        kind: values.mode === "inbox" ? "clip" : values.docKind,
        title,
        contentMarkdown: body,
        tags: parseCaptureTags(values.tagsText, body),
        ...(values.mode === "inbox" && values.sourceUrl.trim() ? { sourceUrl: values.sourceUrl.trim() } : {}),
      });
      await bindReadyAttachments(created.document.id, readyAttachments);
      clearQuickCaptureDraft();
      clearAttachments();
      inkadeNotifier.success(t("dialogs.savedToInbox"), created.document.title);
      expandInFlightRef.current = true;
      onClose();
      navigation.openDocument(created.document.id);
      if (intent === "dispatch") {
        openDispatchAdeDialog({ documentId: created.document.id, documentTitle: created.document.title || title, excerpt: (body || title).slice(0, 240) });
      }
    } catch (err) {
      inkadeNotifier.error(t("dialogs.quickCaptureFailed"), err);
    }
  }, [bindReadyAttachments, clearAttachments, defaultInboxSpaceId, defaultWritableSpaceId, expandInFlightRef, getReadyAttachments, localFirstCreateDoc, navigation, onClose, openDispatchAdeDialog, t]);

  const handleExpandToFullDraft = useCallback(() => {
    const values = getValues();
    const liveMarkdown = readLiveMarkdown();
    const readyAttachments = getReadyAttachments();
    let targetSpaceId = defaultWritableSpaceId;
    if ((values.mode === "note" || values.mode === "task") && values.spaceId.trim()) targetSpaceId = asSpaceId(values.spaceId.trim());
    else if (values.mode === "inbox") targetSpaceId = defaultInboxSpaceId;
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
  }, [clearAttachments, client, defaultInboxSpaceId, defaultWritableSpaceId, expandInFlightRef, getReadyAttachments, getValues, navigation, onClose, readLiveMarkdown]);

  return { createDocumentInline, handleExpandToFullDraft };
}

/** Single commit & composer-action funnel for QuickCapture. */
export function useQuickCaptureCommit(params: UseQuickCaptureCommitParams) {
  const { t } = useInkadeTranslation();
  const { form, getValues, setValue, composerRef, titleInputRef, composerTemplates, expandInFlightRef, onResetUiAfterCreate, clearAttachments, attachmentsUploading, importingPdf, submitPending, submitCapture, toSubmission, getReadyAttachments, navigation } = params;
  const { createdFeedback, triggerFeedback } = useCreatedFeedback();
  const resetTimerRef = useRef<number | null>(null);

  useEffect(
    () => () => {
      if (resetTimerRef.current !== null) {
        window.clearTimeout(resetTimerRef.current);
        resetTimerRef.current = null;
      }
      publishQuickCaptureResetting(composerRef, false);
    },
    [composerRef],
  );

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
    return live !== undefined ? live : getValues("text");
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
    inkadeNotifier.error(t("dialogs.quickCaptureFailed"), new Error(t("dialogs.quickCaptureEmptyError")));
  }, [form, t]);

  const consumeExpandInFlight = useCallback((): boolean => {
    const pending = expandInFlightRef.current;
    expandInFlightRef.current = false;
    return pending;
  }, [expandInFlightRef]);

  const resetAfterCreate = useCallback(() => {
    if (resetTimerRef.current !== null) {
      window.clearTimeout(resetTimerRef.current);
    }
    triggerFeedback();
    inkadeNotifier.success(t("composer.createMoreDone"));
    publishQuickCaptureResetting(composerRef, true);
    resetTimerRef.current = window.setTimeout(() => {
      resetTimerRef.current = null;
      const values = getValues();
      composerRef.current?.setContent("");
      form.reset({ ...values, title: "", text: "", sourceUrl: "", templateId: "" });
      clearAttachments();
      onResetUiAfterCreate();
      publishQuickCaptureResetting(composerRef, false);
      refocusComposerAfterReset(values.mode, titleInputRef, composerRef);
    }, CREATE_MORE_RESET_MS);
  }, [clearAttachments, composerRef, form, getValues, onResetUiAfterCreate, t, titleInputRef, triggerFeedback]);

  const { taskPending, runTaskCreate } = useQuickCaptureTaskCreation({ ...params, readLiveMarkdown, confirmEmptyDraft });
  const { createDocumentInline, handleExpandToFullDraft } = useQuickCaptureDocumentCreation({ ...params, readLiveMarkdown });

  const handleCreateIntent = useCallback(async (intent: QuickCaptureCreateIntent): Promise<void> => {
    if (submitPending || taskPending || attachmentsUploading || importingPdf) return;
    const values = getValues();
    const liveMarkdown = readLiveMarkdown();
    if (values.mode === "task") { await runTaskCreate(intent); return; }
    if (!liveMarkdown.trim() && !values.title.trim() && getReadyAttachments().length === 0) { confirmEmptyDraft(); return; }
    if ((intent === "open" || intent === "dispatch") && values.mode !== "daily") {
      await createDocumentInline(intent, values, liveMarkdown);
      return;
    }
    await submitCapture(toSubmission(liveMarkdown));
    if (intent === "open" && values.mode === "daily") {
      expandInFlightRef.current = true;
      navigation.openDaily(getTodayDailyDate());
    }
  }, [attachmentsUploading, confirmEmptyDraft, createDocumentInline, expandInFlightRef, getReadyAttachments, getValues, importingPdf, navigation, readLiveMarkdown, runTaskCreate, submitCapture, submitPending, taskPending, toSubmission]);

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
