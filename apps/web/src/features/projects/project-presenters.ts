import {
  computeProjectTaskStats as computeAuthoritativeProjectTaskStats,
  PROJECT_STATUSES,
  type ProjectRecord,
  type ProjectStatus,
  type TaskRecord,
} from "@inkade/core";
import { SEMANTIC_PALETTE } from "@inkade/ui";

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
    dotClass: SEMANTIC_PALETTE.slate.optionDotClass,
    badgeClass: SEMANTIC_PALETTE.slate.optionBadgeClass,
  },
  planned: {
    dotClass: SEMANTIC_PALETTE.blue.optionDotClass,
    badgeClass: SEMANTIC_PALETTE.blue.optionBadgeClass,
  },
  in_progress: {
    dotClass: SEMANTIC_PALETTE.indigo.optionDotClass,
    badgeClass: SEMANTIC_PALETTE.indigo.optionBadgeClass,
  },
  paused: {
    dotClass: SEMANTIC_PALETTE.amber.optionDotClass,
    badgeClass: SEMANTIC_PALETTE.amber.optionBadgeClass,
  },
  completed: {
    dotClass: SEMANTIC_PALETTE.emerald.optionDotClass,
    badgeClass: SEMANTIC_PALETTE.emerald.optionBadgeClass,
  },
  canceled: {
    dotClass: SEMANTIC_PALETTE.rose.optionDotClass,
    badgeClass: SEMANTIC_PALETTE.rose.optionBadgeClass,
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
