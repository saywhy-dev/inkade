import {
  computeProjectTaskStats,
  EMPTY_PROJECT_TASK_STATS,
  type ProjectId,
  type ProjectTaskStats,
  type ProjectWithTaskStats,
  type TaskRecord,
} from "@inkade/core";
import type { LocalReplicaStore } from "@inkade/sync-engine";
import {
  readReplicaProjects,
  type ReadReplicaProjectsParams,
} from "./replica-readers.ts";
import { readReplicaTasks } from "./replica-tasks.ts";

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
