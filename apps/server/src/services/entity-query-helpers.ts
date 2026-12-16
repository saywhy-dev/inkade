import {
  CONTENT_TRUST_TIERS,
  deduplicateTags,
  InkadeError,
  isPlainRecord,
  normalizeTagKey,
  type ContentTrustTier,
  type EntityCommentRecord,
  type EntityLinkRecord,
  type OpenEntityType,
  type ProjectId,
  type ProjectRecord,
  type Space,
  type SpaceId,
  type TaskRecord,
} from "@inkade/core";
import type { InkadeDbKernel } from "@inkade/db";
import { summarizeCollectionTrust } from "../lib/trust.ts";
import type { Principal } from "../types.ts";
import {
  assertScope,
  buildEntityScopePushdown,
  getAllWorkspaceSpaces,
  loadAuthorizedProject,
} from "./scope-guard.ts";

export interface EntityQueryDeps {
  readonly kernel: InkadeDbKernel;
}

/** Scope pushdown filter shape, derived from the guard so no legacy port type leaks out. */
type EntityScopePushdownFilter = ReturnType<typeof buildEntityScopePushdown>["filter"];

export interface QueryEntitiesInput {
  readonly entityTypes?: readonly OpenEntityType[] | undefined;
  readonly spaceId?: SpaceId | undefined;
  readonly projectId?: ProjectId | undefined;
  readonly statusId?: string | undefined;
  readonly tags?: readonly string[] | undefined;
  readonly q?: string | undefined;
  readonly trustTier?: import("@inkade/core").ContentTrustTier | undefined;
  readonly propertyFilters?: Readonly<Record<string, unknown>> | undefined;
  readonly sortBy?: string | undefined;
  readonly sortDir?: "asc" | "desc" | undefined;
  readonly cursor?: string | undefined;
  readonly limit?: number | undefined;
}

export interface QueryEntitiesResponse {
  readonly items: readonly Readonly<Record<string, unknown>>[];
  readonly hasMore: boolean;
  readonly nextCursor: string | null;
  readonly trustTier?: ContentTrustTier | undefined;
  readonly untrustedDataNotice?: string | undefined;
}

const MAX_ENTITY_QUERY_LIMIT = 100;
const QUERYABLE_ENTITY_TYPES: readonly OpenEntityType[] = [
  "document",
  "task",
  "project",
  "entity_comment",
  "entity_link",
];

function decodeOffsetCursor(cursor: string | undefined): number {
  if (!cursor) return 0;
  try {
    const raw: unknown = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
    const offset =
      typeof raw === "object" && raw !== null ? (raw as { offset?: unknown }).offset : null;
    if (typeof offset === "number" && Number.isInteger(offset) && offset >= 0) {
      return offset;
    }
  } catch {
    throw new InkadeError("VALIDATION_ERROR", "Invalid entity query cursor");
  }
  throw new InkadeError("VALIDATION_ERROR", "Invalid entity query cursor");
}

function encodeOffsetCursor(offset: number): string {
  return Buffer.from(JSON.stringify({ offset }), "utf8").toString("base64url");
}

function normalizeFilterScalar(val: unknown): {
  readonly valueText?: string | undefined;
  readonly valueNumIntMin?: number | undefined;
  readonly valueNumIntMax?: number | undefined;
  readonly valueBool?: boolean | undefined;
} {
  if (typeof val === "boolean") return { valueBool: val };
  if (typeof val === "number" && Number.isFinite(val)) {
    const fixed = Math.round(val * 10000);
    return { valueNumIntMin: fixed, valueNumIntMax: fixed };
  }
  if (typeof val === "string") return { valueText: val };
  if (typeof val === "object" && val !== null && "value" in val) {
    return normalizeFilterScalar(val.value);
  }
  return {};
}

function extractSortableString(row: Readonly<Record<string, unknown>>, sortField: string): string {
  const val = row[sortField] ?? row.updatedAt;
  if (typeof val === "string") return val;
  if (typeof val === "number" || typeof val === "boolean") return String(val);
  return "";
}

function summarizeTrustResponse(
  items: readonly Readonly<Record<string, unknown>>[],
): { readonly trustTier?: ContentTrustTier | undefined; readonly untrustedDataNotice?: string | undefined } {
  const trustItems: Array<{
    readonly trustTier: ContentTrustTier;
    readonly sourceMeta?: Record<string, unknown> | null | undefined;
  }> = [];
  for (const item of items) {
    const tier = CONTENT_TRUST_TIERS.find((t) => t === item.trustTier);
    if (!tier) continue;
    trustItems.push({
      trustTier: tier,
      ...(isPlainRecord(item.sourceMeta) ? { sourceMeta: item.sourceMeta } : {}),
    });
  }
  if (trustItems.length === 0) return {};
  const summary = summarizeCollectionTrust(trustItems);
  return {
    trustTier: summary.trustTier,
    ...(summary.untrustedDataNotice ? { untrustedDataNotice: summary.untrustedDataNotice } : {}),
  };
}

async function filterEntityIdsByProperties(
  deps: EntityQueryDeps,
  principal: Principal,
  entityType: OpenEntityType,
  propertyFilters: Readonly<Record<string, unknown>> | undefined,
  scope: EntityScopePushdownFilter,
): Promise<Set<string> | null> {
  if (!propertyFilters || Object.keys(propertyFilters).length === 0) return null;
  let matched: Set<string> | null = null;
  for (const [fieldKey, rawFilter] of Object.entries(propertyFilters)) {
    const scalar = normalizeFilterScalar(rawFilter);
    const rows = await deps.kernel.object.queryPropertyIndex(principal.workspaceId, {
      entityType,
      fieldKey,
      ...scalar,
      scope,
    });
    const ids = new Set(rows.map((r) => r.entityId));
    if (matched === null) {
      matched = ids;
    } else {
      const nextMatched = new Set<string>();
      for (const id of matched) {
        if (ids.has(id)) nextMatched.add(id);
      }
      matched = nextMatched;
    }
    if (matched.size === 0) return matched;
  }
  return matched;
}

async function fetchSliceForType(
  deps: EntityQueryDeps,
  principal: Principal,
  allSpaces: readonly Space[],
  entityType: OpenEntityType,
  input: QueryEntitiesInput,
  limitPlusOne: number,
  offset: number,
): Promise<readonly Readonly<Record<string, unknown>>[]> {
  const pushdown = buildEntityScopePushdown(principal, allSpaces, entityType, {
    spaceId: input.spaceId,
  });
  if (pushdown.isEmpty) return [];

  const propIds = await filterEntityIdsByProperties(
    deps,
    principal,
    entityType,
    input.propertyFilters,
    pushdown.filter,
  );
  if (propIds && propIds.size === 0) return [];

  const normalizedTags = input.tags
    ? deduplicateTags(input.tags).map(normalizeTagKey).filter(Boolean)
    : undefined;
  const matchesCommon = (id: string, tags: readonly string[] = [], haystack = ""): boolean => {
    if (propIds && !propIds.has(id)) return false;
    if (normalizedTags?.length && !normalizedTags.every((t) => tags.includes(t))) return false;
    if (input.q && !haystack.toLowerCase().includes(input.q.toLowerCase())) return false;
    return true;
  };

  switch (entityType) {
    case "document": {
      if (input.projectId || input.statusId) return [];
      const rows = await deps.kernel.proseTree.listDocumentSummaries(principal.workspaceId, {
        spaceIds: pushdown.filter.spaceIds,
        allowedEntityTypes: pushdown.filter.allowedEntityTypes,
        tagAllowlist: pushdown.filter.tagAllowlist,
        allowedTrustTiers: pushdown.filter.allowedTrustTiers,
        spaceId: input.spaceId,
        query: input.q,
        limit: limitPlusOne,
        offset,
      });
      return rows
        .filter((d) => matchesCommon(d.id, d.tags, `${d.title} ${d.excerpt ?? ""}`))
        .map((d) => ({ entityType: "document" as const, ...d }));
    }
    case "task": {
      const res = await deps.kernel.work.listTasks(principal.workspaceId, {
        spaceId: input.spaceId,
        projectId: input.projectId,
        statusId: input.statusId as TaskRecord["statusId"] | undefined,
        tag: normalizedTags?.[0],
        q: input.q,
        limit: limitPlusOne,
        offset,
        scope: pushdown.filter,
      });
      return res.tasks
        .filter((t) => matchesCommon(t.id, t.tags, t.title))
        .map((t) => ({ entityType: "task" as const, ...t }));
    }
    case "project": {
      if (input.statusId) return [];
      const rows: readonly ProjectRecord[] = await deps.kernel.work.listProjects(
        principal.workspaceId,
        { spaceId: input.spaceId, scope: pushdown.filter },
      );
      const filtered: Readonly<Record<string, unknown>>[] = [];
      for (const p of rows) {
        if (input.projectId && p.id !== input.projectId) continue;
        const tags = await deps.kernel.object.listTagsForEntity(
          principal.workspaceId,
          "project",
          p.id,
        );
        if (matchesCommon(p.id, tags, `${p.name} ${p.summary}`)) {
          filtered.push({ entityType: "project" as const, ...p, tags });
        }
      }
      return filtered;
    }
    case "entity_comment": {
      const res = await deps.kernel.object.listComments(principal.workspaceId, {
        spaceId: input.spaceId,
        spaceIds: pushdown.filter.spaceIds,
        tagAllowlist: pushdown.filter.tagAllowlist,
        allowedTrustTiers: pushdown.filter.allowedTrustTiers,
        query: input.q,
        limit: limitPlusOne,
        offset,
      });
      return res.comments
        .filter((c: EntityCommentRecord) => matchesCommon(c.id, [], c.bodyMarkdown))
        .map((c) => ({ entityType: "entity_comment" as const, ...c }));
    }
    case "entity_link": {
      const links: readonly EntityLinkRecord[] = await deps.kernel.object.listLinks(
        principal.workspaceId,
        { scope: pushdown.filter, limit: limitPlusOne },
      );
      return links
        .filter((l) => matchesCommon(l.id, [], l.relationKind))
        .map((l) => ({ entityType: "entity_link" as const, ...l }));
    }
    default: {
      if (!entityType.startsWith("custom:")) return [];
      const result = await deps.kernel.object.listObjects(principal.workspaceId, {
        typeId: entityType,
        ...(input.spaceId !== undefined ? { spaceId: input.spaceId } : {}),
        ...(input.trustTier !== undefined ? { trustTier: input.trustTier } : {}),
        includeTrashed: false,
        scope: pushdown.filter,
        limit: Math.min(500, limitPlusOne + offset),
      });
      const objects = result.objects.slice(offset);
      const filtered: Readonly<Record<string, unknown>>[] = [];
      for (const object of objects) {
        const tags = await deps.kernel.object.listTagsForEntity(
          principal.workspaceId,
          object.typeId,
          object.id,
        );
        if (matchesCommon(object.id, tags, `${object.title} ${object.summary}`)) {
          filtered.push({ entityType: object.typeId, ...object, tags });
        }
        if (filtered.length >= limitPlusOne) break;
      }
      return filtered;
    }
  }
}

export async function queryEntitiesOp(
  deps: EntityQueryDeps,
  principal: Principal,
  input: QueryEntitiesInput,
): Promise<QueryEntitiesResponse> {
  const limit = Math.max(1, Math.min(MAX_ENTITY_QUERY_LIMIT, input.limit ?? 50));
  const offset = decodeOffsetCursor(input.cursor);
  const allSpaces = await getAllWorkspaceSpaces(deps.kernel, principal.workspaceId);

  if (input.spaceId) {
    if (!allSpaces.some((s) => s.id === input.spaceId)) {
      throw new InkadeError("NOT_FOUND", `Space "${input.spaceId}" not found`);
    }
    assertScope(
      principal.scope,
      "read",
      { entityType: input.entityTypes?.[0] ?? "document", spaceId: input.spaceId },
      allSpaces,
    );
  }
  if (input.projectId) {
    await loadAuthorizedProject(
      deps.kernel,
      principal,
      input.projectId,
      "read",
    );
  }

  const baseTypes: readonly OpenEntityType[] =
    input.entityTypes?.length ? input.entityTypes : ["document"];
  const requestedTypes = baseTypes.filter(
    (t) => QUERYABLE_ENTITY_TYPES.includes(t) || t.startsWith("custom:"),
  );

  if (requestedTypes.length === 1 && requestedTypes[0]) {
    const batch = await fetchSliceForType(
      deps,
      principal,
      allSpaces,
      requestedTypes[0],
      input,
      limit + 1,
      offset,
    );
    const hasMore = batch.length > limit;
    const items = hasMore ? batch.slice(0, limit) : batch;
    return {
      items,
      hasMore,
      nextCursor: hasMore ? encodeOffsetCursor(offset + limit) : null,
      ...summarizeTrustResponse(items),
    };
  }

  const perTypeLimit = Math.min(MAX_ENTITY_QUERY_LIMIT, limit + 1);
  const allBatches = await Promise.all(
    requestedTypes.map((et) => fetchSliceForType(deps, principal, allSpaces, et, input, perTypeLimit, 0)),
  );
  const dirFactor = input.sortDir === "asc" ? 1 : -1;
  const sortField = input.sortBy ?? "updatedAt";
  const merged = allBatches.flat().sort((a, b) => {
    const va = extractSortableString(a, sortField);
    const vb = extractSortableString(b, sortField);
    return va.localeCompare(vb) * dirFactor;
  });
  const hasMore = merged.length > offset + limit;
  const items = merged.slice(offset, offset + limit);
  return {
    items,
    hasMore,
    nextCursor: hasMore ? encodeOffsetCursor(offset + limit) : null,
    ...summarizeTrustResponse(items),
  };
}
