import type { ProjectWithTaskStats, TaskRecord, WorkflowStateRecord } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  DEFAULT_INFINITE_TASKS_PAGE_SIZE,
  useInfiniteInkadeTasks,
  useInkadeWorkflowStates,
  useLocalFirstTaskMutations,
} from "@inkade/sdk/react";
import { Badge, Button, Checkbox, cn, Input } from "@inkade/ui";
import { ArrowUpRightIcon, PlusIcon } from "@inkade/ui/icons";
import { type AnyRouter, useRouter } from "@tanstack/react-router";
import type React from "react";
import { useMemo, useState } from "react";
import {
  getTaskPriorityLabelKey,
  getTaskPriorityStyle,
  getWorkflowStateCategoryStyle,
} from "../shared/task-presenters.ts";
import { getTodayDailyDate } from "../shell/dates.ts";
import { inkadeNotifier } from "../shell/notifier.ts";

export interface ProjectTasksSectionProps {
  readonly project: ProjectWithTaskStats;
  readonly readonly: boolean;
}

function ProjectTaskRow({
  task,
  workflowState,
  readonly,
  onToggle,
}: {
  readonly task: TaskRecord;
  readonly workflowState: WorkflowStateRecord | undefined;
  readonly readonly: boolean;
  readonly onToggle: (task: TaskRecord) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const done = task.completedAt !== null || task.canceledAt !== null;
  const wfStyle = getWorkflowStateCategoryStyle(workflowState?.category);

  return (
    <div
      className="flex items-center justify-between gap-2 rounded-lg border border-border/50 bg-background/70 px-3 py-2 text-xs"
      data-testid={`project-task-${task.id}`}
    >
      <div className="flex min-w-0 flex-1 items-center gap-2">
        <Checkbox
          aria-label={t("tasks.toggleTaskAria", { title: task.title })}
          checked={done}
          disabled={readonly}
          onCheckedChange={() => onToggle(task)}
        />
        {task.taskKey ? (
          <span className="shrink-0 font-mono text-[11px] text-muted-foreground">{task.taskKey}</span>
        ) : null}
        <span className={cn("min-w-0 flex-1 truncate font-medium", done && "text-muted-foreground line-through")}>
          {task.title}
        </span>
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        {workflowState ? (
          <span className={cn("inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium", wfStyle.pillClass)}>
            <span aria-hidden="true" className={cn("size-1.5 rounded-full", wfStyle.dotClass)} />
            <span>{workflowState.name}</span>
          </span>
        ) : null}
        {task.priority !== "none" ? (
          <Badge className={getTaskPriorityStyle(task.priority).pillClass} size="sm">
            {t(getTaskPriorityLabelKey(task.priority, true))}
          </Badge>
        ) : null}
        {task.dueDate ? (
          <span className="font-mono text-[11px] text-muted-foreground tabular-nums">{task.dueDate}</span>
        ) : null}
      </div>
    </div>
  );
}

export function ProjectTasksSection({
  project,
  readonly,
}: ProjectTasksSectionProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const router = useRouter({ warn: false }) as AnyRouter | null;
  const tasksQuery = useInfiniteInkadeTasks(
    { projectId: project.id, includeCompleted: true },
    { pageSize: DEFAULT_INFINITE_TASKS_PAGE_SIZE, keepPreviousData: false },
  );
  const workflowQuery = useInkadeWorkflowStates();
  const taskMutations = useLocalFirstTaskMutations();
  const [quickTitle, setQuickTitle] = useState("");

  const stateById = useMemo(
    () => new Map<string, WorkflowStateRecord>((workflowQuery.data ?? []).map((s) => [s.id, s])),
    [workflowQuery.data],
  );

  const handleQuickAdd = async (event: React.FormEvent): Promise<void> => {
    event.preventDefault();
    const trimmed = quickTitle.trim();
    if (!trimmed) return;
    try {
      await taskMutations.create.mutateAsync({
        input: {
          spaceId: project.spaceId,
          projectId: project.id,
          title: trimmed,
          parseQuickSyntax: true,
          referenceDate: getTodayDailyDate(),
        },
      });
      setQuickTitle("");
      inkadeNotifier.success(t("tasks.quickAddCreatedAnytimeToast"));
    } catch (err) {
      inkadeNotifier.error(t("tasks.quickAddCreateFailed"), err);
    }
  };

  const handleToggle = (task: TaskRecord): void => {
    void taskMutations.complete
      .mutateAsync({ taskId: task.id, completed: task.completedAt === null, baseVersion: task.version })
      .catch((err) => inkadeNotifier.error(t("tasks.toggleFailed"), err));
  };

  const stats = project.taskStats;
  return (
    <section className="flex flex-col gap-3 rounded-xl border border-border/70 bg-card p-4" data-testid="project-tasks-section">
      <div className="flex items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-sm font-semibold text-foreground">{t("projects.tasksSectionTitle")}</h2>
          <span className="font-mono text-xs text-muted-foreground tabular-nums" data-testid="project-tasks-authoritative-count">
            {t("projects.tasksCount", { completed: stats.completedTaskCount, total: stats.totalTaskCount })}
          </span>
          <span className="font-mono text-[11px] text-muted-foreground tabular-nums" data-testid="project-tasks-loaded-count">
            {t("projects.tasksLoadedCount", { loaded: tasksQuery.tasks.length, total: stats.totalTaskCount })}
          </span>
        </div>
        {router ? (
          <Button onClick={() => void router.navigate({ to: "/tasks", search: { project: project.id } })} size="xs" type="button" variant="ghost">
            <span>{t("projects.tasksOpenInCenter")}</span>
            <ArrowUpRightIcon className="size-3" />
          </Button>
        ) : null}
      </div>

      {!readonly ? (
        <form className="flex items-center gap-2" onSubmit={(e) => void handleQuickAdd(e)}>
          <Input aria-label={t("projects.tasksQuickAddPlaceholder")} className="min-w-0 flex-1" data-testid="project-task-quick-add" onChange={(e) => setQuickTitle(e.target.value)} placeholder={t("projects.tasksQuickAddPlaceholder")} size="sm" value={quickTitle} />
          <Button disabled={!quickTitle.trim()} loading={taskMutations.create.isPending} size="sm" type="submit" variant="secondary">
            <PlusIcon className="size-3.5" />
            <span>{t("tasks.quickAddSubmit")}</span>
          </Button>
        </form>
      ) : null}

      {tasksQuery.isPending ? (
        <p className="rounded-lg border border-dashed border-border/70 px-3 py-4 text-center text-xs text-muted-foreground">
          {t("common.loading")}
        </p>
      ) : tasksQuery.tasks.length === 0 ? (
        <p className="rounded-lg border border-dashed border-border/70 px-3 py-4 text-center text-xs text-muted-foreground">
          {t("tasks.emptyTitle")}
        </p>
      ) : (
        <div className="flex flex-col gap-1.5">
          {tasksQuery.tasks.map((task) => (
            <ProjectTaskRow key={task.id} onToggle={handleToggle} readonly={readonly} task={task} workflowState={stateById.get(task.statusId)} />
          ))}
        </div>
      )}

      {tasksQuery.hasNextPage ? (
        <Button
          data-testid="project-tasks-load-more"
          loading={tasksQuery.isFetchingNextPage}
          onClick={() => void tasksQuery.fetchNextPage()}
          size="sm"
          type="button"
          variant="secondary"
        >
          {t("projects.tasksLoadMore")}
        </Button>
      ) : null}
    </section>
  );
}
