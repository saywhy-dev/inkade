import {
  asDocumentId,
  asFocusSessionId,
  asProjectId,
  asProjectMilestoneId,
  asSpaceId,
  asTaskAssignmentId,
  asTaskId,
  asTaskReminderId,
  asThreadBindingId,
  asUserId,
  asWorkflowStateId,
  asWorkspaceId,
  jsonRecordSchema,
  parseJsonWithSchema,
  WORKFLOW_SCOPE_TYPES,
  type FocusSessionRecord,
  type ProjectId,
  type ProjectMilestoneRecord,
  type ProjectRecord,
  type SpaceId,
  type TaskAssignmentRecord,
  type TaskRecord,
  type TaskReminderRecord,
  type WorkflowScopeType,
  type WorkflowStateRecord,
} from "@inkade/core";
import type {
  focusSessions,
  projectMilestones,
  projects,
  taskAssignments,
  taskReminders,
  tasks,
  workflowStates,
} from "../../../schema/sqlite.ts";

function mapWorkflowScopeId(
  scopeType: WorkflowScopeType,
  rawScopeId: string | null,
): SpaceId | ProjectId | null {
  if (!rawScopeId) return null;
  if (scopeType === WORKFLOW_SCOPE_TYPES.byKey.Space) return asSpaceId(rawScopeId);
  if (scopeType === WORKFLOW_SCOPE_TYPES.byKey.Project) return asProjectId(rawScopeId);
  return null;
}

export function mapWorkflowStateRow(
  row: typeof workflowStates.$inferSelect,
): WorkflowStateRecord {
  return {
    id: asWorkflowStateId(row.id),
    workspaceId: asWorkspaceId(row.workspaceId),
    scopeType: row.scopeType,
    scopeId: mapWorkflowScopeId(row.scopeType, row.scopeId),
    name: row.name,
    category: row.category,
    color: row.color,
    position: row.position,
    isDefault: Boolean(row.isDefault),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function mapProjectRow(row: typeof projects.$inferSelect): ProjectRecord {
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

export function mapProjectMilestoneRow(
  row: typeof projectMilestones.$inferSelect,
): ProjectMilestoneRecord {
  return {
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
  };
}

export function mapTaskRow(
  row: typeof tasks.$inferSelect,
  tags: readonly string[],
): TaskRecord {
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
    cancelRevertStatusId: row.cancelRevertStatusId
      ? asWorkflowStateId(row.cancelRevertStatusId)
      : null,
    priority: row.priority,
    assigneeId: row.assigneeId ? asUserId(row.assigneeId) : null,
    delegatedBindingId: row.delegatedBindingId
      ? asThreadBindingId(row.delegatedBindingId)
      : null,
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

export function mapTaskReminderRow(
  row: typeof taskReminders.$inferSelect,
): TaskReminderRecord {
  return {
    id: asTaskReminderId(row.id),
    workspaceId: asWorkspaceId(row.workspaceId),
    taskId: asTaskId(row.taskId),
    fireAt: row.fireAt,
    firedAt: row.firedAt,
    channel: row.channel,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function mapFocusSessionRow(
  row: typeof focusSessions.$inferSelect,
): FocusSessionRecord {
  return {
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
  };
}

export function mapTaskAssignmentRow(
  row: typeof taskAssignments.$inferSelect,
): TaskAssignmentRecord {
  return {
    id: asTaskAssignmentId(row.id),
    workspaceId: asWorkspaceId(row.workspaceId),
    taskId: asTaskId(row.taskId),
    bindingId: row.bindingId ? asThreadBindingId(row.bindingId) : null,
    assignedAt: row.assignedAt,
    releasedAt: row.releasedAt,
    releaseReason: row.releaseReason,
  };
}
