import {
  actorTypeSchema,
  asDocumentId,
  asSpaceId,
  asUserId,
  asWorkspaceId,
  compileObjectQueryToSql,
  contentTrustTierSchema,
  documentKindSchema,
  documentStatusSchema,
  documentVisibilitySchema,
  encodeObjectQueryCursor,
  evaluateViewQueryOnDocuments,
  InkadeError,
  jsonRecordSchema,
  normalizeTagKey,
  OBJECT_QUERY_MAX_LIMIT,
  OBJECT_QUERY_SORT_FIELDS,
  parseJsonWithSchema,
  PROPERTY_SCHEMA_SCOPE_TYPES,
  resolveEffectivePropertySchema,
  viewQueryRequestSchema,
  type DocumentSummary,
  type DocumentTriageState,
  type ObjectQueryAST,
  type ObjectQueryFilterLeaf,
  type ObjectQueryScopeFilter,
  type PropertyFieldDefinition,
  type Space,
  type SpaceId,
  type ViewQueryRequest,
  type ViewQueryResponse,
  CORE_ENTITY_TYPES,
  QUERY_FILTER_OPERATORS,
  SORT_DIRECTIONS,
} from "@inkade/core";
import type {
  DiscoverGuidanceMetaItem,
  DiscoverSchemaInput,
  DiscoverSchemaResponse,
  QueryEntitiesResponse,
} from "@inkade/core/contracts";
import type { Principal } from "../types.ts";
import {
  queryEntitiesOp,
  type EntityQueryDeps,
  type ServerQueryEntitiesInput,
} from "./entity-query-helpers.ts";
import { discoverSchemaOp } from "./entity-schema-discover.ts";
import { assertScope, buildEntityScopePushdown, getAllWorkspaceSpaces } from "./scope-guard.ts";

export type ViewQueryServiceDeps = EntityQueryDeps;
export type {
  DiscoverGuidanceMetaItem,
  DiscoverSchemaInput,
  DiscoverSchemaResponse,
  QueryEntitiesResponse,
  ServerQueryEntitiesInput,
};

interface RawViewDocRow {
  readonly id: string;
  readonly workspace_id: string;
  readonly space_id: string;
  readonly kind: string;
  readonly title: string;
  readonly icon: string | null;
  readonly doc_status: string | null;
  readonly slug: string;
  readonly daily_date: string | null;
  readonly visibility: string;
  readonly trust_tier: string;
  readonly owner_attested_at: string | null;
  readonly owner_attested_by: string | null;
  readonly owner_attested_hash: string | null;
  readonly excerpt: string;
  readonly source_url: string | null;
  readonly source_meta_json: string | null;
  readonly properties_json: string | null;
  readonly version: number;
  readonly pinned: number;
  readonly unread_agent_update: number;
  readonly last_edited_by_type: string;
  readonly trashed_at: string | null;
  readonly trash_generation?: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

interface RawDocTagRow {
  readonly entity_id: string;
  readonly tag_key: string;
}

interface RawDocTriageRow {
  readonly document_id: string;
  readonly archived: number;
  readonly snoozed_until: string | null;
  readonly marked_unread: number;
  readonly note_markdown: string | null;
}

function buildSpaceChain(allSpaces: readonly Space[], spaceId: SpaceId): Space[] {
  const byId = new Map(allSpaces.map((s) => [s.id, s]));
  const chain: Space[] = [];
  const seen = new Set<SpaceId>();
  let cur: SpaceId | null = spaceId;
  while (cur && !seen.has(cur)) {
    seen.add(cur);
    const found = byId.get(cur);
    if (!found) break;
    chain.push(found);
    cur = found.parentId;
  }
  return chain.reverse();
}

export class ViewQueryService {
  constructor(private readonly deps: ViewQueryServiceDeps) {}

  private async resolveDocumentSchemaFields(
    principal: Principal,
    allSpaces: readonly Space[],
    spaceId?: SpaceId,
  ): Promise<PropertyFieldDefinition[]> {
    const schemas = await this.deps.kernel.object.listPropertySchemas(
      principal.workspaceId,
      "document",
    );
    const workspaceLayer = schemas.find((s) => s.scopeType === PROPERTY_SCHEMA_SCOPE_TYPES.byKey.Workspace)?.fields;
    const spaceChain = spaceId
      ? buildSpaceChain(allSpaces, spaceId).map(
          (sp) => schemas.find((s) => s.scopeType === PROPERTY_SCHEMA_SCOPE_TYPES.byKey.Space && s.scopeId === sp.id)?.fields ?? [],
        )
      : [];
    return resolveEffectivePropertySchema({ workspace: workspaceLayer, spaceChain });
  }

  async queryView(principal: Principal, rawInput: ViewQueryRequest): Promise<ViewQueryResponse> {
    const request = viewQueryRequestSchema.parse(rawInput);
    const allSpaces = await getAllWorkspaceSpaces(this.deps.kernel, principal.workspaceId);

    if (request.spaceId) {
      if (!allSpaces.some((s) => s.id === request.spaceId)) {
        throw new InkadeError("NOT_FOUND", `Space "${request.spaceId}" not found`);
      }
      assertScope(
        principal.scope,
        "read",
        {
          entityType: CORE_ENTITY_TYPES.byKey.Document,
          spaceId: request.spaceId,
        },
        allSpaces,
      );
    }

    const tagPrefix = request.tag ? normalizeTagKey(request.tag) : "";
    const pushdown = buildEntityScopePushdown(principal, allSpaces, "document", {
      spaceId: request.spaceId,
      ...(request.kind ? { entitySubtypes: [request.kind] } : {}),
      ...(tagPrefix ? { tag: tagPrefix } : {}),
    });
    if (pushdown.isEmpty) {
      return {
        documents: [],
        totalCount: 0,
        limit: request.limit,
        offset: request.offset,
        hasMore: false,
        schemaFields: [],
        numericAggregates: [],
      };
    }

    const astFilters: ObjectQueryFilterLeaf[] = [];
    if (request.kind) {
      astFilters.push({ field: "kind", op: QUERY_FILTER_OPERATORS.byKey.Eq, value: request.kind });
    }
    if (request.pinnedOnly) {
      astFilters.push({ field: "pinned", op: QUERY_FILTER_OPERATORS.byKey.Eq, value: true });
    }
    if (request.unreadOnly) {
      astFilters.push({ field: "unread_agent_update", op: QUERY_FILTER_OPERATORS.byKey.Eq, value: true });
    }

    const baseAst: Omit<ObjectQueryAST, "cursor"> = {
      entityTypes: ["document"],
      ...(request.spaceId
        ? { spaceIds: [request.spaceId] }
        : pushdown.filter.spaceIds !== undefined
          ? { spaceIds: pushdown.filter.spaceIds }
          : {}),
      ...(tagPrefix ? { tagPrefixes: [tagPrefix] } : {}),
      filters: astFilters,
      sort: [
        { field: OBJECT_QUERY_SORT_FIELDS.byKey.Pinned, dir: SORT_DIRECTIONS.byKey.Desc },
        { field: OBJECT_QUERY_SORT_FIELDS.byKey.UpdatedAt, dir: SORT_DIRECTIONS.byKey.Desc },
      ],
      limit: OBJECT_QUERY_MAX_LIMIT,
    };

    const scopeFilter: ObjectQueryScopeFilter = {
      workspaceId: principal.workspaceId,
      ...(pushdown.filter.spaceIds !== undefined ? { spaceIds: pushdown.filter.spaceIds } : {}),
      ...(pushdown.filter.allowedEntityTypes !== undefined
        ? { allowedEntityTypes: pushdown.filter.allowedEntityTypes }
        : {}),
      ...(pushdown.filter.tagAllowlist !== undefined
        ? { tagAllowlist: pushdown.filter.tagAllowlist }
        : {}),
      ...(pushdown.filter.allowedTrustTiers !== undefined
        ? { allowedTrustTiers: pushdown.filter.allowedTrustTiers }
        : {}),
      ...(pushdown.filter.entitySubtypes !== undefined
        ? { entitySubtypes: pushdown.filter.entitySubtypes }
        : {}),
      allowedVisibilities: ["user"],
    };

    const [rawDocRows, fields] = await Promise.all([
      Promise.resolve(this.loadAllViewDocRows(baseAst, scopeFilter)),
      this.resolveDocumentSchemaFields(principal, allSpaces, request.spaceId),
    ]);

    const docs = this.hydrateViewDocuments(principal.workspaceId, rawDocRows);
    return evaluateViewQueryOnDocuments(docs, fields, request);
  }

  private loadAllViewDocRows(
    baseAst: Omit<ObjectQueryAST, "cursor">,
    scopeFilter: ObjectQueryScopeFilter,
  ): RawViewDocRow[] {
    const allRows: RawViewDocRow[] = [];
    let cursor: string | undefined;
    do {
      const ast: ObjectQueryAST = cursor !== undefined ? { ...baseAst, cursor } : baseAst;
      const compiled = compileObjectQueryToSql(ast, scopeFilter, "server", { overfetchOne: true });
      if (compiled.isEmpty) break;
      const pageRows = this.deps.kernel.sqlite
        .query<RawViewDocRow, (string | number)[]>(compiled.sql)
        .all(...compiled.params);
      const hasMore = pageRows.length > compiled.limit;
      if (hasMore) pageRows.pop();
      allRows.push(...pageRows);
      const lastRow = pageRows[pageRows.length - 1];
      cursor =
        hasMore && lastRow
          ? encodeObjectQueryCursor({
              v: 1,
              sort: compiled.effectiveSort,
              values: [lastRow.pinned, lastRow.updated_at],
              id: lastRow.id,
            })
          : undefined;
    } while (cursor !== undefined);
    return allRows;
  }

  private hydrateViewDocuments(
    workspaceId: string,
    rawRows: readonly RawViewDocRow[],
  ): DocumentSummary[] {
    if (rawRows.length === 0) return [];
    const docIds = rawRows.map((r) => r.id);
    const tagsByDoc = new Map<string, string[]>();
    const triageByDoc = new Map<string, DocumentTriageState>();

    for (let start = 0; start < docIds.length; start += 400) {
      const chunk = docIds.slice(start, start + 400);
      const placeholders = chunk.map(() => "?").join(", ");
      const tagRows = this.deps.kernel.sqlite
        .query<RawDocTagRow, string[]>(
          `SELECT entity_id, tag_key FROM entity_tags
           WHERE workspace_id = ? AND entity_type = 'document' AND deleted_at IS NULL
             AND entity_id IN (${placeholders})`,
        )
        .all(workspaceId, ...chunk);
      for (const row of tagRows) {
        const list = tagsByDoc.get(row.entity_id) ?? [];
        list.push(row.tag_key);
        tagsByDoc.set(row.entity_id, list);
      }

      const triageRows = this.deps.kernel.sqlite
        .query<RawDocTriageRow, string[]>(
          `SELECT document_id, archived, snoozed_until, marked_unread, note_markdown
           FROM document_triage WHERE document_id IN (${placeholders})`,
        )
        .all(...chunk);
      for (const t of triageRows) {
        triageByDoc.set(t.document_id, {
          archived: Boolean(t.archived),
          snoozedUntil: t.snoozed_until,
          markedUnread: Boolean(t.marked_unread),
          noteMarkdown: t.note_markdown,
        });
      }
    }

    return rawRows.map((row) => {
      const docStatus = row.doc_status ? documentStatusSchema.parse(row.doc_status) : null;
      const triage = triageByDoc.get(row.id);
      return {
        id: asDocumentId(row.id),
        workspaceId: asWorkspaceId(row.workspace_id),
        spaceId: asSpaceId(row.space_id),
        kind: documentKindSchema.parse(row.kind),
        visibility: documentVisibilitySchema.parse(row.visibility),
        trustTier: contentTrustTierSchema.parse(row.trust_tier),
        ownerAttestedAt: row.owner_attested_at,
        ownerAttestedBy: row.owner_attested_by !== null ? asUserId(row.owner_attested_by) : null,
        ownerAttestedHash: row.owner_attested_hash,
        triage: triage ?? null,
        title: row.title,
        icon: row.icon,
        docStatus,
        slug: row.slug,
        dailyDate: row.daily_date,
        excerpt: row.excerpt,
        tags: tagsByDoc.get(row.id) ?? [],
        sourceUrl: row.source_url,
        sourceMeta: parseJsonWithSchema(row.source_meta_json, jsonRecordSchema.nullable(), null),
        properties: parseJsonWithSchema(row.properties_json, jsonRecordSchema.nullable(), null),
        version: row.version,
        pinned: Boolean(row.pinned),
        unreadAgentUpdate: Boolean(row.unread_agent_update),
        lastEditedByType: actorTypeSchema.parse(row.last_edited_by_type),
        trashedAt: row.trashed_at,
        trashGeneration: row.trashed_at !== null ? (row.trash_generation ?? null) : null,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      };
    });
  }

  queryEntities(principal: Principal, input: ServerQueryEntitiesInput): Promise<QueryEntitiesResponse> {
    return queryEntitiesOp(this.deps, principal, input);
  }

  discoverSchema(
    principal: Principal,
    input: DiscoverSchemaInput = {},
  ): Promise<DiscoverSchemaResponse> {
    return discoverSchemaOp(this.deps, principal, input);
  }
}
