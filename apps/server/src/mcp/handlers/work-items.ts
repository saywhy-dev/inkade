import { InkadeError, type InkadeToolArgsMap, type InkadeToolOutputMap } from "@inkade/core";
import type { ExecutionContext } from "../../application/execution-context.ts";
import type { InkadeServices } from "../../services/index.ts";
import type { Principal } from "../../types.ts";
import {
  projectMilestoneForMcp,
  projectProjectForMcp,
  projectTaskForMcp,
  projectThreadBindingForMcp,
} from "../projections-entities.ts";
import { resolveSpaceRefForMcp } from "../resolvers.ts";
import type { McpToolExecutionDeps, McpToolHandlerMap } from "./types.ts";

function requireArg<T>(value: T | null | undefined, message: string): T {
  if (value === undefined || value === null) {
    throw new InkadeError("VALIDATION_ERROR", message);
  }
  return value;
}

function stampAuditResource(
  ctx: ExecutionContext,
  spaceId: Principal["workspaceId"] | string,
  resource: string,
): void {
  if (!ctx.auditSink) return;
  ctx.auditSink.spaceId = spaceId as typeof ctx.auditSink.spaceId;
  ctx.auditSink.resource = resource;
}

function buildOptionalTaskFields(args: InkadeToolArgsMap["manage_task"]) {
  return {
    ...(args.priority !== undefined ? { priority: args.priority } : {}),
    ...(args.dueDate !== undefined ? { dueDate: args.dueDate } : {}),
    ...(args.scheduledDate !== undefined ? { scheduledDate: args.scheduledDate } : {}),
    ...(args.assigneeId !== undefined ? { assigneeId: args.assigneeId } : {}),
    ...(args.descriptionMarkdown !== undefined
      ? { descriptionMarkdown: args.descriptionMarkdown }
      : {}),
    ...(args.tags !== undefined ? { tags: [...args.tags] } : {}),
  };
}

async function handleManageTaskMutation(
  services: InkadeServices,
  principal: Principal,
  args: InkadeToolArgsMap["manage_task"],
  ctx: ExecutionContext,
): Promise<InkadeToolOutputMap["manage_task"]> {
  if (args.action === "create") {
    const spaceId = await resolveSpaceRefForMcp(
      services,
      principal,
      requireArg(args.spaceId, "spaceId is required when action is 'create'"),
    );
    const task = await services.task.createTask(
      principal,
      {
        spaceId,
        projectId: args.projectId,
        statusId: args.statusId,
        parentTaskId: args.parentTaskId,
        title: requireArg(args.title, "title is required when action is 'create'"),
        ...buildOptionalTaskFields(args),
      },
      ctx,
    );
    stampAuditResource(ctx, task.spaceId, `task:${task.id}`);
    return { action: "create", task: projectTaskForMcp(task, "detailed") };
  }
  const taskId = requireArg(args.taskId, `taskId is required when action is '${args.action}'`);
  const spaceId = args.spaceId ? await resolveSpaceRefForMcp(services, principal, args.spaceId) : undefined;
  const task = await services.task.updateTask(
    principal,
    taskId,
    {
      ...(spaceId !== undefined ? { spaceId } : {}),
      ...(args.projectId !== undefined ? { projectId: args.projectId } : {}),
      ...(args.statusId !== undefined ? { statusId: args.statusId } : {}),
      ...(args.parentTaskId !== undefined ? { parentTaskId: args.parentTaskId } : {}),
      ...(args.title !== undefined ? { title: args.title } : {}),
      ...buildOptionalTaskFields(args),
    },
    ctx,
  );
  stampAuditResource(ctx, task.spaceId, `task:${task.id}`);
  return { action: "update", task: projectTaskForMcp(task, "detailed") };
}

async function handleManageTask(
  services: InkadeServices,
  principal: Principal,
  args: InkadeToolArgsMap["manage_task"],
  ctx: ExecutionContext,
): Promise<InkadeToolOutputMap["manage_task"]> {
  if (args.action === "create" || args.action === "update") {
    return handleManageTaskMutation(services, principal, args, ctx);
  }
  const taskId = requireArg(args.taskId, `taskId is required when action is '${args.action}'`);
  switch (args.action) {
    case "get": {
      const task = await services.task.getTask(principal, taskId);
      return { action: "get", task: projectTaskForMcp(task, "detailed") };
    }
    case "delete": {
      const res = await services.task.deleteTask(principal, taskId, undefined, ctx);
      return { action: "delete", deleted: res.deleted };
    }
    case "complete": {
      const task = await services.task.completeTask(principal, taskId, true, undefined, ctx);
      const spawnedNextTask = task.spawnedNextTaskId
        ? await services.task.getTask(principal, task.spawnedNextTaskId).catch(() => null)
        : null;
      stampAuditResource(ctx, task.spaceId, `task:${task.id}`);
      return {
        action: "complete",
        task: projectTaskForMcp(task, "detailed"),
        ...(spawnedNextTask ? { spawnedNextTask: projectTaskForMcp(spawnedNextTask, "concise") } : {}),
      };
    }
    case "reorder": {
      const rawOrderKey = "orderKey" in args ? args.orderKey : undefined;
      const parentPatch = args.parentTaskId !== undefined ? { parentTaskId: args.parentTaskId } : {};
      const task =
        typeof rawOrderKey === "string" && rawOrderKey.length > 0
          ? await services.task.reorderTask(principal, taskId, { orderKey: rawOrderKey, ...parentPatch }, ctx)
          : await services.task.updateTask(principal, taskId, parentPatch, ctx);
      stampAuditResource(ctx, task.spaceId, `task:${task.id}`);
      return { action: "reorder", task: projectTaskForMcp(task, "detailed") };
    }
  }
}

async function handleManageProjectUpsert(
  services: InkadeServices,
  principal: Principal,
  args: InkadeToolArgsMap["manage_project"],
  ctx: ExecutionContext,
): Promise<InkadeToolOutputMap["manage_project"]> {
  if (args.action === "create") {
    const spaceId = await resolveSpaceRefForMcp(
      services,
      principal,
      requireArg(args.spaceId, "spaceId is required when action is 'create'"),
    );
    const project = await services.project.createProject(
      principal,
      {
        spaceId,
        name: requireArg(args.name, "name is required when action is 'create'"),
        ...(args.keyPrefix !== undefined ? { keyPrefix: args.keyPrefix } : {}),
        ...(args.status !== undefined ? { status: args.status } : {}),
        ...(args.descriptionDocId !== undefined ? { descriptionDocId: args.descriptionDocId } : {}),
        ...(args.guidanceDocId !== undefined ? { guidanceDocId: args.guidanceDocId } : {}),
        ...(args.summary !== undefined ? { summary: args.summary } : {}),
        ...(args.targetDate !== undefined ? { targetDate: args.targetDate } : {}),
      },
      ctx,
    );
    stampAuditResource(ctx, project.spaceId, `project:${project.id}`);
    return { action: "create", project: projectProjectForMcp(project, "detailed") };
  }
  const projectId = requireArg(args.projectId, "projectId is required when action is 'update'");
  const spaceId = args.spaceId ? await resolveSpaceRefForMcp(services, principal, args.spaceId) : undefined;
  const project = await services.project.updateProject(
    principal,
    projectId,
    {
      ...(spaceId !== undefined ? { spaceId } : {}),
      ...(args.name !== undefined ? { name: args.name } : {}),
      ...(args.status !== undefined ? { status: args.status } : {}),
      ...(args.descriptionDocId !== undefined ? { descriptionDocId: args.descriptionDocId } : {}),
      ...(args.guidanceDocId !== undefined ? { guidanceDocId: args.guidanceDocId } : {}),
      ...(args.summary !== undefined ? { summary: args.summary } : {}),
      ...(args.targetDate !== undefined ? { targetDate: args.targetDate } : {}),
      ...(args.expectedVersion !== undefined ? { expectedVersion: args.expectedVersion } : {}),
    },
    ctx,
  );
  stampAuditResource(ctx, project.spaceId, `project:${project.id}`);
  return { action: "update", project: projectProjectForMcp(project, "detailed") };
}

async function handleManageProject(
  services: InkadeServices,
  principal: Principal,
  args: InkadeToolArgsMap["manage_project"],
  ctx: ExecutionContext,
): Promise<InkadeToolOutputMap["manage_project"]> {
  if (args.action === "create" || args.action === "update") {
    return handleManageProjectUpsert(services, principal, args, ctx);
  }
  if (args.action === "delete_milestone") {
    const milestoneId = requireArg(args.milestoneId, "milestoneId is required when action is 'delete_milestone'");
    const res = await services.project.deleteMilestone(principal, milestoneId, ctx);
    return { action: "delete_milestone", deleted: res.deleted };
  }
  const projectId = requireArg(args.projectId, `projectId is required when action is '${args.action}'`);
  if (args.action === "get") {
    const [project, milestones] = await Promise.all([
      services.project.getProject(principal, projectId),
      services.project.listMilestones(principal, projectId),
    ]);
    return {
      action: "get",
      project: projectProjectForMcp(project, "detailed"),
      milestones: milestones.map((m) => projectMilestoneForMcp(m, "detailed")),
    };
  }
  if (args.action === "archive") {
    const project = await services.project.archiveProject(principal, projectId, ctx);
    stampAuditResource(ctx, project.spaceId, `project:${project.id}`);
    return { action: "archive", project: projectProjectForMcp(project, "detailed") };
  }
  const milestone = args.milestoneId
    ? await services.project.updateMilestone(
        principal,
        args.milestoneId,
        {
          ...(args.name !== undefined ? { name: args.name } : {}),
          ...(args.summary !== undefined ? { description: args.summary } : {}),
          ...(args.targetDate !== undefined ? { targetDate: args.targetDate } : {}),
          ...(args.completed !== undefined ? { completed: args.completed } : {}),
          ...(args.expectedVersion !== undefined ? { expectedVersion: args.expectedVersion } : {}),
        },
        ctx,
      )
    : await services.project.createMilestone(
        principal,
        projectId,
        {
          projectId,
          name: requireArg(args.name, "Milestone name is required"),
          ...(args.summary !== undefined ? { description: args.summary } : {}),
          ...(args.targetDate !== undefined ? { targetDate: args.targetDate } : {}),
        },
        ctx,
      );
  return { action: "upsert_milestone", milestone: projectMilestoneForMcp(milestone, "detailed") };
}

export function createWorkItemHandlers(
  deps: McpToolExecutionDeps,
): Pick<
  McpToolHandlerMap,
  "manage_task" | "delegate_task" | "cancel_task" | "manage_project"
> {
  const { services } = deps;

  return {
    manage_task: (principal, args, ctx) => handleManageTask(services, principal, args, ctx),

    delegate_task: async (principal, args, ctx) => {
      const result = await services.task.delegateToAgent(
        principal,
        args.taskId,
        {
          ...(args.bindingId !== undefined ? { bindingId: args.bindingId } : {}),
          ...(args.adeKind !== undefined ? { adeKind: args.adeKind } : {}),
          ...(args.externalThreadId !== undefined ? { externalThreadId: args.externalThreadId } : {}),
          ...(args.externalWorkspaceId !== undefined ? { externalWorkspaceId: args.externalWorkspaceId } : {}),
          ...(args.title !== undefined ? { title: args.title } : {}),
          ...(args.note !== undefined ? { prompt: args.note } : {}),
          ...(args.leaseDurationSec !== undefined ? { leaseDurationSec: args.leaseDurationSec } : {}),
          ...(args.expectedVersion !== undefined ? { expectedVersion: args.expectedVersion } : {}),
        },
        ctx,
      );
      stampAuditResource(ctx, result.task.spaceId, `task:${result.task.id}`);
      return {
        task: projectTaskForMcp(result.task, "detailed"),
        binding: projectThreadBindingForMcp(result.binding, "detailed"),
        assignment: { ...result.assignment },
      };
    },

    cancel_task: async (principal, args, ctx) => {
      const result = await services.task.cancelDelegate(
        principal,
        args.taskId,
        {
          ...(args.reason !== undefined ? { reason: args.reason } : {}),
          force: args.force,
          revertToPriorStatus: args.revertToPriorStatus,
          ...(args.expectedVersion !== undefined ? { expectedVersion: args.expectedVersion } : {}),
        },
        ctx,
      );
      stampAuditResource(ctx, result.task.spaceId, `task:${result.task.id}`);
      return {
        task: projectTaskForMcp(result.task, "detailed"),
        binding: result.binding ? projectThreadBindingForMcp(result.binding, "concise") : null,
        cancelState: result.cancelState,
      };
    },

    manage_project: (principal, args, ctx) => handleManageProject(services, principal, args, ctx),
  };
}
