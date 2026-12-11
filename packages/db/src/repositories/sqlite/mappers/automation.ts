import {
  agentActivityItemSchema,
  agentSteeringListSchema,
  agentStepsListSchema,
  asActorId,
  asApiTokenId,
  asAuditBatchId,
  asAuditLogId,
  asBriefingJobId,
  asBriefingRunId,
  asDocumentId,
  asProjectRuleId,
  asRevisionId,
  asSpaceId,
  asThreadBindingId,
  asWorkspaceId,
  auditUndoPayloadSchema,
  briefingCitationsArraySchema,
  briefingSourcesConfigSchema,
  briefingTargetConfigSchema,
  DEFAULT_BRIEFING_SOURCES_CONFIG,
  DEFAULT_BRIEFING_TARGET_CONFIG,
  diffPreviewSchema,
  jsonRecordSchema,
  nullablePendingApprovalSchema,
  parseJsonWithSchema,
  stringArraySchema,
  tokenScopeSchema,
  type AdeThreadBinding,
  type AgentActivityItem,
  type AgentBriefingJobRecord,
  type AgentBriefingRunRecord,
  type ApiTokenRecord,
  type AuditLogRecord,
  type MutationBatchRecord,
  type ProjectScopeRule,
  type TokenScope,
} from "@inkade/core";
import type {
  adeThreadBindings,
  agentBriefingJobs,
  agentBriefingRuns,
  apiTokens,
  auditLogs,
  mutationBatches,
  projectScopeRules,
} from "../../../schema/sqlite.ts";

const EMPTY_TOKEN_SCOPE_FALLBACK: TokenScope = {
  permission: "read",
  spaceIds: [],
  includeDescendants: true,
  denyHardDelete: true,
};

function parseActivitiesArray(raw: string | null | undefined): AgentActivityItem[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const out: AgentActivityItem[] = [];
    for (const item of parsed) {
      const checked = agentActivityItemSchema.safeParse(item);
      if (checked.success) out.push(checked.data);
    }
    return out;
  } catch {
    // intentional-fallback: corrupt activities JSON degrades cleanly to an empty activity feed.
    return [];
  }
}

export function mapThreadBindingRow(row: typeof adeThreadBindings.$inferSelect): AdeThreadBinding {
  const progressSteps = row.progressStepsJson
    ? parseJsonWithSchema(row.progressStepsJson, agentStepsListSchema, undefined)
    : undefined;
  const pendingApproval = parseJsonWithSchema(
    row.pendingApprovalJson,
    nullablePendingApprovalSchema,
    null,
  );
  const steeringQueue = row.steeringQueueJson
    ? parseJsonWithSchema(row.steeringQueueJson, agentSteeringListSchema, undefined)
    : undefined;

  return {
    id: asThreadBindingId(row.id),
    workspaceId: asWorkspaceId(row.workspaceId),
    spaceId: asSpaceId(row.spaceId),
    target: {
      entityType: row.targetType,
      entityId: row.targetId,
    },
    anchor: parseJsonWithSchema(row.anchorJson, jsonRecordSchema.nullable(), null),
    adeKind: row.adeKind,
    externalWorkspaceId: row.externalWorkspaceId,
    externalThreadId: row.externalThreadId,
    deepLink: row.deepLink,
    title: row.title,
    status: row.status,
    lastSummary: row.lastSummary,
    unreadResult: row.unreadResult,
    lastSyncedAt: row.lastSyncedAt,
    createdAt: row.createdAt,
    ...(row.runningSince !== null ? { runningSince: row.runningSince } : {}),
    parentBindingId: row.parentBindingId ? asThreadBindingId(row.parentBindingId) : null,
    ...(progressSteps !== undefined ? { progressSteps } : {}),
    activities: parseActivitiesArray(row.activitiesJson),
    pendingApproval,
    ...(steeringQueue !== undefined ? { steeringQueue } : {}),
    lastAckAt: row.lastAckAt,
    cancelRequestedAt: row.cancelRequestedAt,
    leaseExpiresAt: row.leaseExpiresAt,
    releasedAt: row.releasedAt,
  };
}

export function mapApiTokenRow(row: typeof apiTokens.$inferSelect): ApiTokenRecord {
  return {
    id: asApiTokenId(row.id),
    workspaceId: asWorkspaceId(row.workspaceId),
    name: row.name,
    tokenPrefix: row.tokenPrefix,
    scope: parseJsonWithSchema(row.scopeJson, tokenScopeSchema, EMPTY_TOKEN_SCOPE_FALLBACK),
    expiresAt: row.expiresAt,
    revokedAt: row.revokedAt,
    lastUsedAt: row.lastUsedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function mapProjectRuleRow(row: typeof projectScopeRules.$inferSelect): ProjectScopeRule {
  return {
    id: asProjectRuleId(row.id),
    workspaceId: asWorkspaceId(row.workspaceId),
    matchType: row.matchType,
    pattern: row.pattern,
    writableSpaceIds: parseJsonWithSchema(row.writableSpaceIdsJson, stringArraySchema, []).map(
      asSpaceId,
    ),
    readonlySpaceIds: parseJsonWithSchema(row.readonlySpaceIdsJson, stringArraySchema, []).map(
      asSpaceId,
    ),
    defaultInboxSpaceId: row.defaultInboxSpaceId ? asSpaceId(row.defaultInboxSpaceId) : undefined,
    defaultResearchSpaceId: row.defaultResearchSpaceId
      ? asSpaceId(row.defaultResearchSpaceId)
      : undefined,
    extraInstructions: row.extraInstructions ?? undefined,
    priority: row.priority,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function mapAuditLogRow(row: typeof auditLogs.$inferSelect): AuditLogRecord {
  return {
    id: asAuditLogId(row.id),
    workspaceId: asWorkspaceId(row.workspaceId),
    principalKind: row.principalKind,
    tokenId: row.tokenId ? asApiTokenId(row.tokenId) : null,
    tokenName: row.tokenName,
    transport: row.transport,
    action: row.action,
    resource: row.resource,
    spaceId: row.spaceId ? asSpaceId(row.spaceId) : null,
    documentId: row.documentId ? asDocumentId(row.documentId) : null,
    entityType: row.entityType ?? null,
    entityId: row.entityId ?? null,
    entityVersionBefore: row.entityVersionBefore ?? null,
    entityVersionAfter: row.entityVersionAfter ?? null,
    decision: row.decision,
    reason: row.reason,
    summary: row.summary,
    createdAt: row.createdAt,
    beforeRevisionId: row.beforeRevisionId ? asRevisionId(row.beforeRevisionId) : null,
    afterRevisionId: row.afterRevisionId ? asRevisionId(row.afterRevisionId) : null,
    diffPreview: parseJsonWithSchema(row.diffPreviewJson, diffPreviewSchema.nullable(), null),
    reversible: Boolean(row.reversible),
    irreversibleReason: row.irreversibleReason ?? null,
    batchId: row.batchId ? asAuditBatchId(row.batchId) : null,
    executionMode: row.executionMode,
    reversedByAuditId: row.reversedByAuditId ? asAuditLogId(row.reversedByAuditId) : null,
    undoPayload: parseJsonWithSchema(row.undoPayloadJson, auditUndoPayloadSchema.nullable(), null),
  };
}

export function mapMutationBatchRow(
  row: typeof mutationBatches.$inferSelect,
): MutationBatchRecord {
  return {
    id: asAuditBatchId(row.id),
    workspaceId: asWorkspaceId(row.workspaceId),
    principalKind: row.principalKind,
    tokenId: row.tokenId ? asApiTokenId(row.tokenId) : null,
    tokenName: row.tokenName,
    transport: row.transport,
    executionMode: row.executionMode,
    summary: row.summary,
    status: row.status,
    reversedByAuditId: row.reversedByAuditId ? asAuditLogId(row.reversedByAuditId) : null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function mapBriefingJobRow(
  row: typeof agentBriefingJobs.$inferSelect,
): AgentBriefingJobRecord {
  return {
    id: asBriefingJobId(row.id),
    workspaceId: asWorkspaceId(row.workspaceId),
    name: row.name,
    description: row.description,
    cronExpr: row.cronExpr,
    timezone: row.timezone,
    executionPath: row.executionPath,
    bindingId: row.bindingId ? asThreadBindingId(row.bindingId) : null,
    tokenRuleId: row.tokenRuleId ? asApiTokenId(row.tokenRuleId) : null,
    targetEntityType: row.targetEntityType ?? null,
    targetEntityId: row.targetEntityId ?? null,
    creatorPrincipalId: row.creatorPrincipalId ? asActorId(row.creatorPrincipalId) : null,
    promptTemplate: row.promptTemplate,
    sources: parseJsonWithSchema(
      row.sourcesJson,
      briefingSourcesConfigSchema,
      DEFAULT_BRIEFING_SOURCES_CONFIG,
    ),
    target: parseJsonWithSchema(
      row.targetJson,
      briefingTargetConfigSchema,
      DEFAULT_BRIEFING_TARGET_CONFIG,
    ),
    enabled: Boolean(row.enabled),
    lastRunAt: row.lastRunAt,
    lastStatus: row.lastStatus,
    nextRunAt: null,
    createdByTokenId: row.createdByTokenId ? asApiTokenId(row.createdByTokenId) : null,
    creatorScope: parseJsonWithSchema(row.creatorScopeJson, tokenScopeSchema.nullable(), null),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function mapBriefingRunRow(
  row: typeof agentBriefingRuns.$inferSelect,
  jobName: string,
): AgentBriefingRunRecord {
  return {
    id: asBriefingRunId(row.id),
    jobId: asBriefingJobId(row.jobId),
    jobName,
    workspaceId: asWorkspaceId(row.workspaceId),
    triggerKind: row.triggerKind,
    status: row.status,
    batchId: row.batchId ? asAuditBatchId(row.batchId) : null,
    documentId: row.documentId ? asDocumentId(row.documentId) : null,
    summary: row.summary,
    citations: parseJsonWithSchema(row.citationsJson, briefingCitationsArraySchema, []),
    errorMessage: row.errorMessage,
    dismissedAt: row.dismissedAt,
    durationMs: row.durationMs,
    startedAt: row.startedAt,
    finishedAt: row.finishedAt,
  };
}
