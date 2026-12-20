import type { TaskId, TaskRecord, UpdateTaskInput } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { resolveUserFacingError } from "@inkade/ui";
import { useEffect, useRef, useState } from "react";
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

function optimisticFieldTokenKey(taskId: TaskId, key: keyof UpdateTaskInput): string {
  return `${taskId}:${String(key)}`;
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
  readonly getCurrentTaskId: () => TaskId | null;
  readonly flushPendingTextEdits: () => void;
  readonly pauseTextAutosave: () => void;
  readonly resumeTextAutosave: (rescheduleIfDirty?: boolean) => void;
  readonly discardPendingTextEdits: () => void;
  readonly updateNoteDraft: (next: string, markDirty?: boolean) => void;
  readonly setTextDraftState: React.Dispatch<React.SetStateAction<TaskTextDraftState | null>>;
  readonly setOptimisticState: React.Dispatch<React.SetStateAction<TaskOptimisticPatchState | null>>;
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
    getCurrentTaskId,
    flushPendingTextEdits,
    pauseTextAutosave,
    resumeTextAutosave,
    discardPendingTextEdits,
    updateNoteDraft,
    setTextDraftState,
    setOptimisticState,
    setConfirmingDeleteForId,
    setActionErrorState,
  } = params;
  return {
    handleConfirmDelete: (): void => {
      if (!task || !onDelete) return;
      const deletedTaskId = task.id;
      pauseTextAutosave();
      setActionErrorState(null);
      void Promise.resolve(onDelete(task))
        .then(() => {
          // The user may have switched to another task while delete was in flight.
          if (getCurrentTaskId() !== deletedTaskId) return;
          discardPendingTextEdits();
          setTextDraftState(null);
          setOptimisticState(null);
          setConfirmingDeleteForId(null);
          onClose?.();
        })
        .catch((err: unknown) => {
          resumeTextAutosave(true);
          setConfirmingDeleteForId(null);
          setActionErrorState({
            taskId: deletedTaskId,
            message: resolveUserFacingError(err, {
              fallbackDescription: fallbackDeleteError,
              isWriteOperation: true,
            }).description,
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
            message: resolveUserFacingError(err, {
              fallbackDescription: fallbackConvertError,
              isWriteOperation: true,
            }).description,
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
  const currentTaskIdRef = useRef<TaskId | null>(null);
  const optimisticTokensRef = useRef<Map<string, number>>(new Map());
  const optimisticTokenSeqRef = useRef(0);
  useEffect(() => {
    currentTaskIdRef.current = task?.id ?? null;
  }, [task]);

  const scopeKey = open && task ? task.id : null;
  const [prevScopeKey, setPrevScopeKey] = useState<TaskId | null>(scopeKey);
  if (prevScopeKey !== scopeKey) {
    setPrevScopeKey(scopeKey);
    setTextDraftState(null);
    setOptimisticState(null);
    setConfirmingDeleteForId(null);
    // Keep a background save failure on the task it belongs to so switching back reveals it.
    setActionErrorState((prev) => (prev && prev.taskId === scopeKey ? prev : null));
  }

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

  const clearOptimisticFields = (
    targetTaskId: TaskId,
    keys: readonly (keyof UpdateTaskInput)[],
    token: number,
  ): void => {
    const keysToClear = keys.filter(
      (key) => optimisticTokensRef.current.get(optimisticFieldTokenKey(targetTaskId, key)) === token,
    );
    if (keysToClear.length === 0) return;
    for (const key of keysToClear) {
      optimisticTokensRef.current.delete(optimisticFieldTokenKey(targetTaskId, key));
    }
    setOptimisticState((curr) => {
      if (curr?.taskId !== targetTaskId) return curr;
      const nextPatch = { ...curr.patch };
      for (const key of keysToClear) delete nextPatch[key];
      return Object.keys(nextPatch).length === 0 ? null : { taskId: targetTaskId, patch: nextPatch };
    });
  };

  const applyDiscretePatch = (patch: UpdateTaskInput): void => {
    if (!task || readonly) return;
    const patchKeys = Object.keys(patch) as Array<keyof UpdateTaskInput>;
    if (patchKeys.length === 0) return;
    const targetTaskId = task.id;
    const token = (optimisticTokenSeqRef.current += 1);
    for (const key of patchKeys) {
      optimisticTokensRef.current.set(optimisticFieldTokenKey(targetTaskId, key), token);
    }
    setOptimisticState((curr) => ({
      taskId: targetTaskId,
      patch: { ...(curr?.taskId === targetTaskId ? curr.patch : {}), ...patch },
    }));
    const clearForToken = (): void => clearOptimisticFields(targetTaskId, patchKeys, token);
    void flusher.commitPatch(task, patch, {
      // Success and failure both drop only the optimistic overlay owned by this commit token; a
      // failed older field can never wipe a newer successful patch on another field.
      onSuccess: clearForToken,
      onRollback: clearForToken,
    });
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
    getCurrentTaskId: () => currentTaskIdRef.current,
    flushPendingTextEdits: flusher.flushPendingTextEdits,
    pauseTextAutosave: flusher.pauseTextAutosave,
    resumeTextAutosave: flusher.resumeTextAutosave,
    discardPendingTextEdits: flusher.discardPendingTextEdits,
    updateNoteDraft,
    setTextDraftState,
    setOptimisticState,
    setConfirmingDeleteForId,
    setActionErrorState,
  });

  return {
    ...fields,
    saveIndicator,
    confirmingDelete: task !== null && confirmingDeleteForId === task.id,
    actionError: task !== null && actionErrorState?.taskId === task.id ? actionErrorState.message : null,
    requestDelete: () => {
      if (task) {
        flusher.pauseTextAutosave();
        setConfirmingDeleteForId(task.id);
      }
    },
    cancelDelete: () => {
      setConfirmingDeleteForId(null);
      flusher.resumeTextAutosave(true);
    },
    ...drawerActions,
    updateTitleDraft,
    updateNoteDraft,
    applyDiscretePatch,
    handleScheduleChange,
    flushPendingTextEdits: flusher.flushPendingTextEdits,
    flushPendingTextEditsBeforeClose: flusher.flushPendingTextEditsBeforeClose,
    discardPendingTextEdits: () => {
      flusher.discardPendingTextEdits();
      setTextDraftState(null);
      setOptimisticState(null);
      setActionErrorState(null);
    },
    resetSaveIndicator: () => {
      setConfirmingDeleteForId(null);
      setSaveIndicator("idle");
    },
  };
}
