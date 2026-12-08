import {
  formatScheduledStartMin,
  parseScheduledTimeHm,
  slotForScheduledStartMin,
  type OutlineNodeId,
  type TaskPriority,
  type UpdateTaskInput,
  type WorkspaceTaskItem,
} from "@inkade/core";
import type { SharedI18nTranslateFn } from "../../shared/formatters.ts";
import { isMarkdownTaskItem } from "../../shared/task-presenters.ts";
import { useCallback, useEffect, useRef } from "react";

const AUTOSAVE_DEBOUNCE_MS = 450;

export type TaskSaveIndicator = "idle" | "saving" | "saved" | "error";

export interface TaskTextDraftState {
  readonly nodeId: OutlineNodeId;
  readonly title: string;
  readonly note: string;
}

export interface TaskOptimisticPatchState {
  readonly nodeId: OutlineNodeId;
  readonly patch: UpdateTaskInput;
}

export function resolveInitialTitleMarkdown(item: WorkspaceTaskItem): string {
  return item.node.contentMarkdown || item.node.contentText || "";
}

export function resolveTaskDraftFields(
  item: WorkspaceTaskItem | null,
  textDraftState: TaskTextDraftState | null,
  optimisticState: TaskOptimisticPatchState | null,
) {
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

  return {
    titleDraft,
    noteDraft,
    priorityDraft,
    scheduledDateDraft,
    startTimeDraft,
    durationDraft,
    dueDateDraft,
    recurrenceDraft,
  };
}

export function buildTaskScheduleDiscretePatch(params: {
  readonly item: WorkspaceTaskItem;
  readonly todayDate: string;
  readonly scheduledDateDraft: string;
  readonly startTimeDraft: string;
  readonly durationDraft: number | null;
  readonly next: {
    readonly date?: string;
    readonly time?: string;
    readonly duration?: number | null;
  };
}): UpdateTaskInput {
  const { item, todayDate, scheduledDateDraft, startTimeDraft, durationDraft, next } = params;
  const nextDuration = next.duration !== undefined ? next.duration : durationDraft;
  if (next.date === "") {
    return {
      scheduledDate: null,
      scheduledStartMin: null,
      scheduledSlot: null,
      durationMin: nextDuration,
    };
  }
  const nextTime = next.time !== undefined ? next.time : startTimeDraft;
  const parsedStartMin = nextTime ? parseScheduledTimeHm(nextTime) : null;
  const rawDate = next.date !== undefined ? next.date : scheduledDateDraft;
  const nextDate = rawDate || (parsedStartMin !== null ? todayDate : "");
  let scheduledSlot = item.node.scheduledSlot ?? null;
  if (parsedStartMin !== null) {
    scheduledSlot = slotForScheduledStartMin(parsedStartMin);
  } else if (!nextDate) {
    scheduledSlot = null;
  }
  return {
    scheduledDate: nextDate || null,
    scheduledStartMin: nextDate ? parsedStartMin : null,
    scheduledSlot,
    durationMin: nextDuration,
  };
}

interface TextFlushRefs {
  readonly activeItemRef: React.MutableRefObject<WorkspaceTaskItem | null>;
  readonly titleDraftRef: React.MutableRefObject<string>;
  readonly noteDraftRef: React.MutableRefObject<string>;
  readonly titleDirtyRef: React.MutableRefObject<boolean>;
  readonly noteDirtyRef: React.MutableRefObject<boolean>;
  readonly inFlightTitleRef: React.MutableRefObject<string | null>;
  readonly inFlightNoteRef: React.MutableRefObject<string | null>;
  readonly debounceTimerRef: React.MutableRefObject<ReturnType<typeof setTimeout> | null>;
}

function buildPendingTextPatch(refs: TextFlushRefs, isMd: boolean): {
  readonly patch: { title?: string; contentMarkdown?: string; noteMarkdown?: string };
  readonly sentTitle: string | undefined;
  readonly sentNote: string | undefined;
} {
  const patch: { title?: string; contentMarkdown?: string; noteMarkdown?: string } = {};
  let sentTitle: string | undefined;
  let sentNote: string | undefined;

  if (refs.titleDirtyRef.current) {
    const nextTitle = refs.titleDraftRef.current.trim();
    if (!nextTitle) {
      refs.titleDirtyRef.current = false;
    } else if (refs.inFlightTitleRef.current !== nextTitle) {
      sentTitle = nextTitle;
      refs.inFlightTitleRef.current = nextTitle;
      patch.title = nextTitle;
      patch.contentMarkdown = nextTitle;
    }
  }
  if (refs.noteDirtyRef.current && !isMd) {
    const nextNote = refs.noteDraftRef.current;
    if (refs.inFlightNoteRef.current !== nextNote) {
      sentNote = nextNote;
      refs.inFlightNoteRef.current = nextNote;
      patch.noteMarkdown = nextNote;
    }
  }
  return { patch, sentTitle, sentNote };
}

function buildTextFlushCallbacks(
  refs: TextFlushRefs,
  sentTitle: string | undefined,
  sentNote: string | undefined,
): { readonly onSuccess: () => void; readonly onRollback: () => void } {
  return {
    onSuccess: () => {
      if (sentTitle !== undefined && refs.inFlightTitleRef.current === sentTitle) {
        refs.inFlightTitleRef.current = null;
        if (refs.titleDraftRef.current.trim() === sentTitle) refs.titleDirtyRef.current = false;
      }
      if (sentNote !== undefined && refs.inFlightNoteRef.current === sentNote) {
        refs.inFlightNoteRef.current = null;
        if (refs.noteDraftRef.current === sentNote) refs.noteDirtyRef.current = false;
      }
    },
    onRollback: () => {
      if (sentTitle !== undefined) {
        if (refs.inFlightTitleRef.current === sentTitle) refs.inFlightTitleRef.current = null;
        refs.titleDirtyRef.current = true;
      }
      if (sentNote !== undefined) {
        if (refs.inFlightNoteRef.current === sentNote) refs.inFlightNoteRef.current = null;
        refs.noteDirtyRef.current = true;
      }
    },
  };
}

function resetTextFlushRefsForItem(refs: TextFlushRefs, item: WorkspaceTaskItem): void {
  refs.titleDraftRef.current = resolveInitialTitleMarkdown(item);
  refs.noteDraftRef.current = item.node.noteMarkdown ?? "";
  refs.titleDirtyRef.current = false;
  refs.noteDirtyRef.current = false;
  refs.inFlightTitleRef.current = null;
  refs.inFlightNoteRef.current = null;
}

export function useTaskDraftTextFlusher(params: {
  readonly item: WorkspaceTaskItem | null;
  readonly open: boolean;
  readonly readonly: boolean;
  readonly t: SharedI18nTranslateFn;
  readonly onSave: (item: WorkspaceTaskItem, patch: UpdateTaskInput) => void | Promise<void>;
  readonly setSaveIndicator: React.Dispatch<React.SetStateAction<TaskSaveIndicator>>;
  readonly setActionErrorState: React.Dispatch<
    React.SetStateAction<{ readonly nodeId: OutlineNodeId; readonly message: string } | null>
  >;
}) {
  const { item, open, readonly, t, onSave, setSaveIndicator, setActionErrorState } = params;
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
    savedFadeTimerRef.current = setTimeout(() => setSaveIndicator("idle"), 2000);
  }, [setSaveIndicator]);

  const commitPatch = useCallback(
    async (
      targetItem: WorkspaceTaskItem,
      patch: UpdateTaskInput,
      options?: { readonly onSuccess?: () => void; readonly onRollback?: () => void },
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
    [markSavedSoon, readonly, setActionErrorState, setSaveIndicator, t],
  );

  const flushPendingTextEdits = useCallback((): void => {
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    const current = activeItemRef.current;
    if (!current || readonly) return;
    const refs: TextFlushRefs = {
      activeItemRef, titleDraftRef, noteDraftRef, titleDirtyRef, noteDirtyRef,
      inFlightTitleRef, inFlightNoteRef, debounceTimerRef,
    };
    const { patch, sentTitle, sentNote } = buildPendingTextPatch(refs, isMarkdownTaskItem(current));
    if (Object.keys(patch).length === 0) return;
    void commitPatch(current, patch, buildTextFlushCallbacks(refs, sentTitle, sentNote));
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
      resetTextFlushRefsForItem(
        { activeItemRef, titleDraftRef, noteDraftRef, titleDirtyRef, noteDirtyRef, inFlightTitleRef, inFlightNoteRef, debounceTimerRef },
        item,
      );
    }
    activeItemRef.current = item;
  }, [flushPendingTextEdits, item, open]);

  useEffect(() => () => {
    if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
    if (savedFadeTimerRef.current) clearTimeout(savedFadeTimerRef.current);
  }, []);

  return { titleDraftRef, noteDraftRef, titleDirtyRef, noteDirtyRef, commitPatch, flushPendingTextEdits, scheduleTextAutosave };
}
