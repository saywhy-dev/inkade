import {
  CORE_ENTITY_TYPES,
  evaluateScopeAccess,
  type DocumentId,
  type EntityLinkRecord,
  type ProjectRecord,
  type Space,
  type SpaceId,
  type TaskRecord,
} from "@inkade/core";
import type { InkadeDbKernel } from "@inkade/db";
import type { Principal } from "../../types.ts";
import { buildEntityScopePushdown, buildScopeFilter, type ScopedEntityPushdownFilter } from "../scope-guard.ts";

export const INKADE_TASKS_EXPORT_PATH = "_inkade/tasks.json" as const;
export const INKADE_RELATIONS_EXPORT_PATH = "_inkade/relations.json" as const;

const TASK_EXPORT_PAGE_SIZE = 200;
const LINK_EXPORT_LIMIT = 1000;

export interface TasksAndRelationsExportInput {
  readonly kernel: InkadeDbKernel;
  readonly principal: Principal;
  readonly allSpaces: readonly Space[];
  readonly documentPathBySourceId: Readonly<Record<string, string>>;
}

export interface TasksAndRelationsExportResult {
  readonly tasksManifestJson: string | null;
  readonly relationsManifestJson: string | null;
  readonly spaceIds: readonly SpaceId[];
  readonly taskCount: number;
  readonly projectCount: number;
  readonly linkCount: number;
}

function serializeProjectForExport(project: ProjectRecord): Record<string, unknown> {
  return {
    id: project.id,
    spaceId: project.spaceId,
    name: project.name,
    slug: project.slug,
    keyPrefix: project.keyPrefix,
    summary: project.summary,
    status: project.status,
    icon: project.icon,
    color: project.color,
    startDate: project.startDate,
    targetDate: project.targetDate,
    sortOrder: project.sortOrder,
    properties: project.properties,
    archivedAt: project.archivedAt,
  };
}

function serializeTaskForExport(task: TaskRecord): Record<string, unknown> {
  return {
    id: task.id,
    spaceId: task.spaceId,
    projectId: task.projectId,
    parentTaskId: task.parentTaskId,
    title: task.title,
    descriptionMarkdown: task.descriptionMarkdown,
    statusId: task.statusId,
    priority: task.priority,
    orderKey: task.orderKey,
    estimate: task.estimate,
    timezone: task.timezone,
    scheduledDate: task.scheduledDate,
    scheduledEndDate: task.scheduledEndDate,
    scheduledSlot: task.scheduledSlot,
    scheduledStartMin: task.scheduledStartMin,
    durationMin: task.durationMin,
    dueDate: task.dueDate,
    dueTimeMin: task.dueTimeMin,
    recurrenceRule: task.recurrenceRule,
    recurrenceMode: task.recurrenceMode,
    properties: task.properties,
    tags: task.tags,
    completedAt: task.completedAt,
    canceledAt: task.canceledAt,
    trashedAt: task.trashedAt,
  };
}

function serializeLinkForExport(link: EntityLinkRecord): Record<string, unknown> {
  return {
    id: link.id,
    srcType: link.srcType,
    srcId: link.srcId,
    srcSpaceId: link.srcSpaceId,
    dstType: link.dstType,
    dstId: link.dstId,
    dstSpaceId: link.dstSpaceId,
    dstUnresolvedKey: link.dstUnresolvedKey,
    relationKind: link.relationKind,
    anchor: link.anchor,
  };
}

async function listAuthorizedProjectsForExport(
  kernel: InkadeDbKernel,
  principal: Principal,
  allSpaces: readonly Space[],
): Promise<ProjectRecord[]> {
  const pushdown = buildEntityScopePushdown(principal, allSpaces, CORE_ENTITY_TYPES.byKey.Project);
  if (pushdown.isEmpty) return [];
  const rows = await kernel.work.listProjects(principal.workspaceId, {
    includeArchived: true,
    scope: pushdown.filter,
  });
  return rows.filter(
    (project) =>
      evaluateScopeAccess(
        principal.scope,
        "read",
        { entityType: "project", spaceId: project.spaceId },
        allSpaces,
      ).allowed,
  );
}

async function listAuthorizedTasksForExport(
  kernel: InkadeDbKernel,
  principal: Principal,
  allSpaces: readonly Space[],
): Promise<TaskRecord[]> {
  const pushdown = buildEntityScopePushdown(principal, allSpaces, CORE_ENTITY_TYPES.byKey.Task);
  if (pushdown.isEmpty) return [];
  const out: TaskRecord[] = [];
  const seen = new Set<string>();
  let cursor: string | undefined;
  for (let page = 0; page < 500; page += 1) {
    const res = await kernel.work.listTasks(principal.workspaceId, {
      includeCompleted: true,
      includeTrashed: false,
      limit: TASK_EXPORT_PAGE_SIZE,
      ...(cursor ? { cursor } : {}),
      scope: pushdown.filter,
    });
    for (const task of res.tasks) {
      if (seen.has(task.id)) continue;
      const allowed = evaluateScopeAccess(
        principal.scope,
        "read",
        {
          entityType: "task",
          spaceId: task.spaceId,
          tags: task.tags,
          ...(task.trustTier !== undefined ? { trustTier: task.trustTier } : {}),
        },
        allSpaces,
      ).allowed;
      if (!allowed) continue;
      seen.add(task.id);
      out.push(task);
    }
    if (!res.nextCursor || res.tasks.length === 0) break;
    cursor = res.nextCursor;
  }
  return out;
}

/**
 * Exports authorized projects, tasks, and entity relations into `_inkade/tasks.json` and
 * `_inkade/relations.json` with fail-closed SQL Scope Pushdown so full workspace ZIP backups
 * round-trip cleanly into an isolated empty database without dropping tasks or backlinks.
 */
export async function buildWorkspaceTasksAndRelationsExport(
  input: TasksAndRelationsExportInput,
): Promise<TasksAndRelationsExportResult> {
  const { kernel, principal, allSpaces, documentPathBySourceId } = input;
  const baseScope = buildScopeFilter(principal, allSpaces);
  if (baseScope.isEmpty) {
    return {
      tasksManifestJson: null,
      relationsManifestJson: null,
      spaceIds: [],
      taskCount: 0,
      projectCount: 0,
      linkCount: 0,
    };
  }
  const linkScope: ScopedEntityPushdownFilter = {
    ...(baseScope.spaceIds !== undefined ? { spaceIds: baseScope.spaceIds } : {}),
    ...(baseScope.allowedEntityTypes !== undefined
      ? { allowedEntityTypes: baseScope.allowedEntityTypes }
      : {}),
    ...(baseScope.tagAllowlist !== undefined ? { tagAllowlist: baseScope.tagAllowlist } : {}),
    ...(baseScope.allowedTrustTiers !== undefined
      ? { allowedTrustTiers: baseScope.allowedTrustTiers }
      : {}),
  };

  const [projects, tasks, rawLinks] = await Promise.all([
    listAuthorizedProjectsForExport(kernel, principal, allSpaces),
    listAuthorizedTasksForExport(kernel, principal, allSpaces),
    kernel.object.listLinks(principal.workspaceId, {
      includeUnresolved: true,
      scope: linkScope,
      limit: LINK_EXPORT_LIMIT,
    }),
  ]);

  const exportedDocIds = new Set<DocumentId>(
    Object.keys(documentPathBySourceId) as DocumentId[],
  );
  const exportedTaskIds = new Set<string>(tasks.map((t) => t.id));
  const exportedProjectIds = new Set<string>(projects.map((p) => p.id));

  const links = rawLinks.filter((link) => {
    const srcKnown =
      (link.srcType === CORE_ENTITY_TYPES.byKey.Document &&
        exportedDocIds.has(link.srcId as DocumentId)) ||
      (link.srcType === CORE_ENTITY_TYPES.byKey.Task && exportedTaskIds.has(link.srcId)) ||
      (link.srcType === CORE_ENTITY_TYPES.byKey.Project && exportedProjectIds.has(link.srcId));
    if (!srcKnown) return false;
    if (link.dstId === null) return Boolean(link.dstUnresolvedKey);
    return (
      (link.dstType === CORE_ENTITY_TYPES.byKey.Document &&
        exportedDocIds.has(link.dstId as DocumentId)) ||
      (link.dstType === CORE_ENTITY_TYPES.byKey.Task && exportedTaskIds.has(link.dstId)) ||
      (link.dstType === CORE_ENTITY_TYPES.byKey.Project && exportedProjectIds.has(link.dstId))
    );
  });

  const spaceIds = new Set<SpaceId>();
  for (const project of projects) spaceIds.add(project.spaceId);
  for (const task of tasks) spaceIds.add(task.spaceId);

  const tasksManifestJson =
    projects.length > 0 || tasks.length > 0
      ? JSON.stringify(
          {
            version: 1,
            projects: projects.map(serializeProjectForExport),
            tasks: tasks.map(serializeTaskForExport),
          },
          null,
          2,
        )
      : null;

  const relationsManifestJson =
    links.length > 0
      ? JSON.stringify(
          {
            version: 1,
            links: links.map(serializeLinkForExport),
            documentPathBySourceId,
          },
          null,
          2,
        )
      : null;

  return {
    tasksManifestJson,
    relationsManifestJson,
    spaceIds: [...spaceIds],
    taskCount: tasks.length,
    projectCount: projects.length,
    linkCount: links.length,
  };
}
