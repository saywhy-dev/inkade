import {
  CORE_ENTITY_TYPES,
  PROJECT_STATUSES,
  WORKFLOW_STATE_CATEGORIES,
  type DocumentId,
  type DocumentSummary,
  type EntityLinkRecord,
  type ProjectId,
  type ProjectMilestoneId,
  type ProjectRecord,
  type ProjectStatus,
  type ProjectWithTaskStats,
  type TaskRecord,
  type WorkflowStateId,
  type WorkflowStateRecord,
} from "@inkade/core";
import type { MobileBadgeTone } from "../../components/native/index.ts";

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

export const PROJECT_STATUS_LIST: readonly ProjectStatus[] = [
  PROJECT_STATUSES.byKey.InProgress,
  PROJECT_STATUSES.byKey.Planned,
  PROJECT_STATUSES.byKey.Backlog,
  PROJECT_STATUSES.byKey.Paused,
  PROJECT_STATUSES.byKey.Completed,
  PROJECT_STATUSES.byKey.Canceled,
];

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

export function resolveProjectStatusBadgeTone(status: ProjectStatus): MobileBadgeTone {
  if (status === PROJECT_STATUSES.byKey.InProgress) return "accent";
  if (status === PROJECT_STATUSES.byKey.Completed) return "success";
  if (status === PROJECT_STATUSES.byKey.Paused) return "warning";
  return "default";
}

export function buildMilestoneTaskStatsMap(
  tasks: readonly TaskRecord[],
): ReadonlyMap<ProjectMilestoneId, { readonly total: number; readonly completed: number }> {
  const stats = new Map<ProjectMilestoneId, { total: number; completed: number }>();
  for (const task of tasks) {
    if (!task.milestoneId || task.trashedAt !== null) continue;
    const entry = stats.get(task.milestoneId) ?? { total: 0, completed: 0 };
    entry.total += 1;
    if (task.completedAt !== null || task.canceledAt !== null) {
      entry.completed += 1;
    }
    stats.set(task.milestoneId, entry);
  }
  return stats;
}

export function deriveProjectKeyPrefix(name: string): string {
  const letters = name.replace(/[^a-zA-Z0-9]/g, "").toUpperCase();
  if (letters.length >= 2 && /^[A-Z]/.test(letters)) {
    return letters.slice(0, 4);
  }
  return "PRJ";
}

function isProjectDocumentLink(link: EntityLinkRecord): boolean {
  return link.srcType === CORE_ENTITY_TYPES.byKey.Project && link.dstType === CORE_ENTITY_TYPES.byKey.Document && Boolean(link.dstId);
}

export function selectProjectRelatedDocuments(
  links: readonly EntityLinkRecord[],
  spaceArticles: readonly DocumentSummary[],
): {
  readonly relatedLinks: readonly EntityLinkRecord[];
  readonly relatedDocs: readonly DocumentSummary[];
  readonly bindableDocs: readonly DocumentSummary[];
} {
  const relatedLinks = links.filter(isProjectDocumentLink);
  const docsById = new Map<DocumentId, DocumentSummary>(
    spaceArticles.map((doc) => [doc.id, doc]),
  );
  const relatedIds = new Set<DocumentId>();
  const relatedDocs: DocumentSummary[] = [];
  for (const link of relatedLinks) {
    if (!link.dstId) continue;
    const docId = link.dstId as DocumentId;
    if (relatedIds.has(docId)) continue;
    relatedIds.add(docId);
    const doc = docsById.get(docId);
    if (doc && doc.trashedAt === null) relatedDocs.push(doc);
  }
  const bindableDocs = spaceArticles.filter(
    (doc) => doc.trashedAt === null && !relatedIds.has(doc.id),
  );
  return { relatedLinks, relatedDocs, bindableDocs };
}

function isProjectTaskCompleted(
  task: TaskRecord,
  workflowStatesById: ReadonlyMap<WorkflowStateId, WorkflowStateRecord>,
): boolean {
  if (task.completedAt !== null) return true;
  return workflowStatesById.get(task.statusId)?.category === WORKFLOW_STATE_CATEGORIES.byKey.Completed;
}

function isProjectTaskExcluded(
  task: TaskRecord,
  workflowStatesById: ReadonlyMap<WorkflowStateId, WorkflowStateRecord>,
): boolean {
  if (task.trashedAt !== null || task.canceledAt !== null) return true;
  return workflowStatesById.get(task.statusId)?.category === WORKFLOW_STATE_CATEGORIES.byKey.Canceled;
}

function hasServerTaskStats(
  project: ProjectRecord | ProjectWithTaskStats,
): project is ProjectWithTaskStats {
  return (
    "taskStats" in project &&
    project.taskStats !== undefined &&
    project.taskStats !== null &&
    typeof project.taskStats.totalTaskCount === "number" &&
    typeof project.taskStats.completedTaskCount === "number"
  );
}

/**
 * Computes read-only progress summaries per non-archived `ProjectRecord` across online and offline replica stores,
 * preferring authoritative `ProjectWithTaskStats.taskStats` whenever provided.
 */
export function buildProjectSummaryModels(
  projects: readonly (ProjectRecord | ProjectWithTaskStats)[],
  tasks: readonly TaskRecord[] = [],
  workflowStates: readonly WorkflowStateRecord[] = [],
): readonly ProjectSummaryCardModel[] {
  const needsFallbackStats = projects.some(
    (project) => project.archivedAt === null && !hasServerTaskStats(project),
  );
  const statsByProject = new Map<ProjectId, { total: number; completed: number }>();

  if (needsFallbackStats && tasks.length > 0) {
    const workflowStatesById = new Map<WorkflowStateId, WorkflowStateRecord>(
      workflowStates.map((state) => [state.id, state]),
    );
    for (const task of tasks) {
      if (!task.projectId || isProjectTaskExcluded(task, workflowStatesById)) continue;
      const entry = statsByProject.get(task.projectId) ?? { total: 0, completed: 0 };
      entry.total += 1;
      if (isProjectTaskCompleted(task, workflowStatesById)) {
        entry.completed += 1;
      }
      statsByProject.set(task.projectId, entry);
    }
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
      const counts = hasServerTaskStats(project)
        ? {
            total: project.taskStats.totalTaskCount,
            completed: project.taskStats.completedTaskCount,
          }
        : (statsByProject.get(project.id) ?? { total: 0, completed: 0 });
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
