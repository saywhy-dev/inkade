import {
  agentActivityItemSchema,
  agentSteeringListSchema,
  agentStepsListSchema,
  asApiTokenId,
  asAuditBatchId,
  asAuditLogId,
  asDocumentId,
  asProjectRuleId,
  asRevisionId,
  asSpaceId,
  asThreadBindingId,
  asWorkspaceId,
  auditUndoPayloadSchema,
  diffPreviewSchema,
  jsonRecordSchema,
  nullablePendingApprovalSchema,
  parseJsonWithSchema,
  stringArraySchema,
  tokenScopeSchema,
  type AdeThreadBinding,
  type AgentActivityItem,
  type ApiTokenRecord,
  type AuditLogRecord,
  type MutationBatchRecord,
  type ProjectScopeRule,
  type TokenScope,
  TOKEN_PERMISSIONS,
} from "@inkade/core";
import type {
  adeThreadBindings,
  apiTokens,
  auditLogs,
  mutationBatches,
  projectScopeRules,
} from "../../../schema/sqlite.ts";
import type { ThreadTokenScopeSummaryMap } from "../helpers/thread-tokens.ts";

const EMPTY_TOKEN_SCOPE_FALLBACK: TokenScope = {
  permission: TOKEN_PERMISSIONS.byKey.Read,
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

export function mapThreadBindingRow(
  row: typeof adeThreadBindings.$inferSelect,
  tokenScopeSummaries: ThreadTokenScopeSummaryMap | null,
): AdeThreadBinding {
  const createdByTokenId = row.createdByTokenId ? asApiTokenId(row.createdByTokenId) : null;
  const tokenScopeSummary =
    row.createdByTokenId && tokenScopeSummaries
      ? (tokenScopeSummaries.get(row.createdByTokenId) ?? null)
      : null;
  const progressSteps = row.progressStepsJson
    ? parseJsonWithSchema(row.progressStepsJson, agentStepsListSchema, [])
    : [];
  const pendingApproval = row.pendingApprovalJson
    ? parseJsonWithSchema(row.pendingApprovalJson, nullablePendingApprovalSchema, null)
    : null;
  // `agentSteeringListSchema` maps legacy `"interrupt"` entries to `"queued"` instead of dropping the queue.
  const steeringQueue = row.steeringQueueJson
    ? parseJsonWithSchema(row.steeringQueueJson, agentSteeringListSchema, [])
    : [];

  return {
    id: asThreadBindingId(row.id),
    workspaceId: asWorkspaceId(row.workspaceId),
    spaceId: asSpaceId(row.spaceId),
    target: {
      entityType: row.targetType,
      entityId: row.targetId,
    },
    targetTitle: null,
    anchor: parseJsonWithSchema(row.anchorJson, jsonRecordSchema.nullable(), null),
    adeKind: row.adeKind,
    externalWorkspaceId: row.externalWorkspaceId,
    externalThreadId: row.externalThreadId,
    deepLink: row.deepLink,
    title: row.title,
    status: row.status,
    lastSummary: row.lastSummary,
    unreadResult: Boolean(row.unreadResult),
    lastSyncedAt: row.lastSyncedAt,
    createdAt: row.createdAt,
    createdByTokenId,
    tokenScopeSummary,
    runningSince: row.runningSince,
    parentBindingId: row.parentBindingId ? asThreadBindingId(row.parentBindingId) : null,
    progressSteps,
    activities: parseActivitiesArray(row.activitiesJson),
    pendingApproval,
    steeringQueue,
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
    ...(row.issuerRef !== null ? { issuerRef: row.issuerRef } : {}),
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
    entityType: (row.entityType) ?? null,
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
