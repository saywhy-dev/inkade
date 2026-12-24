import {
  formatPropertyScalar,
  isPlainRecord,
  LIBRARY_SORT_FIELDS,
  OBJECT_QUERY_MAX_LIMIT,
  OBJECT_QUERY_SORT_FIELDS,
  PROPERTY_KEY_REGEX,
  QUERY_FILTER_OPERATORS,
  savedViewTargetEntityType,
  SORT_DIRECTIONS,
  type LibrarySortField,
  type ObjectQueryAST,
  type ObjectQuerySortField,
  type OpenEntityType,
  type QueryScalarPrimitive,
  type SavedView,
  type SortDirection,
} from "@inkade/core";
import {
  executeReplicaFirstQuery,
  useInkadeClient,
  useOptionalSyncEngine,
} from "@inkade/client-runtime";
import { useInkadeTranslation } from "@inkade/i18n";
import type { LocalReplicaStore } from "@inkade/sync-engine";
import { useQuery, type UseQueryResult } from "@tanstack/react-query";
import { useMemo } from "react";

export interface NormalizedOpenObjectPropertyFilter {
  readonly key: string;
  readonly value: QueryScalarPrimitive;
}

export interface OpenObjectSavedViewItem {
  readonly id: string;
  readonly entityType: string;
  readonly title: string;
  readonly summary: string;
  readonly properties: Readonly<Record<string, unknown>>;
  readonly tags: readonly string[];
  readonly updatedAt: string;
}

export interface OpenObjectSavedViewResult {
  readonly items: readonly OpenObjectSavedViewItem[];
  readonly hasMore: boolean;
  readonly nextCursor: string | null;
  readonly source: "remote" | "replica";
}

type EntityQuerySortField = Exclude<LibrarySortField, "kind">;
type AstEntitySortField = Extract<
  ObjectQuerySortField,
  | typeof OBJECT_QUERY_SORT_FIELDS.byKey.UpdatedAt
  | typeof OBJECT_QUERY_SORT_FIELDS.byKey.CreatedAt
  | typeof OBJECT_QUERY_SORT_FIELDS.byKey.Title
>;

const DEFAULT_OPEN_OBJECT_LIMIT = 50;
const MAX_REPLICA_FILTER_PAGES = 10;

function readStringField(record: Readonly<Record<string, unknown>>, key: string): string {
  const value = record[key];
  if (typeof value === "string") return value;
  return "";
}

function extractFilterScalar(rawValue: unknown): QueryScalarPrimitive | undefined {
  if (typeof rawValue === "boolean") return rawValue;
  if (typeof rawValue === "number" && Number.isFinite(rawValue)) return rawValue;
  if (typeof rawValue === "string") {
    const trimmed = rawValue.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  }
  if (isPlainRecord(rawValue) && "value" in rawValue) {
    const op = rawValue["op"];
    if (op !== undefined && op !== QUERY_FILTER_OPERATORS.byKey.Eq) return undefined;
    return extractFilterScalar(rawValue["value"]);
  }
  return undefined;
}

export function normalizeOpenObjectPropertyFilters(
  raw: Readonly<Record<string, unknown>> | undefined,
): {
  readonly entries: readonly NormalizedOpenObjectPropertyFilter[];
  readonly record: Readonly<Record<string, QueryScalarPrimitive>> | undefined;
} {
  if (!raw || !isPlainRecord(raw)) return { entries: [], record: undefined };
  const entries: NormalizedOpenObjectPropertyFilter[] = [];
  const record: Record<string, QueryScalarPrimitive> = {};
  for (const [key, rawValue] of Object.entries(raw)) {
    if (!PROPERTY_KEY_REGEX.test(key)) continue;
    const scalar = extractFilterScalar(rawValue);
    if (scalar === undefined) continue;
    entries.push({ key, value: scalar });
    record[key] = scalar;
  }
  return { entries, record: entries.length > 0 ? record : undefined };
}

function resolveEntityQuerySortBy(raw: string | undefined): EntityQuerySortField {
  if (raw === LIBRARY_SORT_FIELDS.byKey.CreatedAt) return LIBRARY_SORT_FIELDS.byKey.CreatedAt;
  if (raw === LIBRARY_SORT_FIELDS.byKey.Title) return LIBRARY_SORT_FIELDS.byKey.Title;
  return LIBRARY_SORT_FIELDS.byKey.UpdatedAt;
}

function resolveAstSortField(sortBy: EntityQuerySortField): AstEntitySortField {
  if (sortBy === LIBRARY_SORT_FIELDS.byKey.CreatedAt) return OBJECT_QUERY_SORT_FIELDS.byKey.CreatedAt;
  if (sortBy === LIBRARY_SORT_FIELDS.byKey.Title) return OBJECT_QUERY_SORT_FIELDS.byKey.Title;
  return OBJECT_QUERY_SORT_FIELDS.byKey.UpdatedAt;
}

function normalizeServerEntityItem(
  raw: Readonly<Record<string, unknown>>,
  fallbackType: OpenEntityType,
): OpenObjectSavedViewItem {
  const id = readStringField(raw, "id");
  const rawEntityType = readStringField(raw, "entityType");
  const entityType = rawEntityType.length > 0 ? rawEntityType : fallbackType;
  const rawTitle = readStringField(raw, "title");
  const title = rawTitle.trim().length > 0 ? rawTitle : id;
  const summary = readStringField(raw, "summary");
  const properties = isPlainRecord(raw["data"]) ? raw["data"] : {};
  const tags = Array.isArray(raw["tags"])
    ? raw["tags"].filter((item): item is string => typeof item === "string")
    : [];
  const updatedAt = readStringField(raw, "updatedAt");
  return { id, entityType, title, summary, properties, tags, updatedAt };
}

function normalizeReplicaEntityItem(
  entityId: string,
  entityType: string,
  updatedAt: string,
  rawData: unknown,
): OpenObjectSavedViewItem {
  const record = isPlainRecord(rawData) ? rawData : {};
  const rawTitle = readStringField(record, "title");
  const title = rawTitle.trim().length > 0 ? rawTitle : entityId;
  const summary = readStringField(record, "summary");
  const properties = isPlainRecord(record["data"]) ? record["data"] : {};
  const tags = Array.isArray(record["tags"])
    ? record["tags"].filter((item): item is string => typeof item === "string")
    : [];
  return { id: entityId, entityType, title, summary, properties, tags, updatedAt };
}

export function formatOpenObjectPropertySummary(
  properties: Readonly<Record<string, unknown>>,
  maxEntries = 6,
): readonly { readonly key: string; readonly value: string }[] {
  const summary: { readonly key: string; readonly value: string }[] = [];
  for (const [key, value] of Object.entries(properties)) {
    const formatted = formatPropertyScalar(value).trim();
    if (!formatted) continue;
    summary.push({ key, value: formatted });
    if (summary.length >= maxEntries) break;
  }
  return summary;
}

function matchesScalarFilterValue(actual: unknown, expected: QueryScalarPrimitive): boolean {
  if (Array.isArray(actual)) {
    return actual.some((el) => matchesScalarFilterValue(el, expected));
  }
  if (typeof expected === "string" && typeof actual === "string") {
    return actual.trim().toLowerCase() === expected.trim().toLowerCase();
  }
  if (typeof expected === "number" && typeof actual === "number" && Number.isFinite(actual)) {
    return Math.round(actual * 10000) === Math.round(expected * 10000);
  }
  return actual === expected;
}

function matchesOpenObjectPropertyFilters(
  properties: Readonly<Record<string, unknown>>,
  filterEntries: readonly NormalizedOpenObjectPropertyFilter[],
): boolean {
  return filterEntries.every((entry) =>
    matchesScalarFilterValue(properties[entry.key], entry.value),
  );
}

async function readOpenObjectSavedViewFromReplica(params: {
  readonly replicaStore: LocalReplicaStore;
  readonly targetEntityType: OpenEntityType;
  readonly view: SavedView;
  readonly filterEntries: readonly NormalizedOpenObjectPropertyFilter[];
  readonly sortBy: EntityQuerySortField;
  readonly sortDir: SortDirection;
  readonly needle: string;
}): Promise<OpenObjectSavedViewResult | null> {
  if (typeof params.replicaStore.queryEntitiesByAst !== "function") return null;
  const tags = params.view.filter.tag ? [params.view.filter.tag] : undefined;
  const astBase: Omit<ObjectQueryAST, "cursor" | "limit"> = {
    entityTypes: [params.targetEntityType],
    ...(params.view.filter.spaceId ? { spaceIds: [params.view.filter.spaceId] } : {}),
    ...(tags ? { tags, tagMode: "all" as const } : {}),
    includeTrashed: false,
    includeSystem: false,
    // Intentionally omit `ast.q` (FTS is document-only in memory-query-evaluator) and apply
    // normalized `propertyFilter` predicates directly so custom:* records match even when no
    // `entity_property_schema` row is present in the local replica.
    sort: [{ field: resolveAstSortField(params.sortBy), dir: params.sortDir }],
  };

  const needsPostFilter = params.needle.length > 0 || params.filterEntries.length > 0;
  if (!needsPostFilter) {
    const page = await params.replicaStore.queryEntitiesByAst(
      { ...astBase, limit: DEFAULT_OPEN_OBJECT_LIMIT },
      {},
    );
    return {
      items: page.items.map((item) =>
        normalizeReplicaEntityItem(item.entityId, item.entityType, item.updatedAt, item.data),
      ),
      hasMore: page.hasMore,
      nextCursor: page.nextCursor,
      source: "replica",
    };
  }

  const matched: OpenObjectSavedViewItem[] = [];
  let cursor: string | undefined;
  let hasMore = false;
  let nextCursor: string | null = null;
  const seenCursors = new Set<string>();
  for (let pageIdx = 0; pageIdx < MAX_REPLICA_FILTER_PAGES; pageIdx += 1) {
    const page = await params.replicaStore.queryEntitiesByAst(
      {
        ...astBase,
        limit: OBJECT_QUERY_MAX_LIMIT,
        ...(cursor ? { cursor } : {}),
      },
      {},
    );
    for (const row of page.items) {
      const normalized = normalizeReplicaEntityItem(
        row.entityId,
        row.entityType,
        row.updatedAt,
        row.data,
      );
      if (!matchesOpenObjectPropertyFilters(normalized.properties, params.filterEntries)) {
        continue;
      }
      if (
        params.needle.length > 0 &&
        !normalized.title.toLowerCase().includes(params.needle) &&
        !normalized.summary.toLowerCase().includes(params.needle)
      ) {
        continue;
      }
      matched.push(normalized);
    }
    hasMore = page.hasMore;
    nextCursor = page.nextCursor;
    if (!page.hasMore || !page.nextCursor || page.items.length === 0 || matched.length >= DEFAULT_OPEN_OBJECT_LIMIT) {
      break;
    }
    if (seenCursors.has(page.nextCursor)) break;
    seenCursors.add(page.nextCursor);
    cursor = page.nextCursor;
  }
  return {
    items: matched.slice(0, DEFAULT_OPEN_OBJECT_LIMIT),
    hasMore: hasMore || matched.length > DEFAULT_OPEN_OBJECT_LIMIT,
    nextCursor,
    source: "replica",
  };
}

export function useOpenObjectSavedViewQuery(view: SavedView | null): {
  readonly targetEntityType: OpenEntityType | null;
  readonly query: UseQueryResult<OpenObjectSavedViewResult, Error>;
} {
  const { t } = useInkadeTranslation();
  const client = useInkadeClient();
  const syncCtx = useOptionalSyncEngine();

  const targetEntityType = view ? savedViewTargetEntityType(view) : null;
  const normalizedFilters = useMemo(
    () => normalizeOpenObjectPropertyFilters(view?.filter.propertyFilter),
    [view?.filter.propertyFilter],
  );
  const sortBy = resolveEntityQuerySortBy(view?.filter.sortBy);
  const sortDir: SortDirection = view?.filter.sortDir ?? SORT_DIRECTIONS.byKey.Desc;
  const trimmedQuery = view?.filter.query?.trim() ?? "";
  const queryNeedle = trimmedQuery.toLowerCase();

  const query = useQuery<OpenObjectSavedViewResult, Error>({
    queryKey: [
      "open-object-saved-view",
      view?.id ?? null,
      targetEntityType,
      view?.filter.spaceId ?? null,
      view?.filter.tag ?? null,
      trimmedQuery,
      sortBy,
      sortDir,
      normalizedFilters.entries,
    ],
    enabled: Boolean(view && targetEntityType),
    queryFn: () => {
      if (!view || !targetEntityType) {
        return Promise.resolve({
          items: [],
          hasMore: false,
          nextCursor: null,
          source: "remote" as const,
        });
      }
      return executeReplicaFirstQuery<OpenObjectSavedViewResult>({
        syncCtx,
        fetchRemote: async () => {
          const response = await client.entities.query({
            entityTypes: [targetEntityType],
            ...(view.filter.spaceId ? { spaceId: view.filter.spaceId } : {}),
            ...(view.filter.tag ? { tags: [view.filter.tag] } : {}),
            ...(trimmedQuery ? { q: trimmedQuery } : {}),
            ...(normalizedFilters.record ? { propertyFilters: normalizedFilters.record } : {}),
            sortBy,
            sortDir,
            limit: DEFAULT_OPEN_OBJECT_LIMIT,
          });
          return {
            items: response.items.map((item) => normalizeServerEntityItem(item, targetEntityType)),
            hasMore: response.hasMore,
            nextCursor: response.nextCursor,
            source: "remote",
          };
        },
        readReplica: (replicaStore) => {
          if (syncCtx?.engine?.getState().bootstrapComplete !== true) return Promise.resolve(null);
          return readOpenObjectSavedViewFromReplica({
            replicaStore,
            targetEntityType,
            view,
            filterEntries: normalizedFilters.entries,
            sortBy,
            sortDir,
            needle: queryNeedle,
          });
        },
        emptyErrorMessage: t("library.openObjectViewOfflineUnavailable"),
      });
    },
  });

  return { targetEntityType, query };
}
