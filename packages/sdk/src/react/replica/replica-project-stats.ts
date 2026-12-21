import type { QueryClient } from "@tanstack/react-query";
import type {
  ProjectId,
  ProjectRecord,
  ProjectTaskStats,
  ProjectWithTaskStats,
  TaskRecord,
} from "@inkade/core";
import { computeProjectTaskStats, EMPTY_PROJECT_TASK_STATS } from "@inkade/core/pure";
import type { LocalReplicaStore } from "@inkade/sync-engine";
import { inkadeQueryKeys } from "../../query-keys.ts";
import {
  readReplicaProjects,
  type ReadReplicaProjectsParams,
} from "./replica-readers.ts";
import { readReplicaTasks } from "./replica-tasks.ts";

/** Enriches a plain `ProjectRecord` with cached taskStats (defaulting to empty counts). */
export function withPreservedProjectTaskStats(
  queryClient: QueryClient,
  project: ProjectRecord,
  fallback: ProjectTaskStats = EMPTY_PROJECT_TASK_STATS,
): ProjectWithTaskStats {
  const existing = queryClient.getQueryData<ProjectWithTaskStats>(
    inkadeQueryKeys.project(project.id),
  );
  return { ...project, taskStats: existing?.taskStats ?? fallback };
}

async function readReplicaTaskStatsByProjectId(
  replicaStore: LocalReplicaStore,
  projectIds?: readonly ProjectId[],
): Promise<Map<ProjectId, ProjectTaskStats>> {
  const tasks = await readReplicaTasks(replicaStore, { includeCompleted: true });
  const stats = new Map<ProjectId, ProjectTaskStats>();
  if (!tasks) return stats;
  const wanted = projectIds ? new Set<ProjectId>(projectIds) : null;
  const tasksByProject = new Map<ProjectId, TaskRecord[]>();
  for (const task of tasks) {
    if (!task.projectId) continue;
    if (wanted && !wanted.has(task.projectId)) continue;
    const group = tasksByProject.get(task.projectId) ?? [];
    group.push(task);
    tasksByProject.set(task.projectId, group);
  }
  for (const [projectId, projectTasks] of tasksByProject) {
    stats.set(projectId, computeProjectTaskStats(projectTasks));
  }
  return stats;
}

/** Reads a complete local project list and derives the same authoritative stats as the server. */
export async function readReplicaProjectsWithTaskStats(
  replicaStore: LocalReplicaStore,
  params: ReadReplicaProjectsParams = {},
): Promise<ProjectWithTaskStats[]> {
  const projects = await readReplicaProjects(replicaStore, params);
  if (projects.length === 0) return [];
  const statsByProjectId = await readReplicaTaskStatsByProjectId(
    replicaStore,
    projects.map((project) => project.id),
  );
  return projects.map((project) => ({
    ...project,
    taskStats: statsByProjectId.get(project.id) ?? EMPTY_PROJECT_TASK_STATS,
  }));
}

/** Reads one project from the local replica with its complete-task stats. */
export async function readReplicaProjectWithTaskStats(
  replicaStore: LocalReplicaStore,
  projectId: ProjectId,
): Promise<ProjectWithTaskStats | null> {
  const all = await readReplicaProjectsWithTaskStats(replicaStore, { includeArchived: true });
  return all.find((project) => project.id === projectId) ?? null;
}
