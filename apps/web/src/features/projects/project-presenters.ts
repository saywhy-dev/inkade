import {
  computeProjectTaskStats as computeAuthoritativeProjectTaskStats,
  PROJECT_STATUSES,
  type ProjectRecord,
  type ProjectStatus,
  type TaskRecord,
} from "@inkade/core";

export const PROJECT_STATUS_ORDER: readonly ProjectStatus[] = [
  PROJECT_STATUSES.byKey.InProgress,
  PROJECT_STATUSES.byKey.Planned,
  PROJECT_STATUSES.byKey.Backlog,
  PROJECT_STATUSES.byKey.Paused,
  PROJECT_STATUSES.byKey.Completed,
  PROJECT_STATUSES.byKey.Canceled,
] as const;

export interface ProjectStatusStyleSpec {
  readonly dotClass: string;
  readonly badgeClass: string;
}

const PROJECT_STATUS_STYLES: Readonly<Record<ProjectStatus, ProjectStatusStyleSpec>> = {
  backlog: {
    dotClass: "bg-slate-400 dark:bg-slate-500",
    badgeClass: "bg-muted/70 text-muted-foreground",
  },
  planned: {
    dotClass: "bg-sky-500",
    badgeClass: "bg-sky-500/10 text-sky-700 dark:bg-sky-500/15 dark:text-sky-400",
  },
  in_progress: {
    dotClass: "bg-indigo-500",
    badgeClass: "bg-indigo-500/10 text-indigo-700 dark:bg-indigo-500/15 dark:text-indigo-400",
  },
  paused: {
    dotClass: "bg-amber-500",
    badgeClass: "bg-amber-500/10 text-amber-700 dark:bg-amber-500/15 dark:text-amber-400",
  },
  completed: {
    dotClass: "bg-emerald-500",
    badgeClass: "bg-emerald-500/10 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-400",
  },
  canceled: {
    dotClass: "bg-rose-400",
    badgeClass: "bg-rose-500/10 text-rose-700 dark:bg-rose-500/15 dark:text-rose-400",
  },
};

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

export function getProjectStatusLabelKey(status: ProjectStatus): ProjectStatusLabelKey {
  return PROJECT_STATUS_LABEL_KEYS[status];
}

export function getProjectStatusStyle(status: ProjectStatus): ProjectStatusStyleSpec {
  return PROJECT_STATUS_STYLES[status];
}

/** Generates a valid 2-8 uppercase A-Z0-9 keyPrefix suggestion from a project title. */
export function deriveProjectKeyPrefix(name: string): string {
  const letters = name
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "")
    .replace(/^[^A-Z]+/, "");
  if (letters.length >= 2) {
    return letters.slice(0, 4);
  }
  return letters.length === 1 ? `${letters}P` : "PRJ";
}

export interface ProjectTaskStats {
  readonly open: number;
  readonly completed: number;
  readonly total: number;
  readonly progressPercent: number;
}

export function computeProjectTaskStats(tasks: readonly TaskRecord[]): ProjectTaskStats {
  const { totalTaskCount: total, completedTaskCount: completed } =
    computeAuthoritativeProjectTaskStats(tasks);
  const open = total - completed;
  const progressPercent = total > 0 ? Math.round((completed / total) * 100) : 0;
  return { open, completed, total, progressPercent };
}

export function sortProjects<T extends ProjectRecord>(projects: readonly T[]): readonly T[] {
  const rank = new Map(PROJECT_STATUS_ORDER.map((status, idx) => [status, idx]));
  return [...projects].sort((a, b) => {
    const ra = rank.get(a.status) ?? 99;
    const rb = rank.get(b.status) ?? 99;
    if (ra !== rb) return ra - rb;
    if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
    return b.updatedAt.localeCompare(a.updatedAt);
  });
}
