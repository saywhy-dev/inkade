import {
  createOrderKeyBetween,
  isTaskCompleted,
  type TaskId,
  type TaskRecord,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  useInkadeTaskSubtasks,
  useLocalFirstTaskMutations,
  useReorderTaskMutation,
} from "@inkade/sdk/react";
import { Button, Checkbox, cn, Input } from "@inkade/ui";
import { ArrowDownIcon, ArrowUpIcon, ListCheckIcon, PlusIcon } from "@inkade/ui/icons";
import type React from "react";
import { useMemo, useState } from "react";
import { inkadeNotifier } from "../../shell/notifier.ts";

export type SubtaskId = TaskId;

export interface TaskDetailSubtasksSectionProps {
  readonly task: TaskRecord;
  readonly fallbackSubtasks?: readonly TaskRecord[] | undefined;
  readonly readonly: boolean;
  readonly onSelectSubtask?: ((subtask: TaskRecord) => void) | undefined;
}

function SubtaskListRow({
  subtask,
  index,
  totalCount,
  readonly,
  reordering,
  onToggle,
  onSelect,
  onMove,
}: {
  readonly subtask: TaskRecord;
  readonly index: number;
  readonly totalCount: number;
  readonly readonly: boolean;
  readonly reordering: boolean;
  readonly onToggle: (sub: TaskRecord, nextCompleted: boolean) => void;
  readonly onSelect?: ((subtask: TaskRecord) => void) | undefined;
  readonly onMove: (index: number, delta: -1 | 1) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const done = isTaskCompleted(subtask);
  return (
    <div className="flex items-center justify-between gap-1.5 rounded-md px-1.5 py-1 text-xs hover:bg-muted/40" data-testid={`task-subtask-row-${subtask.id}`}>
      <div className="flex min-w-0 flex-1 items-center gap-2">
        <Checkbox aria-label={t("tasks.toggleTaskAria", { title: subtask.title })} checked={done} disabled={readonly} onCheckedChange={(checked) => onToggle(subtask, Boolean(checked))} />
        <button className={cn("min-w-0 flex-1 cursor-pointer truncate text-left", done ? "text-muted-foreground line-through" : "text-foreground hover:underline")} onClick={() => onSelect?.(subtask)} type="button">
          {subtask.title || t("common.untitled")}
        </button>
      </div>
      {!readonly && totalCount > 1 ? (
        <div className="flex shrink-0 items-center gap-0.5">
          <Button aria-label={t("tasks.subtaskMoveUp")} disabled={index === 0 || reordering} onClick={() => onMove(index, -1)} size="icon-xs" type="button" variant="ghost"><ArrowUpIcon className="size-3" /></Button>
          <Button aria-label={t("tasks.subtaskMoveDown")} disabled={index === totalCount - 1 || reordering} onClick={() => onMove(index, 1)} size="icon-xs" type="button" variant="ghost"><ArrowDownIcon className="size-3" /></Button>
        </div>
      ) : null}
    </div>
  );
}

export function TaskDetailSubtasksSection({ task, fallbackSubtasks = [], readonly, onSelectSubtask }: TaskDetailSubtasksSectionProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const subtasksQuery = useInkadeTaskSubtasks(task.id);
  const localTaskMutations = useLocalFirstTaskMutations();
  const reorderMutation = useReorderTaskMutation({ onError: (err) => inkadeNotifier.error(t("tasks.detailSaveFailed"), err) });
  const [newSubtaskTitle, setNewSubtaskTitle] = useState("");
  const subtasks = useMemo(() => [...(subtasksQuery.data ?? fallbackSubtasks)].filter((s) => s.trashedAt === null).sort((a, b) => a.orderKey.localeCompare(b.orderKey)), [fallbackSubtasks, subtasksQuery.data]);
  const doneCount = subtasks.filter((sub) => isTaskCompleted(sub)).length;

  const handleAddSubtask = async (event: React.FormEvent): Promise<void> => {
    event.preventDefault();
    const trimmed = newSubtaskTitle.trim();
    if (!trimmed) return;
    try {
      const res = await localTaskMutations.create.mutateAsync({ input: { spaceId: task.spaceId, projectId: task.projectId, parentTaskId: task.id, title: trimmed, parseQuickSyntax: true } });
      setNewSubtaskTitle("");
      if (!res.mutationId) {
        void subtasksQuery.refetch();
      }
    } catch (err) {
      inkadeNotifier.error(t("tasks.quickAddCreateFailed"), err);
    }
  };

  const handleMoveSubtask = (index: number, delta: -1 | 1): void => {
    const targetIdx = index + delta;
    const current = subtasks[index];
    if (!current || targetIdx < 0 || targetIdx >= subtasks.length) return;
    const prevKey = delta < 0 ? subtasks[targetIdx - 1]?.orderKey ?? null : subtasks[targetIdx]?.orderKey ?? null;
    const nextKey = delta < 0 ? subtasks[targetIdx]?.orderKey ?? null : subtasks[targetIdx + 1]?.orderKey ?? null;
    reorderMutation.mutate({ taskId: current.id, orderKey: createOrderKeyBetween(prevKey, nextKey), parentTaskId: task.id });
  };

  return (
    <div className="flex flex-col gap-2" data-testid="task-detail-subtasks">
      <div className="flex items-center justify-between gap-2 text-xs font-medium text-muted-foreground">
        <span className="inline-flex items-center gap-1.5"><ListCheckIcon className="size-3.5" /><span>{t("tasks.subtasksProgress", { done: doneCount, total: subtasks.length })}</span></span>
      </div>
      {subtasks.length > 0 ? (
        <div className="flex flex-col gap-1 border-l-2 border-border/70 pl-2.5">
          {subtasks.map((sub, idx) => (
            <SubtaskListRow
              index={idx}
              key={sub.id}
              onMove={handleMoveSubtask}
              onSelect={onSelectSubtask}
              onToggle={(target, next) => void localTaskMutations.complete.mutateAsync({ taskId: target.id, completed: next, baseVersion: target.version }).then((res) => { if (!res.mutationId) void subtasksQuery.refetch(); }).catch((err: unknown) => inkadeNotifier.error(t("tasks.toggleFailed"), err))}
              readonly={readonly}
              reordering={reorderMutation.isPending}
              subtask={sub}
              totalCount={subtasks.length}
            />
          ))}
        </div>
      ) : null}
      {!readonly ? (
        <form className="flex items-center gap-1.5" onSubmit={(e) => void handleAddSubtask(e)}>
          <Input aria-label={t("tasks.subtaskAddPlaceholder")} className="min-w-0 flex-1" data-testid="task-subtask-add-input" onChange={(e) => setNewSubtaskTitle(e.target.value)} placeholder={t("tasks.subtaskAddPlaceholder")} size="xs" value={newSubtaskTitle} />
          <Button data-testid="task-subtask-add-btn" disabled={!newSubtaskTitle.trim()} loading={localTaskMutations.create.isPending} size="xs" type="submit" variant="secondary"><PlusIcon className="size-3" /><span>{t("tasks.quickAddSubmit")}</span></Button>
        </form>
      ) : null}
    </div>
  );
}
