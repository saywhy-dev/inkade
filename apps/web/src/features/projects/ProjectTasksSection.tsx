import { QUICK_CAPTURE_DESTINATIONS, QUICK_CAPTURE_INTENTS, TASK_PRIORITIES, type ProjectWithTaskStats, type TaskRecord, type WorkflowStateRecord } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  DEFAULT_INFINITE_TASKS_PAGE_SIZE,
  useInfiniteInkadeTasks,
  useInkadeWorkflowStates,
  useLocalFirstTaskMutations,
} from "@inkade/client-runtime";
import { Badge, Button, Card, Checkbox, cn, EmptyState, Skeleton, StatusDot } from "@inkade/ui";
import { ArrowUpRightIcon, CheckSquareIcon, FolderKanbanIcon, PlusIcon } from "@inkade/ui/icons";
import { type AnyRouter, useRouter } from "@tanstack/react-router";
import type React from "react";
import { useMemo } from "react";
import {
  getTaskPriorityLabelKey,
  getTaskPriorityStyle,
  getWorkflowStateCategoryStyle,
} from "../shared/task-presenters.ts";
import type { QuickCapturePrefill } from "../../components/quick-capture/quick-capture-types.ts";
import { getTodayDailyDate } from "../shell/dates.ts";
import { inkadeNotifier } from "../shell/notifier.ts";
import { useWorkspaceShellStore } from "../shell/workspace-shell-store.ts";
import { TaskComposer } from "../tasks/composer/TaskComposer.tsx";
import type { TaskComposerExpandPayload } from "../tasks/composer/useTaskComposerState.ts";
import { resolveProjectQuickTaskInput } from "./project-task-intent.ts";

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
          <Badge className={cn("gap-1 font-medium", wfStyle.pillClass)} size="sm" variant="outline">
            <StatusDot className={wfStyle.dotClass} size="xs" />
            <span>{workflowState.name}</span>
          </Badge>
        ) : null}
        {task.priority !== TASK_PRIORITIES.byKey.None ? (
          <Badge className={getTaskPriorityStyle(task.priority).pillClass} size="sm" variant="outline">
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

  const stateById = useMemo(
    () => new Map<string, WorkflowStateRecord>((workflowQuery.data ?? []).map((s) => [s.id, s])),
    [workflowQuery.data],
  );

  const handleQuickAdd = async (draft: {
    readonly rawText: string;
    readonly dismissedTokenIds: readonly string[];
    readonly descriptionMarkdown: string;
  }): Promise<void> => {
    try {
      await taskMutations.create.mutateAsync({
        input: resolveProjectQuickTaskInput({
          rawText: draft.rawText,
          referenceDate: getTodayDailyDate(),
          spaceId: project.spaceId,
          projectId: project.id,
          ...(draft.dismissedTokenIds.length > 0 ? { dismissedTokenIds: draft.dismissedTokenIds } : {}),
          ...(draft.descriptionMarkdown.trim() ? { descriptionMarkdown: draft.descriptionMarkdown } : {}),
        }),
      });
      inkadeNotifier.success(t("tasks.quickAddCreatedAnytimeToast"));
    } catch (err) {
      inkadeNotifier.error(t("tasks.quickAddCreateFailed"), err);
      throw err;
    }
  };

  const handleToggle = (task: TaskRecord): void => {
    void taskMutations.complete
      .mutateAsync({ taskId: task.id, completed: task.completedAt === null, baseVersion: task.version })
      .catch((err) => inkadeNotifier.error(t("tasks.toggleFailed"), err));
  };

  const stats = project.taskStats;
  return (
    <Card className="gap-3 p-4" data-testid="project-tasks-section">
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
        <TaskComposer
          contextChips={
            <span className="inline-flex h-8 items-center gap-1.5 rounded-[var(--radius-control)] border border-border/70 bg-muted/40 px-2 text-xs text-muted-foreground">
              <FolderKanbanIcon className="size-3.5" />
              <span className="max-w-40 truncate">{project.name}</span>
            </span>
          }
          contextDefaults={{ spaceId: project.spaceId, projectId: project.id }}
          inputTestId="project-task-quick-add"
          isPending={taskMutations.create.isPending}
          onExpandToQuickCapture={(payload: TaskComposerExpandPayload) => {
            const prefill: QuickCapturePrefill = {
              ...payload.prefill,
              spaceId: project.spaceId,
              projectId: project.id,
              ...(payload.prefill.scheduledDate ? {} : { unscheduled: true }),
            };
            useWorkspaceShellStore.getState().openQuickCapture(prefill);
          }}
          onSubmit={(payload) => handleQuickAdd(payload)}
          placeholder={t("projects.tasksQuickAddPlaceholder")}
          referenceDate={getTodayDailyDate()}
          variant="inline"
        />
      ) : null}

      {tasksQuery.isPending ? (
        <div aria-busy="true" className="flex flex-col gap-1.5">
          <Skeleton className="h-9 w-full rounded-lg" />
          <Skeleton className="h-9 w-full rounded-lg" />
        </div>
      ) : tasksQuery.tasks.length === 0 ? (
        <EmptyState
          actions={
            !readonly ? (
              <Button
                data-testid="project-tasks-empty-cta"
                onClick={() =>
                  useWorkspaceShellStore.getState().openQuickCapture({
                    intent: QUICK_CAPTURE_INTENTS.byKey.Task,
                    destination: QUICK_CAPTURE_DESTINATIONS.byKey.Space,
                    spaceId: project.spaceId,
                    projectId: project.id,
                  })
                }
                size="xs"
                type="button"
                variant="outline"
              >
                <PlusIcon className="size-3.5" />
                <span>{t("projects.newTaskCta")}</span>
              </Button>
            ) : null
          }
          className="rounded-lg px-3 py-5"
          density="compact"
          description={t("projects.tasksEmptyDesc")}
          icon={<CheckSquareIcon />}
          surface="dashed"
          testId="project-tasks-empty"
          title={t("projects.tasksEmptyTitle")}
        />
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
    </Card>
  );
}
