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
  asTemplateId,
  asUserId,
  asWorkspaceId,
  asWorkspaceInvitationId,
  columnWidthsSchema,
  contextPackRulesSchema,
  FILTER_RULE_OPERATORS,
  parseJsonWithSchema,
  savedViewFilterSchema,
  savedViewSortRuleSchema,
  stringArraySchema,
  type CalendarEventCacheRecord,
  type CalendarSubscription,
  type ContextPack,
  type DocumentTemplate,
  type IngestWebhookRecord,
  type PublicSite,
  type RssFeedRecord,
  type SavedView,
  type SavedViewFilter,
  type ShareLink,
  type Space,
  type Workspace,
  type WorkspaceInvitation,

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
  spaces,
  workspaceInvitations,
  workspaces,
} from "../../../schema/sqlite.ts";

const savedViewSortRulesArraySchema = savedViewSortRuleSchema.array();

/**
 * Malformed persisted `filter_json` must never degrade to `{}` ("match every document"): use an
 * explicit unsatisfiable rule so public gardens/preview fail closed until the stored view is fixed.
 */
const MALFORMED_SAVED_VIEW_FILTER: SavedViewFilter = {
  rules: [
    {
      dimId: "kind",
      operator: FILTER_RULE_OPERATORS.byKey.IsAnyOf,
      values: ["__inkade_malformed_saved_view_filter__"],
    },
  ],
};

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
    icon: row.icon,
    color: row.color,
    defaultKind: row.defaultKind,
    guidanceDocId: row.guidanceDocId ? asDocumentId(row.guidanceDocId) : null,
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
    targetEntityType: row.targetEntityType,
    name: row.name,
    icon: row.icon ?? undefined,
    color: row.color ?? undefined,
    filter: parseJsonWithSchema(row.filterJson, savedViewFilterSchema, MALFORMED_SAVED_VIEW_FILTER),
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
  return {
    id: asContextPackId(row.id),
    workspaceId: asWorkspaceId(row.workspaceId),
    slug: row.slug,
    name: row.name,
    description: row.description,
    rules: parseJsonWithSchema(row.rulesJson, contextPackRulesSchema, contextPackRulesSchema.parse({})),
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
