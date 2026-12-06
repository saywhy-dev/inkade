import {
  formatScheduledStartMin,
  parseScheduledTimeHm,
  slotForScheduledStartMin,
  type OutlineNodeId,
  type TaskPriority,
  type UpdateTaskInput,
  type WorkspaceTaskItem,
} from "@inkade/core";
import { useCallback, useEffect, useRef, useState } from "react";
import { useInkadeTranslation } from "@inkade/i18n";
import { isMarkdownTaskItem } from "../../shared/task-presenters.ts";

const AUTOSAVE_DEBOUNCE_MS = 450;

function resolveInitialTitleMarkdown(item: WorkspaceTaskItem): string {
  return item.node.contentMarkdown || item.node.contentText || "";
}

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
  const [textDraftState, setTextDraftState] = useState<{
    readonly nodeId: OutlineNodeId;
    readonly title: string;
    readonly note: string;
  } | null>(null);
  const [optimisticState, setOptimisticState] = useState<{
    readonly nodeId: OutlineNodeId;
    readonly patch: UpdateTaskInput;
  } | null>(null);
  const [saveIndicator, setSaveIndicator] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const [confirmingDeleteForId, setConfirmingDeleteForId] = useState<OutlineNodeId | null>(null);
  const [actionErrorState, setActionErrorState] = useState<{
    readonly nodeId: OutlineNodeId;
    readonly message: string;
  } | null>(null);

  const activeItemRef = useRef<WorkspaceTaskItem | null>(null);
  const titleDraftRef = useRef("");
  const noteDraftRef = useRef("");
  const titleDirtyRef = useRef(false);
  const noteDirtyRef = useRef(false);
  const inFlightTitleRef = useRef<string | null>(null);
  const inFlightNoteRef = useRef<string | null>(null);
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const savedFadeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onSaveRef = useRef(onSave);

  useEffect(() => {
    onSaveRef.current = onSave;
  }, [onSave]);

  const markSavedSoon = useCallback((): void => {
    setSaveIndicator("saved");
    if (savedFadeTimerRef.current) clearTimeout(savedFadeTimerRef.current);
    savedFadeTimerRef.current = setTimeout(() => {
      setSaveIndicator("idle");
    }, 2000);
  }, []);

  const commitPatch = useCallback(
    async (
      targetItem: WorkspaceTaskItem,
      patch: UpdateTaskInput,
      options?: {
        readonly onSuccess?: () => void;
        readonly onRollback?: () => void;
      },
    ): Promise<void> => {
      if (readonly || Object.keys(patch).length === 0) return;
      if (savedFadeTimerRef.current) {
        clearTimeout(savedFadeTimerRef.current);
        savedFadeTimerRef.current = null;
      }
      setSaveIndicator("saving");
      try {
        await onSaveRef.current(targetItem, patch);
        options?.onSuccess?.();
        setActionErrorState((prev) => (prev?.nodeId === targetItem.node.id ? null : prev));
        markSavedSoon();
      } catch (err: unknown) {
        options?.onRollback?.();
        setSaveIndicator("error");
        setActionErrorState({
          nodeId: targetItem.node.id,
          message:
            err instanceof Error && err.message.trim().length > 0
              ? err.message
              : t("tasks.detailAutoSaveFailedAlert"),
        });
      }
    },
    [markSavedSoon, readonly, t],
  );

  const flushPendingTextEdits = useCallback((): void => {
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    const current = activeItemRef.current;
    if (!current || readonly) return;
    const isMd = isMarkdownTaskItem(current);

    const patch: { title?: string; contentMarkdown?: string; noteMarkdown?: string } = {};
    let sentTitle: string | undefined;
    let sentNote: string | undefined;

    if (titleDirtyRef.current) {
      const nextTitle = titleDraftRef.current.trim();
      if (!nextTitle) {
        titleDirtyRef.current = false;
      } else if (inFlightTitleRef.current !== nextTitle) {
        sentTitle = nextTitle;
        inFlightTitleRef.current = nextTitle;
        patch.title = nextTitle;
        patch.contentMarkdown = nextTitle;
      }
    }
    if (noteDirtyRef.current && !isMd) {
      const nextNote = noteDraftRef.current;
      if (inFlightNoteRef.current !== nextNote) {
        sentNote = nextNote;
        inFlightNoteRef.current = nextNote;
        patch.noteMarkdown = nextNote;
      }
    }
    if (Object.keys(patch).length > 0) {
      void commitPatch(current, patch, {
        onSuccess: () => {
          if (sentTitle !== undefined && inFlightTitleRef.current === sentTitle) {
            inFlightTitleRef.current = null;
            if (titleDraftRef.current.trim() === sentTitle) {
              titleDirtyRef.current = false;
            }
          }
          if (sentNote !== undefined && inFlightNoteRef.current === sentNote) {
            inFlightNoteRef.current = null;
            if (noteDraftRef.current === sentNote) {
              noteDirtyRef.current = false;
            }
          }
        },
        onRollback: () => {
          if (sentTitle !== undefined) {
            if (inFlightTitleRef.current === sentTitle) {
              inFlightTitleRef.current = null;
            }
            titleDirtyRef.current = true;
          }
          if (sentNote !== undefined) {
            if (inFlightNoteRef.current === sentNote) {
              inFlightNoteRef.current = null;
            }
            noteDirtyRef.current = true;
          }
        },
      });
    }
  }, [commitPatch, readonly]);

  const scheduleTextAutosave = useCallback((): void => {
    if (readonly) return;
    if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
    debounceTimerRef.current = setTimeout(() => {
      debounceTimerRef.current = null;
      flushPendingTextEdits();
    }, AUTOSAVE_DEBOUNCE_MS);
  }, [flushPendingTextEdits, readonly]);

  useEffect(() => {
    if (!item || !open) {
      flushPendingTextEdits();
      activeItemRef.current = null;
      return;
    }
    if (activeItemRef.current?.node.id !== item.node.id) {
      flushPendingTextEdits();
      titleDraftRef.current = resolveInitialTitleMarkdown(item);
      noteDraftRef.current = item.node.noteMarkdown ?? "";
      titleDirtyRef.current = false;
      noteDirtyRef.current = false;
      inFlightTitleRef.current = null;
      inFlightNoteRef.current = null;
    }
    activeItemRef.current = item;
  }, [flushPendingTextEdits, item, open]);

  useEffect(() => {
    return () => {
      if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
      if (savedFadeTimerRef.current) clearTimeout(savedFadeTimerRef.current);
    };
  }, []);

  const nodeId = item?.node.id ?? null;
  const titleDraft =
    nodeId && textDraftState?.nodeId === nodeId
      ? textDraftState.title
      : item
        ? resolveInitialTitleMarkdown(item)
        : "";
  const noteDraft =
    nodeId && textDraftState?.nodeId === nodeId
      ? textDraftState.note
      : item
        ? (item.node.noteMarkdown ?? "")
        : "";

  const activePatch = nodeId && optimisticState?.nodeId === nodeId ? optimisticState.patch : null;
  const priorityDraft: TaskPriority =
    activePatch && activePatch.priority !== undefined
      ? (activePatch.priority ?? "none")
      : (item?.node.priority ?? "none");
  const scheduledDateDraft =
    activePatch && activePatch.scheduledDate !== undefined
      ? (activePatch.scheduledDate ?? "")
      : (item?.node.scheduledDate ?? "");
  const effectiveStartMin =
    activePatch && activePatch.scheduledStartMin !== undefined
      ? activePatch.scheduledStartMin
      : (item?.node.scheduledStartMin ?? null);
  const startTimeDraft =
    scheduledDateDraft && effectiveStartMin !== null && effectiveStartMin !== undefined
      ? formatScheduledStartMin(effectiveStartMin)
      : "";
  const durationDraft =
    activePatch && activePatch.durationMin !== undefined
      ? activePatch.durationMin
      : (item?.node.durationMin ?? null);
  const dueDateDraft =
    activePatch && activePatch.dueDate !== undefined
      ? (activePatch.dueDate ?? "")
      : (item?.node.dueDate ?? "");
  const recurrenceDraft =
    activePatch && activePatch.recurrenceRule !== undefined
      ? (activePatch.recurrenceRule ?? "")
      : (item?.node.recurrenceRule ?? "");

  const updateTitleDraft = (next: string): void => {
    if (!item) return;
    titleDraftRef.current = next;
    titleDirtyRef.current = true;
    setTextDraftState({ nodeId: item.node.id, title: next, note: noteDraft });
    scheduleTextAutosave();
  };

  const updateNoteDraft = (next: string, markDirty = true): void => {
    if (!item) return;
    noteDraftRef.current = next;
    noteDirtyRef.current = markDirty;
    setTextDraftState({ nodeId: item.node.id, title: titleDraft, note: next });
    if (markDirty) scheduleTextAutosave();
  };

  const applyDiscretePatch = (patch: UpdateTaskInput): void => {
    if (!item) return;
    const prevState = optimisticState;
    setOptimisticState({
      nodeId: item.node.id,
      patch: { ...(prevState?.nodeId === item.node.id ? prevState.patch : {}), ...patch },
    });
    void commitPatch(item, patch, { onRollback: () => setOptimisticState(prevState) });
  };

  const handleScheduleChange = (next: {
    readonly date?: string;
    readonly time?: string;
    readonly duration?: number | null;
  }): void => {
    if (!item) return;
    const nextDuration = next.duration !== undefined ? next.duration : durationDraft;
    if (next.date === "") {
      applyDiscretePatch({
        scheduledDate: null,
        scheduledStartMin: null,
        scheduledSlot: null,
        durationMin: nextDuration,
      });
      return;
    }
    const nextTime = next.time !== undefined ? next.time : startTimeDraft;
    const parsedStartMin = nextTime ? parseScheduledTimeHm(nextTime) : null;
    const rawDate = next.date !== undefined ? next.date : scheduledDateDraft;
    const nextDate = rawDate || (parsedStartMin !== null ? todayDate : "");
    applyDiscretePatch({
      scheduledDate: nextDate || null,
      scheduledStartMin: nextDate ? parsedStartMin : null,
      scheduledSlot:
        parsedStartMin !== null
          ? slotForScheduledStartMin(parsedStartMin)
          : nextDate
            ? (item.node.scheduledSlot ?? null)
            : null,
      durationMin: nextDuration,
    });
  };

  const confirmingDelete = item !== null && confirmingDeleteForId === item.node.id;
  const actionError =
    item !== null && actionErrorState?.nodeId === item.node.id ? actionErrorState.message : null;

  const handleConfirmDelete = (): void => {
    if (!item || !onDelete) return;
    setActionErrorState(null);
    void Promise.resolve(onDelete(item))
      .then(() => {
        setConfirmingDeleteForId(null);
        onClose?.();
      })
      .catch((err: unknown) => {
        setConfirmingDeleteForId(null);
        setActionErrorState({
          nodeId: item.node.id,
          message: err instanceof Error ? err.message : t("tasks.deleteFailedToast"),
        });
      });
  };

  const handleConvertNote = (): void => {
    if (!item || !onConvertNoteToDoc) return;
    flushPendingTextEdits();
    setActionErrorState(null);
    void onConvertNoteToDoc(item, noteDraft)
      .then((nextNote) => {
        if (typeof nextNote === "string") updateNoteDraft(nextNote, false);
      })
      .catch((err: unknown) => {
        setActionErrorState({
          nodeId: item.node.id,
          message: err instanceof Error ? err.message : t("tasks.convertNoteFailed"),
        });
      });
  };

  return {
    titleDraft,
    noteDraft,
    priorityDraft,
    scheduledDateDraft,
    startTimeDraft,
    durationDraft,
    dueDateDraft,
    recurrenceDraft,
    saveIndicator,
    confirmingDelete,
    actionError,
    requestDelete: () => {
      if (item) setConfirmingDeleteForId(item.node.id);
    },
    cancelDelete: () => setConfirmingDeleteForId(null),
    handleConfirmDelete,
    handleConvertNote,
    updateTitleDraft,
    updateNoteDraft,
    applyDiscretePatch,
    handleScheduleChange,
    flushPendingTextEdits,
    resetSaveIndicator: () => {
      setConfirmingDeleteForId(null);
      setSaveIndicator("idle");
    },
  };
}
