import {
  InkadeError,
  listTasksQuerySchema,
  type ListTasksQuery,
  type PaginatedTaskListResponse,
  type TaskId,
  type TaskRecord,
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
  const allSpaces = await getAllWorkspaceSpaces(deps.spaceRepo, principal.workspaceId);

  if (query.spaceId) {
    const spaceMap = resolveVisibleSpacesMap(allSpaces);
    if (!spaceMap.has(query.spaceId)) {
      throw new InkadeError("NOT_FOUND", `Space "${query.spaceId}" not found`);
    }
    assertScope(principal.scope, "read", {
      entityType: "task",
      spaceId: query.spaceId,
      ...(query.tag ? { tags: [query.tag] } : {}),
    }, allSpaces);
  }

  if (query.projectId) {
    await loadAuthorizedProject(
      {
        projectRepo: deps.projectRepo,
        spaceRepo: deps.spaceRepo,
        entityTagRepo: deps.entityTagRepo,
      },
      principal,
      query.projectId,
      "read",
    );
  }

  const pushdown = buildEntityScopePushdown(principal, allSpaces, "task", {
    includeTrashed: query.includeTrashed,
  });
  if (pushdown.isEmpty) {
    return { tasks: [], total: 0, hasMore: false, nextCursor: null };
  }

  return deps.taskRepo.listTasks(principal.workspaceId, {
    ...query,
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
    { taskRepo: deps.taskRepo, spaceRepo: deps.spaceRepo },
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
  const task = await deps.taskRepo.getTaskByKey(principal.workspaceId, normalizedKey);
  if (!task || task.trashedAt !== null) {
    throw new InkadeError("NOT_FOUND", `Task "${normalizedKey}" not found`);
  }
  const allSpaces = await getAllWorkspaceSpaces(deps.spaceRepo, principal.workspaceId);
  assertScope(
    principal.scope,
    "read",
    { entityType: "task", spaceId: task.spaceId, tags: task.tags },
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
    { taskRepo: deps.taskRepo, spaceRepo: deps.spaceRepo },
    principal,
    parentTaskId,
    "read",
  );
  const pushdown = buildEntityScopePushdown(principal, allSpaces, "task");
  if (pushdown.isEmpty) {
    return [];
  }
  return deps.taskRepo.listSubtasks(principal.workspaceId, parentTaskId, pushdown.filter);
}
