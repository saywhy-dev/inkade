import {
  asCalendarEventId,
  asCalendarSubId,
  asContextPackId,
  asDocumentId,
  asIngestWebhookId,
  asPublicSiteId,
  asRssFeedId,
  asSavedViewId,
  asShareLinkId,
  asSpaceId,
  asSpacePropertySchemaId,
  asTemplateId,
  asUserId,
  asWorkspaceId,
  asWorkspaceInvitationId,
  columnWidthsSchema,
  contextPackRulesSchema,
  parseJsonWithSchema,
  savedViewFilterSchema,
  savedViewSortRuleSchema,
  spacePropertySchemaFieldsArraySchema,
  stringArraySchema,
  type CalendarEventCacheRecord,
  type CalendarSubscription,
  type ContextPack,
  type DocumentId,
  type DocumentTemplate,
  type IngestWebhookRecord,
  type PublicSite,
  type RssFeedRecord,
  type SavedView,
  type ShareLink,
  type Space,
  type SpacePropertySchema,
  type Workspace,
  type WorkspaceInvitation,
  type WorkspaceTagMeta,
} from "@inkade/core";
import type {
  calendarEventsCache,
  calendarSubscriptions,
  contextPacks,
  documentTemplates,
  ingestWebhooks,
  publicSites,
  rssFeeds,
  savedViews,
  shareLinks,
  spacePropertySchemas,
  spaces,
  workspaceInvitations,
  workspaces,
  workspaceTags,
} from "../../../schema/sqlite.ts";

const savedViewSortRulesArraySchema = savedViewSortRuleSchema.array();

function parseNonEmptyDocIds(raw: string | null | undefined): DocumentId[] {
  return parseJsonWithSchema(raw, stringArraySchema, [])
    .map((item) => item.trim())
    .filter((item) => item.length > 0)
    .map(asDocumentId);
}

export function mapWorkspaceRow(row: typeof workspaces.$inferSelect): Workspace {
  return {
    id: asWorkspaceId(row.id),
    slug: row.slug,
    name: row.name,
    ownerUserId: asUserId(row.ownerUserId),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function mapWorkspaceInvitationRow(
  row: typeof workspaceInvitations.$inferSelect,
): WorkspaceInvitation {
  return {
    id: asWorkspaceInvitationId(row.id),
    workspaceId: asWorkspaceId(row.workspaceId),
    email: row.email,
    role: row.role,
    tokenPrefix: row.tokenPrefix,
    invitedByUserId: asUserId(row.invitedByUserId),
    expiresAt: row.expiresAt,
    acceptedAt: row.acceptedAt,
    acceptedByUserId: row.acceptedByUserId ? asUserId(row.acceptedByUserId) : null,
    revokedAt: row.revokedAt,
    createdAt: row.createdAt,
  };
}

export function mapSpaceRow(row: typeof spaces.$inferSelect): Space {
  return {
    id: asSpaceId(row.id),
    workspaceId: asWorkspaceId(row.workspaceId),
    parentId: row.parentId ? asSpaceId(row.parentId) : null,
    slug: row.slug,
    name: row.name,
    icon: row.icon ?? undefined,
    color: row.color ?? undefined,
    defaultKind: row.defaultKind ?? undefined,
    sortOrder: row.sortOrder,
    archivedAt: row.archivedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function mapTemplateRow(row: typeof documentTemplates.$inferSelect): DocumentTemplate {
  return {
    id: asTemplateId(row.id),
    workspaceId: asWorkspaceId(row.workspaceId),
    name: row.name,
    kind: row.kind,
    description: row.description,
    contentMarkdown: row.contentMarkdown,
    isDefaultDaily: row.isDefaultDaily,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function mapShareLinkRow(row: typeof shareLinks.$inferSelect): ShareLink {
  return {
    id: asShareLinkId(row.id),
    workspaceId: asWorkspaceId(row.workspaceId),
    documentId: asDocumentId(row.documentId),
    token: row.token,
    expiresAt: row.expiresAt,
    revokedAt: row.revokedAt,
    createdAt: row.createdAt,
  };
}

export function mapSavedViewRow(row: typeof savedViews.$inferSelect): SavedView {
  return {
    id: asSavedViewId(row.id),
    workspaceId: asWorkspaceId(row.workspaceId),
    name: row.name,
    icon: row.icon ?? undefined,
    color: row.color ?? undefined,
    filter: parseJsonWithSchema(row.filterJson, savedViewFilterSchema, {}),
    displayMode: row.displayMode,
    groupByField: row.groupByField ?? null,
    visibleColumns: row.visibleColumnsJson
      ? parseJsonWithSchema(row.visibleColumnsJson, stringArraySchema, [])
      : null,
    columnWidths: row.columnWidthsJson
      ? parseJsonWithSchema(row.columnWidthsJson, columnWidthsSchema, {})
      : null,
    sortRules: row.sortRulesJson
      ? parseJsonWithSchema(row.sortRulesJson, savedViewSortRulesArraySchema, [])
      : null,
    sortOrder: row.sortOrder,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function mapSpacePropertySchemaRow(
  row: typeof spacePropertySchemas.$inferSelect,
): SpacePropertySchema {
  return {
    id: asSpacePropertySchemaId(row.id),
    workspaceId: asWorkspaceId(row.workspaceId),
    spaceId: row.spaceId ? asSpaceId(row.spaceId) : null,
    templateId: row.templateId ? asTemplateId(row.templateId) : null,
    fields: parseJsonWithSchema(row.fieldsJson, spacePropertySchemaFieldsArraySchema, []),
    updatedAt: row.updatedAt,
  };
}

export function mapPublicSiteRow(row: typeof publicSites.$inferSelect): PublicSite {
  return {
    id: asPublicSiteId(row.id),
    workspaceId: asWorkspaceId(row.workspaceId),
    slug: row.slug,
    title: row.title,
    subtitle: row.subtitle,
    sourceType: row.sourceType,
    sourceId: row.sourceId,
    exposedFields: parseJsonWithSchema(row.exposedFieldsJson, stringArraySchema, []),
    enableRss: Boolean(row.enableRss),
    enabled: Boolean(row.enabled),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function mapContextPackRow(row: typeof contextPacks.$inferSelect): ContextPack {
  const parsedRules = parseJsonWithSchema(row.rulesJson, contextPackRulesSchema, {
    excludeSystem: true,
  });
  const colSummaryOnly = parseNonEmptyDocIds(row.summaryOnlyDocIdsJson);
  const colExcluded = parseNonEmptyDocIds(row.excludedDocIdsJson);
  const summaryOnlyDocIds =
    colSummaryOnly.length > 0 ? colSummaryOnly : (parsedRules.summaryOnlyDocIds ?? []);
  const excludedDocIds =
    colExcluded.length > 0 ? colExcluded : (parsedRules.excludedDocIds ?? []);
  return {
    id: asContextPackId(row.id),
    workspaceId: asWorkspaceId(row.workspaceId),
    slug: row.slug,
    name: row.name,
    description: row.description,
    rules: {
      ...parsedRules,
      ...(summaryOnlyDocIds.length > 0 ? { summaryOnlyDocIds } : {}),
      ...(excludedDocIds.length > 0 ? { excludedDocIds } : {}),
    },
    maxTokens: row.maxTokens,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function mapCalendarSubscriptionRow(
  row: typeof calendarSubscriptions.$inferSelect,
): CalendarSubscription {
  return {
    id: asCalendarSubId(row.id),
    workspaceId: asWorkspaceId(row.workspaceId),
    name: row.name,
    url: row.url,
    color: row.color,
    enabled: Boolean(row.enabled),
    etag: row.etag,
    lastModified: row.lastModified,
    lastSyncedAt: row.lastSyncedAt,
    lastError: row.lastError,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function mapCalendarEventCacheRow(
  row: typeof calendarEventsCache.$inferSelect,
): CalendarEventCacheRecord {
  return {
    id: asCalendarEventId(row.id),
    subscriptionId: asCalendarSubId(row.subscriptionId),
    workspaceId: asWorkspaceId(row.workspaceId),
    uid: row.uid,
    title: row.title,
    description: row.description,
    location: row.location,
    startAt: row.startAt,
    endAt: row.endAt,
    allDay: Boolean(row.allDay),
    timezone: row.timezone,
    rrule: row.rrule,
    exdates: parseJsonWithSchema(row.exdatesJson, stringArraySchema, []),
    updatedAt: row.updatedAt,
  };
}

export function mapRssFeedRow(row: typeof rssFeeds.$inferSelect): RssFeedRecord {
  return {
    id: asRssFeedId(row.id),
    workspaceId: asWorkspaceId(row.workspaceId),
    url: row.url,
    title: row.title,
    targetSpaceId: asSpaceId(row.targetSpaceId),
    enabled: Boolean(row.enabled),
    etag: row.etag,
    lastModified: row.lastModified,
    lastFetchedAt: row.lastFetchedAt,
    lastError: row.lastError,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function mapIngestWebhookRow(row: typeof ingestWebhooks.$inferSelect): IngestWebhookRecord {
  return {
    id: asIngestWebhookId(row.id),
    workspaceId: asWorkspaceId(row.workspaceId),
    name: row.name,
    tokenPrefix: row.tokenPrefix,
    targetSpaceId: asSpaceId(row.targetSpaceId),
    defaultKind: row.defaultKind,
    tags: parseJsonWithSchema(row.tagsJson, stringArraySchema, []),
    enabled: Boolean(row.enabled),
    lastUsedAt: row.lastUsedAt,
    createdAt: row.createdAt,
  };
}

export function mapWorkspaceTagRow(row: typeof workspaceTags.$inferSelect): WorkspaceTagMeta {
  return {
    workspaceId: asWorkspaceId(row.workspaceId),
    tagKey: row.tagKey,
    displayName: row.displayName,
    color: row.color ?? null,
    icon: row.icon ?? null,
    description: row.description,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}
