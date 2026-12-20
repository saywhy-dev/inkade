import {
  asUserId,
  formatScheduledStartMin,
  parseScheduledTimeHm,
  slotForScheduledStartMin,
  type TaskId,
  type TaskRecord,
  type UpdateTaskInput,
} from "@inkade/core";
import { resolveUserFacingError } from "@inkade/ui";
import type { SharedI18nTranslateFn } from "../../shared/formatters.ts";
import { useCallback, useEffect, useRef } from "react";

const AUTOSAVE_DEBOUNCE_MS = 450;

export type TaskSaveIndicator = "idle" | "saving" | "saved" | "error";

export interface TaskTextDraftState {
  readonly taskId: TaskId;
  readonly title: string;
  readonly descriptionMarkdown: string;
}

export interface TaskOptimisticPatchState {
  readonly taskId: TaskId;
  readonly patch: UpdateTaskInput;
}

function pickPatchedOrFallback<K extends keyof UpdateTaskInput, T>(
  patch: UpdateTaskInput | null,
  key: K,
  fallback: T,
): Exclude<UpdateTaskInput[K], undefined> | T {
  const val = patch?.[key];
  return val === undefined ? fallback : (val as Exclude<UpdateTaskInput[K], undefined>);
}

export function resolveTaskDraftFields(
  task: TaskRecord | null,
  textDraftState: TaskTextDraftState | null,
  optimisticState: TaskOptimisticPatchState | null,
) {
  const taskId = task?.id ?? null;
  const activeText = taskId && textDraftState?.taskId === taskId ? textDraftState : null;
  const activePatch = taskId && optimisticState?.taskId === taskId ? optimisticState.patch : null;
  const rawAssignee = pickPatchedOrFallback(activePatch, "assigneeId", task?.assigneeId ?? null);
  const scheduledDateDraft = pickPatchedOrFallback(activePatch, "scheduledDate", task?.scheduledDate ?? "") ?? "";
  const effectiveStartMin = pickPatchedOrFallback(activePatch, "scheduledStartMin", task?.scheduledStartMin ?? null);

  return {
    titleDraft: activeText ? activeText.title : (task?.title ?? ""),
    noteDraft: activeText ? activeText.descriptionMarkdown : (task?.descriptionMarkdown ?? ""),
    priorityDraft: pickPatchedOrFallback(activePatch, "priority", task?.priority ?? "none"),
    statusIdDraft: pickPatchedOrFallback(activePatch, "statusId", task?.statusId ?? null),
    projectIdDraft: pickPatchedOrFallback(activePatch, "projectId", task?.projectId ?? null),
    milestoneIdDraft: pickPatchedOrFallback(activePatch, "milestoneId", task?.milestoneId ?? null),
    assigneeIdDraft: rawAssignee ? asUserId(rawAssignee) : null,
    scheduledDateDraft,
    startTimeDraft: scheduledDateDraft && effectiveStartMin != null ? formatScheduledStartMin(effectiveStartMin) : "",
    durationDraft: pickPatchedOrFallback(activePatch, "durationMin", task?.durationMin ?? null),
    dueDateDraft: pickPatchedOrFallback(activePatch, "dueDate", task?.dueDate ?? "") ?? "",
    recurrenceDraft: pickPatchedOrFallback(activePatch, "recurrenceRule", task?.recurrenceRule ?? "") ?? "",
  };
}

export function buildTaskScheduleDiscretePatch(params: {
  readonly task: TaskRecord;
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
  const { task, todayDate, scheduledDateDraft, startTimeDraft, durationDraft, next } = params;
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
  let scheduledSlot = task.scheduledSlot ?? null;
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
  readonly activeTaskRef: React.MutableRefObject<TaskRecord | null>;
  readonly taskSessionRef: React.MutableRefObject<number>;
  readonly titleDraftRef: React.MutableRefObject<string>;
  readonly noteDraftRef: React.MutableRefObject<string>;
  readonly titleDirtyRef: React.MutableRefObject<boolean>;
  readonly noteDirtyRef: React.MutableRefObject<boolean>;
  readonly inFlightTitleRef: React.MutableRefObject<string | null>;
  readonly inFlightNoteRef: React.MutableRefObject<string | null>;
  readonly latestFieldSaveSeqRef: React.MutableRefObject<Map<string, number>>;
  readonly debounceTimerRef: React.MutableRefObject<ReturnType<typeof setTimeout> | null>;
}

function fieldSaveSeqKey(taskId: TaskId, key: keyof UpdateTaskInput): string {
  return `${taskId}:${String(key)}`;
}

function buildPendingTextPatch(refs: TextFlushRefs): {
  readonly patch: { title?: string; descriptionMarkdown?: string };
  readonly sentTitle: string | undefined;
  readonly sentNote: string | undefined;
} {
  const patch: { title?: string; descriptionMarkdown?: string } = {};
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
    }
  }
  if (refs.noteDirtyRef.current) {
    const nextNote = refs.noteDraftRef.current;
    if (refs.inFlightNoteRef.current !== nextNote) {
      sentNote = nextNote;
      refs.inFlightNoteRef.current = nextNote;
      patch.descriptionMarkdown = nextNote;
    }
  }
  return { patch, sentTitle, sentNote };
}

function buildTextFlushCallbacks(
  refs: TextFlushRefs,
  targetTaskId: TaskId,
  sessionSeq: number,
  sentTitle: string | undefined,
  sentNote: string | undefined,
): { readonly onSuccess: (saveSeq: number) => void; readonly onRollback: (saveSeq: number) => void } {
  const isSameSession = (): boolean =>
    refs.activeTaskRef.current?.id === targetTaskId && refs.taskSessionRef.current === sessionSeq;
  return {
    onSuccess: () => {
      if (!isSameSession()) return;
      if (sentTitle !== undefined && refs.inFlightTitleRef.current === sentTitle) {
        refs.inFlightTitleRef.current = null;
        if (refs.titleDraftRef.current.trim() === sentTitle) refs.titleDirtyRef.current = false;
      }
      if (sentNote !== undefined && refs.inFlightNoteRef.current === sentNote) {
        refs.inFlightNoteRef.current = null;
        if (refs.noteDraftRef.current === sentNote) refs.noteDirtyRef.current = false;
      }
    },
    onRollback: (saveSeq: number) => {
      if (!isSameSession()) return;
      if (
        sentTitle !== undefined &&
        refs.latestFieldSaveSeqRef.current.get(fieldSaveSeqKey(targetTaskId, "title")) === saveSeq
      ) {
        if (refs.inFlightTitleRef.current === sentTitle) refs.inFlightTitleRef.current = null;
        refs.titleDirtyRef.current = true;
      }
      if (
        sentNote !== undefined &&
        refs.latestFieldSaveSeqRef.current.get(
          fieldSaveSeqKey(targetTaskId, "descriptionMarkdown"),
        ) === saveSeq
      ) {
        if (refs.inFlightNoteRef.current === sentNote) refs.inFlightNoteRef.current = null;
        refs.noteDirtyRef.current = true;
      }
    },
  };
}

function resetTextFlushRefsForTask(refs: TextFlushRefs, task: TaskRecord | null): void {
  refs.titleDraftRef.current = task?.title ?? "";
  refs.noteDraftRef.current = task?.descriptionMarkdown ?? "";
  refs.titleDirtyRef.current = false;
  refs.noteDirtyRef.current = false;
  refs.inFlightTitleRef.current = null;
  refs.inFlightNoteRef.current = null;
}

export function useTaskDraftTextFlusher(params: {
  readonly task: TaskRecord | null;
  readonly open: boolean;
  readonly readonly: boolean;
  readonly t: SharedI18nTranslateFn;
  readonly onSave: (task: TaskRecord, patch: UpdateTaskInput) => void | Promise<void>;
  readonly setSaveIndicator: React.Dispatch<React.SetStateAction<TaskSaveIndicator>>;
  readonly setActionErrorState: React.Dispatch<
    React.SetStateAction<{ readonly taskId: TaskId; readonly message: string } | null>
  >;
}) {
  const { task, open, readonly, t, onSave, setSaveIndicator, setActionErrorState } = params;
  const activeTaskRef = useRef<TaskRecord | null>(null);
  const taskSessionRef = useRef(0);
  const titleDraftRef = useRef("");
  const noteDraftRef = useRef("");
  const titleDirtyRef = useRef(false);
  const noteDirtyRef = useRef(false);
  const inFlightTitleRef = useRef<string | null>(null);
  const inFlightNoteRef = useRef<string | null>(null);
  const saveSeqRef = useRef(0);
  const latestSaveSeqRef = useRef(0);
  const latestFieldSaveSeqRef = useRef<Map<string, number>>(new Map());
  const autosavePausedRef = useRef(false);
  const inFlightSavesRef = useRef<Array<{ readonly taskId: TaskId; readonly promise: Promise<void> }>>([]);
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
      targetTask: TaskRecord,
      patch: UpdateTaskInput,
      options?: {
        readonly onSuccess?: (saveSeq: number) => void;
        readonly onRollback?: (saveSeq: number) => void;
        readonly rethrow?: boolean | undefined;
      },
    ): Promise<void> => {
      const patchKeys = Object.keys(patch) as Array<keyof UpdateTaskInput>;
      if (readonly || patchKeys.length === 0) return;
      if (savedFadeTimerRef.current) {
        clearTimeout(savedFadeTimerRef.current);
        savedFadeTimerRef.current = null;
      }
      const saveSeq = (saveSeqRef.current += 1);
      const sessionSeq = taskSessionRef.current;
      latestSaveSeqRef.current = saveSeq;
      for (const key of patchKeys) {
        latestFieldSaveSeqRef.current.set(fieldSaveSeqKey(targetTask.id, key), saveSeq);
      }
      setSaveIndicator("saving");
      let resolveTracked!: () => void;
      let rejectTracked!: (reason?: unknown) => void;
      const outcomePromise = new Promise<void>((res, rej) => {
        resolveTracked = res;
        rejectTracked = rej;
      });
      outcomePromise.catch(() => undefined);
      const trackedEntry = { taskId: targetTask.id, promise: outcomePromise };
      inFlightSavesRef.current = [...inFlightSavesRef.current, trackedEntry];
      try {
        await onSaveRef.current(targetTask, patch);
        options?.onSuccess?.(saveSeq);
        const isCurrentSession =
          activeTaskRef.current?.id === targetTask.id && taskSessionRef.current === sessionSeq;
        if (isCurrentSession && latestSaveSeqRef.current === saveSeq) {
          setActionErrorState((prev) => (prev?.taskId === targetTask.id ? null : prev));
          markSavedSoon();
        }
        resolveTracked();
      } catch (err: unknown) {
        const isCurrentSession =
          activeTaskRef.current?.id === targetTask.id && taskSessionRef.current === sessionSeq;
        // Track latest-per-field per task (not gated by the active task session) so a save that
        // fails after switching tasks still records an error on its originating task instead of
        // being silently swallowed. "Same session" only gates mutating the live draft refs.
        const isStillLatestForField = patchKeys.some(
          (key) => latestFieldSaveSeqRef.current.get(fieldSaveSeqKey(targetTask.id, key)) === saveSeq,
        );
        if (isStillLatestForField) {
          options?.onRollback?.(saveSeq);
          if (isCurrentSession) setSaveIndicator("error");
          setActionErrorState({
            taskId: targetTask.id,
            message: resolveUserFacingError(err, {
              fallbackDescription: t("tasks.detailAutoSaveFailedAlert"),
              isWriteOperation: true,
            }).description,
          });
        }
        if (isStillLatestForField || !isCurrentSession) {
          rejectTracked(err);
        } else {
          resolveTracked();
        }
        if (options?.rethrow && (isStillLatestForField || !isCurrentSession)) throw err;
      } finally {
        inFlightSavesRef.current = inFlightSavesRef.current.filter((item) => item !== trackedEntry);
      }
    },
    [markSavedSoon, readonly, setActionErrorState, setSaveIndicator, t],
  );

  const flushPendingTextEdits = useCallback((): void => {
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    const current = activeTaskRef.current;
    if (!current || readonly) return;
    const refs: TextFlushRefs = {
      activeTaskRef, taskSessionRef, titleDraftRef, noteDraftRef, titleDirtyRef, noteDirtyRef,
      inFlightTitleRef, inFlightNoteRef, latestFieldSaveSeqRef, debounceTimerRef,
    };
    const { patch, sentTitle, sentNote } = buildPendingTextPatch(refs);
    if (Object.keys(patch).length === 0) return;
    void commitPatch(
      current,
      patch,
      buildTextFlushCallbacks(refs, current.id, taskSessionRef.current, sentTitle, sentNote),
    );
  }, [commitPatch, readonly]);

  /** Close-path flush that awaits in-flight saves and rejects on failure, so the drawer can stay open. */
  const flushPendingTextEditsBeforeClose = useCallback(async (): Promise<void> => {
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    const current = activeTaskRef.current;
    if (!current || readonly) return;
    const sameTaskInFlight = inFlightSavesRef.current
      .filter((entry) => entry.taskId === current.id)
      .map((entry) => entry.promise);
    const refs: TextFlushRefs = {
      activeTaskRef, taskSessionRef, titleDraftRef, noteDraftRef, titleDirtyRef, noteDirtyRef,
      inFlightTitleRef, inFlightNoteRef, latestFieldSaveSeqRef, debounceTimerRef,
    };
    const { patch, sentTitle, sentNote } = buildPendingTextPatch(refs);
    if (Object.keys(patch).length === 0) {
      if (sameTaskInFlight.length > 0) {
        await Promise.all(sameTaskInFlight);
      }
      return;
    }
    await Promise.all([
      ...sameTaskInFlight,
      commitPatch(current, patch, {
        ...buildTextFlushCallbacks(refs, current.id, taskSessionRef.current, sentTitle, sentNote),
        rethrow: true,
      }),
    ]);
  }, [commitPatch, readonly]);

  const pauseTextAutosave = useCallback((): void => {
    autosavePausedRef.current = true;
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
  }, []);

  const discardPendingTextEdits = useCallback((): void => {
    autosavePausedRef.current = false;
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    taskSessionRef.current += 1;
    resetTextFlushRefsForTask(
      {
        activeTaskRef, taskSessionRef, titleDraftRef, noteDraftRef, titleDirtyRef, noteDirtyRef,
        inFlightTitleRef, inFlightNoteRef, latestFieldSaveSeqRef, debounceTimerRef,
      },
      activeTaskRef.current,
    );
  }, []);

  const scheduleTextAutosave = useCallback((): void => {
    if (readonly || autosavePausedRef.current) return;
    if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
    debounceTimerRef.current = setTimeout(() => {
      debounceTimerRef.current = null;
      flushPendingTextEdits();
    }, AUTOSAVE_DEBOUNCE_MS);
  }, [flushPendingTextEdits, readonly]);

  const resumeTextAutosave = useCallback((rescheduleIfDirty = false): void => {
    autosavePausedRef.current = false;
    if (rescheduleIfDirty && (titleDirtyRef.current || noteDirtyRef.current)) {
      scheduleTextAutosave();
    }
  }, [scheduleTextAutosave]);

  useEffect(() => {
    if (!task || !open) {
      if (!autosavePausedRef.current) flushPendingTextEdits();
      taskSessionRef.current += 1;
      activeTaskRef.current = null;
      if (!open) autosavePausedRef.current = false;
      return;
    }
    if (activeTaskRef.current?.id !== task.id) {
      // Always flush the outgoing task on switch, even if autosave was paused (e.g. delete confirm).
      flushPendingTextEdits();
      autosavePausedRef.current = false;
      taskSessionRef.current += 1;
      setSaveIndicator("idle");
      resetTextFlushRefsForTask(
        {
          activeTaskRef, taskSessionRef, titleDraftRef, noteDraftRef, titleDirtyRef, noteDirtyRef,
          inFlightTitleRef, inFlightNoteRef, latestFieldSaveSeqRef, debounceTimerRef,
        },
        task,
      );
    }
    activeTaskRef.current = task;
  }, [flushPendingTextEdits, open, setSaveIndicator, task]);

  useEffect(() => () => {
    if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
    if (savedFadeTimerRef.current) clearTimeout(savedFadeTimerRef.current);
  }, []);

  return {
    titleDraftRef, noteDraftRef, titleDirtyRef, noteDirtyRef, commitPatch,
    flushPendingTextEdits, flushPendingTextEditsBeforeClose, discardPendingTextEdits,
    pauseTextAutosave, resumeTextAutosave, scheduleTextAutosave,
  };
}
