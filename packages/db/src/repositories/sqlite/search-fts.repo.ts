import {
  asDocumentId,
  asOutlineNodeId,
  asProjectId,
  asSpaceId,
  buildFtsMatchQuery,
  InkadeError,
  type ContentTrustTier,
  type DocumentKind,
  type EntityType,
  type SearchHit,
  type WorkspaceId,
} from "@inkade/core";
import type {
  SearchFtsOptions,
  SearchFtsPageResult,
  SearchFtsRepo,
  UpsertSearchIndexFtsInput,
} from "../ports/search-fts.port.ts";
import {
  deleteEntitySearchIndexSync,
  deleteSearchIndexByPrefixSync,
  deleteSearchIndexByScopeRootSync,
  loadTagsForEntitiesSync,
  nowIso,
  syncToPromise,
  upsertSearchIndexAndFtsSync,
  type SqliteRepoContext,
} from "./helpers/index.ts";
import { buildSqlEntityScopePushdown } from "./scope-pushdown.ts";

interface RawSearchFtsRow {
  readonly entity_key: string;
  readonly entity_type: EntityType;
  readonly entity_subtype: string | null;
  readonly entity_id: string;
  readonly scope_root_id: string;
  readonly project_id: string | null;
  readonly space_id: string;
  readonly trust_tier: ContentTrustTier;
  readonly updated_at: string;
  readonly title: string;
  readonly snippet: string | null;
  readonly rank: number;
}

function encodeSearchCursor(rank: number, entityKey: string): string {
  return Buffer.from(JSON.stringify({ rank, entityKey }), "utf8").toString("base64url");
}

function decodeSearchCursor(raw: string): { readonly rank: number; readonly entityKey: string } {
  try {
    const parsed: unknown = JSON.parse(Buffer.from(raw, "base64url").toString("utf8"));
    if (
      typeof parsed !== "object" ||
      parsed === null ||
      Array.isArray(parsed) ||
      typeof (parsed as { rank?: unknown }).rank !== "number" ||
      !Number.isFinite((parsed as { rank: number }).rank) ||
      typeof (parsed as { entityKey?: unknown }).entityKey !== "string" ||
      (parsed as { entityKey: string }).entityKey.length === 0
    ) {
      throw new InkadeError("VALIDATION_ERROR", "Invalid search cursor");
    }
    return {
      rank: (parsed as { rank: number }).rank,
      entityKey: (parsed as { entityKey: string }).entityKey,
    };
  } catch (err) {
    if (err instanceof InkadeError) throw err;
    throw new InkadeError("VALIDATION_ERROR", "Invalid search cursor", {
      cause: err instanceof Error ? err.message : String(err),
    });
  }
}

function highlightSnippetFallback(snippet: string, rawQuery: string): string {
  if (!snippet || snippet.includes("<mark>")) return snippet;
  const terms = rawQuery
    .trim()
    .split(/[^\p{L}\p{N}_]+/u)
    .map((t) => t.trim())
    .filter((t) => t.length >= 1)
    .sort((a, b) => b.length - a.length);
  if (terms.length === 0) return snippet;
  const regex = new RegExp(
    `(${terms.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})`,
    "gi",
  );
  return snippet.replace(regex, "<mark>$1</mark>");
}

function resolveEntitySubtypesFilter(options: SearchFtsOptions | undefined): readonly string[] | undefined {
  if (options?.entitySubtype && options.entitySubtypes) {
    return options.entitySubtypes.filter((s) => s === options.entitySubtype);
  }
  if (options?.entitySubtype) return [options.entitySubtype];
  return options?.entitySubtypes;
}

export class SqliteSearchFtsRepo implements SearchFtsRepo {
  constructor(private readonly ctx: SqliteRepoContext) {}

  private loadTagsByEntity(
    workspaceId: WorkspaceId,
    rows: readonly RawSearchFtsRow[],
  ): Map<string, string[]> {
    const idsByType = new Map<EntityType, string[]>();
    for (const row of rows) {
      const list = idsByType.get(row.entity_type) ?? [];
      list.push(row.entity_id);
      idsByType.set(row.entity_type, list);
    }
    const merged = new Map<string, string[]>();
    for (const [entityType, entityIds] of idsByType.entries()) {
      const loaded = loadTagsForEntitiesSync(this.ctx.db, workspaceId, entityType, entityIds);
      for (const [entityId, tags] of loaded.entries()) {
        merged.set(`${entityType}:${entityId}`, tags);
      }
    }
    return merged;
  }

  private buildSearchQuerySpec(
    workspaceId: WorkspaceId,
    query: string,
    options: SearchFtsOptions,
  ): {
    readonly whereSql: string;
    readonly keysetClause: string;
    readonly params: Array<string | number>;
    readonly limit: number;
  } | null {
    const ftsQuery = buildFtsMatchQuery(query);
    if (!ftsQuery) return null;

    const whereClauses: string[] = [
      "si.workspace_id = ?",
      "si.trashed_at IS NULL",
      "er.trashed_at IS NULL",
      "search_fts.workspace_id = ?",
      "search_fts MATCH ?",
    ];
    if (!options.includeSystem) {
      whereClauses.push("(d.id IS NULL OR d.visibility = 'user')");
    }

    const params: Array<string | number> = [
      query.trim(),
      workspaceId,
      workspaceId,
      ftsQuery,
    ];
    if (options.projectId) {
      whereClauses.push("si.project_id = ?");
      params.push(options.projectId);
    }

    const entityTypes = options.entityType ? [options.entityType] : (["*"] as const);
    const scopeOk = buildSqlEntityScopePushdown(
      whereClauses,
      params,
      entityTypes,
      {
        spaceId: options.spaceId,
        spaceIds: options.spaceIds,
        entitySubtypes: resolveEntitySubtypesFilter(options),
        allowedEntityTypes: options.allowedEntityTypes,
        tag: options.tag,
        tags: options.tags,
        tagAllowlist: options.tagAllowlist,
        allowedTrustTiers: options.allowedTrustTiers,
        includeSystem: options.includeSystem,
      },
      {
        workspaceIdExpr: "si.workspace_id",
        entityIdExpr: "si.entity_id",
        spaceIdCol: "si.space_id",
        entityTypeCol: "si.entity_type",
        entitySubtypeCol: "si.entity_subtype",
        trustTierCol: "si.trust_tier",
      },
    );
    if (!scopeOk) return null;

    const cursor = options.cursor ? decodeSearchCursor(options.cursor) : null;
    const limit = Math.min(Math.max(options.limit ?? 25, 1), 100);
    const keysetClause = cursor ? "WHERE (rank > ? OR (rank = ? AND entity_key > ?))" : "";
    if (cursor) params.push(cursor.rank, cursor.rank, cursor.entityKey);
    params.push(limit + 1);
    return { whereSql: whereClauses.join(" AND "), keysetClause, params, limit };
  }

  private mapSearchRowToHit(row: RawSearchFtsRow, query: string, tags: readonly string[]): SearchHit {
    let documentId: SearchHit["documentId"] = null;
    if (row.entity_type === "document") documentId = asDocumentId(row.entity_id);
    else if (row.entity_type === "outline_node") documentId = asDocumentId(row.scope_root_id);

    return {
      entityType: row.entity_type,
      entityId: row.entity_id,
      entitySubtype: row.entity_subtype,
      documentId,
      nodeId: row.entity_type === "outline_node" ? asOutlineNodeId(row.entity_id) : null,
      projectId: row.project_id ? asProjectId(row.project_id) : null,
      spaceId: asSpaceId(row.space_id),
      kind: row.entity_type === "document" && row.entity_subtype ? (row.entity_subtype as DocumentKind) : null,
      trustTier: row.trust_tier,
      title: row.title,
      snippet: highlightSnippetFallback(row.snippet ?? "", query),
      tags,
      score: Math.abs(row.rank),
      updatedAt: row.updated_at || nowIso(),
    };
  }

  private runPaginatedSearchSync(
    workspaceId: WorkspaceId,
    query: string,
    options: SearchFtsOptions = {},
  ): SearchFtsPageResult {
    const spec = this.buildSearchQuerySpec(workspaceId, query, options);
    if (!spec) return { hits: [], nextCursor: null };

    const rows = this.ctx.sqlite
      .query<RawSearchFtsRow, Array<string | number>>(
        `WITH ranked AS (
           SELECT
             si.entity_key,
             si.entity_type,
             si.entity_subtype,
             si.entity_id,
             si.scope_root_id,
             si.project_id,
             si.space_id,
             si.trust_tier,
             si.updated_at,
             search_fts.title AS title,
             snippet(search_fts, 8, '<mark>', '</mark>', '…', 20) AS snippet,
             ((CASE WHEN instr(lower(search_fts.title), lower(?)) > 0 THEN -50.0 ELSE 0.0 END) +
               bm25(search_fts, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 5.0, 1.0, 2.0)) AS rank
           FROM search_fts
           INNER JOIN search_index si ON si.entity_key = search_fts.entity_key
           INNER JOIN entity_roots er ON er.entity_type = si.entity_type AND er.entity_id = si.entity_id
           LEFT JOIN documents d ON (si.entity_type = 'document' AND d.id = si.entity_id) OR (si.entity_type = 'outline_node' AND d.id = si.scope_root_id)
           WHERE ${spec.whereSql}
         )
         SELECT * FROM ranked
         ${spec.keysetClause}
         ORDER BY rank ASC, entity_key ASC
         LIMIT ?`,
      )
      .all(...spec.params);

    if (rows.length === 0) return { hits: [], nextCursor: null };

    const hasMore = rows.length > spec.limit;
    const pageRows = hasMore ? rows.slice(0, spec.limit) : rows;
    const lastRow = pageRows[pageRows.length - 1];
    const nextCursor = hasMore && lastRow ? encodeSearchCursor(lastRow.rank, lastRow.entity_key) : null;
    const tagsMap = this.loadTagsByEntity(workspaceId, pageRows);
    const hits = pageRows.map((row) => this.mapSearchRowToHit(row, query, tagsMap.get(`${row.entity_type}:${row.entity_id}`) ?? []));
    return { hits, nextCursor };
  }

  searchFts(
    workspaceId: WorkspaceId,
    query: string,
    options?: SearchFtsOptions,
  ): Promise<readonly SearchHit[]> {
    return syncToPromise(() => this.runPaginatedSearchSync(workspaceId, query, options).hits);
  }

  searchFtsPaginated(
    workspaceId: WorkspaceId,
    query: string,
    options?: SearchFtsOptions,
  ): Promise<SearchFtsPageResult> {
    return syncToPromise(() => this.runPaginatedSearchSync(workspaceId, query, options));
  }

  upsertSearchIndexAndFts(entry: UpsertSearchIndexFtsInput): Promise<void> {
    return this.ctx.tx.runAtomic(() => upsertSearchIndexAndFtsSync(this.ctx.sqlite, entry));
  }

  deleteEntitySearchIndex(entityType: EntityType, entityId: string): Promise<void> {
    return this.ctx.tx.runAtomic(() =>
      deleteEntitySearchIndexSync(this.ctx.sqlite, entityType, entityId),
    );
  }

  deleteSearchIndexByScopeRoot(scopeRootId: string): Promise<void> {
    return this.ctx.tx.runAtomic(() =>
      deleteSearchIndexByScopeRootSync(this.ctx.sqlite, scopeRootId),
    );
  }

  deleteFtsByEntityKeyPrefix(prefix: string): Promise<void> {
    return this.ctx.tx.runAtomic(() => deleteSearchIndexByPrefixSync(this.ctx.sqlite, prefix));
  }
}

export function createSqliteSearchFtsRepo(ctx: SqliteRepoContext): SearchFtsRepo {
  return new SqliteSearchFtsRepo(ctx);
}
