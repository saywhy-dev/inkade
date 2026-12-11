import type { TaskId, TaskRecord, UpdateTaskInput } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { useState } from "react";
import {
  buildTaskScheduleDiscretePatch,
  resolveTaskDraftFields,
  useTaskDraftTextFlusher,
  type TaskOptimisticPatchState,
  type TaskSaveIndicator,
  type TaskTextDraftState,
} from "./useTaskDraftTextFlusher.ts";

export interface UseTaskDraftAutosaveOptions {
  readonly task: TaskRecord | null;
  readonly open: boolean;
  readonly todayDate: string;
  readonly readonly: boolean;
  readonly onSave: (task: TaskRecord, patch: UpdateTaskInput) => void | Promise<void>;
  readonly onDelete?: ((task: TaskRecord) => void | Promise<void>) | undefined;
  readonly onConvertNoteToDoc?:
    | ((task: TaskRecord, noteMarkdown: string) => Promise<string | null>)
    | undefined;
  readonly onClose?: (() => void) | undefined;
}

function createTaskDrawerActions(params: {
  readonly task: TaskRecord | null;
  readonly noteDraft: string;
  readonly fallbackDeleteError: string;
  readonly fallbackConvertError: string;
  readonly onDelete?: ((task: TaskRecord) => void | Promise<void>) | undefined;
  readonly onConvertNoteToDoc?:
    | ((task: TaskRecord, noteMarkdown: string) => Promise<string | null>)
    | undefined;
  readonly onClose?: (() => void) | undefined;
  readonly flushPendingTextEdits: () => void;
  readonly updateNoteDraft: (next: string, markDirty?: boolean) => void;
  readonly setConfirmingDeleteForId: (id: TaskId | null) => void;
  readonly setActionErrorState: (
    next: { readonly taskId: TaskId; readonly message: string } | null,
  ) => void;
}) {
  const {
    task,
    noteDraft,
    fallbackDeleteError,
    fallbackConvertError,
    onDelete,
    onConvertNoteToDoc,
    onClose,
    flushPendingTextEdits,
    updateNoteDraft,
    setConfirmingDeleteForId,
    setActionErrorState,
  } = params;
  return {
    handleConfirmDelete: (): void => {
      if (!task || !onDelete) return;
      setActionErrorState(null);
      void Promise.resolve(onDelete(task))
        .then(() => {
          setConfirmingDeleteForId(null);
          onClose?.();
        })
        .catch((err: unknown) => {
          setConfirmingDeleteForId(null);
          setActionErrorState({
            taskId: task.id,
            message: err instanceof Error ? err.message : fallbackDeleteError,
          });
        });
    },
    handleConvertNote: (): void => {
      if (!task || !onConvertNoteToDoc) return;
      flushPendingTextEdits();
      setActionErrorState(null);
      void onConvertNoteToDoc(task, noteDraft)
        .then((nextNote) => {
          if (typeof nextNote === "string") updateNoteDraft(nextNote, false);
        })
        .catch((err: unknown) => {
          setActionErrorState({
            taskId: task.id,
            message: err instanceof Error ? err.message : fallbackConvertError,
          });
        });
    },
  };
}

export function useTaskDraftAutosave({
  task,
  open,
  todayDate,
  readonly,
  onSave,
  onDelete,
  onConvertNoteToDoc,
  onClose,
}: UseTaskDraftAutosaveOptions) {
  const { t } = useInkadeTranslation();
  const [textDraftState, setTextDraftState] = useState<TaskTextDraftState | null>(null);
  const [optimisticState, setOptimisticState] = useState<TaskOptimisticPatchState | null>(null);
  const [saveIndicator, setSaveIndicator] = useState<TaskSaveIndicator>("idle");
  const [confirmingDeleteForId, setConfirmingDeleteForId] = useState<TaskId | null>(null);
  const [actionErrorState, setActionErrorState] = useState<{
    readonly taskId: TaskId;
    readonly message: string;
  } | null>(null);

  const flusher = useTaskDraftTextFlusher({
    task,
    open,
    readonly,
    t,
    onSave,
    setSaveIndicator,
    setActionErrorState,
  });
  const fields = resolveTaskDraftFields(task, textDraftState, optimisticState);

  const updateTitleDraft = (next: string): void => {
    if (!task) return;
    flusher.titleDraftRef.current = next;
    flusher.titleDirtyRef.current = true;
    setTextDraftState({ taskId: task.id, title: next, descriptionMarkdown: fields.noteDraft });
    flusher.scheduleTextAutosave();
  };

  const updateNoteDraft = (next: string, markDirty = true): void => {
    if (!task) return;
    flusher.noteDraftRef.current = next;
    flusher.noteDirtyRef.current = markDirty;
    setTextDraftState({ taskId: task.id, title: fields.titleDraft, descriptionMarkdown: next });
    if (markDirty) flusher.scheduleTextAutosave();
  };

  const applyDiscretePatch = (patch: UpdateTaskInput): void => {
    if (!task) return;
    const prevState = optimisticState;
    setOptimisticState({
      taskId: task.id,
      patch: { ...(prevState?.taskId === task.id ? prevState.patch : {}), ...patch },
    });
    void flusher.commitPatch(task, patch, { onRollback: () => setOptimisticState(prevState) });
  };

  const handleScheduleChange = (next: {
    readonly date?: string;
    readonly time?: string;
    readonly duration?: number | null;
  }): void => {
    if (!task) return;
    applyDiscretePatch(
      buildTaskScheduleDiscretePatch({
        task,
        todayDate,
        scheduledDateDraft: fields.scheduledDateDraft,
        startTimeDraft: fields.startTimeDraft,
        durationDraft: fields.durationDraft,
        next,
      }),
    );
  };

  const drawerActions = createTaskDrawerActions({
    task,
    noteDraft: fields.noteDraft,
    fallbackDeleteError: t("tasks.deleteFailedToast"),
    fallbackConvertError: t("tasks.convertNoteFailed"),
    onDelete,
    onConvertNoteToDoc,
    onClose,
    flushPendingTextEdits: flusher.flushPendingTextEdits,
    updateNoteDraft,
    setConfirmingDeleteForId,
    setActionErrorState,
  });

  return {
    ...fields,
    saveIndicator,
    confirmingDelete: task !== null && confirmingDeleteForId === task.id,
    actionError: task !== null && actionErrorState?.taskId === task.id ? actionErrorState.message : null,
    requestDelete: () => {
      if (task) setConfirmingDeleteForId(task.id);
    },
    cancelDelete: () => setConfirmingDeleteForId(null),
    ...drawerActions,
    updateTitleDraft,
    updateNoteDraft,
    applyDiscretePatch,
    handleScheduleChange,
    flushPendingTextEdits: flusher.flushPendingTextEdits,
    resetSaveIndicator: () => {
      setConfirmingDeleteForId(null);
      setSaveIndicator("idle");
    },
  };
}
