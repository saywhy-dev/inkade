import { safeDecodeUriComponent } from "@inkade/core";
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

function listTasks(
  state: MutableMobileSeedState,
  url: URL,
): MockJsonRouteResult {
  const includeCompleted = url.searchParams.get("includeCompleted") === "true";
  const includeTrashed = url.searchParams.get("includeTrashed") === "true";
  const projectId = url.searchParams.get("projectId");
  const spaceId = url.searchParams.get("spaceId");
  const filtered = state.tasks.filter((task) => {
    if (!includeTrashed && task.trashedAt !== null) return false;
    if (!includeCompleted && (task.completedAt !== null || task.canceledAt !== null)) return false;
    if (projectId && task.projectId !== projectId) return false;
    if (spaceId && task.spaceId !== spaceId) return false;
    return true;
  });
  const offset = parseNonNegativeInt(url.searchParams.get("offset"), 0);
  const limit = parseNonNegativeInt(url.searchParams.get("limit"), filtered.length);
  const slice = filtered.slice(offset, offset + limit);
  return {
    status: 200,
    payload: {
      tasks: slice,
      total: filtered.length,
      hasMore: offset + slice.length < filtered.length,
    },
  };
}

function readTask(
  state: MutableMobileSeedState,
  taskId: string,
): MockJsonRouteResult {
  if (state.deniedTaskIds.includes(taskId)) {
    return { status: 403, payload: { code: "FORBIDDEN", message: "Task access denied" } };
  }
  const task = state.tasks.find((item) => item.id === taskId);
  if (!task) {
    return { status: 404, payload: { code: "NOT_FOUND", message: "Task not found" } };
  }
  return { status: 200, payload: { task } };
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
  const updated = state.tasks.find((task) => task.id === taskId);
  return { status: 200, payload: { task: updated } };
}

/** Serves `/api/v1/tasks` list pagination plus single-task read/complete routes for mobile screen tests. */
export function handleMockTaskRoutes(
  state: MutableMobileSeedState,
  method: string,
  path: string,
  url: URL,
  body: Record<string, unknown>,
): MockJsonRouteResult | null {
  if (path === "/api/v1/tasks" && method === "GET") {
    return listTasks(state, url);
  }
  if (!path.startsWith("/api/v1/tasks/")) return null;
  const taskId = safeDecodeUriComponent(path.slice("/api/v1/tasks/".length));
  if (method === "GET") {
    return readTask(state, taskId);
  }
  if (method === "PATCH") {
    const existing = state.tasks.find((item) => item.id === taskId);
    if (!existing) {
      return { status: 404, payload: { code: "NOT_FOUND", message: "Task not found" } };
    }
    const updated = {
      ...existing,
      ...(typeof body.title === "string" ? { title: body.title } : {}),
      ...(typeof body.descriptionMarkdown === "string"
        ? { descriptionMarkdown: body.descriptionMarkdown }
        : {}),
      ...(typeof body.priority === "string" ? { priority: body.priority as typeof existing.priority } : {}),
      ...(typeof body.statusId === "string" ? { statusId: body.statusId as typeof existing.statusId } : {}),
      ...(body.scheduledDate === null || typeof body.scheduledDate === "string"
        ? { scheduledDate: body.scheduledDate }
        : {}),
      version: existing.version + 1,
      updatedAt: SEED_FIXED_ISO,
    };
    state.tasks = state.tasks.map((item) => (item.id === taskId ? updated : item));
    return { status: 200, payload: { task: updated } };
  }
  if (method === "DELETE") {
    const hard = url.searchParams.get("hard") === "true";
    if (hard) {
      state.tasks = state.tasks.filter((item) => item.id !== taskId);
    } else {
      state.tasks = state.tasks.map((item) =>
        item.id === taskId ? { ...item, trashedAt: SEED_FIXED_ISO, updatedAt: SEED_FIXED_ISO } : item,
      );
    }
    return { status: 200, payload: { deleted: true, id: taskId } };
  }
  if (method === "POST" && path.endsWith("/complete")) {
    return completeTask(state, safeDecodeUriComponent(path.slice("/api/v1/tasks/".length, -"/complete".length)), body);
  }
  return null;
}
