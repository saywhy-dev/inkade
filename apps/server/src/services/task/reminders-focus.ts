import {
  AUDIT_PRINCIPAL_KINDS,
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
  type TaskReminderChannel,
  type TaskReminderId,
  type TaskReminderRecord,
  CORE_ENTITY_TYPES,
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

const TASK_REMINDER_CATCHUP_WINDOW_MS = 24 * 60 * 60 * 1000;

export interface ClaimDueRemindersInput {
  readonly asOfIso?: string | undefined;
  readonly catchupSinceIso?: string | undefined;
}

export interface ClaimedDueReminderDto {
  readonly id: string;
  readonly taskId: string;
  readonly taskTitle: string;
  readonly fireAt: string;
  readonly channel: TaskReminderChannel;
  readonly firedAt: string;
}

export async function claimDueRemindersOp(
  deps: TaskServiceDeps,
  principal: Principal,
  input: ClaimDueRemindersInput = {},
): Promise<{
  readonly reminders: readonly ClaimedDueReminderDto[];
  readonly mutatedSync: boolean;
}> {
  if (principal.kind !== AUDIT_PRINCIPAL_KINDS.byKey.User) {
    throw new InkadeError("FORBIDDEN", "Only human users can claim task reminders");
  }
  const asOfIso = input.asOfIso ?? new Date().toISOString();
  const catchupSinceIso =
    input.catchupSinceIso ??
    new Date(Date.parse(asOfIso) - TASK_REMINDER_CATCHUP_WINDOW_MS).toISOString();
  const { claimed, expiredCount } = await deps.kernel.withTx(() =>
    deps.kernel.work.claimDuePendingReminders(principal.workspaceId, asOfIso, catchupSinceIso),
  );
  const mutatedSync = claimed.length > 0 || expiredCount > 0;
  if (claimed.length === 0) return { reminders: [], mutatedSync };

  const allSpaces = await getAllWorkspaceSpaces(deps.kernel, principal.workspaceId);
  const reminders: ClaimedDueReminderDto[] = [];
  for (const reminder of claimed) {
    const task = await deps.kernel.work.getTaskById(principal.workspaceId, reminder.taskId);
    if (!task || task.trashedAt !== null) continue;
    if (
      !hasScopeAccess(
        principal.scope,
        "read",
        { entityType: CORE_ENTITY_TYPES.byKey.Task, spaceId: task.spaceId, tags: task.tags },
        allSpaces,
      )
    ) {
      continue;
    }
    reminders.push({
      id: reminder.id,
      taskId: reminder.taskId,
      taskTitle: task.title,
      fireAt: reminder.fireAt,
      channel: reminder.channel,
      firedAt: reminder.firedAt,
    });
  }
  return { reminders, mutatedSync };
}

export async function listRemindersOp(
  deps: TaskServiceDeps,
  principal: Principal,
  taskId: TaskId,
): Promise<readonly TaskReminderRecord[]> {
  await loadAuthorizedTask(
    deps.kernel,
    principal,
    taskId,
    "read",
  );
  return deps.kernel.work.listRemindersByTask(principal.workspaceId, taskId);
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
    deps.kernel,
    principal,
    taskId,
    "write",
  );
  return deps.kernel.withTx(() =>
    deps.kernel.work.createReminder(principal.workspaceId, taskId, parsed),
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
      deps.kernel,
      principal,
      taskId,
      "write",
    );
    const list = await deps.kernel.work.listRemindersByTask(
      principal.workspaceId,
      taskId,
    );
    if (!list.some((r) => r.id === reminderId)) {
      throw new InkadeError("NOT_FOUND", `Task reminder "${reminderId}" not found`);
    }
  } else {
    const allSpaces = await getAllWorkspaceSpaces(deps.kernel, principal.workspaceId);
    assertAdminPrincipal(principal, allSpaces);
  }
  await deps.kernel.withTx(() =>
    deps.kernel.work.deleteReminder(principal.workspaceId, reminderId),
  );
  return { deleted: true, id: reminderId };
}

export async function listFocusSessionsOp(
  deps: TaskServiceDeps,
  principal: Principal,
  taskId: TaskId,
): Promise<readonly FocusSessionRecord[]> {
  await loadAuthorizedTask(
    deps.kernel,
    principal,
    taskId,
    "read",
  );
  return deps.kernel.work.listFocusSessionsByTask(principal.workspaceId, taskId);
}

export async function listUserFocusSessionsOp(
  deps: TaskServiceDeps,
  principal: Principal,
  options?: { readonly activeOnly?: boolean | undefined; readonly limit?: number | undefined },
): Promise<readonly FocusSessionRecord[]> {
  if (principal.kind !== AUDIT_PRINCIPAL_KINDS.byKey.User) {
    throw new InkadeError("FORBIDDEN", "Only user principals own focus sessions");
  }
  const sessions = await deps.kernel.work.listFocusSessionsByUser(
    principal.workspaceId,
    principal.userId,
    options,
  );
  if (sessions.length === 0) return [];
  const allSpaces = await getAllWorkspaceSpaces(deps.kernel, principal.workspaceId);
  const visible: FocusSessionRecord[] = [];
  for (const session of sessions) {
    const task = await deps.kernel.work.getTaskById(principal.workspaceId, session.taskId);
    if (!task || task.trashedAt !== null) continue;
    if (
      hasScopeAccess(
        principal.scope,
        "read",
        { entityType: CORE_ENTITY_TYPES.byKey.Task, spaceId: task.spaceId, tags: task.tags, trustTier: task.trustTier },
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
  if (principal.kind !== AUDIT_PRINCIPAL_KINDS.byKey.User) {
    throw new InkadeError("FORBIDDEN", "Only human user principals can start focus sessions");
  }
  const parsed = createFocusSessionInputSchema.parse(rawInput);
  await loadAuthorizedTask(
    deps.kernel,
    principal,
    parsed.taskId,
    "read",
  );
  return deps.kernel.withTx(() =>
    deps.kernel.work.startFocusSession(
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
  if (principal.kind !== AUDIT_PRINCIPAL_KINDS.byKey.User) {
    throw new InkadeError("FORBIDDEN", "Only human user principals can complete focus sessions");
  }
  const existing = await deps.kernel.work.getFocusSessionById(
    principal.workspaceId,
    sessionId,
  );
  if (!existing || existing.userId !== principal.userId) {
    throw new InkadeError("NOT_FOUND", `Focus session "${sessionId}" not found`);
  }
  const parsed = completeFocusSessionInputSchema.parse(
    rawInput ?? { actualSeconds: 0, completed: true },
  );
  return deps.kernel.withTx(() =>
    deps.kernel.work.completeFocusSession(
      principal.workspaceId,
      sessionId,
      parsed,
    ),
  );
}
