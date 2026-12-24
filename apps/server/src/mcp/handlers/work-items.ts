import {
  assertNever,
  InkadeError,
  type InkadeToolOutputMap,
  type InkadeToolStrictArgsMap,
} from "@inkade/core";
import type { ExecutionContext } from "../../application/execution-context.ts";
import type { InkadeServices } from "../../services/index.ts";
import {
  prepareQuickSyntaxCreateInput,
  type CreateTaskServiceInput,
  type PreparedQuickSyntaxCreate,
} from "../../services/task/mutations.ts";
import { canPrepareTaskCreate } from "../../services/task/types.ts";
import type { Principal } from "../../types.ts";
import {
  projectMilestoneForMcp,
  projectProjectForMcp,
  projectTaskForMcp,
  projectThreadBindingForMcp,
} from "../projections-entities.ts";
import { resolveSpaceRefForMcp } from "../resolvers.ts";
import type { McpToolExecutionDeps, McpToolHandlerMap } from "./types.ts";

function stampAuditResource(
  ctx: ExecutionContext,
  spaceId: Principal["workspaceId"] | string,
  resource: string,
): void {
  if (!ctx.auditSink) return;
  ctx.auditSink.spaceId = spaceId as typeof ctx.auditSink.spaceId;
  ctx.auditSink.resource = resource;
}

type TaskMutationFields = Pick<
  | Extract<InkadeToolStrictArgsMap["manage_task"], { readonly action: "create" }>
  | Extract<InkadeToolStrictArgsMap["manage_task"], { readonly action: "update" }>,
  | "priority"
  | "dueDate"
  | "scheduledDate"
  | "assigneeId"
  | "descriptionMarkdown"
  | "tags"
>;

function buildOptionalTaskFields(args: TaskMutationFields) {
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

export interface PreparedMcpManageTask {
  readonly preparedCreate?: PreparedQuickSyntaxCreate | undefined;
}

async function handleManageTask(
  services: InkadeServices,
  principal: Principal,
  args: InkadeToolStrictArgsMap["manage_task"],
  ctx: ExecutionContext,
  prepared?: PreparedMcpManageTask,
): Promise<InkadeToolOutputMap["manage_task"]> {
  switch (args.action) {
    case "get": {
      const task = await services.task.getTask(principal, args.taskId);
      return { action: "get", task: projectTaskForMcp(task, "detailed") };
    }
    case "create": {
      const spaceId = await resolveSpaceRefForMcp(services, principal, args.spaceId);
      const taskInput: CreateTaskServiceInput =
        prepared?.preparedCreate !== undefined
          ? { ...prepared.preparedCreate.input, spaceId }
          : {
              spaceId,
              projectId: args.projectId,
              statusId: args.statusId,
              parentTaskId: args.parentTaskId,
              title: args.title,
              ...buildOptionalTaskFields(args),
            };
      const task = await services.task.createTask(
        principal,
        taskInput,
        ctx,
        prepared?.preparedCreate?.scheduleSpanError !== undefined
          ? { scheduleSpanError: prepared.preparedCreate.scheduleSpanError }
          : undefined,
      );
      stampAuditResource(ctx, task.spaceId, `task:${task.id}`);
      return { action: "create", task: projectTaskForMcp(task, "detailed") };
    }
    case "update": {
      const spaceId = args.spaceId
        ? await resolveSpaceRefForMcp(services, principal, args.spaceId)
        : undefined;
      const task = await services.task.updateTask(
        principal,
        args.taskId,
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
    case "delete": {
      const res = await services.task.deleteTask(principal, args.taskId, undefined, ctx);
      return { action: "delete", deleted: res.deleted };
    }
    case "complete": {
      const task = await services.task.completeTask(
        principal,
        args.taskId,
        true,
        undefined,
        ctx,
      );
      const spawnedNextTask = task.spawnedNextTaskId
        ? await services.task.getTask(principal, task.spawnedNextTaskId).catch(() => null)
        : null;
      stampAuditResource(ctx, task.spaceId, `task:${task.id}`);
      return {
        action: "complete",
        task: projectTaskForMcp(task, "detailed"),
        ...(spawnedNextTask
          ? { spawnedNextTask: projectTaskForMcp(spawnedNextTask, "concise") }
          : {}),
      };
    }
    case "reorder": {
      const parentPatch =
        args.parentTaskId !== undefined ? { parentTaskId: args.parentTaskId } : {};
      const task = await services.task.updateTask(principal, args.taskId, parentPatch, ctx);
      stampAuditResource(ctx, task.spaceId, `task:${task.id}`);
      return { action: "reorder", task: projectTaskForMcp(task, "detailed") };
    }
    default:
      return assertNever(args, "manage_task");
  }
}

async function handleManageProject(
  services: InkadeServices,
  principal: Principal,
  args: InkadeToolStrictArgsMap["manage_project"],
  ctx: ExecutionContext,
): Promise<InkadeToolOutputMap["manage_project"]> {
  switch (args.action) {
    case "get": {
      const [project, milestones] = await Promise.all([
        services.project.getProject(principal, args.projectId),
        services.project.listMilestones(principal, args.projectId),
      ]);
      return {
        action: "get",
        project: projectProjectForMcp(project, "detailed"),
        milestones: milestones.map((m) => projectMilestoneForMcp(m, "detailed")),
      };
    }
    case "create": {
      const spaceId = await resolveSpaceRefForMcp(services, principal, args.spaceId);
      const project = await services.project.createProject(
        principal,
        {
          spaceId,
          name: args.name,
          ...(args.keyPrefix !== undefined ? { keyPrefix: args.keyPrefix } : {}),
          ...(args.status !== undefined ? { status: args.status } : {}),
          ...(args.descriptionDocId !== undefined
            ? { descriptionDocId: args.descriptionDocId }
            : {}),
          ...(args.guidanceDocId !== undefined ? { guidanceDocId: args.guidanceDocId } : {}),
          ...(args.summary !== undefined ? { summary: args.summary } : {}),
          ...(args.targetDate !== undefined ? { targetDate: args.targetDate } : {}),
        },
        ctx,
      );
      stampAuditResource(ctx, project.spaceId, `project:${project.id}`);
      return { action: "create", project: projectProjectForMcp(project, "detailed") };
    }
    case "update": {
      const spaceId = args.spaceId
        ? await resolveSpaceRefForMcp(services, principal, args.spaceId)
        : undefined;
      const project = await services.project.updateProject(
        principal,
        args.projectId,
        {
          ...(spaceId !== undefined ? { spaceId } : {}),
          ...(args.name !== undefined ? { name: args.name } : {}),
          ...(args.status !== undefined ? { status: args.status } : {}),
          ...(args.descriptionDocId !== undefined
            ? { descriptionDocId: args.descriptionDocId }
            : {}),
          ...(args.guidanceDocId !== undefined ? { guidanceDocId: args.guidanceDocId } : {}),
          ...(args.summary !== undefined ? { summary: args.summary } : {}),
          ...(args.targetDate !== undefined ? { targetDate: args.targetDate } : {}),
          ...(args.expectedVersion !== undefined
            ? { expectedVersion: args.expectedVersion }
            : {}),
        },
        ctx,
      );
      stampAuditResource(ctx, project.spaceId, `project:${project.id}`);
      return { action: "update", project: projectProjectForMcp(project, "detailed") };
    }
    case "archive": {
      const project = await services.project.archiveProject(principal, args.projectId, ctx);
      stampAuditResource(ctx, project.spaceId, `project:${project.id}`);
      return { action: "archive", project: projectProjectForMcp(project, "detailed") };
    }
    case "upsert_milestone": {
      if (args.milestoneId) {
        const milestone = await services.project.updateMilestone(
          principal,
          args.milestoneId,
          {
            ...(args.name !== undefined ? { name: args.name } : {}),
            ...(args.summary !== undefined ? { description: args.summary } : {}),
            ...(args.targetDate !== undefined ? { targetDate: args.targetDate } : {}),
            ...(args.completed !== undefined ? { completed: args.completed } : {}),
            ...(args.expectedVersion !== undefined
              ? { expectedVersion: args.expectedVersion }
              : {}),
          },
          ctx,
        );
        return { action: "upsert_milestone", milestone: projectMilestoneForMcp(milestone, "detailed") };
      }
      if (!args.name) {
        throw new InkadeError("VALIDATION_ERROR", "Milestone name is required");
      }
      const milestone = await services.project.createMilestone(
        principal,
        args.projectId,
        {
          projectId: args.projectId,
          name: args.name,
          ...(args.summary !== undefined ? { description: args.summary } : {}),
          ...(args.targetDate !== undefined ? { targetDate: args.targetDate } : {}),
        },
        ctx,
      );
      return { action: "upsert_milestone", milestone: projectMilestoneForMcp(milestone, "detailed") };
    }
    case "delete_milestone": {
      const res = await services.project.deleteMilestone(principal, args.milestoneId, ctx);
      return { action: "delete_milestone", deleted: res.deleted };
    }
    default:
      return assertNever(args, "manage_project");
  }
}

/**
 * Lock-free `prepare` + transactional `commit` split for `manage_task` so `@inkade/core/schedule-runtime`
 * (`chrono-node`) never loads inside SQLite `BEGIN IMMEDIATE` while task writes and principal audits
 * stay atomic (`openTx: true`). Uses immutable principal checks only (zero DB reads).
 */
export function createManageTaskSplitHandler(deps: McpToolExecutionDeps) {
  const { services } = deps;
  return {
    prepare: async (
      principal: Principal,
      args: InkadeToolStrictArgsMap["manage_task"],
    ): Promise<PreparedMcpManageTask> => {
      if (args.action !== "create" || !canPrepareTaskCreate(principal)) return {};
      const preparedCreate = await prepareQuickSyntaxCreateInput({
        projectId: args.projectId,
        statusId: args.statusId,
        parentTaskId: args.parentTaskId,
        title: args.title,
        ...buildOptionalTaskFields(args),
      });
      return { preparedCreate };
    },
    commit: (
      principal: Principal,
      args: InkadeToolStrictArgsMap["manage_task"],
      prepared: PreparedMcpManageTask,
      ctx: ExecutionContext,
    ): Promise<InkadeToolOutputMap["manage_task"]> =>
      handleManageTask(services, principal, args, ctx, prepared),
  };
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
