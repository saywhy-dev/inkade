import type { OutlineNodeId, UpdateTaskInput, WorkspaceTaskItem } from "@inkade/core";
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
  readonly item: WorkspaceTaskItem | null;
  readonly open: boolean;
  readonly todayDate: string;
  readonly readonly: boolean;
  readonly onSave: (item: WorkspaceTaskItem, patch: UpdateTaskInput) => void | Promise<void>;
  readonly onDelete?: ((item: WorkspaceTaskItem) => void | Promise<void>) | undefined;
  readonly onConvertNoteToDoc?:
    | ((item: WorkspaceTaskItem, noteMarkdown: string) => Promise<string | null>)
    | undefined;
  readonly onClose?: (() => void) | undefined;
}

function createTaskDrawerActions(params: {
  readonly item: WorkspaceTaskItem | null;
  readonly noteDraft: string;
  readonly fallbackDeleteError: string;
  readonly fallbackConvertError: string;
  readonly onDelete?: ((item: WorkspaceTaskItem) => void | Promise<void>) | undefined;
  readonly onConvertNoteToDoc?:
    | ((item: WorkspaceTaskItem, noteMarkdown: string) => Promise<string | null>)
    | undefined;
  readonly onClose?: (() => void) | undefined;
  readonly flushPendingTextEdits: () => void;
  readonly updateNoteDraft: (next: string, markDirty?: boolean) => void;
  readonly setConfirmingDeleteForId: (id: OutlineNodeId | null) => void;
  readonly setActionErrorState: (
    next: { readonly nodeId: OutlineNodeId; readonly message: string } | null,
  ) => void;
}) {
  const { item, noteDraft, fallbackDeleteError, fallbackConvertError, onDelete, onConvertNoteToDoc, onClose, flushPendingTextEdits, updateNoteDraft, setConfirmingDeleteForId, setActionErrorState } = params;
  return {
    handleConfirmDelete: (): void => {
      if (!item || !onDelete) return;
      setActionErrorState(null);
      void Promise.resolve(onDelete(item))
        .then(() => {
          setConfirmingDeleteForId(null);
          onClose?.();
        })
        .catch((err: unknown) => {
          setConfirmingDeleteForId(null);
          setActionErrorState({ nodeId: item.node.id, message: err instanceof Error ? err.message : fallbackDeleteError });
        });
    },
    handleConvertNote: (): void => {
      if (!item || !onConvertNoteToDoc) return;
      flushPendingTextEdits();
      setActionErrorState(null);
      void onConvertNoteToDoc(item, noteDraft)
        .then((nextNote) => {
          if (typeof nextNote === "string") updateNoteDraft(nextNote, false);
        })
        .catch((err: unknown) => {
          setActionErrorState({ nodeId: item.node.id, message: err instanceof Error ? err.message : fallbackConvertError });
        });
    },
  };
}

export function useTaskDraftAutosave({
  item,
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
  const [confirmingDeleteForId, setConfirmingDeleteForId] = useState<OutlineNodeId | null>(null);
  const [actionErrorState, setActionErrorState] = useState<{
    readonly nodeId: OutlineNodeId;
    readonly message: string;
  } | null>(null);

  const flusher = useTaskDraftTextFlusher({
    item, open, readonly, t, onSave, setSaveIndicator, setActionErrorState,
  });
  const fields = resolveTaskDraftFields(item, textDraftState, optimisticState);

  const updateTitleDraft = (next: string): void => {
    if (!item) return;
    flusher.titleDraftRef.current = next;
    flusher.titleDirtyRef.current = true;
    setTextDraftState({ nodeId: item.node.id, title: next, note: fields.noteDraft });
    flusher.scheduleTextAutosave();
  };

  const updateNoteDraft = (next: string, markDirty = true): void => {
    if (!item) return;
    flusher.noteDraftRef.current = next;
    flusher.noteDirtyRef.current = markDirty;
    setTextDraftState({ nodeId: item.node.id, title: fields.titleDraft, note: next });
    if (markDirty) flusher.scheduleTextAutosave();
  };

  const applyDiscretePatch = (patch: UpdateTaskInput): void => {
    if (!item) return;
    const prevState = optimisticState;
    setOptimisticState({
      nodeId: item.node.id,
      patch: { ...(prevState?.nodeId === item.node.id ? prevState.patch : {}), ...patch },
    });
    void flusher.commitPatch(item, patch, { onRollback: () => setOptimisticState(prevState) });
  };

  const handleScheduleChange = (next: {
    readonly date?: string;
    readonly time?: string;
    readonly duration?: number | null;
  }): void => {
    if (!item) return;
    applyDiscretePatch(
      buildTaskScheduleDiscretePatch({
        item,
        todayDate,
        scheduledDateDraft: fields.scheduledDateDraft,
        startTimeDraft: fields.startTimeDraft,
        durationDraft: fields.durationDraft,
        next,
      }),
    );
  };

  const drawerActions = createTaskDrawerActions({
    item,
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
    confirmingDelete: item !== null && confirmingDeleteForId === item.node.id,
    actionError: item !== null && actionErrorState?.nodeId === item.node.id ? actionErrorState.message : null,
    requestDelete: () => {
      if (item) setConfirmingDeleteForId(item.node.id);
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
