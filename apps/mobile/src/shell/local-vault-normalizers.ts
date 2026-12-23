import {
  ACTOR_TYPES,
  asDocumentId,
  asLinkId,
  asOutlineNodeId,
  asProjectId,
  asProjectMilestoneId,
  asSavedViewId,
  asSpaceId,
  asTaskId,
  asThreadBindingId,
  asUserId,
  asWorkflowStateId,
  asWorkspaceId,
  CONTENT_TRUST_TIERS,
  CORE_ENTITY_TYPES,
  deduplicateTags,
  DOCUMENT_KINDS,
  DOCUMENT_STATUSES,
  DOCUMENT_VISIBILITIES,
  ENTITY_LINK_REANCHOR_STATUSES,
  ENTITY_LINK_RELATION_KINDS,
  entityLinkAnchorSchema,
  HUMAN_AGENT_ACTOR_TYPES,
  isOpenEntityType,
  isPlainRecord,
  PROJECT_STATUSES,
  SAVED_VIEW_DISPLAY_MODES,
  savedViewFilterSchema,
  savedViewSortRuleSchema,
  stripMarkdownToExcerpt,
  stripMarkdownToPlainText,
  TASK_PRIORITIES,
  TASK_RECURRENCE_MODES,
  TASK_SCHEDULE_SLOTS,
  TASK_SOURCE_KINDS,
  type DocumentKind,
  type DocumentRecord,
  type DocumentTriageState,
  type EntityLinkRecord,
  type OutlineNode,
  type ProjectStatus,
  type ProjectWithTaskStats,
  type SavedView,
  type Space,
  type TaskPriority,
  type TaskRecord,
  type WorkspaceId,
} from "@inkade/core";
import {
  readNumOr,
  readNumOrNull,
  readPlainRecordOrNull,
  readStr,
  readStrArray,
  readStrOr,
} from "../storage/local-vault-record-readers.ts";

export const LOCAL_VAULT_WORKSPACE_PLACEHOLDER = "ws_local_vault";

function resolveWorkspaceId(rec: Record<string, unknown>): WorkspaceId {
  return asWorkspaceId(readStrOr(rec, "workspaceId", LOCAL_VAULT_WORKSPACE_PLACEHOLDER));
}

function toLocalVaultDefaultKind(raw: string | null): DocumentKind | null {
  return raw && DOCUMENT_KINDS.is(raw) ? raw : null;
}

export function normalizeLocalVaultSpace(raw: unknown): Space | null {
  if (!isPlainRecord(raw)) return null;
  const id = readStr(raw, "id");
  const name = readStr(raw, "name");
  if (!id || !name) return null;
  const now = readStrOr(raw, "updatedAt", new Date(0).toISOString());
  const parentRaw = readStr(raw, "parentId");
  const guidanceRaw = readStr(raw, "guidanceDocId");
  return {
    id: asSpaceId(id),
    workspaceId: resolveWorkspaceId(raw),
    parentId: parentRaw ? asSpaceId(parentRaw) : null,
    slug: readStrOr(raw, "slug", id),
    name,
    sortOrder: readNumOr(raw, "sortOrder", 0),
    archivedAt: readStr(raw, "archivedAt"),
    createdAt: readStrOr(raw, "createdAt", now),
    updatedAt: now,
    icon: readStr(raw, "icon"),
    color: readStr(raw, "color"),
    defaultKind: toLocalVaultDefaultKind(readStr(raw, "defaultKind")),
    guidanceDocId: guidanceRaw ? asDocumentId(guidanceRaw) : null,
  };
}

function toTrustTier(raw: string): DocumentRecord["trustTier"] {
  return CONTENT_TRUST_TIERS.is(raw) ? raw : CONTENT_TRUST_TIERS.byKey.OwnerAuthored;
}

function parseTriageState(raw: unknown): DocumentTriageState | null {
  if (!isPlainRecord(raw)) return null;
  return {
    archived: raw["archived"] === true,
    snoozedUntil: readStr(raw, "snoozedUntil"),
    markedUnread: raw["markedUnread"] === true,
    noteMarkdown: readStr(raw, "noteMarkdown"),
  };
}

function parseEmbeddedEntity(raw: unknown): OutlineNode["embeddedEntity"] {
  if (!isPlainRecord(raw)) return null;
  const entityType = readStr(raw, "entityType");
  const entityId = readStr(raw, "entityId");
  if (!entityType || !isOpenEntityType(entityType) || !entityId) return null;
  return { entityType, entityId };
}

export function normalizeLocalVaultDocument(
  raw: unknown,
  fallbackVersion = 1,
): DocumentRecord | null {
  if (!isPlainRecord(raw)) return null;
  const id = readStr(raw, "id");
  const spaceId = readStr(raw, "spaceId");
  if (!id || !spaceId) return null;
  const now = readStrOr(raw, "updatedAt", new Date(0).toISOString());
  const contentMarkdown = readStrOr(raw, "contentMarkdown", "");
  const contentText = readStrOr(raw, "contentText", stripMarkdownToPlainText(contentMarkdown));
  const rawExcerpt = readStr(raw, "excerpt");
  const visibility =
    readStrOr(raw, "visibility", DOCUMENT_VISIBILITIES.byKey.User) ===
    DOCUMENT_VISIBILITIES.byKey.SystemHidden
      ? DOCUMENT_VISIBILITIES.byKey.SystemHidden
      : DOCUMENT_VISIBILITIES.byKey.User;
  const properties = isPlainRecord(raw["properties"]) ? raw["properties"] : {};
  const triage = parseTriageState(raw["triage"]);
  const sourceMeta = readPlainRecordOrNull(raw["sourceMeta"]);
  const rawDocStatus = readStr(raw, "docStatus");
  const docStatus: DocumentRecord["docStatus"] =
    rawDocStatus && DOCUMENT_STATUSES.is(rawDocStatus) ? rawDocStatus : null;
  const lastEditedRaw = readStr(raw, "lastEditedByType");
  const lastEditedByType: DocumentRecord["lastEditedByType"] =
    lastEditedRaw && ACTOR_TYPES.is(lastEditedRaw) ? lastEditedRaw : ACTOR_TYPES.byKey.Human;
  const ownerAttestedByRaw = readStr(raw, "ownerAttestedBy");
  const readingMinutes = readNumOrNull(raw, "readingMinutes");
  return {
    id: asDocumentId(id),
    workspaceId: resolveWorkspaceId(raw),
    spaceId: asSpaceId(spaceId),
    kind: toLocalVaultDefaultKind(readStr(raw, "kind")) ?? DOCUMENT_KINDS.byKey.Article,
    title: readStrOr(raw, "title", ""),
    slug: readStrOr(raw, "slug", id),
    contentMarkdown,
    contentText,
    excerpt:
      rawExcerpt && rawExcerpt.length > 0 ? rawExcerpt : stripMarkdownToExcerpt(contentMarkdown),
    tags: deduplicateTags(readStrArray(raw, "tags")),
    docStatus,
    dailyDate: readStr(raw, "dailyDate"),
    sourceUrl: readStr(raw, "sourceUrl"),
    sourceMeta,
    icon: readStr(raw, "icon"),
    pinned: raw["pinned"] === true,
    visibility,
    trustTier: toTrustTier(readStrOr(raw, "trustTier", CONTENT_TRUST_TIERS.byKey.OwnerAuthored)),
    ownerAttestedAt: readStr(raw, "ownerAttestedAt"),
    ownerAttestedBy: ownerAttestedByRaw ? asUserId(ownerAttestedByRaw) : null,
    ownerAttestedHash: readStr(raw, "ownerAttestedHash"),
    unreadAgentUpdate: raw["unreadAgentUpdate"] === true,
    triage,
    properties,
    ...(readingMinutes !== null ? { readingMinutes } : {}),
    version: Math.max(1, readNumOr(raw, "version", fallbackVersion)),
    trashedAt: readStr(raw, "trashedAt"),
    trashGeneration: readStr(raw, "trashGeneration"),
    lastEditedByType,
    createdAt: readStrOr(raw, "createdAt", now),
    updatedAt: now,
  };
}

export function normalizeLocalVaultOutlineNode(raw: unknown): OutlineNode | null {
  if (!isPlainRecord(raw)) return null;
  const id = readStr(raw, "id");
  const documentId = readStr(raw, "documentId");
  const orderKey = readStr(raw, "orderKey");
  if (!id || !documentId || !orderKey) return null;
  const now = readStrOr(raw, "updatedAt", new Date(0).toISOString());
  const contentMarkdown = readStrOr(raw, "contentMarkdown", "");
  const noteMarkdown = readStrOr(raw, "noteMarkdown", "");
  const parentRaw = readStr(raw, "parentNodeId");
  const mirrorRaw = readStr(raw, "mirrorOfNodeId");
  const rolledRaw = readStr(raw, "rolledOverToDocId");
  const authorTypeRaw = readStr(raw, "authorType");
  const authorType: OutlineNode["authorType"] =
    authorTypeRaw && HUMAN_AGENT_ACTOR_TYPES.is(authorTypeRaw)
      ? authorTypeRaw
      : HUMAN_AGENT_ACTOR_TYPES.byKey.Human;
  const authorIdRaw = readStr(raw, "authorId");
  const sourceBindingRaw = readStr(raw, "sourceBindingId");
  return {
    id: asOutlineNodeId(id),
    documentId: asDocumentId(documentId),
    parentNodeId: parentRaw ? asOutlineNodeId(parentRaw) : null,
    orderKey,
    contentMarkdown,
    contentText: readStrOr(raw, "contentText", stripMarkdownToPlainText(contentMarkdown)),
    noteMarkdown,
    noteText: readStrOr(raw, "noteText", stripMarkdownToPlainText(noteMarkdown)),
    checked: typeof raw["checked"] === "boolean" ? raw["checked"] : null,
    collapsed: raw["collapsed"] === true,
    mirrorOfNodeId: mirrorRaw ? asOutlineNodeId(mirrorRaw) : null,
    mirrorCount: typeof raw["mirrorCount"] === "number" ? raw["mirrorCount"] : null,
    rolledOverToDocId: rolledRaw ? asDocumentId(rolledRaw) : null,
    embeddedEntity: parseEmbeddedEntity(raw["embeddedEntity"]),
    authorType,
    authorId: authorIdRaw ? asUserId(authorIdRaw) : null,
    sourceBindingId: sourceBindingRaw ? asThreadBindingId(sourceBindingRaw) : null,
    deletedAt: readStr(raw, "deletedAt"),
    createdAt: readStrOr(raw, "createdAt", now),
    updatedAt: now,
  };
}

function toTaskPriority(raw: string): TaskPriority {
  return TASK_PRIORITIES.is(raw) ? raw : TASK_PRIORITIES.byKey.None;
}

/**
 * Normalizes a persisted local vault task record strictly without fabricating `completedAt` (`H7`).
 */
export function normalizeLocalVaultTask(raw: unknown, fallbackVersion = 1): TaskRecord | null {
  if (!isPlainRecord(raw)) return null;
  const id = readStr(raw, "id");
  const spaceId = readStr(raw, "spaceId");
  const title = readStr(raw, "title");
  if (!id || !spaceId || !title) return null;
  const now = readStrOr(raw, "updatedAt", new Date(0).toISOString());
  const projectRaw = readStr(raw, "projectId");
  const milestoneRaw = readStr(raw, "milestoneId");
  const parentTaskRaw = readStr(raw, "parentTaskId");
  const assigneeRaw = readStr(raw, "assigneeId");
  const delegatedRaw = readStr(raw, "delegatedBindingId");
  const reporterRaw = readStr(raw, "reporterId");
  const cancelRevertRaw = readStr(raw, "cancelRevertStatusId");
  const spawnedNextRaw = readStr(raw, "spawnedNextTaskId");
  const descMd = readStrOr(raw, "descriptionMarkdown", "");
  const statusId = readStrOr(raw, "statusId", "todo");
  const scheduledSlotRaw = readStr(raw, "scheduledSlot");
  const recurrenceModeRaw = readStr(raw, "recurrenceMode");
  const sourceKindRaw = readStr(raw, "sourceKind");
  const scheduledEndDate = readStr(raw, "scheduledEndDate");
  return {
    id: asTaskId(id),
    workspaceId: resolveWorkspaceId(raw),
    spaceId: asSpaceId(spaceId),
    projectId: projectRaw ? asProjectId(projectRaw) : null,
    milestoneId: milestoneRaw ? asProjectMilestoneId(milestoneRaw) : null,
    parentTaskId: parentTaskRaw ? asTaskId(parentTaskRaw) : null,
    treeDepth: Math.max(0, Math.trunc(readNumOr(raw, "treeDepth", 0))),
    sequenceNumber: readNumOrNull(raw, "sequenceNumber"),
    taskKey: readStr(raw, "taskKey"),
    title,
    descriptionMarkdown: descMd,
    descriptionText: readStrOr(raw, "descriptionText", stripMarkdownToPlainText(descMd)),
    statusId: asWorkflowStateId(statusId),
    cancelRevertStatusId: cancelRevertRaw ? asWorkflowStateId(cancelRevertRaw) : null,
    priority: toTaskPriority(readStrOr(raw, "priority", TASK_PRIORITIES.byKey.None)),
    orderKey: readStrOr(raw, "orderKey", "a0"),
    dueDate: readStr(raw, "dueDate"),
    dueTimeMin: readNumOrNull(raw, "dueTimeMin"),
    scheduledDate: readStr(raw, "scheduledDate"),
    ...(raw["scheduledEndDate"] !== undefined ? { scheduledEndDate } : {}),
    scheduledSlot:
      scheduledSlotRaw && TASK_SCHEDULE_SLOTS.is(scheduledSlotRaw) ? scheduledSlotRaw : null,
    scheduledStartMin: readNumOrNull(raw, "scheduledStartMin"),
    durationMin: readNumOrNull(raw, "durationMin"),
    timezone: readStrOr(raw, "timezone", "UTC"),
    recurrenceRule: readStr(raw, "recurrenceRule"),
    recurrenceMode:
      recurrenceModeRaw && TASK_RECURRENCE_MODES.is(recurrenceModeRaw)
        ? recurrenceModeRaw
        : TASK_RECURRENCE_MODES.byKey.Completion,
    spawnedNextTaskId: spawnedNextRaw ? asTaskId(spawnedNextRaw) : null,
    sourceKind:
      sourceKindRaw && TASK_SOURCE_KINDS.is(sourceKindRaw)
        ? sourceKindRaw
        : TASK_SOURCE_KINDS.byKey.Native,
    trustTier: toTrustTier(readStrOr(raw, "trustTier", CONTENT_TRUST_TIERS.byKey.OwnerAuthored)),
    assigneeId: assigneeRaw ? asUserId(assigneeRaw) : null,
    delegatedBindingId: delegatedRaw ? asThreadBindingId(delegatedRaw) : null,
    reporterId: reporterRaw ? asUserId(reporterRaw) : null,
    estimate: readNumOrNull(raw, "estimate"),
    completedAt: readStr(raw, "completedAt"),
    canceledAt: readStr(raw, "canceledAt"),
    trashedAt: readStr(raw, "trashedAt"),
    properties: readPlainRecordOrNull(raw["properties"]),
    tags: deduplicateTags(readStrArray(raw, "tags")),
    version: Math.max(1, readNumOr(raw, "version", fallbackVersion)),
    createdAt: readStrOr(raw, "createdAt", now),
    updatedAt: now,
  };
}

function toProjectStatus(raw: string): ProjectStatus {
  if (raw === "active") return PROJECT_STATUSES.byKey.InProgress;
  return PROJECT_STATUSES.is(raw) ? raw : PROJECT_STATUSES.byKey.InProgress;
}

export function normalizeLocalVaultProject(
  raw: unknown,
  taskStats?: { readonly total: number; readonly completed: number },
): ProjectWithTaskStats | null {
  if (!isPlainRecord(raw)) return null;
  const id = readStr(raw, "id");
  const spaceId = readStr(raw, "spaceId");
  const name = readStr(raw, "name") ?? readStr(raw, "title");
  if (!id || !spaceId || !name) return null;
  const now = readStrOr(raw, "updatedAt", new Date(0).toISOString());
  const rawPrefix =
    readStr(raw, "keyPrefix") ?? name.slice(0, 4).toUpperCase().replace(/[^A-Z0-9]/g, "");
  const leadRaw = readStr(raw, "leadId");
  const descriptionDocRaw = readStr(raw, "descriptionDocId");
  const guidanceDocRaw = readStr(raw, "guidanceDocId");
  return {
    id: asProjectId(id),
    workspaceId: resolveWorkspaceId(raw),
    spaceId: asSpaceId(spaceId),
    name,
    slug: readStrOr(raw, "slug", id),
    keyPrefix: rawPrefix.length > 0 ? rawPrefix : "LOC",
    summary: readStrOr(raw, "summary", ""),
    status: toProjectStatus(readStrOr(raw, "status", readStrOr(raw, "statusId", "in_progress"))),
    leadId: leadRaw ? asUserId(leadRaw) : null,
    descriptionDocId: descriptionDocRaw ? asDocumentId(descriptionDocRaw) : null,
    guidanceDocId: guidanceDocRaw ? asDocumentId(guidanceDocRaw) : null,
    startDate: readStr(raw, "startDate"),
    targetDate: readStr(raw, "targetDate"),
    properties: readPlainRecordOrNull(raw["properties"]),
    icon: readStr(raw, "icon"),
    color: readStrOr(raw, "color", "neutral"),
    sortOrder: readNumOr(raw, "sortOrder", 0),
    version: Math.max(1, readNumOr(raw, "version", 1)),
    archivedAt: readStr(raw, "archivedAt"),
    createdAt: readStrOr(raw, "createdAt", now),
    updatedAt: now,
    taskStats: {
      totalTaskCount: taskStats ? taskStats.total : 0,
      completedTaskCount: taskStats ? taskStats.completed : 0,
    },
  };
}

function parseSavedViewColumnWidths(raw: unknown): Readonly<Record<string, number>> | null {
  if (!isPlainRecord(raw)) return null;
  const out: Record<string, number> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value === "number" && Number.isFinite(value)) {
      out[key] = Math.trunc(value);
    }
  }
  return Object.keys(out).length > 0 ? out : null;
}

function parseSavedViewSortRules(raw: unknown): SavedView["sortRules"] {
  if (!Array.isArray(raw)) return null;
  const out: NonNullable<SavedView["sortRules"]>[number][] = [];
  for (const item of raw) {
    const parsed = savedViewSortRuleSchema.safeParse(item);
    if (parsed.success) out.push(parsed.data);
  }
  return out.length > 0 ? out : null;
}

export function normalizeLocalVaultSavedView(raw: unknown): SavedView | null {
  if (!isPlainRecord(raw)) return null;
  const id = readStr(raw, "id");
  const name = readStr(raw, "name");
  if (!id || !name) return null;
  const now = readStrOr(raw, "updatedAt", new Date(0).toISOString());
  const targetRaw = readStrOr(raw, "targetEntityType", CORE_ENTITY_TYPES.byKey.Document);
  if (!isOpenEntityType(targetRaw)) return null;
  const iconRaw = readStr(raw, "icon");
  const colorRaw = readStr(raw, "color");
  const modeRaw = readStrOr(raw, "displayMode", SAVED_VIEW_DISPLAY_MODES.byKey.Table);
  const displayMode: SavedView["displayMode"] = SAVED_VIEW_DISPLAY_MODES.is(modeRaw)
    ? modeRaw
    : SAVED_VIEW_DISPLAY_MODES.byKey.Table;
  const parsedFilter = savedViewFilterSchema.safeParse(raw["filter"]);
  const visibleColumnsRaw = raw["visibleColumns"];
  const visibleColumns = Array.isArray(visibleColumnsRaw)
    ? visibleColumnsRaw.filter((col): col is string => typeof col === "string")
    : null;
  return {
    id: asSavedViewId(id),
    workspaceId: resolveWorkspaceId(raw),
    targetEntityType: targetRaw,
    name,
    ...(iconRaw ? { icon: iconRaw } : {}),
    ...(colorRaw ? { color: colorRaw } : {}),
    filter: parsedFilter.success ? parsedFilter.data : {},
    displayMode,
    groupByField: readStr(raw, "groupByField"),
    visibleColumns,
    columnWidths: parseSavedViewColumnWidths(raw["columnWidths"]),
    sortRules: parseSavedViewSortRules(raw["sortRules"]),
    sortOrder: readNumOr(raw, "sortOrder", 0),
    createdAt: readStrOr(raw, "createdAt", now),
    updatedAt: now,
  };
}

/**
 * Validates entity types, relation kind, anchor payload, and reanchor status instead of
 * casting unchecked strings (`L6-P2-14`).
 */
export function normalizeLocalVaultLink(raw: unknown): EntityLinkRecord | null {
  if (!isPlainRecord(raw)) return null;
  const id = readStr(raw, "id");
  const srcType = readStr(raw, "srcType");
  const srcId = readStr(raw, "srcId");
  const dstType = readStr(raw, "dstType");
  if (
    !id ||
    !srcType ||
    !isOpenEntityType(srcType) ||
    !srcId ||
    !dstType ||
    !isOpenEntityType(dstType)
  ) {
    return null;
  }
  const now = readStrOr(raw, "updatedAt", new Date(0).toISOString());
  const srcSpaceRaw = readStrOr(raw, "srcSpaceId", "spc_local_inbox");
  const dstSpaceRaw = readStr(raw, "dstSpaceId");
  const rawKind = readStrOr(raw, "relationKind", "");
  const relationKind = ENTITY_LINK_RELATION_KINDS.is(rawKind)
    ? rawKind
    : ENTITY_LINK_RELATION_KINDS.byKey.RelatesTo;
  const parsedAnchor = entityLinkAnchorSchema.safeParse(raw["anchor"]);
  const rawReanchor = readStr(raw, "reanchorStatus");
  const reanchorStatus =
    rawReanchor && ENTITY_LINK_REANCHOR_STATUSES.is(rawReanchor)
      ? rawReanchor
      : ENTITY_LINK_REANCHOR_STATUSES.byKey.Anchored;
  return {
    id: asLinkId(id),
    workspaceId: resolveWorkspaceId(raw),
    srcType,
    srcId,
    srcSpaceId: asSpaceId(srcSpaceRaw),
    dstType,
    dstId: readStr(raw, "dstId"),
    dstSpaceId: dstSpaceRaw ? asSpaceId(dstSpaceRaw) : null,
    dstUnresolvedKey: readStr(raw, "dstUnresolvedKey"),
    relationKind,
    anchor: parsedAnchor.success ? parsedAnchor.data : null,
    reanchorStatus,
    version: Math.max(1, readNumOr(raw, "version", 1)),
    createdAt: readStrOr(raw, "createdAt", now),
    updatedAt: now,
  };
}
