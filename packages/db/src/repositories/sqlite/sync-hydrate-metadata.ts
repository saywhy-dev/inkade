import { and, eq, inArray, isNull } from "drizzle-orm";
import {
  asCalendarEventId,
  asCalendarSubId,
  asContextPackId,
  asSavedViewId,
  asSpaceId,
  asTemplateId,
  asWorkspaceId,
  cloneDefaultUserPreferences,
  columnWidthsSchema,
  contextPackRulesSchema,
  isKnownSyncEntityType,
  jsonRecordSchema,
  parseJsonWithSchema,
  parseUserPreferences,
  savedViewFilterSchema,
  savedViewSortRuleSchema,
  stringArraySchema,
  tagMatchesHierarchyFilter,
  type CalendarEventCacheRecord,
  type ContextPack,
  type DocumentTemplate,
  type OpenEntityType,
  type SavedView,

} from "@inkade/core";
import {
  calendarEventsCache,
  contextPacks,
  documentTemplates,
  entityPropertySchemas,
  objectTypes,
  objects,
  savedViews,
  userPreferences,
  workspaceTags,
} from "../../schema/sqlite.ts";
import type { SyncHydratedEntityItem } from "./stores/sync-audit/types.ts";
import { loadTagsForEntitiesSync } from "./helpers/index.ts";
import { mapEntityPropertySchemaRow, mapObjectRow, mapObjectTypeRow, mapWorkspaceTagRow } from "./mappers/entities.ts";
import {
  loadAllowedTargetRoots,
  loadRowsByIds,
  type AllowedTargetRootInfo,
  type SyncHydrateContext,
  type SyncSeqMap,
} from "./sync-hydrate-core.ts";
import {
  filterAllowedSpaceIds,
  isEntityOrNullableSpaceAllowed,
  isEntitySpaceAllowed,
  isEntityTypeAllowed,
  isScopeRestricted,
  isTagsAllowed,
  isTrustTierAllowed,
} from "./sync-hydrate-scope.ts";

const CALENDAR_EVENT_WINDOW_MS = 60 * 24 * 3600 * 1000;
const savedViewSortRulesArraySchema = savedViewSortRuleSchema.array();
const DEFAULT_CONTEXT_PACK_RULES = contextPackRulesSchema.parse({});

function mapTemplateToSync(row: typeof documentTemplates.$inferSelect): DocumentTemplate {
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

function mapSavedViewToSync(row: typeof savedViews.$inferSelect): SavedView {
  return {
    id: asSavedViewId(row.id),
    workspaceId: asWorkspaceId(row.workspaceId),
    targetEntityType: row.targetEntityType,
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

function mapCalendarEventToSync(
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

function mapContextPackToSync(row: typeof contextPacks.$inferSelect): ContextPack {
  return {
    id: asContextPackId(row.id),
    workspaceId: asWorkspaceId(row.workspaceId),
    slug: row.slug,
    name: row.name,
    description: row.description,
    rules: parseJsonWithSchema(row.rulesJson, contextPackRulesSchema, DEFAULT_CONTEXT_PACK_RULES),
    maxTokens: row.maxTokens,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function hydrateTemplateEntities(
  hydrate: SyncHydrateContext,
  tplMap: SyncSeqMap | undefined,
): SyncHydratedEntityItem[] {
  if (!tplMap || tplMap.size === 0) return [];
  const rows = loadRowsByIds([...tplMap.keys()], (chunk) =>
    hydrate.ctx.db
      .select()
      .from(documentTemplates)
      .where(
        and(eq(documentTemplates.workspaceId, hydrate.workspaceId), inArray(documentTemplates.id, chunk)),
      )
      .all(),
  );
  return rows
    .filter((row) => isEntityTypeAllowed("document_template", row.kind, hydrate.scope))
    .map((row) => ({
      entityType: "document_template",
      entityId: row.id,
      syncSeq: tplMap.get(row.id)!,
      scopeRootType: "document_template",
      scopeRootId: row.id,
      spaceId: null,
      data: mapTemplateToSync(row),
    }));
}

export function hydrateSavedViewEntities(
  hydrate: SyncHydrateContext,
  viewMap: SyncSeqMap | undefined,
): SyncHydratedEntityItem[] {
  if (!viewMap || viewMap.size === 0) return [];
  const rows = loadRowsByIds([...viewMap.keys()], (chunk) =>
    hydrate.ctx.db
      .select()
      .from(savedViews)
      .where(and(eq(savedViews.workspaceId, hydrate.workspaceId), inArray(savedViews.id, chunk)))
      .all(),
  );
  const results: SyncHydratedEntityItem[] = [];
  for (const row of rows) {
    if (!isEntityTypeAllowed("saved_view", row.targetEntityType, hydrate.scope)) continue;
    const mapped = mapSavedViewToSync(row);
    const filterSpaceId = mapped.filter.spaceId ?? mapped.filter.taskFilter?.spaceId;
    if (!isEntityOrNullableSpaceAllowed(filterSpaceId ?? null, hydrate.scope)) continue;
    results.push({
      entityType: "saved_view",
      entityId: row.id,
      syncSeq: viewMap.get(row.id)!,
      scopeRootType: "saved_view",
      scopeRootId: row.id,
      spaceId: filterSpaceId ? asSpaceId(filterSpaceId) : null,
      data: mapped,
    });
  }
  return results;
}

export function hydrateEntityPropertySchemaEntities(
  hydrate: SyncHydrateContext,
  epsMap: SyncSeqMap | undefined,
): SyncHydratedEntityItem[] {
  if (!epsMap || epsMap.size === 0) return [];
  const rows = loadRowsByIds([...epsMap.keys()], (chunk) =>
    hydrate.ctx.db
      .select()
      .from(entityPropertySchemas)
      .where(
        and(
          eq(entityPropertySchemas.workspaceId, hydrate.workspaceId),
          inArray(entityPropertySchemas.id, chunk),
        ),
      )
      .all(),
  );
  const projectRefs = rows
    .filter((row) => row.scopeType === "project" && row.scopeId !== null)
    .map((row) => ({ entityType: "project" as const, entityId: row.scopeId! }));
  const allowedProjects = loadAllowedTargetRoots(hydrate, projectRefs);

  const results: SyncHydratedEntityItem[] = [];
  for (const row of rows) {
    if (!isEntityTypeAllowed("entity_property_schema", row.entityType, hydrate.scope)) continue;
    if (!isEntityOrNullableSpaceAllowed(row.spaceId, hydrate.scope)) continue;
    if (row.scopeType === "project" && (!row.scopeId || !allowedProjects.has(`project:${row.scopeId}`))) {
      continue;
    }
    const scopeRootType =
      row.scopeType === "space"
        ? "space"
        : row.scopeType === "project"
          ? "project"
          : "entity_property_schema";
    const scopeRootId = row.scopeId ?? row.id;
    results.push({
      entityType: "entity_property_schema",
      entityId: row.id,
      syncSeq: epsMap.get(row.id)!,
      scopeRootType,
      scopeRootId,
      spaceId: row.spaceId ? asSpaceId(row.spaceId) : null,
      data: mapEntityPropertySchemaRow(row),
    });
  }
  return results;
}

export function hydrateUserPreferencesEntity(
  hydrate: SyncHydrateContext,
  prefMap: SyncSeqMap | undefined,
): SyncHydratedEntityItem[] {
  const principalKey = hydrate.scope.principalKey;
  if (!prefMap?.has(principalKey)) return [];
  if (!isEntityTypeAllowed("user_preferences", null, hydrate.scope)) return [];
  const row = hydrate.ctx.db
    .select()
    .from(userPreferences)
    .where(
      and(
        eq(userPreferences.workspaceId, hydrate.workspaceId),
        eq(userPreferences.principalKey, principalKey),
      ),
    )
    .get();
  if (!row) return [];
  const parsed = parseJsonWithSchema(row.prefsJson, jsonRecordSchema, null);
  return [
    {
      entityType: "user_preferences",
      entityId: row.principalKey,
      syncSeq: prefMap.get(principalKey)!,
      scopeRootType: "user_preferences",
      scopeRootId: row.principalKey,
      spaceId: null,
      data: {
        principalKey: row.principalKey,
        preferences: parsed ? parseUserPreferences(parsed) : cloneDefaultUserPreferences(),
        updatedAt: row.updatedAt,
      },
    },
  ];
}

export function hydrateWorkspaceTagEntities(
  hydrate: SyncHydrateContext,
  tagMap: SyncSeqMap | undefined,
): SyncHydratedEntityItem[] {
  if (!tagMap || tagMap.size === 0) return [];
  if (!isEntityTypeAllowed("workspace_tag", null, hydrate.scope)) return [];
  const rows = loadRowsByIds([...tagMap.keys()], (chunk) =>
    hydrate.ctx.db
      .select()
      .from(workspaceTags)
      .where(
        and(eq(workspaceTags.workspaceId, hydrate.workspaceId), inArray(workspaceTags.tagKey, chunk)),
      )
      .all(),
  );
  const allowlist = hydrate.scope.tagAllowlist;
  return rows
    .filter((row) =>
      allowlist === undefined
        ? true
        : allowlist.some((pattern) => tagMatchesHierarchyFilter(row.tagKey, pattern)),
    )
    .map((row) => ({
      entityType: "workspace_tag",
      entityId: row.tagKey,
      syncSeq: tagMap.get(row.tagKey)!,
      scopeRootType: "workspace_tag",
      scopeRootId: row.tagKey,
      spaceId: null,
      data: mapWorkspaceTagRow(row),
    }));
}

export function hydrateCalendarEventEntities(
  hydrate: SyncHydrateContext,
  calMap: SyncSeqMap | undefined,
): SyncHydratedEntityItem[] {
  if (!calMap || calMap.size === 0) return [];
  if (!isEntityTypeAllowed("calendar_event", null, hydrate.scope)) return [];
  const nowMs = Date.now();
  const minIso = new Date(nowMs - CALENDAR_EVENT_WINDOW_MS).toISOString();
  const maxIso = new Date(nowMs + CALENDAR_EVENT_WINDOW_MS).toISOString();
  const rows = loadRowsByIds([...calMap.keys()], (chunk) =>
    hydrate.ctx.db
      .select()
      .from(calendarEventsCache)
      .where(
        and(
          eq(calendarEventsCache.workspaceId, hydrate.workspaceId),
          inArray(calendarEventsCache.id, chunk),
        ),
      )
      .all(),
  );
  return rows
    .filter((row) => row.endAt >= minIso && row.startAt <= maxIso)
    .map((row) => ({
      entityType: "calendar_event",
      entityId: row.id,
      syncSeq: calMap.get(row.id)!,
      scopeRootType: "calendar_event",
      scopeRootId: row.id,
      spaceId: null,
      data: mapCalendarEventToSync(row),
    }));
}

function sanitizeContextPackRules(
  mapped: ContextPack,
  hydrate: SyncHydrateContext,
  allowedEntities: ReadonlyMap<string, AllowedTargetRootInfo>,
): ContextPack {
  const rules = mapped.rules;
  const keepAllowed = (refs: typeof rules.pinnedEntities) =>
    refs.filter((ref) => allowedEntities.has(`${ref.entityType}:${ref.entityId}`));
  return {
    ...mapped,
    rules: {
      ...rules,
      ...(rules.spaceIds ? { spaceIds: [...filterAllowedSpaceIds(rules.spaceIds, hydrate.scope)] } : {}),
      ...(rules.entityTypes
        ? { entityTypes: rules.entityTypes.filter((et) => isEntityTypeAllowed(et, null, hydrate.scope)) }
        : {}),
      pinnedEntities: keepAllowed(rules.pinnedEntities),
      summaryOnlyEntities: keepAllowed(rules.summaryOnlyEntities),
      excludedEntities: keepAllowed(rules.excludedEntities),
    },
  };
}

export function hydrateContextPackEntities(
  hydrate: SyncHydrateContext,
  packMap: SyncSeqMap | undefined,
): SyncHydratedEntityItem[] {
  if (!packMap || packMap.size === 0) return [];
  if (!isEntityTypeAllowed("context_pack", null, hydrate.scope)) return [];
  const rows = loadRowsByIds([...packMap.keys()], (chunk) =>
    hydrate.ctx.db
      .select()
      .from(contextPacks)
      .where(and(eq(contextPacks.workspaceId, hydrate.workspaceId), inArray(contextPacks.id, chunk)))
      .all(),
  );
  const mappedPacks = rows.map((row) => ({ row, mapped: mapContextPackToSync(row) }));
  const isRestricted = isScopeRestricted(hydrate.scope);
  const allRefs = isRestricted
    ? mappedPacks.flatMap(({ mapped }) => [
        ...mapped.rules.pinnedEntities,
        ...mapped.rules.summaryOnlyEntities,
        ...mapped.rules.excludedEntities,
      ])
    : [];
  const allowedEntities = loadAllowedTargetRoots(hydrate, allRefs);

  return mappedPacks.map(({ row, mapped }) => ({
    entityType: "context_pack",
    entityId: row.id,
    syncSeq: packMap.get(row.id)!,
    scopeRootType: "context_pack",
    scopeRootId: row.id,
    spaceId: null,
    data: isRestricted ? sanitizeContextPackRules(mapped, hydrate, allowedEntities) : mapped,
  }));
}

export function hydrateObjectTypeEntities(
  hydrate: SyncHydrateContext,
  typeMap: SyncSeqMap | undefined,
): SyncHydratedEntityItem[] {
  if (!typeMap || typeMap.size === 0 || !isEntityTypeAllowed("object_type", null, hydrate.scope)) {
    return [];
  }
  const knownTypeIds = [...typeMap.keys()].filter(isKnownSyncEntityType);
  if (knownTypeIds.length === 0) return [];
  const rows = loadRowsByIds(knownTypeIds, (chunk) =>
    hydrate.ctx.db
      .select()
      .from(objectTypes)
      .where(
        and(
          eq(objectTypes.workspaceId, hydrate.workspaceId),
          isNull(objectTypes.deletedAt),
          inArray(objectTypes.typeId, chunk.filter(isKnownSyncEntityType)),
        ),
      )
      .all(),
  );
  return rows.map((row) => ({
    entityType: "object_type",
    entityId: row.typeId,
    syncSeq: typeMap.get(row.typeId)!,
    scopeRootType: "object_type",
    scopeRootId: row.typeId,
    spaceId: null,
    data: mapObjectTypeRow(row),
  }));
}

export function hydrateCustomObjectEntities(
  hydrate: SyncHydrateContext,
  entityType: OpenEntityType,
  objMap: SyncSeqMap | undefined,
): SyncHydratedEntityItem[] {
  if (!objMap || objMap.size === 0 || !isEntityTypeAllowed(entityType, null, hydrate.scope)) {
    return [];
  }
  const rows = loadRowsByIds([...objMap.keys()], (chunk) =>
    hydrate.ctx.db
      .select()
      .from(objects)
      .where(
        and(
          eq(objects.workspaceId, hydrate.workspaceId),
          eq(objects.typeId, entityType),
          isNull(objects.deletedAt),
          eq(objects.visibility, "user"),
          inArray(objects.id, chunk),
        ),
      )
      .all(),
  );
  const tagsMap =
    hydrate.scope.tagAllowlist !== undefined
      ? loadTagsForEntitiesSync(
          hydrate.ctx.db,
          hydrate.workspaceId,
          entityType,
          rows.map((r) => r.id),
        )
      : new Map<string, readonly string[]>();

  const results: SyncHydratedEntityItem[] = [];
  for (const row of rows) {
    const syncSeq = objMap.get(row.id);
    if (syncSeq === undefined) continue;
    const tags = tagsMap.get(row.id) ?? [];
    if (
      !isEntitySpaceAllowed(row.spaceId, hydrate.scope) ||
      !isTrustTierAllowed(entityType, row.trustTier, hydrate.scope) ||
      !isTagsAllowed(tags, hydrate.scope)
    ) {
      continue;
    }
    results.push({
      entityType,
      entityId: row.id,
      syncSeq,
      scopeRootType: entityType,
      scopeRootId: row.id,
      spaceId: row.spaceId ? asSpaceId(row.spaceId) : null,
      data: mapObjectRow(row),
    });
  }
  return results;
}
