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
} from "@inkade/client-runtime";
import { Button, Checkbox, cn, ConfirmActionDialog, Input } from "@inkade/ui";
import { ArrowDownIcon, ArrowUpIcon, ListCheckIcon, PencilIcon, PlusIcon, TrashIcon } from "@inkade/ui/icons";
import type React from "react";
import { useEffect, useMemo, useRef, useState } from "react";
import { isImeReactKeyEvent } from "../../../lib/shortcuts.ts";
import type { EntityActionSpec } from "../../shell/entity-actions.ts";
import { EntityMoreActionsMenu } from "../../shell/EntityContextMenu.tsx";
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
  deleting,
  reordering,
  onToggle,
  onSelect,
  onMove,
  onRename,
  onDelete,
  onStartRename,
  onCancelRename,
  renaming,
}: {
  readonly subtask: TaskRecord;
  readonly index: number;
  readonly totalCount: number;
  readonly readonly: boolean;
  readonly deleting: boolean;
  readonly reordering: boolean;
  readonly renaming: boolean;
  readonly onToggle: (sub: TaskRecord, nextCompleted: boolean) => void;
  readonly onSelect?: ((subtask: TaskRecord) => void) | undefined;
  readonly onMove: (index: number, delta: -1 | 1) => void;
  readonly onRename: (sub: TaskRecord, title: string) => void;
  readonly onDelete: (sub: TaskRecord) => void;
  readonly onStartRename: (sub: TaskRecord) => void;
  readonly onCancelRename: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const [titleDraft, setTitleDraft] = useState(subtask.title);
  const cancelingRenameRef = useRef(false);
  const done = isTaskCompleted(subtask);

  useEffect(() => {
    if (renaming) {
      cancelingRenameRef.current = false;
      setTitleDraft(subtask.title);
    }
  }, [renaming, subtask.title]);

  const commitRename = (): void => {
    const trimmed = titleDraft.trim();
    if (trimmed && trimmed !== subtask.title) onRename(subtask, trimmed);
    else {
      setTitleDraft(subtask.title);
      onCancelRename();
    }
  };

  const moreItems: EntityActionSpec[] = [];
  if (totalCount > 1) {
    moreItems.push(
      {
        kind: "item",
        id: "move-up",
        testId: `task-subtask-move-up-${subtask.id}`,
        label: t("tasks.subtaskMoveUp"),
        icon: <ArrowUpIcon className="size-3.5" />,
        disabled: index === 0 || reordering,
        onSelect: () => onMove(index, -1),
      },
      {
        kind: "item",
        id: "move-down",
        testId: `task-subtask-move-down-${subtask.id}`,
        label: t("tasks.subtaskMoveDown"),
        icon: <ArrowDownIcon className="size-3.5" />,
        disabled: index === totalCount - 1 || reordering,
        onSelect: () => onMove(index, 1),
      },
      { kind: "separator", id: "sep-danger" },
    );
  }
  moreItems.push({
    kind: "item",
    id: "delete",
    testId: `task-subtask-delete-${subtask.id}`,
    label: t("tasks.subtaskDelete"),
    icon: <TrashIcon className="size-3.5" />,
    variant: "destructive",
    disabled: deleting,
    onSelect: () => onDelete(subtask),
  });

  return (
    <div className="group relative flex items-center justify-between gap-1.5 rounded-md px-1.5 py-1 text-xs hover:bg-muted/40" data-testid={`task-subtask-row-${subtask.id}`}>
      <div className="flex min-w-0 flex-1 items-center gap-2">
        <Checkbox aria-label={t("tasks.toggleTaskAria", { title: subtask.title })} checked={done} disabled={readonly} onCheckedChange={(checked) => onToggle(subtask, Boolean(checked))} />
        {renaming ? (
          <Input
            aria-label={t("tasks.subtaskRename")}
            autoFocus
            data-testid={`task-subtask-rename-input-${subtask.id}`}
            onBlur={() => {
              if (cancelingRenameRef.current) {
                cancelingRenameRef.current = false;
                return;
              }
              commitRename();
            }}
            onChange={(e) => setTitleDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                if (isImeReactKeyEvent(e)) return;
                e.preventDefault();
                commitRename();
                return;
              }
              if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                cancelingRenameRef.current = true;
                setTitleDraft(subtask.title);
                onCancelRename();
              }
            }}
            size="xs"
            value={titleDraft}
          />
        ) : (
          <button className={cn("min-w-0 flex-1 cursor-pointer truncate text-left", done ? "text-muted-foreground line-through" : "text-foreground hover:underline")} onClick={() => onSelect?.(subtask)} type="button">
            {subtask.title || t("common.untitled")}
          </button>
        )}
      </div>
      {!readonly && !renaming ? (
        <div className="pointer-events-none absolute right-1 top-1/2 z-10 flex -translate-y-1/2 items-center gap-0.5 rounded-r-md bg-gradient-to-l from-background via-background/95 to-transparent pl-5 opacity-0 transition-opacity group-hover:pointer-events-auto group-hover:from-muted group-hover:via-muted/95 group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100 focus-within:pointer-events-auto focus-within:opacity-100 has-[[data-popup-open]]:pointer-events-auto has-[[data-popup-open]]:opacity-100 [@media(hover:none)]:pointer-events-auto [@media(hover:none)]:static [@media(hover:none)]:translate-y-0 [@media(hover:none)]:bg-none [@media(hover:none)]:pl-0 [@media(hover:none)]:opacity-100">
          <Button
            aria-label={t("tasks.subtaskRename")}
            data-testid={`task-subtask-rename-${subtask.id}`}
            onClick={() => {
              cancelingRenameRef.current = false;
              setTitleDraft(subtask.title);
              onStartRename(subtask);
            }}
            size="icon-xs"
            type="button"
            variant="ghost"
          >
            <PencilIcon className="size-3" />
          </Button>
          {totalCount > 1 ? (
            <EntityMoreActionsMenu
              items={moreItems}
              label={t("tasks.subtaskMoreActionsAria")}
              size="icon-xs"
              stopPropagation
              testId={`task-subtask-more-${subtask.id}`}
            />
          ) : (
            <Button
              aria-label={t("tasks.subtaskDelete")}
              className="text-muted-foreground hover:text-destructive-text"
              data-testid={`task-subtask-delete-${subtask.id}`}
              disabled={deleting}
              onClick={() => onDelete(subtask)}
              size="icon-xs"
              title={t("tasks.subtaskDelete")}
              type="button"
              variant="ghost"
            >
              <TrashIcon className="size-3" />
            </Button>
          )}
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
  const [renamingId, setRenamingId] = useState<TaskId | null>(null);
  const [pendingDeleteSubtask, setPendingDeleteSubtask] = useState<TaskRecord | null>(null);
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

  const handleRenameSubtask = (sub: TaskRecord, title: string): void => {
    setRenamingId(null);
    void localTaskMutations.update
      .mutateAsync({
        taskId: sub.id,
        patch: { title },
        baseVersion: sub.version,
      })
      .then((res) => { if (!res.mutationId) void subtasksQuery.refetch(); })
      .catch((err: unknown) => inkadeNotifier.error(t("tasks.detailSaveFailed"), err));
  };

  const handleDeleteSubtask = (sub: TaskRecord): Promise<void> =>
    localTaskMutations.remove
      .mutateAsync({ taskId: sub.id })
      .then(() => {
        setPendingDeleteSubtask(null);
        void subtasksQuery.refetch();
      })
      .catch((err: unknown) => {
        inkadeNotifier.error(t("tasks.deleteFailedToast"), err);
      });

  const handleMoveSubtask = (index: number, delta: -1 | 1): void => {
    const targetIdx = index + delta;
    const current = subtasks[index];
    if (!current || targetIdx < 0 || targetIdx >= subtasks.length) return;
    const prevKey = delta < 0 ? subtasks[targetIdx - 1]?.orderKey ?? null : subtasks[targetIdx]?.orderKey ?? null;
    const nextKey = delta < 0 ? subtasks[targetIdx]?.orderKey ?? null : subtasks[targetIdx + 1]?.orderKey ?? null;
    reorderMutation.mutate({ taskId: current.id, orderKey: createOrderKeyBetween(prevKey, nextKey), parentTaskId: task.id });
  };

  return (
    <>
    <div className="flex flex-col gap-2 border-t border-[var(--inkade-divider)] pt-3" data-testid="task-detail-subtasks">
      <div className="flex items-center gap-1.5 text-xs font-medium text-foreground">
        <ListCheckIcon className="size-3.5 text-muted-foreground" />
        <span>{t("tasks.subtasksTitle")}</span>
        <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
          {t("tasks.subtasksProgress", { done: doneCount, total: subtasks.length })}
        </span>
      </div>
      {subtasks.length > 0 ? (
        <div className="flex flex-col gap-1 border-l-2 border-border/70 pl-2.5">
          {subtasks.map((sub, idx) => (
            <SubtaskListRow
              deleting={localTaskMutations.remove.isPending}
              index={idx}
              key={sub.id}
              onCancelRename={() => setRenamingId(null)}
              onDelete={setPendingDeleteSubtask}
              onMove={handleMoveSubtask}
              onRename={handleRenameSubtask}
              onSelect={onSelectSubtask}
              onStartRename={(target) => setRenamingId(target.id)}
              onToggle={(target, next) => void localTaskMutations.complete.mutateAsync({ taskId: target.id, completed: next, baseVersion: target.version }).then((res) => { if (!res.mutationId) void subtasksQuery.refetch(); }).catch((err: unknown) => inkadeNotifier.error(t("tasks.toggleFailed"), err))}
              readonly={readonly}
              renaming={renamingId === sub.id}
              reordering={reorderMutation.isPending}
              subtask={sub}
              totalCount={subtasks.length}
            />
          ))}
        </div>
      ) : null}
      {!readonly ? (
        <form className="flex items-center gap-1.5" onSubmit={(e) => void handleAddSubtask(e)}>
          <Input aria-label={t("tasks.subtaskAddPlaceholder")} className="min-w-0 flex-1" data-testid="task-subtask-add-input" onChange={(e) => setNewSubtaskTitle(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && isImeReactKeyEvent(e)) e.preventDefault(); }} placeholder={t("tasks.subtaskAddPlaceholder")} size="xs" value={newSubtaskTitle} />
          <Button data-testid="task-subtask-add-btn" disabled={!newSubtaskTitle.trim()} loading={localTaskMutations.create.isPending} size="xs" type="submit" variant="secondary"><PlusIcon className="size-3" /><span>{t("tasks.quickAddSubmit")}</span></Button>
        </form>
      ) : null}
    </div>
      <ConfirmActionDialog
        confirmLabel={t("common.delete")}
        description={t("tasks.subtaskDeleteConfirmDesc")}
        destructive
        onConfirm={() => {
          if (!pendingDeleteSubtask || localTaskMutations.remove.isPending) return;
          void handleDeleteSubtask(pendingDeleteSubtask);
        }}
        onOpenChange={(nextOpen) => {
          if (!nextOpen && !localTaskMutations.remove.isPending) setPendingDeleteSubtask(null);
        }}
        open={pendingDeleteSubtask !== null}
        pending={localTaskMutations.remove.isPending}
        testId="task-subtask-delete-confirm"
        title={t("tasks.subtaskDelete")}
      />
    </>
  );
}
