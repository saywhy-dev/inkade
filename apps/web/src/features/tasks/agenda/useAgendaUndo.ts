import type { TaskId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { useCallback, useEffect, useRef, useState } from "react";
import type { TaskSchedulePatch } from "../schedule-presets.ts";

/** Bounded ledger size: enough to walk back a whole planning session. */
export const AGENDA_UNDO_STACK_LIMIT = 20;

export interface AgendaScheduleChange {
  readonly taskId: TaskId;
  readonly taskTitle: string;
  readonly previousPatch: TaskSchedulePatch;
  readonly nextPatch: TaskSchedulePatch;
}

export interface AgendaUndoNotice {
  readonly title: string;
  readonly onUndo: () => void;
}

export type AgendaUndoNotifier = (notice: AgendaUndoNotice) => void;

/**
 * Structural bridge onto `inkadeNotifier.withUndo` (or any toast engine with the
 * same shape) without importing the shell from this hook.
 */
export interface AgendaUndoToastSink {
  withUndo(options: { readonly title: string; readonly onUndo: () => void }): void;
}

export function createAgendaUndoNotifier(sink: AgendaUndoToastSink): AgendaUndoNotifier {
  return (notice) =>
    sink.withUndo({
      title: notice.title,
      onUndo: notice.onUndo,
    });
}

export interface UseAgendaUndoOptions {
  /** Persists `previousPatch` back onto `taskId` (every drag / resize / unschedule). */
  readonly onRestore: (taskId: TaskId, previousPatch: TaskSchedulePatch) => void | Promise<void>;
  readonly notify?: AgendaUndoNotifier | undefined;
  readonly limit?: number | undefined;
}

interface RecordAgendaScheduleChangeOptions {
  /** `false` records the change without a Toast (e.g. a silent batch move). */
  readonly notify?: boolean | undefined;
}

export interface AgendaUndoController {
  readonly canUndo: boolean;
  readonly undoCount: number;
  readonly recordScheduleChange: (
    change: AgendaScheduleChange,
    options?: RecordAgendaScheduleChangeOptions,
  ) => void;
  /** Pops the newest entry, replays `previousPatch`, and resolves with it. */
  readonly undoLast: () => Promise<AgendaScheduleChange | null>;
  readonly clear: () => void;
}

/**
 * Bounded (20 entry) schedule undo ledger. Every drag, resize, unschedule or
 * quick-reschedule pushes one entry and offers a Toast `Undo`; `Cmd/Ctrl+Z`
 * outside text inputs pops and restores the same ledger.
 *
 * The stack itself lives in a ref so keyboard handlers registered once always
 * read the live top of the stack, while `undoCount` keeps React in sync.
 */
export function useAgendaUndo({
  onRestore,
  notify,
  limit = AGENDA_UNDO_STACK_LIMIT,
}: UseAgendaUndoOptions): AgendaUndoController {
  const { t } = useInkadeTranslation();
  const stackRef = useRef<readonly AgendaScheduleChange[]>([]);
  const restoreRef = useRef(onRestore);
  const notifyRef = useRef<AgendaUndoNotifier | undefined>(notify);
  const [undoCount, setUndoCount] = useState(0);
  const boundedLimit = Math.max(1, Math.floor(limit));

  useEffect(() => {
    restoreRef.current = onRestore;
  }, [onRestore]);

  useEffect(() => {
    notifyRef.current = notify;
  }, [notify]);

  const undoLast = useCallback(async (): Promise<AgendaScheduleChange | null> => {
    const stack = stackRef.current;
    const change = stack[stack.length - 1];
    if (!change) return null;
    stackRef.current = stack.slice(0, -1);
    setUndoCount(stackRef.current.length);
    await restoreRef.current(change.taskId, change.previousPatch);
    return change;
  }, []);

  const recordScheduleChange = useCallback(
    (change: AgendaScheduleChange, options: RecordAgendaScheduleChangeOptions = {}): void => {
      const next = [...stackRef.current, change];
      stackRef.current = next.length > boundedLimit ? next.slice(next.length - boundedLimit) : next;
      setUndoCount(stackRef.current.length);
      if (options.notify === false) return;
      notifyRef.current?.({
        title: t("tasks.agendaUndoToast", { title: change.taskTitle }),
        onUndo: () => {
          void undoLast();
        },
      });
    },
    [boundedLimit, t, undoLast],
  );

  const clear = useCallback((): void => {
    stackRef.current = [];
    setUndoCount(0);
  }, []);

  return {
    canUndo: undoCount > 0,
    undoCount,
    recordScheduleChange,
    undoLast,
    clear,
  };
}
