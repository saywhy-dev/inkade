import {
  asProjectId,
  asSpaceId,
  asTaskId,
  asWorkflowStateId,
  safeDecodeUriComponent,
  type TaskRecord,
} from "@inkade/core";
import { SEED_FIXED_ISO, type MutableMobileSeedState } from "./rn-mock-fixtures.ts";

export interface MockJsonRouteResult {
  readonly status: number;
  readonly payload: unknown;
}

function parseNonNegativeInt(raw: string | null, fallback: number): number {
  if (raw === null) return fallback;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? Math.max(0, parsed) : fallback;
}

/** Builds a complete `TaskRecord` from partial REST/Sync payload fields and stores it into seed state. */
export function buildMockTaskRecord(
  state: MutableMobileSeedState,
  taskId: string,
  payload: Record<string, unknown>,
  overridePriority?: TaskRecord["priority"],
): TaskRecord {
  const defaultStatusId = state.workflowStates[0]?.id ?? asWorkflowStateId("wfs_todo");
  const defaultSpaceId = state.spaces[0]?.id ?? asSpaceId("spc_inbox");
  const description = typeof payload.descriptionMarkdown === "string" ? payload.descriptionMarkdown : "";
  const priority =
    overridePriority ??
    (typeof payload.priority === "string" ? (payload.priority as TaskRecord["priority"]) : "none");
  return {
    id: asTaskId(taskId),
    workspaceId: state.whoami.workspaceId,
    spaceId: typeof payload.spaceId === "string" ? asSpaceId(payload.spaceId) : defaultSpaceId,
    projectId: typeof payload.projectId === "string" ? asProjectId(payload.projectId) : null,
    milestoneId: null,
    parentTaskId: typeof payload.parentTaskId === "string" ? asTaskId(payload.parentTaskId) : null,
    treeDepth: typeof payload.parentTaskId === "string" ? 1 : 0,
    sequenceNumber: state.tasks.length + 1,
    taskKey: `TSK-${state.tasks.length + 1}`,
    orderKey: String(state.tasks.length + 1).padStart(4, "0"),
    title: typeof payload.title === "string" ? payload.title : "Untitled task",
    descriptionMarkdown: description,
    descriptionText: description,
    statusId: typeof payload.statusId === "string" ? asWorkflowStateId(payload.statusId) : defaultStatusId,
    cancelRevertStatusId: null,
    priority,
    assigneeId: null,
    delegatedBindingId: null,
    reporterId: null,
    estimate: null,
    scheduledDate: typeof payload.scheduledDate === "string" ? payload.scheduledDate : null,
    scheduledSlot: null,
    scheduledStartMin: typeof payload.scheduledStartMin === "number" ? payload.scheduledStartMin : null,
    durationMin: typeof payload.durationMin === "number" ? payload.durationMin : null,
    dueDate: typeof payload.dueDate === "string" ? payload.dueDate : null,
    dueTimeMin: null,
    timezone: "UTC",
    recurrenceRule: null,
    recurrenceMode: "schedule",
    spawnedNextTaskId: null,
    sourceKind: "native",
    trustTier: "owner_authored",
    properties: null,
    tags: Array.isArray(payload.tags) ? (payload.tags as string[]) : [],
    version: 1,
    completedAt: null,
    canceledAt: null,
    trashedAt: null,
    createdAt: SEED_FIXED_ISO,
    updatedAt: SEED_FIXED_ISO,
  };
}

function parseCursorStart(raw: string | null): number {
  if (!raw) return 0;
  const parsed = Number.parseInt(raw.startsWith("cur_") ? raw.slice(4) : raw, 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
}

function listTasks(state: MutableMobileSeedState, url: URL): MockJsonRouteResult {
  const includeCompleted = url.searchParams.get("includeCompleted") === "true";
  const includeTrashed = url.searchParams.get("includeTrashed") === "true";
  const projectId = url.searchParams.get("projectId");
  const spaceId = url.searchParams.get("spaceId");
  const scheduledState = url.searchParams.get("scheduledState");
  const allowedSpaces =
    state.whoami.scope.spaceIds === "*" ? null : new Set<string>(state.whoami.scope.spaceIds);
  const filtered = state.tasks.filter((task) => {
    if (allowedSpaces && !allowedSpaces.has(task.spaceId)) return false;
    if (!includeTrashed && task.trashedAt !== null) return false;
    if (!includeCompleted && (task.completedAt !== null || task.canceledAt !== null)) return false;
    if (projectId && task.projectId !== projectId) return false;
    if (spaceId && task.spaceId !== spaceId) return false;
    if (scheduledState === "unscheduled" && task.scheduledDate !== null) return false;
    if (scheduledState === "scheduled" && task.scheduledDate === null) return false;
    return true;
  });
  const start = parseCursorStart(url.searchParams.get("cursor"));
  const limit = parseNonNegativeInt(url.searchParams.get("limit"), filtered.length);
  const slice = filtered.slice(start, start + limit);
  const next = start + slice.length;
  const hasMore = next < filtered.length;
  return {
    status: 200,
    payload: {
      tasks: slice,
      total: filtered.length,
      hasMore,
      nextCursor: hasMore ? `cur_${next}` : null,
    },
  };
}

function readTask(state: MutableMobileSeedState, taskId: string): MockJsonRouteResult {
  if (state.deniedTaskIds.includes(taskId)) {
    return { status: 403, payload: { code: "FORBIDDEN", message: "Task access denied" } };
  }
  const task = state.tasks.find((item) => item.id === taskId);
  if (!task) return { status: 404, payload: { code: "NOT_FOUND", message: "Task not found" } };
  return { status: 200, payload: { task } };
}

function patchTask(
  state: MutableMobileSeedState,
  taskId: string,
  body: Record<string, unknown>,
): MockJsonRouteResult {
  const existing = state.tasks.find((item) => item.id === taskId);
  if (!existing) return { status: 404, payload: { code: "NOT_FOUND", message: "Task not found" } };
  const updated: TaskRecord = {
    ...existing,
    ...(typeof body.title === "string" ? { title: body.title } : {}),
    ...(typeof body.descriptionMarkdown === "string"
      ? { descriptionMarkdown: body.descriptionMarkdown }
      : {}),
    ...(typeof body.priority === "string" ? { priority: body.priority as TaskRecord["priority"] } : {}),
    ...(typeof body.statusId === "string" ? { statusId: body.statusId as TaskRecord["statusId"] } : {}),
    ...(body.dueDate === null || typeof body.dueDate === "string" ? { dueDate: body.dueDate } : {}),
    ...(body.scheduledDate === null || typeof body.scheduledDate === "string"
      ? { scheduledDate: body.scheduledDate }
      : {}),
    ...(body.scheduledStartMin === null || typeof body.scheduledStartMin === "number"
      ? { scheduledStartMin: body.scheduledStartMin }
      : {}),
    ...(body.durationMin === null || typeof body.durationMin === "number"
      ? { durationMin: body.durationMin }
      : {}),
    ...(body.projectId === null || typeof body.projectId === "string"
      ? { projectId: body.projectId ? asProjectId(body.projectId) : null }
      : {}),
    ...(typeof body.spaceId === "string" ? { spaceId: asSpaceId(body.spaceId) } : {}),
    version: existing.version + 1,
    updatedAt: SEED_FIXED_ISO,
  };
  state.tasks = state.tasks.map((item) => (item.id === taskId ? updated : item));
  return { status: 200, payload: { task: updated } };
}

function completeTask(
  state: MutableMobileSeedState,
  taskId: string,
  body: Record<string, unknown>,
): MockJsonRouteResult {
  const completed = body.completed !== false;
  state.tasks = state.tasks.map((task) =>
    task.id === taskId ? { ...task, completedAt: completed ? SEED_FIXED_ISO : null } : task,
  );
  return { status: 200, payload: { task: state.tasks.find((task) => task.id === taskId) } };
}

function deleteTask(state: MutableMobileSeedState, taskId: string, hard: boolean): MockJsonRouteResult {
  state.tasks = hard
    ? state.tasks.filter((item) => item.id !== taskId)
    : state.tasks.map((item) =>
        item.id === taskId ? { ...item, trashedAt: SEED_FIXED_ISO, updatedAt: SEED_FIXED_ISO } : item,
      );
  return { status: 200, payload: { deleted: true, id: taskId } };
}

/** Serves `/api/v1/tasks` list pagination, creation, subtasks, and single-task read/patch/complete/delete routes. */
export function handleMockTaskRoutes(
  state: MutableMobileSeedState,
  method: string,
  path: string,
  url: URL,
  body: Record<string, unknown>,
): MockJsonRouteResult | null {
  if (path === "/api/v1/tasks" && method === "GET") return listTasks(state, url);
  if (path === "/api/v1/tasks" && method === "POST") {
    const created = buildMockTaskRecord(state, `tsk_mock_${state.tasks.length + 1}`, body);
    state.tasks = [...state.tasks, created];
    return { status: 201, payload: { task: created } };
  }
  if (!path.startsWith("/api/v1/tasks/")) return null;
  if (method === "GET" && path.endsWith("/subtasks")) {
    const parentId = safeDecodeUriComponent(path.slice("/api/v1/tasks/".length, -"/subtasks".length));
    const subtasks = state.tasks.filter((item) => item.parentTaskId === parentId && item.trashedAt === null);
    return { status: 200, payload: { subtasks } };
  }
  if (method === "POST" && path.endsWith("/complete")) {
    return completeTask(state, safeDecodeUriComponent(path.slice("/api/v1/tasks/".length, -"/complete".length)), body);
  }
  const taskId = safeDecodeUriComponent(path.slice("/api/v1/tasks/".length));
  if (method === "GET") return readTask(state, taskId);
  if (method === "PATCH") return patchTask(state, taskId, body);
  if (method === "DELETE") return deleteTask(state, taskId, url.searchParams.get("hard") === "true");
  return null;
}
