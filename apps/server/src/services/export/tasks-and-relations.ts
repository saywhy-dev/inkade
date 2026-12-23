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
const MAX_TASK_EXPORT_PAGES = 500;
const LINK_EXPORT_LIMIT = 1000;
const MAX_LINK_EXPORT_PAGES = 100;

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
  readonly truncated: boolean;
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
    leadId: project.leadId,
    descriptionDocId: project.descriptionDocId,
    guidanceDocId: project.guidanceDocId,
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
    trustTier: task.trustTier,
    sourceKind: task.sourceKind,
    assigneeId: task.assigneeId,
    milestoneId: task.milestoneId,
    reporterId: task.reporterId,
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
    reanchorStatus: link.reanchorStatus,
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
  const allowed = await Promise.all(
    rows.map(async (project) => {
      const tags =
        principal.scope.tagAllowlist !== undefined
          ? await kernel.object.listTagsForEntity(principal.workspaceId, "project", project.id)
          : undefined;
      return evaluateScopeAccess(
        principal.scope,
        "read",
        {
          entityType: CORE_ENTITY_TYPES.byKey.Project,
          spaceId: project.spaceId,
          ...(tags !== undefined ? { tags } : {}),
        },
        allSpaces,
      ).allowed;
    }),
  );
  return rows.filter((_, index) => allowed[index]);
}

async function listAuthorizedTasksForExport(
  kernel: InkadeDbKernel,
  principal: Principal,
  allSpaces: readonly Space[],
): Promise<{ readonly tasks: TaskRecord[]; readonly truncated: boolean }> {
  const pushdown = buildEntityScopePushdown(principal, allSpaces, CORE_ENTITY_TYPES.byKey.Task);
  if (pushdown.isEmpty) return { tasks: [], truncated: false };
  const out: TaskRecord[] = [];
  const seen = new Set<string>();
  let cursor: string | undefined;
  let truncated = false;
  for (let page = 0; page < MAX_TASK_EXPORT_PAGES; page += 1) {
    const res = await kernel.work.listTasks(principal.workspaceId, {
      includeCompleted: true,
      includeTrashed: true,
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
          entityType: CORE_ENTITY_TYPES.byKey.Task,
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
    if (!res.nextCursor || res.tasks.length === 0) {
      cursor = undefined;
      break;
    }
    cursor = res.nextCursor;
    if (page === MAX_TASK_EXPORT_PAGES - 1) truncated = true;
  }
  return { tasks: out, truncated };
}

async function listLinksForExport(
  kernel: InkadeDbKernel,
  workspaceId: Principal["workspaceId"],
  scope: ScopedEntityPushdownFilter,
): Promise<{ readonly links: EntityLinkRecord[]; readonly truncated: boolean }> {
  const links: EntityLinkRecord[] = [];
  const seen = new Set<string>();
  let before: { readonly updatedAt: string; readonly id: string } | undefined;
  for (let page = 0; page < MAX_LINK_EXPORT_PAGES; page += 1) {
    const batch = await kernel.object.listLinks(workspaceId, {
      includeUnresolved: true,
      scope,
      limit: LINK_EXPORT_LIMIT,
      ...(before ? { before } : {}),
    });
    for (const link of batch) {
      if (seen.has(link.id)) continue;
      seen.add(link.id);
      links.push(link);
    }
    const last = batch[batch.length - 1];
    if (batch.length < LINK_EXPORT_LIMIT || !last) return { links, truncated: false };
    before = { updatedAt: last.updatedAt, id: last.id };
    if (page === MAX_LINK_EXPORT_PAGES - 1) {
      const probe = await kernel.object.listLinks(workspaceId, {
        includeUnresolved: true,
        scope,
        limit: 1,
        before,
      });
      return { links, truncated: probe.length > 0 };
    }
  }
  return { links, truncated: false };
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
      truncated: false,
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
    includeTrashed: true,
  };

  const [projects, taskResult, linkResult] = await Promise.all([
    listAuthorizedProjectsForExport(kernel, principal, allSpaces),
    listAuthorizedTasksForExport(kernel, principal, allSpaces),
    listLinksForExport(kernel, principal.workspaceId, linkScope),
  ]);
  const tasks = taskResult.tasks;
  const rawLinks = linkResult.links;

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
    links.length > 0 || Object.keys(documentPathBySourceId).length > 0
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
    truncated: taskResult.truncated || linkResult.truncated,
  };
}
