import type { ProjectId, ProjectRecord, ProjectStatus, TaskRecord, WorkflowStateId, WorkflowStateRecord } from "@inkade/core";

export type ProjectStatusLabelKey =
  | "projects.statusBacklog"
  | "projects.statusPlanned"
  | "projects.statusInProgress"
  | "projects.statusPaused"
  | "projects.statusCompleted"
  | "projects.statusCanceled";

const PROJECT_STATUS_LABEL_KEYS: Readonly<Record<ProjectStatus, ProjectStatusLabelKey>> = {
  backlog: "projects.statusBacklog",
  planned: "projects.statusPlanned",
  in_progress: "projects.statusInProgress",
  paused: "projects.statusPaused",
  completed: "projects.statusCompleted",
  canceled: "projects.statusCanceled",
};

const PROJECT_STATUS_ORDER: Readonly<Record<ProjectStatus, number>> = {
  in_progress: 0,
  planned: 1,
  backlog: 2,
  paused: 3,
  completed: 4,
  canceled: 5,
};

export interface ProjectSummaryCardModel {
  readonly project: ProjectRecord;
  readonly statusLabelKey: ProjectStatusLabelKey;
  readonly totalTasks: number;
  readonly completedTasks: number;
  readonly openTasks: number;
  readonly completionPercent: number;
}

export function resolveProjectStatusLabelKey(status: ProjectStatus): ProjectStatusLabelKey {
  return PROJECT_STATUS_LABEL_KEYS[status];
}

function isProjectTaskCompleted(
  task: TaskRecord,
  workflowStatesById: ReadonlyMap<WorkflowStateId, WorkflowStateRecord>,
): boolean {
  if (task.completedAt !== null) return true;
  return workflowStatesById.get(task.statusId)?.category === "completed";
}

function isProjectTaskExcluded(
  task: TaskRecord,
  workflowStatesById: ReadonlyMap<WorkflowStateId, WorkflowStateRecord>,
): boolean {
  if (task.trashedAt !== null || task.canceledAt !== null) return true;
  return workflowStatesById.get(task.statusId)?.category === "canceled";
}

/**
 * Computes read-only progress summaries per non-archived `ProjectRecord` across online and offline replica stores.
 */
export function buildProjectSummaryModels(
  projects: readonly ProjectRecord[],
  tasks: readonly TaskRecord[],
  workflowStates: readonly WorkflowStateRecord[] = [],
): readonly ProjectSummaryCardModel[] {
  const workflowStatesById = new Map<WorkflowStateId, WorkflowStateRecord>(
    workflowStates.map((state) => [state.id, state]),
  );
  const statsByProject = new Map<ProjectId, { total: number; completed: number }>();

  for (const task of tasks) {
    if (!task.projectId || isProjectTaskExcluded(task, workflowStatesById)) continue;
    const entry = statsByProject.get(task.projectId) ?? { total: 0, completed: 0 };
    entry.total += 1;
    if (isProjectTaskCompleted(task, workflowStatesById)) {
      entry.completed += 1;
    }
    statsByProject.set(task.projectId, entry);
  }

  return projects
    .filter((project) => project.archivedAt === null)
    .slice()
    .sort((a, b) => {
      const statusCmp = PROJECT_STATUS_ORDER[a.status] - PROJECT_STATUS_ORDER[b.status];
      if (statusCmp !== 0) return statusCmp;
      if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
      return b.updatedAt.localeCompare(a.updatedAt);
    })
    .map((project) => {
      const counts = statsByProject.get(project.id) ?? { total: 0, completed: 0 };
      const openTasks = Math.max(0, counts.total - counts.completed);
      const completionPercent =
        counts.total > 0 ? Math.round((counts.completed / counts.total) * 100) : 0;
      return {
        project,
        statusLabelKey: resolveProjectStatusLabelKey(project.status),
        totalTasks: counts.total,
        completedTasks: counts.completed,
        openTasks,
        completionPercent,
      };
    });
}
