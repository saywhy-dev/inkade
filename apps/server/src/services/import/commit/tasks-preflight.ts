import {
  CORE_ENTITY_TYPES,
  createProjectInputSchema,
  createTaskInputSchema,
  IMPORT_CONFLICT_POLICIES,
  InkadeError,
  type SpaceId,
} from "@inkade/core";
import type { ParsedImportProjectCandidate } from "../types.ts";
import {
  resolveUniqueImportProjectKeyPrefix,
  resolveUniqueImportProjectSlug,
} from "../../project-helpers.ts";
import { assertScope, loadAuthorizedProject } from "../../scope-guard.ts";
import type { ImportCommitContext } from "./context.ts";
import { projectImportSpacesForPreflight, resolveProjectedImportSpace } from "./space-tree.ts";
import { resolveRestoredTaskTrustTier } from "./tasks-and-relations.ts";

function throwPreflightValidationError(
  label: string,
  issues: readonly { readonly path: readonly PropertyKey[]; readonly message: string }[],
): never {
  throw new InkadeError("VALIDATION_ERROR", `Invalid imported ${label} candidate`, {
    issues: issues.map((issue) => ({
      path: issue.path.map(String).join("."),
      message: issue.message,
    })),
  });
}

function resolveTargetSpaceId(
  ctx: ImportCommitContext,
  sourceSpaceId: string | null,
  spaces: ReadonlyArray<ImportCommitContext["rootSpace"]>,
  importedSpaceIdBySourceId: ReadonlyMap<string, SpaceId>,
): SpaceId {
  return resolveProjectedImportSpace(
    sourceSpaceId,
    spaces,
    importedSpaceIdBySourceId,
    ctx.rootSpace.id,
  ).spaceId;
}

async function assertImportProjectsPreflight(
  ctx: ImportCommitContext,
  projects: readonly ParsedImportProjectCandidate[],
  projectedSpaces: ReadonlyArray<ImportCommitContext["rootSpace"]>,
  importedSpaceIdBySourceId: ReadonlyMap<string, SpaceId>,
): Promise<void> {
  const takenSlugs = new Set<string>();
  const takenPrefixes = new Set<string>();
  const { kernel } = ctx.deps;
  for (const project of projects) {
    const spaceId = resolveTargetSpaceId(
      ctx,
      project.sourceSpaceId,
      projectedSpaces,
      importedSpaceIdBySourceId,
    );
    assertScope(
      ctx.principal.scope,
      "write",
      { entityType: CORE_ENTITY_TYPES.byKey.Project, spaceId },
      projectedSpaces,
    );
    const parsed = createProjectInputSchema.safeParse({
      spaceId,
      name: project.name,
      summary: project.summary,
      color: project.color ?? "indigo",
      status: project.status,
      sortOrder: project.sortOrder,
      ...(project.slug ? { slug: project.slug } : {}),
      ...(project.keyPrefix ? { keyPrefix: project.keyPrefix } : {}),
      ...(project.icon ? { icon: project.icon } : {}),
      ...(project.leadId ? { leadId: project.leadId } : {}),
      ...(project.descriptionDocId ? { descriptionDocId: project.descriptionDocId } : {}),
      ...(project.guidanceDocId ? { guidanceDocId: project.guidanceDocId } : {}),
      ...(project.startDate ? { startDate: project.startDate } : {}),
      ...(project.targetDate ? { targetDate: project.targetDate } : {}),
      ...(project.properties ? { properties: project.properties } : {}),
    });
    if (!parsed.success) throwPreflightValidationError("project", parsed.error.issues);

    const existing = project.slug
      ? await kernel.work.getProjectBySlug(ctx.principal.workspaceId, project.slug)
      : null;
    if (existing && ctx.policy === IMPORT_CONFLICT_POLICIES.byKey.Skip) {
      await loadAuthorizedProject(kernel, ctx.principal, existing.id, "read", {
        allSpaces: projectedSpaces,
      });
      continue;
    }
    if (existing && ctx.policy === IMPORT_CONFLICT_POLICIES.byKey.Overwrite) {
      await loadAuthorizedProject(kernel, ctx.principal, existing.id, "write", {
        allSpaces: projectedSpaces,
      });
      continue;
    }
    if (
      ctx.policy === IMPORT_CONFLICT_POLICIES.byKey.Skip &&
      project.slug !== undefined &&
      takenSlugs.has(project.slug)
    ) {
      continue;
    }
    if (
      ctx.policy === IMPORT_CONFLICT_POLICIES.byKey.Overwrite &&
      project.slug !== undefined &&
      takenSlugs.has(project.slug)
    ) {
      continue;
    }
    const slug = await resolveUniqueImportProjectSlug(
      kernel,
      ctx.principal,
      project.slug,
      project.name,
      takenSlugs,
    );
    const prefix = await resolveUniqueImportProjectKeyPrefix(
      kernel,
      ctx.principal,
      project.name,
      project.keyPrefix,
      takenPrefixes,
    );
    takenSlugs.add(slug);
    takenPrefixes.add(prefix);
  }
}

/** Preflight validation + scope authorization for `_inkade/tasks.json` projects and tasks. */
export async function assertImportTasksPreflightScope(
  ctx: ImportCommitContext,
  takenSpaceIds?: ReadonlySet<string>,
): Promise<void> {
  const bundle = ctx.bundle.tasksBundle;
  if (!bundle) return;
  const projection = projectImportSpacesForPreflight(ctx, takenSpaceIds);
  const projectedSpaces = projection.spaces;
  await assertImportProjectsPreflight(
    ctx,
    bundle.projects,
    projectedSpaces,
    projection.importedSpaceIdBySourceId,
  );
  for (const task of bundle.tasks) {
    const spaceId = resolveTargetSpaceId(
      ctx,
      task.sourceSpaceId,
      projectedSpaces,
      projection.importedSpaceIdBySourceId,
    );
    const parsedTask = createTaskInputSchema.safeParse({
      spaceId,
      title: task.title,
      descriptionMarkdown: task.descriptionMarkdown,
      tags: [...task.tags],
      parseQuickSyntax: false,
      ...(task.priority ? { priority: task.priority } : {}),
      ...(task.orderKey ? { orderKey: task.orderKey } : {}),
      ...(task.sourceKind ? { sourceKind: task.sourceKind } : {}),
      ...(task.assigneeId ? { assigneeId: task.assigneeId } : {}),
      ...(task.estimate !== undefined ? { estimate: task.estimate } : {}),
      ...(task.timezone ? { timezone: task.timezone } : {}),
      ...(task.scheduledDate ? { scheduledDate: task.scheduledDate } : {}),
      ...(task.scheduledEndDate ? { scheduledEndDate: task.scheduledEndDate } : {}),
      ...(task.scheduledSlot ? { scheduledSlot: task.scheduledSlot } : {}),
      ...(task.scheduledStartMin !== undefined ? { scheduledStartMin: task.scheduledStartMin } : {}),
      ...(task.durationMin !== undefined ? { durationMin: task.durationMin } : {}),
      ...(task.dueDate ? { dueDate: task.dueDate } : {}),
      ...(task.dueTimeMin !== undefined ? { dueTimeMin: task.dueTimeMin } : {}),
      ...(task.recurrenceRule ? { recurrenceRule: task.recurrenceRule } : {}),
      ...(task.recurrenceMode ? { recurrenceMode: task.recurrenceMode } : {}),
      ...(task.properties ? { properties: task.properties } : {}),
    });
    if (!parsedTask.success) throwPreflightValidationError("task", parsedTask.error.issues);
    const trustTier = resolveRestoredTaskTrustTier(ctx.principal, task.trustTier);
    assertScope(
      ctx.principal.scope,
      "write",
      { entityType: CORE_ENTITY_TYPES.byKey.Task, spaceId, tags: [...task.tags], trustTier },
      projectedSpaces,
    );
  }
}
