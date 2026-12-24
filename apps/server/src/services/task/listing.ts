import {
  InkadeError,
  listTasksQuerySchema,
  type ListTasksQuery,
  type PaginatedTaskListResponse,
  type TaskId,
  type TaskProjectionStats,
  type TaskRecord,
  CORE_ENTITY_TYPES,
} from "@inkade/core";
import type { Principal } from "../../types.ts";
import {
  assertScope,
  buildEntityScopePushdown,
  getAllWorkspaceSpaces,
  loadAuthorizedProject,
  loadAuthorizedTask,
} from "../scope-guard.ts";
import { resolveVisibleSpacesMap, type TaskServiceDeps } from "./types.ts";

export async function listTasksPageOp(
  deps: TaskServiceDeps,
  principal: Principal,
  rawQuery?: ListTasksQuery,
): Promise<PaginatedTaskListResponse> {
  const query = listTasksQuerySchema.parse(rawQuery ?? {});
  const allSpaces = await getAllWorkspaceSpaces(deps.kernel, principal.workspaceId);

  if (query.spaceId) {
    const spaceMap = resolveVisibleSpacesMap(allSpaces);
    if (!spaceMap.has(query.spaceId)) {
      throw new InkadeError("NOT_FOUND", `Space "${query.spaceId}" not found`);
    }
    assertScope(principal.scope, "read", {
      entityType: CORE_ENTITY_TYPES.byKey.Task,
      spaceId: query.spaceId,
      ...(query.tag ? { tags: [query.tag] } : {}),
    }, allSpaces);
  }

  if (query.projectId) {
    await loadAuthorizedProject(
      deps.kernel,
      principal,
      query.projectId,
      "read",
    );
  }

  const trashedOnly = query.trashedOnly === true;
  const includeTrashed = trashedOnly || (query.includeTrashed === true);
  const pushdown = buildEntityScopePushdown(principal, allSpaces, "task", {
    includeTrashed,
    ...(trashedOnly ? { trashedOnly: true } : {}),
  });
  if (pushdown.isEmpty) {
    return { tasks: [], total: 0, hasMore: false, nextCursor: null };
  }

  return deps.kernel.work.listTasks(principal.workspaceId, {
    ...query,
    includeTrashed,
    trashedOnly,
    scope: pushdown.filter,
  });
}

const EMPTY_TASK_STATS: TaskProjectionStats = {
  open: 0,
  completed: 0,
  total: 0,
  completionPercent: 0,
  today: 0,
  overdue: 0,
  anytime: 0,
  ade: 0,
};

export async function getTaskStatsOp(
  deps: TaskServiceDeps,
  principal: Principal,
  rawQuery?: ListTasksQuery,
): Promise<TaskProjectionStats> {
  const query = listTasksQuerySchema.parse(rawQuery ?? {});
  const allSpaces = await getAllWorkspaceSpaces(deps.kernel, principal.workspaceId);

  if (query.spaceId) {
    const spaceMap = resolveVisibleSpacesMap(allSpaces);
    if (!spaceMap.has(query.spaceId)) {
      throw new InkadeError("NOT_FOUND", `Space "${query.spaceId}" not found`);
    }
    assertScope(principal.scope, "read", {
      entityType: CORE_ENTITY_TYPES.byKey.Task,
      spaceId: query.spaceId,
      ...(query.tag ? { tags: [query.tag] } : {}),
    }, allSpaces);
  }

  if (query.projectId) {
    await loadAuthorizedProject(
      deps.kernel,
      principal,
      query.projectId,
      "read",
    );
  }

  const pushdown = buildEntityScopePushdown(principal, allSpaces, "task", {
    includeTrashed: false,
  });
  if (pushdown.isEmpty) {
    return EMPTY_TASK_STATS;
  }

  return deps.kernel.work.getTaskStats(principal.workspaceId, {
    ...query,
    includeTrashed: false,
    trashedOnly: false,
    scope: pushdown.filter,
  });
}

export async function listTasksOp(
  deps: TaskServiceDeps,
  principal: Principal,
  query?: ListTasksQuery,
): Promise<readonly TaskRecord[]> {
  const page = await listTasksPageOp(deps, principal, query);
  return page.tasks;
}

export async function getTaskOp(
  deps: TaskServiceDeps,
  principal: Principal,
  taskId: TaskId,
  options?: { readonly includeTrashed?: boolean | undefined },
): Promise<TaskRecord> {
  const { task } = await loadAuthorizedTask(
    deps.kernel,
    principal,
    taskId,
    "read",
    options?.includeTrashed ? { allowTrashed: true } : undefined,
  );
  return task;
}

export async function getTaskByKeyOp(
  deps: TaskServiceDeps,
  principal: Principal,
  taskKey: string,
): Promise<TaskRecord> {
  const normalizedKey = taskKey.trim().toUpperCase();
  const task = await deps.kernel.work.getTaskByKey(principal.workspaceId, normalizedKey);
  if (!task || task.trashedAt !== null) {
    throw new InkadeError("NOT_FOUND", `Task "${normalizedKey}" not found`);
  }
  const allSpaces = await getAllWorkspaceSpaces(deps.kernel, principal.workspaceId);
  assertScope(
    principal.scope,
    "read",
    { entityType: CORE_ENTITY_TYPES.byKey.Task, spaceId: task.spaceId, tags: task.tags, trustTier: task.trustTier },
    allSpaces,
    { hideUnseen: true },
  );
  return task;
}

export async function listSubtasksOp(
  deps: TaskServiceDeps,
  principal: Principal,
  parentTaskId: TaskId,
): Promise<readonly TaskRecord[]> {
  const { allSpaces } = await loadAuthorizedTask(
    deps.kernel,
    principal,
    parentTaskId,
    "read",
  );
  const pushdown = buildEntityScopePushdown(principal, allSpaces, "task");
  if (pushdown.isEmpty) {
    return [];
  }
  return deps.kernel.work.listSubtasks(principal.workspaceId, parentTaskId, pushdown.filter);
}
