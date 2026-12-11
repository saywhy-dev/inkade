import {
  completeFocusSessionInputSchema,
  createFocusSessionInputSchema,
  createTaskReminderInputSchema,
  InkadeError,
  type CompleteFocusSessionInput,
  type CreateFocusSessionInput,
  type CreateTaskReminderInput,
  type FocusSessionId,
  type FocusSessionRecord,
  type TaskId,
  type TaskReminderId,
  type TaskReminderRecord,
} from "@inkade/core";
import type { Principal } from "../../types.ts";
import {
  assertAdminPrincipal,
  assertNonEmptyWritePrincipal,
  getAllWorkspaceSpaces,
  hasScopeAccess,
  loadAuthorizedTask,
} from "../scope-guard.ts";
import type { TaskServiceDeps } from "./types.ts";

export async function listRemindersOp(
  deps: TaskServiceDeps,
  principal: Principal,
  taskId: TaskId,
): Promise<readonly TaskReminderRecord[]> {
  await loadAuthorizedTask(
    { taskRepo: deps.taskRepo, spaceRepo: deps.spaceRepo },
    principal,
    taskId,
    "read",
  );
  return deps.taskReminderRepo.listRemindersByTask(principal.workspaceId, taskId);
}

export async function createReminderOp(
  deps: TaskServiceDeps,
  principal: Principal,
  taskId: TaskId,
  rawInput: CreateTaskReminderInput,
): Promise<TaskReminderRecord> {
  assertNonEmptyWritePrincipal(principal, "create task reminder");
  const parsed = createTaskReminderInputSchema.parse({ ...rawInput, taskId });
  await loadAuthorizedTask(
    { taskRepo: deps.taskRepo, spaceRepo: deps.spaceRepo },
    principal,
    taskId,
    "write",
  );
  return deps.tx.runInTx(() =>
    deps.taskReminderRepo.createReminder(principal.workspaceId, taskId, parsed),
  );
}

export async function deleteReminderOp(
  deps: TaskServiceDeps,
  principal: Principal,
  reminderId: TaskReminderId,
  taskId?: TaskId,
): Promise<{ readonly deleted: true; readonly id: TaskReminderId }> {
  assertNonEmptyWritePrincipal(principal, "delete task reminder");
  if (taskId) {
    await loadAuthorizedTask(
      { taskRepo: deps.taskRepo, spaceRepo: deps.spaceRepo },
      principal,
      taskId,
      "write",
    );
    const list = await deps.taskReminderRepo.listRemindersByTask(
      principal.workspaceId,
      taskId,
    );
    if (!list.some((r) => r.id === reminderId)) {
      throw new InkadeError("NOT_FOUND", `Task reminder "${reminderId}" not found`);
    }
  } else {
    const allSpaces = await getAllWorkspaceSpaces(deps.spaceRepo, principal.workspaceId);
    assertAdminPrincipal(principal, allSpaces);
  }
  await deps.tx.runInTx(() =>
    deps.taskReminderRepo.deleteReminder(principal.workspaceId, reminderId),
  );
  return { deleted: true, id: reminderId };
}

export async function listFocusSessionsOp(
  deps: TaskServiceDeps,
  principal: Principal,
  taskId: TaskId,
): Promise<readonly FocusSessionRecord[]> {
  await loadAuthorizedTask(
    { taskRepo: deps.taskRepo, spaceRepo: deps.spaceRepo },
    principal,
    taskId,
    "read",
  );
  return deps.focusSessionRepo.listFocusSessionsByTask(principal.workspaceId, taskId);
}

export async function listUserFocusSessionsOp(
  deps: TaskServiceDeps,
  principal: Principal,
  options?: { readonly activeOnly?: boolean | undefined; readonly limit?: number | undefined },
): Promise<readonly FocusSessionRecord[]> {
  if (principal.kind !== "user") {
    throw new InkadeError("FORBIDDEN", "Only user principals own focus sessions");
  }
  const sessions = await deps.focusSessionRepo.listFocusSessionsByUser(
    principal.workspaceId,
    principal.userId,
    options,
  );
  if (sessions.length === 0) return [];
  const allSpaces = await getAllWorkspaceSpaces(deps.spaceRepo, principal.workspaceId);
  const visible: FocusSessionRecord[] = [];
  for (const session of sessions) {
    const task = await deps.taskRepo.getTaskById(principal.workspaceId, session.taskId);
    if (!task || task.trashedAt !== null) continue;
    if (
      hasScopeAccess(
        principal.scope,
        "read",
        { entityType: "task", spaceId: task.spaceId, tags: task.tags },
        allSpaces,
      )
    ) {
      visible.push(session);
    }
  }
  return visible;
}

export async function startFocusSessionOp(
  deps: TaskServiceDeps,
  principal: Principal,
  rawInput: CreateFocusSessionInput,
): Promise<FocusSessionRecord> {
  if (principal.kind !== "user") {
    throw new InkadeError("FORBIDDEN", "Only human user principals can start focus sessions");
  }
  const parsed = createFocusSessionInputSchema.parse(rawInput);
  await loadAuthorizedTask(
    { taskRepo: deps.taskRepo, spaceRepo: deps.spaceRepo },
    principal,
    parsed.taskId,
    "read",
  );
  return deps.tx.runInTx(() =>
    deps.focusSessionRepo.startFocusSession(
      principal.workspaceId,
      principal.userId,
      parsed,
    ),
  );
}

export async function completeFocusSessionOp(
  deps: TaskServiceDeps,
  principal: Principal,
  sessionId: FocusSessionId,
  rawInput?: CompleteFocusSessionInput,
): Promise<FocusSessionRecord> {
  if (principal.kind !== "user") {
    throw new InkadeError("FORBIDDEN", "Only human user principals can complete focus sessions");
  }
  const existing = await deps.focusSessionRepo.getFocusSessionById(
    principal.workspaceId,
    sessionId,
  );
  if (!existing || existing.userId !== principal.userId) {
    throw new InkadeError("NOT_FOUND", `Focus session "${sessionId}" not found`);
  }
  const parsed = completeFocusSessionInputSchema.parse(
    rawInput ?? { actualSeconds: 0, completed: true },
  );
  return deps.tx.runInTx(() =>
    deps.focusSessionRepo.completeFocusSession(
      principal.workspaceId,
      sessionId,
      parsed,
    ),
  );
}
