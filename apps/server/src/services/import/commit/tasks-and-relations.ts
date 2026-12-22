import {
  ACTOR_TYPES,
  asDocumentId,
  asOutlineNodeId,
  asProjectId,
  asTaskId,
  CORE_ENTITY_TYPES,
  evaluateScopeAccess,
  InkadeError,
  isCustomEntityType,
  WORKFLOW_STATE_CATEGORIES,
  type EntityLinkRecord,
  type OpenEntityType,
  type ProjectRecord,
  type Space,
  type SpaceId,
  type TaskRecord,
  type WorkflowStateId,
  type WorkflowStateRecord,
} from "@inkade/core";
import { defineCommand } from "../../../application/command-contract.ts";
import { loadEntityTargetRecord, toLoadedScopeTarget } from "../../entity-target-auth.ts";
import {
  resolveUniqueProjectKeyPrefix,
  resolveUniqueProjectSlug,
} from "../../project-helpers.ts";
import { assertScope, hasScopeAccess } from "../../scope-guard.ts";
import { resolveTaskAuthorTrustTier } from "../../task/types.ts";
import { recordImportDiagnostic } from "../diagnostics.ts";
import type {
  ParsedImportProjectCandidate,
  ParsedImportRelationCandidate,
  ParsedImportTaskCandidate,
} from "../types.ts";
import type { ImportCommitContext } from "./context.ts";
import { projectManifestSpacesForPreflight } from "./space-tree.ts";

function resolveTargetSpaceWithFallback(
  ctx: ImportCommitContext,
  sourceSpaceId: string | null,
  spaces: readonly Space[],
): { readonly spaceId: SpaceId; readonly fellBackToRoot: boolean } {
  if (sourceSpaceId) {
    const mapped = ctx.importedSpaceIdBySourceId.get(sourceSpaceId);
    if (mapped && spaces.some((s) => s.id === mapped && s.archivedAt === null)) {
      return { spaceId: mapped, fellBackToRoot: false };
    }
    const direct = spaces.find((s) => s.id === sourceSpaceId && s.archivedAt === null);
    if (direct) return { spaceId: direct.id, fellBackToRoot: false };
    return { spaceId: ctx.rootSpace.id, fellBackToRoot: true };
  }
  return { spaceId: ctx.rootSpace.id, fellBackToRoot: false };
}

function resolveTargetSpaceId(
  ctx: ImportCommitContext,
  sourceSpaceId: string | null,
  spaces: readonly Space[],
): SpaceId {
  return resolveTargetSpaceWithFallback(ctx, sourceSpaceId, spaces).spaceId;
}

/**
 * Preflight scope authorization for `_inkade/tasks.json` so a restricted caller fails closed
 * before any space, blob, or document mutation begins.
 */
export function assertImportTasksPreflightScope(ctx: ImportCommitContext): void {
  const bundle = ctx.bundle.tasksBundle;
  if (!bundle) return;
  const projectedSpaces = projectManifestSpacesForPreflight(ctx);
  const authorTier =
    ctx.principal.actorType === ACTOR_TYPES.byKey.Agent
      ? "agent_authored"
      : resolveTaskAuthorTrustTier(ctx.principal);
  for (const project of bundle.projects) {
    const spaceId = resolveTargetSpaceId(ctx, project.sourceSpaceId, projectedSpaces);
    assertScope(
      ctx.principal.scope,
      "write",
      { entityType: "project", spaceId },
      projectedSpaces,
    );
  }
  for (const task of bundle.tasks) {
    const spaceId = resolveTargetSpaceId(ctx, task.sourceSpaceId, projectedSpaces);
    assertScope(
      ctx.principal.scope,
      "write",
      { entityType: "task", spaceId, tags: [...task.tags], trustTier: authorTier },
      projectedSpaces,
    );
  }
}

function orderTasksTopologically(
  tasks: readonly ParsedImportTaskCandidate[],
): readonly ParsedImportTaskCandidate[] {
  const byId = new Map(tasks.map((task) => [task.sourceId, task]));
  const ordered: ParsedImportTaskCandidate[] = [];
  const state = new Map<string, "visiting" | "done">();

  const visit = (task: ParsedImportTaskCandidate): void => {
    const status = state.get(task.sourceId);
    if (status === "done" || status === "visiting") return;
    state.set(task.sourceId, "visiting");
    if (task.sourceParentTaskId) {
      const parent = byId.get(task.sourceParentTaskId);
      if (parent) visit(parent);
    }
    state.set(task.sourceId, "done");
    ordered.push(task);
  };

  for (const task of tasks) visit(task);
  return ordered;
}

function resolveWorkflowStatusId(
  states: readonly WorkflowStateRecord[],
  rawStatusId: string | null,
  completedAt: string | null,
  canceledAt: string | null,
): WorkflowStateId | undefined {
  if (rawStatusId) {
    const exact = states.find((s) => s.id === rawStatusId);
    if (exact) return exact.id;
    const lower = rawStatusId.toLowerCase();
    const byName = states.find((s) => s.name.trim().toLowerCase() === lower);
    if (byName) return byName.id;
    if (lower === "todo" || lower === "unstarted") {
      return states.find((s) => s.category === WORKFLOW_STATE_CATEGORIES.byKey.Unstarted)?.id;
    }
    if (lower === "backlog") {
      return states.find((s) => s.category === WORKFLOW_STATE_CATEGORIES.byKey.Backlog)?.id;
    }
    if (lower === "in_progress" || lower === "active" || lower === "doing" || lower === "started") {
      return states.find((s) => s.category === WORKFLOW_STATE_CATEGORIES.byKey.Started)?.id;
    }
    if (lower === "done" || lower === "completed") {
      return states.find((s) => s.category === WORKFLOW_STATE_CATEGORIES.byKey.Completed)?.id;
    }
    if (lower === "canceled" || lower === "cancelled") {
      return states.find((s) => s.category === WORKFLOW_STATE_CATEGORIES.byKey.Canceled)?.id;
    }
  }
  if (completedAt) {
    return states.find((s) => s.category === WORKFLOW_STATE_CATEGORIES.byKey.Completed)?.id;
  }
  if (canceledAt) {
    return states.find((s) => s.category === WORKFLOW_STATE_CATEGORIES.byKey.Canceled)?.id;
  }
  return undefined;
}

function createProjectCommand(ctx: ImportCommitContext) {
  return defineCommand<
    { readonly candidate: ParsedImportProjectCandidate; readonly spaceId: SpaceId },
    undefined,
    ProjectRecord
  >({
    kind: "import.project.create",
    mutatesSync: true,
    auditAction: "import.project.create",
    pokeReason: "import.committed",
    auditTarget: ({ input }) => ({ spaceId: input.spaceId }),
    commit: async ({ kernel, principal, input }) => {
      const { candidate, spaceId } = input;
      assertScope(principal.scope, "write", { entityType: "project", spaceId }, ctx.allSpaces);
      const slug = await resolveUniqueProjectSlug(
        kernel,
        principal,
        candidate.name,
        candidate.slug,
      );
      const keyPrefix = await resolveUniqueProjectKeyPrefix(
        kernel,
        principal,
        candidate.name,
        candidate.keyPrefix,
      );
      const created = await kernel.work.createProject(principal.workspaceId, {
        spaceId,
        slug,
        keyPrefix,
        name: candidate.name,
        summary: candidate.summary,
        status: candidate.status,
        sortOrder: candidate.sortOrder,
        ...(candidate.icon ? { icon: candidate.icon } : {}),
        ...(candidate.color ? { color: candidate.color } : {}),
        ...(candidate.startDate ? { startDate: candidate.startDate } : {}),
        ...(candidate.targetDate ? { targetDate: candidate.targetDate } : {}),
        ...(candidate.properties ? { properties: candidate.properties } : {}),
      });
      if (candidate.archived) {
        return kernel.work.archiveProject(principal.workspaceId, created.id);
      }
      return created;
    },
  });
}

function createTaskCommand(
  ctx: ImportCommitContext,
  workflowStates: readonly WorkflowStateRecord[],
) {
  return defineCommand<
    {
      readonly candidate: ParsedImportTaskCandidate;
      readonly spaceId: SpaceId;
      readonly projectId: ReturnType<typeof asProjectId> | null;
      readonly parentTaskId: ReturnType<typeof asTaskId> | null;
    },
    undefined,
    TaskRecord
  >({
    kind: "import.task.create",
    mutatesSync: true,
    auditAction: "import.task.create",
    pokeReason: "import.committed",
    auditTarget: ({ input }) => ({ spaceId: input.spaceId }),
    commit: async ({ kernel, principal, input }) => {
      const { candidate, spaceId, projectId, parentTaskId } = input;
      const trustTier =
        principal.actorType === ACTOR_TYPES.byKey.Agent
          ? "agent_authored"
          : resolveTaskAuthorTrustTier(principal);
      assertScope(
        principal.scope,
        "write",
        { entityType: "task", spaceId, tags: [...candidate.tags], trustTier },
        ctx.allSpaces,
      );
      const statusId = resolveWorkflowStatusId(
        workflowStates,
        candidate.statusId,
        candidate.completedAt,
        candidate.canceledAt,
      );
      const created = await kernel.work.createTask(
        principal.workspaceId,
        {
          spaceId,
          projectId,
          parentTaskId,
          title: candidate.title,
          descriptionMarkdown: candidate.descriptionMarkdown,
          tags: [...candidate.tags],
          parseQuickSyntax: false,
          ...(statusId ? { statusId } : {}),
          ...(candidate.priority ? { priority: candidate.priority } : {}),
          ...(candidate.orderKey ? { orderKey: candidate.orderKey } : {}),
          ...(candidate.estimate !== undefined ? { estimate: candidate.estimate } : {}),
          ...(candidate.timezone ? { timezone: candidate.timezone } : {}),
          ...(candidate.scheduledDate ? { scheduledDate: candidate.scheduledDate } : {}),
          ...(candidate.scheduledEndDate ? { scheduledEndDate: candidate.scheduledEndDate } : {}),
          ...(candidate.scheduledSlot ? { scheduledSlot: candidate.scheduledSlot } : {}),
          ...(candidate.scheduledStartMin !== undefined
            ? { scheduledStartMin: candidate.scheduledStartMin }
            : {}),
          ...(candidate.durationMin !== undefined ? { durationMin: candidate.durationMin } : {}),
          ...(candidate.dueDate ? { dueDate: candidate.dueDate } : {}),
          ...(candidate.dueTimeMin !== undefined ? { dueTimeMin: candidate.dueTimeMin } : {}),
          ...(candidate.recurrenceRule ? { recurrenceRule: candidate.recurrenceRule } : {}),
          ...(candidate.recurrenceMode ? { recurrenceMode: candidate.recurrenceMode } : {}),
          ...(candidate.properties ? { properties: candidate.properties } : {}),
        },
        { trustTier },
      );
      if (candidate.trashedAt) {
        return kernel.work.updateTask(principal.workspaceId, created.id, { trashed: true });
      }
      return created;
    },
  });
}

interface ResolvedRelationEndpoint {
  readonly entityType: OpenEntityType;
  readonly entityId: string;
  readonly spaceId: SpaceId;
}

function mapSourceEntityId(
  ctx: ImportCommitContext,
  objectIdMap: ReadonlyMap<string, string> | null,
  entityType: OpenEntityType,
  rawId: string,
): { readonly mappedId: string; readonly wasMapped: boolean } {
  if (entityType === CORE_ENTITY_TYPES.byKey.Space) {
    const mapped = ctx.importedSpaceIdBySourceId.get(rawId);
    return { mappedId: mapped ?? rawId, wasMapped: mapped !== undefined };
  }
  if (entityType === CORE_ENTITY_TYPES.byKey.Document) {
    const mapped = ctx.importedDocIdBySourceId.get(rawId);
    return { mappedId: mapped ?? rawId, wasMapped: mapped !== undefined };
  }
  if (entityType === CORE_ENTITY_TYPES.byKey.OutlineNode) {
    const mapped = ctx.outlineNodeIdBySourceId.get(rawId);
    return { mappedId: mapped ?? rawId, wasMapped: mapped !== undefined };
  }
  if (entityType === CORE_ENTITY_TYPES.byKey.Project) {
    const mapped = ctx.importedProjectIdBySourceId.get(rawId);
    return { mappedId: mapped ?? rawId, wasMapped: mapped !== undefined };
  }
  if (entityType === CORE_ENTITY_TYPES.byKey.Task) {
    const mapped = ctx.importedTaskIdBySourceId.get(rawId);
    return { mappedId: mapped ?? rawId, wasMapped: mapped !== undefined };
  }
  if (isCustomEntityType(entityType)) {
    const mapped = objectIdMap?.get(rawId);
    return { mappedId: mapped ?? rawId, wasMapped: mapped !== undefined };
  }
  return { mappedId: rawId, wasMapped: false };
}

async function resolveRelationEndpoint(
  ctx: ImportCommitContext,
  objectIdMap: ReadonlyMap<string, string> | null,
  entityType: OpenEntityType,
  rawId: string,
  action: "read" | "write",
): Promise<ResolvedRelationEndpoint | null> {
  const { mappedId } = mapSourceEntityId(ctx, objectIdMap, entityType, rawId);
  if (entityType === CORE_ENTITY_TYPES.byKey.Space) {
    const space = ctx.allSpaces.find((s) => s.id === mappedId && s.archivedAt === null);
    if (!space) return null;
    const ok =
      evaluateScopeAccess(
        ctx.principal.scope,
        action,
        { entityType: "space", spaceId: space.id },
        ctx.allSpaces,
      ).allowed &&
      hasScopeAccess(
        ctx.principal.scope,
        action,
        { entityType: "entity_link", spaceId: space.id },
        ctx.allSpaces,
      );
    return ok ? { entityType, entityId: space.id, spaceId: space.id } : null;
  }

  let normalizedId = mappedId;
  if (entityType === CORE_ENTITY_TYPES.byKey.Document) {
    normalizedId = asDocumentId(mappedId);
  } else if (entityType === CORE_ENTITY_TYPES.byKey.OutlineNode) {
    normalizedId = asOutlineNodeId(mappedId);
  } else if (entityType === CORE_ENTITY_TYPES.byKey.Project) {
    normalizedId = asProjectId(mappedId);
  } else if (entityType === CORE_ENTITY_TYPES.byKey.Task) {
    normalizedId = asTaskId(mappedId);
  }

  try {
    const loaded = await loadEntityTargetRecord(
      ctx.deps.kernel,
      ctx.principal.workspaceId,
      { entityType, entityId: normalizedId },
      "links",
    );
    if (!loaded || loaded.trashed) return null;
    const scopeTarget = toLoadedScopeTarget(loaded);
    if (!hasScopeAccess(ctx.principal.scope, action, scopeTarget, ctx.allSpaces)) return null;
    if (
      !hasScopeAccess(
        ctx.principal.scope,
        action,
        { entityType: "entity_link", spaceId: loaded.spaceId, tags: loaded.tags },
        ctx.allSpaces,
      )
    ) {
      return null;
    }
    return { entityType, entityId: loaded.target.entityId, spaceId: loaded.spaceId };
  } catch (err) {
    if (err instanceof InkadeError) return null;
    throw err;
  }
}

function createRelationCommand(ctx: ImportCommitContext) {
  return defineCommand<
    {
      readonly candidate: ParsedImportRelationCandidate;
      readonly src: ResolvedRelationEndpoint;
      readonly dst: ResolvedRelationEndpoint | null;
    },
    undefined,
    EntityLinkRecord
  >({
    kind: "import.relation.create",
    mutatesSync: true,
    auditAction: "import.relation.create",
    pokeReason: "import.committed",
    auditTarget: ({ input }) => ({ spaceId: input.src.spaceId }),
    commit: async ({ kernel, principal, input }) => {
      const { candidate, src, dst } = input;
      assertScope(
        principal.scope,
        "write",
        { entityType: "entity_link", spaceId: src.spaceId },
        ctx.allSpaces,
      );
      return kernel.object.createLink(principal.workspaceId, {
        srcType: src.entityType,
        srcId: src.entityId,
        srcSpaceId: src.spaceId,
        dstType: dst ? dst.entityType : candidate.dstType,
        dstId: dst ? dst.entityId : null,
        dstSpaceId: dst ? dst.spaceId : null,
        ...(dst === null && candidate.dstUnresolvedKey
          ? { dstUnresolvedKey: candidate.dstUnresolvedKey }
          : {}),
        relationKind: candidate.relationKind,
        ...(candidate.anchor ? { anchor: candidate.anchor } : {}),
      });
    },
  });
}

function recordSkippedWarning(
  ctx: ImportCommitContext,
  entryPath: string,
  message: string,
): void {
  recordImportDiagnostic(ctx.manifestDiagnostics, ctx.warnings, {
    manifestPath: "_inkade/warnings.json",
    severity: "warning",
    code: "export_warning",
    entryPath,
    message,
  });
}

/**
 * Restores `_inkade/tasks.json` (projects before tasks with ID remapping) and
 * `_inkade/relations.json` (cross-entity links after all targets exist) through CommandPipeline.
 */
export async function commitImportedTasksAndRelations(
  ctx: ImportCommitContext,
  objectIdMap: ReadonlyMap<string, string> | null,
): Promise<{
  readonly restoredProjects: number;
  readonly restoredTasks: number;
  readonly restoredLinks: number;
}> {
  let restoredProjects = 0;
  let restoredTasks = 0;
  let restoredLinks = 0;

  const tasksBundle = ctx.bundle.tasksBundle;
  if (tasksBundle && (tasksBundle.projects.length > 0 || tasksBundle.tasks.length > 0)) {
    const projectCmd = createProjectCommand(ctx);
    for (const candidate of tasksBundle.projects) {
      const resolvedSpace = resolveTargetSpaceWithFallback(
        ctx,
        candidate.sourceSpaceId,
        ctx.allSpaces,
      );
      if (resolvedSpace.fellBackToRoot) {
        recordSkippedWarning(
          ctx,
          "_inkade/tasks.json",
          "Project referenced an unknown or archived space and was restored into the target root space.",
        );
      }
      const created = await ctx.commandPipeline.run(
        projectCmd,
        ctx.principal,
        { candidate, spaceId: resolvedSpace.spaceId },
        ctx.execCtx,
      );
      ctx.importedProjectIdBySourceId.set(candidate.sourceId, created.id);
      restoredProjects += 1;
    }

    const workflowStates = await ctx.deps.kernel.work.listWorkflowStates(ctx.principal.workspaceId);
    const taskCmd = createTaskCommand(ctx, workflowStates);
    for (const candidate of orderTasksTopologically(tasksBundle.tasks)) {
      const resolvedSpace = resolveTargetSpaceWithFallback(
        ctx,
        candidate.sourceSpaceId,
        ctx.allSpaces,
      );
      if (resolvedSpace.fellBackToRoot) {
        recordSkippedWarning(
          ctx,
          "_inkade/tasks.json",
          "Task referenced an unknown or archived space and was restored into the target root space.",
        );
      }
      const spaceId = resolvedSpace.spaceId;
      let projectId: ReturnType<typeof asProjectId> | null = null;
      if (candidate.sourceProjectId) {
        const mappedProject = ctx.importedProjectIdBySourceId.get(candidate.sourceProjectId);
        if (mappedProject) {
          projectId = mappedProject;
        } else {
          recordSkippedWarning(
            ctx,
            "_inkade/tasks.json",
            "Task referenced a project absent from this backup; restored without project link.",
          );
        }
      }
      let parentTaskId: ReturnType<typeof asTaskId> | null = null;
      if (candidate.sourceParentTaskId) {
        const mappedParent = ctx.importedTaskIdBySourceId.get(candidate.sourceParentTaskId);
        if (mappedParent) {
          parentTaskId = mappedParent;
        } else {
          recordSkippedWarning(
            ctx,
            "_inkade/tasks.json",
            "Task referenced a parent task absent from this backup; restored as top-level task.",
          );
        }
      }
      const created = await ctx.commandPipeline.run(
        taskCmd,
        ctx.principal,
        { candidate, spaceId, projectId, parentTaskId },
        ctx.execCtx,
      );
      ctx.importedTaskIdBySourceId.set(candidate.sourceId, created.id);
      restoredTasks += 1;
    }
  }

  const relations = ctx.bundle.relationsBundle;
  if (relations && relations.length > 0) {
    const relationCmd = createRelationCommand(ctx);
    for (const candidate of relations) {
      const src = await resolveRelationEndpoint(
        ctx,
        objectIdMap,
        candidate.srcType,
        candidate.srcId,
        "write",
      );
      if (!src) {
        recordSkippedWarning(
          ctx,
          "_inkade/relations.json",
          "Skipped relation link because its source endpoint is missing or outside the caller's scope.",
        );
        continue;
      }
      let dst: ResolvedRelationEndpoint | null = null;
      if (candidate.dstId) {
        dst = await resolveRelationEndpoint(
          ctx,
          objectIdMap,
          candidate.dstType,
          candidate.dstId,
          "read",
        );
        if (!dst && !candidate.dstUnresolvedKey) {
          recordSkippedWarning(
            ctx,
            "_inkade/relations.json",
            "Skipped relation link because its target endpoint is missing or outside the caller's scope.",
          );
          continue;
        }
      }
      await ctx.commandPipeline.run(
        relationCmd,
        ctx.principal,
        { candidate, src, dst },
        ctx.execCtx,
      );
      restoredLinks += 1;
    }
  }

  return { restoredProjects, restoredTasks, restoredLinks };
}
