import { and, eq, inArray, isNotNull, sql } from "drizzle-orm";
import type { ProjectId, WorkspaceId } from "@inkade/core";
import { tasks, workflowStates } from "../../schema/sqlite.ts";
import { syncToPromise, type SqliteRepoContext } from "./helpers/index.ts";
import {
  buildEntityScopeConditions,
  type EntityScopePushdownFilter,
} from "./scope-pushdown.ts";
import { CORE_ENTITY_TYPES } from "@inkade/core";

export interface ListProjectTaskStatsOptions {
  readonly projectIds?: readonly ProjectId[] | undefined;
  readonly scope?: EntityScopePushdownFilter | undefined;
}

export interface ProjectTaskStatsRow {
  readonly projectId: ProjectId;
  readonly totalTaskCount: number;
  readonly completedTaskCount: number;
}

/**
 * SQL-only per-project task aggregation. Applies the exact same authorized scope pushdown as
 * task listing (workspace, spaces, tags, entity types, trust tiers, trashed) before grouping,
 * so callers never count a truncated sample or a task the principal cannot see.
 */
function listProjectTaskStatsSync(
  ctx: SqliteRepoContext,
  workspaceId: WorkspaceId,
  options?: ListProjectTaskStatsOptions,
): ProjectTaskStatsRow[] {
  if (options?.projectIds && options.projectIds.length === 0) return [];
  const conditions = buildEntityScopeConditions(
    workspaceId,
    ["task"],
    options?.scope,
    {
      workspaceCol: tasks.workspaceId,
      spaceIdCol: tasks.spaceId,
      fixedEntityType: CORE_ENTITY_TYPES.byKey.Task,
      entityIdCol: tasks.id,
      trashedAtCol: tasks.trashedAt,
      trustTierCol: tasks.trustTier,
    },
  );
  if (!conditions) return [];
  conditions.push(isNotNull(tasks.projectId));
  if (options?.projectIds) {
    conditions.push(inArray(tasks.projectId, [...options.projectIds]));
  }

  const rows = ctx.db
    .select({
      projectId: tasks.projectId,
      totalTaskCount: sql<number>`count(*)`,
      completedTaskCount: sql<number>`sum(CASE
        WHEN ${workflowStates.category} = 'completed'
          OR ${tasks.completedAt} IS NOT NULL
        THEN 1 ELSE 0 END)`,
    })
    .from(tasks)
    .innerJoin(
      workflowStates,
      and(eq(workflowStates.id, tasks.statusId), eq(workflowStates.workspaceId, workspaceId)),
    )
    .where(and(...conditions))
    .groupBy(tasks.projectId)
    .all();

  return rows
    .filter((row): row is typeof row & { readonly projectId: ProjectId } => row.projectId !== null)
    .map((row) => ({
      projectId: row.projectId,
      totalTaskCount: Number(row.totalTaskCount),
      completedTaskCount: Number(row.completedTaskCount),
    }));
}

export function listProjectTaskStats(
  ctx: SqliteRepoContext,
  workspaceId: WorkspaceId,
  options?: ListProjectTaskStatsOptions,
): Promise<readonly ProjectTaskStatsRow[]> {
  return syncToPromise(() => listProjectTaskStatsSync(ctx, workspaceId, options));
}
