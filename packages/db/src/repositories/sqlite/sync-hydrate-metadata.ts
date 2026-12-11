import { and, eq, inArray } from "drizzle-orm";
import {
  asSpaceId,
  cloneDefaultUserPreferences,
  jsonRecordSchema,
  parseJsonWithSchema,
  parseUserPreferences,
  tagMatchesHierarchyFilter,
} from "@inkade/core";
import {
  calendarEventsCache,
  contextPacks,
  documentTemplates,
  savedViews,
  spacePropertySchemas,
  userPreferences,
  workspaceTags,
} from "../../schema/sqlite.ts";
import type { SyncHydratedEntityItem } from "../ports/sync.port.ts";
import {
  mapCalendarEventCacheRow,
  mapContextPackRow,
  mapSavedViewRow,
  mapSpacePropertySchemaRow,
  mapTemplateRow,
  mapWorkspaceTagRow,
} from "./mappers/index.ts";
import {
  loadRowsByIds,
  loadAllowedDocumentMeta,
  type SyncHydrateContext,
  type SyncSeqMap,
} from "./sync-hydrate-core.ts";
import {
  filterAllowedSpaceIds,
  isEntityKindAllowed,
  isEntitySpaceAllowed,
  isScopeRestricted,
} from "./sync-hydrate-scope.ts";

/** +/- 60 day window applied to `calendar_event` hydration. */
const CALENDAR_EVENT_WINDOW_MS = 60 * 24 * 3600 * 1000;

/** Hydrates `document_template` rows, filtered by the scope's `allowedKinds`. */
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
    .filter((row) => isEntityKindAllowed(row.kind, hydrate.scope))
    .map((row) => ({
      entityType: "document_template",
      entityId: row.id,
      syncSeq: tplMap.get(row.id)!,
      spaceId: null,
      documentId: null,
      data: mapTemplateRow(row),
    }));
}

/** Hydrates `saved_view` rows, hiding views pinned to an unauthorized space or kind. */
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
    const mapped = mapSavedViewRow(row);
    const filterSpaceId = mapped.filter.spaceId;
    if (!isEntitySpaceAllowed(filterSpaceId ?? null, hydrate.scope)) continue;
    if (!isEntityKindAllowed(mapped.filter.kind ?? null, hydrate.scope)) continue;
    results.push({
      entityType: "saved_view",
      entityId: row.id,
      syncSeq: viewMap.get(row.id)!,
      spaceId: filterSpaceId ? asSpaceId(filterSpaceId) : null,
      documentId: null,
      data: mapped,
    });
  }
  return results;
}

/** Hydrates `space_property_schema` rows, filtered by their owning space. */
export function hydrateSpacePropertySchemaEntities(
  hydrate: SyncHydrateContext,
  spsMap: SyncSeqMap | undefined,
): SyncHydratedEntityItem[] {
  if (!spsMap || spsMap.size === 0) return [];
  const rows = loadRowsByIds([...spsMap.keys()], (chunk) =>
    hydrate.ctx.db
      .select()
      .from(spacePropertySchemas)
      .where(
        and(
          eq(spacePropertySchemas.workspaceId, hydrate.workspaceId),
          inArray(spacePropertySchemas.id, chunk),
        ),
      )
      .all(),
  );
  return rows
    .filter((row) => isEntitySpaceAllowed(row.spaceId, hydrate.scope))
    .map((row) => ({
      entityType: "space_property_schema",
      entityId: row.id,
      syncSeq: spsMap.get(row.id)!,
      spaceId: row.spaceId ? asSpaceId(row.spaceId) : null,
      documentId: null,
      data: mapSpacePropertySchemaRow(row),
    }));
}

/**
 * Hydrates `user_preferences` under STRICT `principalKey` isolation — preferences are never
 * emitted for a principal other than the caller identified by the sync scope.
 */
export function hydrateUserPreferencesEntity(
  hydrate: SyncHydrateContext,
  prefMap: SyncSeqMap | undefined,
): SyncHydratedEntityItem[] {
  const principalKey = hydrate.scope.principalKey;
  if (!prefMap?.has(principalKey)) return [];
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
      spaceId: null,
      documentId: null,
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
      spaceId: null,
      documentId: null,
      data: mapWorkspaceTagRow(row),
    }));
}

/** Hydrates `calendar_event` cache rows windowed to +/- 60 days around now. */
export function hydrateCalendarEventEntities(
  hydrate: SyncHydrateContext,
  calMap: SyncSeqMap | undefined,
): SyncHydratedEntityItem[] {
  if (!calMap || calMap.size === 0) return [];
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
      spaceId: null,
      documentId: null,
      data: mapCalendarEventCacheRow(row),
    }));
}

/** Scrubbed context-pack rules: unauthorized space ids and pinned doc ids are removed. */
function sanitizeContextPackRules(
  mapped: ReturnType<typeof mapContextPackRow>,
  hydrate: SyncHydrateContext,
  allowedPinned: ReadonlyMap<string, { readonly spaceId: string }> | null,
): ReturnType<typeof mapContextPackRow> {
  const rules = mapped.rules;
  return {
    ...mapped,
    rules: {
      ...rules,
      ...(rules.spaceIds
        ? { spaceIds: [...filterAllowedSpaceIds(rules.spaceIds, hydrate.scope)] }
        : {}),
      ...(rules.pinnedDocIds
        ? {
            pinnedDocIds: rules.pinnedDocIds.filter((docId) => allowedPinned?.has(docId) ?? false),
          }
        : {}),
    },
  };
}

/**
 * Hydrates `context_pack` rows. Under any restricted scope, unauthorized `spaceIds` and
 * non-visible `pinnedDocIds` are scrubbed from the serialized rules.
 */
export function hydrateContextPackEntities(
  hydrate: SyncHydrateContext,
  packMap: SyncSeqMap | undefined,
): SyncHydratedEntityItem[] {
  if (!packMap || packMap.size === 0) return [];
  const rows = loadRowsByIds([...packMap.keys()], (chunk) =>
    hydrate.ctx.db
      .select()
      .from(contextPacks)
      .where(and(eq(contextPacks.workspaceId, hydrate.workspaceId), inArray(contextPacks.id, chunk)))
      .all(),
  );
  const mappedPacks = rows.map((row) => ({ row, mapped: mapContextPackRow(row) }));
  const isRestricted = isScopeRestricted(hydrate.scope);
  const allPinnedIds = isRestricted
    ? mappedPacks.flatMap(({ mapped }) => mapped.rules.pinnedDocIds ?? [])
    : [];
  const allowedPinned =
    allPinnedIds.length > 0 ? loadAllowedDocumentMeta(hydrate, allPinnedIds) : null;

  return mappedPacks.map(({ row, mapped }) => ({
    entityType: "context_pack",
    entityId: row.id,
    syncSeq: packMap.get(row.id)!,
    spaceId: null,
    documentId: null,
    data: isRestricted ? sanitizeContextPackRules(mapped, hydrate, allowedPinned) : mapped,
  }));
}
