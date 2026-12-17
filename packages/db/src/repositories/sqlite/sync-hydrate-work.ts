import { and, eq, inArray, isNull } from "drizzle-orm";
import {
  asDocumentId,
  asFocusSessionId,
  asProjectId,
  asProjectMilestoneId,
  asSpaceId,
  asTaskId,
  asTaskReminderId,
  asThreadBindingId,
  asUserId,
  asWorkflowStateId,
  asWorkspaceId,
  jsonRecordSchema,
  parseJsonWithSchema,
  type FocusSessionRecord,
  type ProjectMilestoneRecord,
  type ProjectRecord,
  type SyncEntityType,
  type TaskRecord,
  type TaskReminderRecord,
  type WorkflowStateRecord,
} from "@inkade/core";
import {
  adeThreadBindings,
  focusSessions,
  projectMilestones,
  projects,
  taskReminders,
  tasks,
  workflowStates,
} from "../../schema/sqlite.ts";
import type { SyncHydratedEntityItem } from "./stores/sync-audit/types.ts";
import { loadTagsForEntitiesSync, loadThreadTokenScopeSummariesSync } from "./helpers/index.ts";
import { mapThreadBindingRow } from "./mappers/automation.ts";
import { loadAllowedTargetRoots, loadRowsByIds, type SyncHydrateContext, type SyncSeqMap } from "./sync-hydrate-core.ts";
import { isEntitySpaceAllowed, isEntityTypeAllowed, isTagsAllowed, isTrustTierAllowed } from "./sync-hydrate-scope.ts";

function mapWorkflowStateToSync(row: typeof workflowStates.$inferSelect): WorkflowStateRecord {
  const scopeId = row.scopeId ? (row.scopeType === "project" ? asProjectId(row.scopeId) : asSpaceId(row.scopeId)) : null;
  return {
    id: asWorkflowStateId(row.id),
    workspaceId: asWorkspaceId(row.workspaceId),
    scopeType: row.scopeType,
    scopeId,
    name: row.name,
    category: row.category,
    color: row.color,
    position: row.position,
    isDefault: Boolean(row.isDefault),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function mapProjectToSync(row: typeof projects.$inferSelect): ProjectRecord {
  return {
    id: asProjectId(row.id),
    workspaceId: asWorkspaceId(row.workspaceId),
    spaceId: asSpaceId(row.spaceId),
    slug: row.slug,
    keyPrefix: row.keyPrefix,
    name: row.name,
    summary: row.summary,
    icon: row.icon,
    color: row.color,
    status: row.status,
    leadId: row.leadId ? asUserId(row.leadId) : null,
    descriptionDocId: row.descriptionDocId ? asDocumentId(row.descriptionDocId) : null,
    guidanceDocId: row.guidanceDocId ? asDocumentId(row.guidanceDocId) : null,
    startDate: row.startDate,
    targetDate: row.targetDate,
    properties: parseJsonWithSchema(row.propertiesJson, jsonRecordSchema.nullable(), null),
    sortOrder: row.sortOrder,
    version: row.version,
    archivedAt: row.archivedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function mapTaskToSync(row: typeof tasks.$inferSelect, tags: readonly string[]): TaskRecord {
  return {
    id: asTaskId(row.id),
    workspaceId: asWorkspaceId(row.workspaceId),
    spaceId: asSpaceId(row.spaceId),
    projectId: row.projectId ? asProjectId(row.projectId) : null,
    milestoneId: row.milestoneId ? asProjectMilestoneId(row.milestoneId) : null,
    parentTaskId: row.parentTaskId ? asTaskId(row.parentTaskId) : null,
    treeDepth: row.treeDepth,
    sequenceNumber: row.sequenceNumber,
    taskKey: row.taskKey,
    orderKey: row.orderKey,
    title: row.title,
    descriptionMarkdown: row.descriptionMarkdown,
    descriptionText: row.descriptionText,
    statusId: asWorkflowStateId(row.statusId),
    cancelRevertStatusId: row.cancelRevertStatusId ? asWorkflowStateId(row.cancelRevertStatusId) : null,
    priority: row.priority,
    assigneeId: row.assigneeId ? asUserId(row.assigneeId) : null,
    delegatedBindingId: row.delegatedBindingId ? asThreadBindingId(row.delegatedBindingId) : null,
    reporterId: row.reporterId ? asUserId(row.reporterId) : null,
    estimate: row.estimate,
    scheduledDate: row.scheduledDate,
    scheduledEndDate: row.scheduledEndDate ?? null,
    scheduledSlot: row.scheduledSlot,
    scheduledStartMin: row.scheduledStartMin,
    durationMin: row.durationMin,
    dueDate: row.dueDate,
    dueTimeMin: row.dueTimeMin,
    timezone: row.timezone,
    recurrenceRule: row.recurrenceRule,
    recurrenceMode: row.recurrenceMode,
    spawnedNextTaskId: row.spawnedNextTaskId ? asTaskId(row.spawnedNextTaskId) : null,
    sourceKind: row.sourceKind,
    trustTier: row.trustTier,
    properties: parseJsonWithSchema(row.propertiesJson, jsonRecordSchema.nullable(), null),
    tags,
    version: row.version,
    completedAt: row.completedAt,
    canceledAt: row.canceledAt,
    trashedAt: row.trashedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function hydrateParentedRows<TRow extends { readonly id: string }>(
  hydrate: SyncHydrateContext,
  seqMap: SyncSeqMap | undefined,
  entityType: SyncEntityType,
  fetchRows: (chunk: readonly string[]) => readonly TRow[],
  parentType: "project" | "task",
  getParentId: (row: TRow) => string,
  mapData: (row: TRow) => unknown,
): SyncHydratedEntityItem[] {
  if (!seqMap || seqMap.size === 0 || !isEntityTypeAllowed(entityType, null, hydrate.scope)) return [];
  const rows = loadRowsByIds([...seqMap.keys()], fetchRows);
  const allowedParents = loadAllowedTargetRoots(
    hydrate,
    rows.map((r) => ({ entityType: parentType, entityId: getParentId(r) })),
  );
  const results: SyncHydratedEntityItem[] = [];
  for (const row of rows) {
    const syncSeq = seqMap.get(row.id);
    if (syncSeq === undefined) continue;
    const parentId = getParentId(row);
    const root = allowedParents.get(`${parentType}:${parentId}`);
    if (!root) continue;
    results.push({ entityType, entityId: row.id, syncSeq, scopeRootType: parentType, scopeRootId: parentId, spaceId: root.spaceId, data: mapData(row) });
  }
  return results;
}

export function hydrateWorkflowStateEntities(hydrate: SyncHydrateContext, wsMap: SyncSeqMap | undefined): SyncHydratedEntityItem[] {
  if (!wsMap || wsMap.size === 0 || !isEntityTypeAllowed("workflow_state", null, hydrate.scope)) return [];
  const rows = loadRowsByIds([...wsMap.keys()], (chunk) =>
    hydrate.ctx.db.select().from(workflowStates).where(and(eq(workflowStates.workspaceId, hydrate.workspaceId), inArray(workflowStates.id, chunk))).all(),
  );
  const allowedProjects = loadAllowedTargetRoots(
    hydrate,
    rows.flatMap((r) => (r.scopeType === "project" && r.scopeId !== null ? [{ entityType: "project" as const, entityId: r.scopeId }] : [])),
  );

  const results: SyncHydratedEntityItem[] = [];
  for (const row of rows) {
    const syncSeq = wsMap.get(row.id);
    if (syncSeq === undefined) continue;
    if (row.scopeType === "space" && !isEntitySpaceAllowed(row.scopeId, hydrate.scope)) continue;
    if (row.scopeType === "project" && (!row.scopeId || !allowedProjects.has(`project:${row.scopeId}`))) continue;
    const projInfo = row.scopeType === "project" && row.scopeId ? allowedProjects.get(`project:${row.scopeId}`) : undefined;
    const scopeRootType = row.scopeType === "space" || row.scopeType === "project" ? row.scopeType : "workflow_state";
    const spaceId = row.scopeType === "space" && row.scopeId ? asSpaceId(row.scopeId) : projInfo ? projInfo.spaceId : null;
    results.push({ entityType: "workflow_state", entityId: row.id, syncSeq, scopeRootType, scopeRootId: row.scopeId ?? row.id, spaceId, data: mapWorkflowStateToSync(row) });
  }
  return results;
}

export function hydrateProjectEntities(hydrate: SyncHydrateContext, projMap: SyncSeqMap | undefined): SyncHydratedEntityItem[] {
  if (!projMap || projMap.size === 0 || !isEntityTypeAllowed("project", null, hydrate.scope)) return [];
  const rows = loadRowsByIds([...projMap.keys()], (chunk) =>
    hydrate.ctx.db.select().from(projects).where(and(eq(projects.workspaceId, hydrate.workspaceId), inArray(projects.id, chunk), isNull(projects.archivedAt))).all(),
  );
  const tagsMap = hydrate.scope.tagAllowlist !== undefined ? loadTagsForEntitiesSync(hydrate.ctx.db, hydrate.workspaceId, "project", rows.map((r) => r.id)) : new Map<string, readonly string[]>();
  const results: SyncHydratedEntityItem[] = [];
  for (const row of rows) {
    const syncSeq = projMap.get(row.id);
    if (syncSeq === undefined) continue;
    if (!isEntitySpaceAllowed(row.spaceId, hydrate.scope) || !isTagsAllowed(tagsMap.get(row.id) ?? [], hydrate.scope)) continue;
    results.push({ entityType: "project", entityId: row.id, syncSeq, scopeRootType: "project", scopeRootId: row.id, spaceId: asSpaceId(row.spaceId), data: mapProjectToSync(row) });
  }
  return results;
}

export function hydrateProjectMilestoneEntities(hydrate: SyncHydrateContext, msMap: SyncSeqMap | undefined): SyncHydratedEntityItem[] {
  return hydrateParentedRows(
    hydrate,
    msMap,
    "project_milestone",
    (chunk) => hydrate.ctx.db.select().from(projectMilestones).where(and(eq(projectMilestones.workspaceId, hydrate.workspaceId), inArray(projectMilestones.id, chunk))).all(),
    "project",
    (r) => r.projectId,
    (row): ProjectMilestoneRecord => ({
      id: asProjectMilestoneId(row.id),
      workspaceId: asWorkspaceId(row.workspaceId),
      projectId: asProjectId(row.projectId),
      name: row.name,
      description: row.description,
      targetDate: row.targetDate,
      sortOrder: row.sortOrder,
      completedAt: row.completedAt,
      version: row.version,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    }),
  );
}

export function hydrateTaskEntities(hydrate: SyncHydrateContext, taskMap: SyncSeqMap | undefined): SyncHydratedEntityItem[] {
  if (!taskMap || taskMap.size === 0 || !isEntityTypeAllowed("task", null, hydrate.scope)) return [];
  const rows = loadRowsByIds([...taskMap.keys()], (chunk) =>
    hydrate.ctx.db.select().from(tasks).where(and(eq(tasks.workspaceId, hydrate.workspaceId), inArray(tasks.id, chunk), isNull(tasks.trashedAt))).all(),
  );
  const tagsMap = loadTagsForEntitiesSync(hydrate.ctx.db, hydrate.workspaceId, "task", rows.map((r) => r.id));
  const results: SyncHydratedEntityItem[] = [];
  for (const row of rows) {
    const syncSeq = taskMap.get(row.id);
    if (syncSeq === undefined) continue;
    const tags = tagsMap.get(row.id) ?? [];
    if (!isEntitySpaceAllowed(row.spaceId, hydrate.scope) || !isTagsAllowed(tags, hydrate.scope) || !isTrustTierAllowed("task", row.trustTier, hydrate.scope)) continue;
    results.push({ entityType: "task", entityId: row.id, syncSeq, scopeRootType: "task", scopeRootId: row.id, spaceId: asSpaceId(row.spaceId), data: mapTaskToSync(row, tags) });
  }
  return results;
}

export function hydrateTaskReminderEntities(hydrate: SyncHydrateContext, remMap: SyncSeqMap | undefined): SyncHydratedEntityItem[] {
  return hydrateParentedRows(
    hydrate,
    remMap,
    "task_reminder",
    (chunk) => hydrate.ctx.db.select().from(taskReminders).where(and(eq(taskReminders.workspaceId, hydrate.workspaceId), inArray(taskReminders.id, chunk))).all(),
    "task",
    (r) => r.taskId,
    (row): TaskReminderRecord => ({
      id: asTaskReminderId(row.id),
      workspaceId: asWorkspaceId(row.workspaceId),
      taskId: asTaskId(row.taskId),
      fireAt: row.fireAt,
      firedAt: row.firedAt,
      channel: row.channel,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    }),
  );
}

export function hydrateFocusSessionEntities(hydrate: SyncHydrateContext, focusMap: SyncSeqMap | undefined): SyncHydratedEntityItem[] {
  return hydrateParentedRows(
    hydrate,
    focusMap,
    "focus_session",
    (chunk) => hydrate.ctx.db.select().from(focusSessions).where(and(eq(focusSessions.workspaceId, hydrate.workspaceId), inArray(focusSessions.id, chunk))).all(),
    "task",
    (r) => r.taskId,
    (row): FocusSessionRecord => ({
      id: asFocusSessionId(row.id),
      workspaceId: asWorkspaceId(row.workspaceId),
      taskId: asTaskId(row.taskId),
      userId: asUserId(row.userId),
      mode: row.mode,
      plannedMinutes: row.plannedMinutes,
      actualSeconds: row.actualSeconds,
      startedAt: row.startedAt,
      endedAt: row.endedAt,
      completed: Boolean(row.completed),
      note: row.note,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    }),
  );
}

export function hydrateThreadBindingEntities(hydrate: SyncHydrateContext, bndMap: SyncSeqMap | undefined): SyncHydratedEntityItem[] {
  if (!bndMap || bndMap.size === 0 || !isEntityTypeAllowed("thread_binding", null, hydrate.scope)) return [];
  const rows = loadRowsByIds([...bndMap.keys()], (chunk) =>
    hydrate.ctx.db.select().from(adeThreadBindings).where(and(eq(adeThreadBindings.workspaceId, hydrate.workspaceId), inArray(adeThreadBindings.id, chunk))).all(),
  );
  const allowedTargets = loadAllowedTargetRoots(hydrate, rows.map((r) => ({ entityType: r.targetType, entityId: r.targetId })));
  const allowedRows = rows.filter((row) => allowedTargets.has(`${row.targetType}:${row.targetId}`));
  const tokenScopeSummaries = loadThreadTokenScopeSummariesSync(
    hydrate.ctx.db,
    hydrate.workspaceId,
    allowedRows.map((row) => row.createdByTokenId),
  );
  return allowedRows.flatMap((row): SyncHydratedEntityItem[] => {
    const root = allowedTargets.get(`${row.targetType}:${row.targetId}`);
    const syncSeq = bndMap.get(row.id);
    if (!root || syncSeq === undefined) return [];
    return [{ entityType: "thread_binding", entityId: row.id, syncSeq, scopeRootType: root.scopeRootType, scopeRootId: root.scopeRootId, spaceId: root.spaceId, data: mapThreadBindingRow(row, tokenScopeSummaries) }];
  });
}
