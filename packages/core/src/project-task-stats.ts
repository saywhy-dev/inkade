import type { ProjectRecord } from "./types/project.ts";
import type { TaskRecord } from "./types/task.ts";

/** Authoritative, database-aggregated task counts for a project within the caller's scope. */
export interface ProjectTaskStats {
  readonly totalTaskCount: number;
  readonly completedTaskCount: number;
}

/** Project record enriched by the server (or a complete offline replica) with authoritative stats. */
export interface ProjectWithTaskStats extends ProjectRecord {
  readonly taskStats: ProjectTaskStats;
}

export const EMPTY_PROJECT_TASK_STATS: ProjectTaskStats = Object.freeze({
  totalTaskCount: 0,
  completedTaskCount: 0,
});

/**
 * Counts non-trashed tasks and the completed subset from an already-authorized task collection.
 * Shared by the Web list presenter and the SDK offline replica fallback so both paths derive
 * stats from the same rule.
 */
export function computeProjectTaskStats(tasks: readonly TaskRecord[]): ProjectTaskStats {
  let totalTaskCount = 0;
  let completedTaskCount = 0;
  for (const task of tasks) {
    if (task.trashedAt !== null) continue;
    totalTaskCount += 1;
    if (task.completedAt !== null) completedTaskCount += 1;
  }
  return { totalTaskCount, completedTaskCount };
}
