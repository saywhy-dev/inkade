import type {
  AdeThreadBinding,
  EntityCommentListItem,
  EntityCommentRecord,
  EntityCommentThread,
  EntityLinkRecord,
  EntityPropertySchema,
  McpResponseFormat,
  ProjectMilestoneRecord,
  ProjectRecord,
  TaskRecord,
  WorkflowStateRecord,
} from "@inkade/core";
import {
  type McpFieldProjectionPolicy,
  isNonEmptyArray,
  isNonEmptyRecord,
  isNonNull,
  isTruthy,
  projectEntityByPolicy,
} from "./projections.ts";

export const TASK_MCP_FIELD_POLICY = {
  id: "concise",
  workspaceId: "omitted:internal_tenant_id",
  spaceId: "concise",
  projectId: "concise",
  milestoneId: "detailed",
  parentTaskId: "concise",
  treeDepth: "detailed",
  sequenceNumber: "concise",
  taskKey: "concise",
  orderKey: "detailed",
  title: "concise",
  descriptionMarkdown: "detailed",
  descriptionText: "omitted:duplicate_plain_text_of_descriptionMarkdown",
  statusId: "concise",
  cancelRevertStatusId: "detailed",
  priority: "concise",
  assigneeId: "concise",
  delegatedBindingId: "concise",
  reporterId: "detailed",
  estimate: "detailed",
  scheduledDate: "concise",
  scheduledEndDate: "concise",
  scheduledSlot: "detailed",
  scheduledStartMin: "detailed",
  durationMin: "detailed",
  dueDate: "concise",
  dueTimeMin: "detailed",
  timezone: "detailed",
  recurrenceRule: "detailed",
  recurrenceMode: "detailed",
  spawnedNextTaskId: "detailed",
  sourceKind: "detailed",
  trustTier: "concise",
  properties: "concise",
  tags: "concise",
  version: "concise",
  completedAt: "concise",
  canceledAt: "concise",
  trashedAt: "concise",
  createdAt: "detailed",
  updatedAt: "concise",
} satisfies Record<keyof TaskRecord, McpFieldProjectionPolicy>;

export const PROJECT_MCP_FIELD_POLICY = {
  id: "concise",
  workspaceId: "omitted:internal_tenant_id",
  spaceId: "concise",
  slug: "concise",
  keyPrefix: "concise",
  name: "concise",
  summary: "concise",
  icon: "detailed",
  color: "detailed",
  status: "concise",
  leadId: "concise",
  descriptionDocId: "concise",
  guidanceDocId: "concise",
  startDate: "concise",
  targetDate: "concise",
  properties: "concise",
  sortOrder: "detailed",
  version: "concise",
  archivedAt: "concise",
  createdAt: "detailed",
  updatedAt: "concise",
} satisfies Record<keyof ProjectRecord, McpFieldProjectionPolicy>;

const PROJECT_MILESTONE_MCP_FIELD_POLICY = {
  id: "concise",
  workspaceId: "omitted:internal_tenant_id",
  projectId: "concise",
  name: "concise",
  description: "detailed",
  targetDate: "concise",
  sortOrder: "detailed",
  completedAt: "concise",
  version: "concise",
  createdAt: "detailed",
  updatedAt: "concise",
} satisfies Record<keyof ProjectMilestoneRecord, McpFieldProjectionPolicy>;

export const ENTITY_COMMENT_MCP_FIELD_POLICY = {
  id: "concise",
  workspaceId: "omitted:internal_tenant_id",
  spaceId: "concise",
  targetType: "concise",
  targetId: "concise",
  parentId: "concise",
  anchorKind: "concise",
  color: "concise",
  anchor: "concise",
  bodyMarkdown: "concise",
  status: "concise",
  trustTier: "concise",
  authorType: "concise",
  authorId: "detailed",
  authorName: "concise",
  bindingId: "concise",
  wakeEventId: "detailed",
  sentToAgentAt: "detailed",
  resolvedAt: "concise",
  resolvedByType: "detailed",
  version: "concise",
  createdAt: "detailed",
  updatedAt: "concise",
  deletedAt: "omitted:deleted_comments_not_returned",
} satisfies Record<keyof EntityCommentRecord, McpFieldProjectionPolicy>;

export const ENTITY_LINK_MCP_FIELD_POLICY = {
  id: "concise",
  workspaceId: "omitted:internal_tenant_id",
  srcType: "concise",
  srcId: "concise",
  srcSpaceId: "concise",
  dstType: "concise",
  dstId: "concise",
  dstSpaceId: "concise",
  dstUnresolvedKey: "concise",
  relationKind: "concise",
  anchor: "detailed",
  reanchorStatus: "concise",
  version: "concise",
  createdAt: "detailed",
  updatedAt: "concise",
} satisfies Record<keyof EntityLinkRecord, McpFieldProjectionPolicy>;

export const THREAD_BINDING_MCP_FIELD_POLICY = {
  id: "concise",
  workspaceId: "omitted:internal_tenant_id",
  spaceId: "concise",
  target: "concise",
  targetTitle: "concise",
  anchor: "detailed",
  adeKind: "concise",
  externalWorkspaceId: "detailed",
  externalThreadId: "concise",
  deepLink: "detailed",
  title: "concise",
  status: "concise",
  lastSummary: "concise",
  unreadResult: "concise",
  lastSyncedAt: "concise",
  createdAt: "detailed",
  createdByTokenId: "concise",
  tokenScopeSummary: "concise",
  runningSince: "omitted:ui_elapsed_timer_hint",
  parentBindingId: "detailed",
  progressSteps: "concise",
  activities: "detailed",
  pendingApproval: "concise",
  steeringQueue: "concise",
  lastAckAt: "detailed",
  cancelRequestedAt: "concise",
  leaseExpiresAt: "detailed",
  releasedAt: "detailed",
} satisfies Record<keyof AdeThreadBinding, McpFieldProjectionPolicy>;

export function projectTaskForMcp(
  task: TaskRecord,
  format: McpResponseFormat = "concise",
): Record<string, unknown> {
  return projectEntityByPolicy(task, TASK_MCP_FIELD_POLICY, format, {
    shouldInclude: {
      projectId: isNonNull,
      milestoneId: isNonNull,
      parentTaskId: isNonNull,
      assigneeId: isNonNull,
      delegatedBindingId: isNonNull,
      scheduledDate: isNonNull,
      scheduledEndDate: isNonNull,
      dueDate: isNonNull,
      properties: isNonEmptyRecord,
      completedAt: isNonNull,
      canceledAt: isNonNull,
      trashedAt: isNonNull,
    },
    extras: { uri: `inkade://entity/task/${task.id}` },
  });
}

export function projectTaskQuerySummaryForMcp(
  item: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  const {
    workspaceId: _omitWorkspace,
    descriptionMarkdown: _omitDescMd,
    descriptionText: _omitDescText,
    ...rest
  } = item;
  return {
    ...rest,
    ...(typeof item.id === "string" ? { uri: `inkade://entity/task/${item.id}` } : {}),
  };
}

export function projectEntityCommentQuerySummaryForMcp(
  item: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  const {
    workspaceId: _omitWorkspace,
    bodyMarkdown: _omitBody,
    deletedAt: _omitDeleted,
    ...rest
  } = item;
  return {
    ...rest,
    ...(typeof item.id === "string" ? { uri: `inkade://entity/entity_comment/${item.id}` } : {}),
  };
}

export function projectProjectForMcp(
  project: ProjectRecord,
  format: McpResponseFormat = "concise",
): Record<string, unknown> {
  return projectEntityByPolicy(project, PROJECT_MCP_FIELD_POLICY, format, {
    shouldInclude: {
      leadId: isNonNull,
      descriptionDocId: isNonNull,
      guidanceDocId: isNonNull,
      startDate: isNonNull,
      targetDate: isNonNull,
      properties: isNonEmptyRecord,
      archivedAt: isNonNull,
    },
    extras: {
      uri: `inkade://entity/project/${project.id}`,
      contextUri: `inkade://projects/${project.id}/context`,
    },
  });
}

export function projectMilestoneForMcp(
  milestone: ProjectMilestoneRecord,
  format: McpResponseFormat = "concise",
): Record<string, unknown> {
  return projectEntityByPolicy(milestone, PROJECT_MILESTONE_MCP_FIELD_POLICY, format, {
    shouldInclude: { targetDate: isNonNull, completedAt: isNonNull },
  });
}

export function projectEntityCommentForMcp(
  comment: EntityCommentRecord | EntityCommentListItem,
  format: McpResponseFormat = "concise",
): Record<string, unknown> {
  const extras: Record<string, unknown> = {
    uri: `inkade://entity/entity_comment/${comment.id}`,
  };
  if ("targetTitle" in comment && comment.targetTitle !== undefined) {
    extras.targetTitle = comment.targetTitle;
  }
  if ("targetTags" in comment && comment.targetTags !== undefined) {
    extras.targetTags = [...comment.targetTags];
  }
  return projectEntityByPolicy(comment, ENTITY_COMMENT_MCP_FIELD_POLICY, format, {
    shouldInclude: {
      parentId: isNonNull,
      anchor: isNonNull,
      bindingId: isNonNull,
      resolvedAt: isNonNull,
      sentToAgentAt: isNonNull,
      wakeEventId: isNonNull,
    },
    extras,
  });
}

export function projectEntityCommentThreadForMcp(
  thread: EntityCommentThread,
  format: McpResponseFormat = "concise",
): Record<string, unknown> {
  return {
    root: projectEntityCommentForMcp(thread.root, format),
    replies: thread.replies.map((r) => projectEntityCommentForMcp(r, format)),
  };
}

export function projectEntityLinkForMcp(
  link: EntityLinkRecord,
  format: McpResponseFormat = "concise",
): Record<string, unknown> {
  return projectEntityByPolicy(link, ENTITY_LINK_MCP_FIELD_POLICY, format, {
    shouldInclude: {
      dstId: isNonNull,
      dstSpaceId: isNonNull,
      dstUnresolvedKey: isNonNull,
      anchor: isNonNull,
    },
    extras: { uri: `inkade://entity/entity_link/${link.id}` },
  });
}

export function projectThreadBindingForMcp(
  binding: AdeThreadBinding,
  format: McpResponseFormat = "concise",
): Record<string, unknown> {
  return projectEntityByPolicy(binding, THREAD_BINDING_MCP_FIELD_POLICY, format, {
    shouldInclude: {
      targetTitle: isTruthy,
      anchor: isTruthy,
      lastSummary: isNonNull,
      pendingApproval: isTruthy,
      steeringQueue: isNonEmptyArray,
      progressSteps: isNonEmptyArray,
      activities: isNonEmptyArray,
      externalWorkspaceId: isTruthy,
      deepLink: isTruthy,
      createdByTokenId: isTruthy,
      tokenScopeSummary: isTruthy,
      parentBindingId: isTruthy,
      cancelRequestedAt: isTruthy,
      leaseExpiresAt: isTruthy,
      releasedAt: isTruthy,
    },
  });
}

export function projectEntityPropertySchemaForMcp(
  schema: EntityPropertySchema,
): Record<string, unknown> {
  return {
    id: schema.id,
    spaceId: schema.spaceId,
    entityType: schema.entityType,
    scopeType: schema.scopeType,
    scopeId: schema.scopeId,
    fields: schema.fields.map((field) => ({ ...field })),
    schemaVersion: schema.schemaVersion,
    updatedAt: schema.updatedAt,
  };
}

export function projectWorkflowStateForMcp(
  state: WorkflowStateRecord,
): Record<string, unknown> {
  return {
    id: state.id,
    scopeType: state.scopeType,
    scopeId: state.scopeId,
    name: state.name,
    category: state.category,
    color: state.color,
    position: state.position,
    isDefault: state.isDefault,
  };
}
