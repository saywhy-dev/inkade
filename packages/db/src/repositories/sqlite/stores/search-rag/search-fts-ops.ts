import {
  asDocumentId,
  asOutlineNodeId,
  asProjectId,
  asSpaceId,
  buildFtsMatchQuery,
  computeBoundCursorScopeHash,
  computeSearchFtsFingerprint,
  CORE_ENTITY_TYPES,
  decodeBoundCursor,
  encodeBoundCursor,
  extractFtsSearchTerms,
  InkadeError,
  MAX_FTS_QUERY_INPUT_CHARS,
  type ContentTrustTier,
  type DocumentKind,
  type OpenEntityType,
  type SearchHit,
  type WorkspaceId,
} from "@inkade/core";
import {
  deleteEntitySearchIndexSync,
  deleteSearchIndexByPrefixSync,
  deleteSearchIndexByScopeRootSync,
  loadTagsForEntitiesSync,
  nowIso,
  syncToPromise,
  upsertSearchIndexAndFtsSync,
  type SqliteRepoContext,
} from "../../helpers/index.ts";
import { deleteSearchIndexByScopeRootAndTypeSync } from "../../helpers/fts.ts";
import { buildSqlEntityScopePushdown } from "../../scope-pushdown.ts";
import type { SearchFtsOptions, SearchFtsPageResult, UpsertSearchIndexFtsInput } from "../search-rag.store.ts";

const SNIPPET_LEADING_CONTEXT_CHARS = 80;
const SNIPPET_WINDOW_CHARS = 220;
const SNIPPET_HEAD_FAST_CHARS = 65_536;
const MAX_HIGHLIGHT_MARKS = 8;

interface RawSearchFtsRow {
  readonly fts_rowid: number;
  readonly entity_key: string;
  readonly entity_type: OpenEntityType;
  readonly entity_subtype: string | null;
  readonly entity_id: string;
  readonly scope_root_id: string;
  readonly project_id: string | null;
  readonly space_id: string;
  readonly trust_tier: ContentTrustTier;
  readonly updated_at: string;
  readonly title: string;
  readonly rank: number;
}

interface RawSnippetWindowRow {
  readonly body_len: number;
  readonly hit_pos: number;
  readonly window_text: string;
}

const SEARCH_FTS_SORT = [
  { field: "rank", dir: "asc" as const },
  { field: "entity_key", dir: "asc" as const },
] as const;

function resolveSearchFingerprint(
  workspaceId: WorkspaceId,
  query: string,
  options: SearchFtsOptions,
): string {
  const scopeHash =
    options.scopeHash ??
    computeBoundCursorScopeHash({
      workspaceId,
      spaceIds: options.spaceIds,
      allowedEntityTypes: options.allowedEntityTypes,
      tagAllowlist: options.tagAllowlist,
      allowedTrustTiers: options.allowedTrustTiers,
      includeSystem: options.includeSystem,
    });
  return computeSearchFtsFingerprint({
    query,
    scopeHash,
    spaceId: options.spaceId,
    projectId: options.projectId,
    entityType: options.entityType,
    entitySubtype: options.entitySubtype,
    entitySubtypes: options.entitySubtypes,
    tag: options.tag,
    tags: options.tags,
    allowedTrustTiers: options.allowedTrustTiers,
  });
}

function encodeSearchCursor(rank: number, entityKey: string, fingerprint: string): string {
  return encodeBoundCursor({
    domain: "search_fts",
    fingerprint,
    sort: SEARCH_FTS_SORT,
    key: [rank, entityKey],
  });
}

function decodeSearchCursor(
  raw: string,
  fingerprint: string,
): { readonly rank: number; readonly entityKey: string } {
  const payload = decodeBoundCursor(raw, {
    domain: "search_fts",
    fingerprint,
    sort: SEARCH_FTS_SORT,
    keyLength: 2,
  });
  const rank = payload.key[0];
  const entityKey = payload.key[1];
  if (typeof rank !== "number" || !Number.isFinite(rank) || typeof entityKey !== "string" || entityKey.length === 0) {
    throw new InkadeError("VALIDATION_ERROR", "Invalid search cursor key");
  }
  return { rank, entityKey };
}

function highlightBoundedSnippet(windowText: string, terms: readonly string[]): string {
  if (!windowText || terms.length === 0) return windowText;
  const regex = new RegExp(
    `(${terms.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})`,
    "gi",
  );
  let marks = 0;
  return windowText.replace(regex, (match) => {
    if (marks >= MAX_HIGHLIGHT_MARKS) return match;
    marks += 1;
    return `<mark>${match}</mark>`;
  });
}

interface RawChunkSnippetRow {
  readonly hit_pos: number;
  readonly window_text: string;
}

function scanBodyChunksForSnippet(
  chunkStmt: ReturnType<SqliteRepoContext["sqlite"]["prepare"]>,
  sliceStmt: ReturnType<SqliteRepoContext["sqlite"]["prepare"]>,
  rowid: number,
  bodyLen: number,
  lowerTerms: readonly string[],
): RawSnippetWindowRow | null {
  const maxTermLen = lowerTerms.reduce((max, term) => Math.max(max, term.length), 0);
  const overlap = Math.min(
    SNIPPET_HEAD_FAST_CHARS - 4_096,
    Math.max(SNIPPET_WINDOW_CHARS + SNIPPET_LEADING_CONTEXT_CHARS, maxTermLen + SNIPPET_WINDOW_CHARS),
  );
  const stride = Math.max(4_096, SNIPPET_HEAD_FAST_CHARS - overlap);
  let offset = Math.max(1, SNIPPET_HEAD_FAST_CHARS - overlap + 1);
  while (offset <= bodyLen) {
    const chunkLen = Math.min(SNIPPET_HEAD_FAST_CHARS, bodyLen - offset + 1);
    const chunkWin = chunkStmt.get(offset, chunkLen, rowid, ...lowerTerms) as RawChunkSnippetRow | null;
    if (chunkWin && chunkWin.hit_pos > 0) {
      const globalHitPos = offset - 1 + chunkWin.hit_pos;
      const startPos =
        globalHitPos > SNIPPET_LEADING_CONTEXT_CHARS ? globalHitPos - SNIPPET_LEADING_CONTEXT_CHARS : 1;
      const localStart = startPos - offset + 1;
      const crossesChunkEnd = localStart + SNIPPET_WINDOW_CHARS - 1 > chunkLen && offset + chunkLen <= bodyLen;
      if (crossesChunkEnd) {
        const sliceRow = sliceStmt.get(startPos, SNIPPET_WINDOW_CHARS, rowid) as { window_text: string } | null;
        return { body_len: bodyLen, hit_pos: globalHitPos, window_text: sliceRow?.window_text ?? chunkWin.window_text };
      }
      return { body_len: bodyLen, hit_pos: globalHitPos, window_text: chunkWin.window_text };
    }
    if (offset + chunkLen > bodyLen) break;
    offset += stride;
  }
  return null;
}

function loadBoundedSnippetsForRows(
  ctx: SqliteRepoContext,
  rows: readonly RawSearchFtsRow[],
  rawQuery: string,
): Map<number, string> {
  const snippets = new Map<number, string>();
  if (rows.length === 0) return snippets;
  const terms = extractFtsSearchTerms(rawQuery);
  const lowerTerms = terms.map((t) => t.toLowerCase());
  const hitPosExpr =
    lowerTerms.length > 0
      ? `COALESCE(${lowerTerms.map(() => "NULLIF(instr(lower_text, ?), 0)").join(", ")}, 0)`
      : "0";
  const headStmt = ctx.sqlite.prepare<RawSnippetWindowRow, Array<string | number>>(
    `WITH target AS (
       SELECT
         length(body) AS body_len,
         substr(body, 1, ${SNIPPET_HEAD_FAST_CHARS}) AS head_text
       FROM search_fts WHERE rowid = ?
     ),
     lowered AS (
       SELECT body_len, head_text, lower(head_text) AS lower_text FROM target
     ),
     located AS (
       SELECT body_len, ${hitPosExpr} AS hit_pos, head_text FROM lowered
     )
     SELECT
       body_len,
       hit_pos,
       substr(head_text, CASE WHEN hit_pos > ${SNIPPET_LEADING_CONTEXT_CHARS} THEN hit_pos - ${SNIPPET_LEADING_CONTEXT_CHARS} ELSE 1 END, ${SNIPPET_WINDOW_CHARS}) AS window_text
     FROM located`,
  );
  const chunkStmt = ctx.sqlite.prepare<RawChunkSnippetRow, Array<string | number>>(
    `WITH chunk AS (
       SELECT substr(body, ?, ?) AS chunk_text FROM search_fts WHERE rowid = ?
     ),
     lowered AS (
       SELECT chunk_text, lower(chunk_text) AS lower_text FROM chunk
     ),
     located AS (
       SELECT chunk_text, ${hitPosExpr} AS hit_pos FROM lowered
     )
     SELECT
       hit_pos,
       substr(chunk_text, CASE WHEN hit_pos > ${SNIPPET_LEADING_CONTEXT_CHARS} THEN hit_pos - ${SNIPPET_LEADING_CONTEXT_CHARS} ELSE 1 END, ${SNIPPET_WINDOW_CHARS}) AS window_text
     FROM located`,
  );
  const sliceStmt = ctx.sqlite.prepare<{ window_text: string }, [number, number, number]>(
    "SELECT substr(body, ?, ?) AS window_text FROM search_fts WHERE rowid = ?",
  );

  try {
    for (const row of rows) {
      let win = headStmt.get(row.fts_rowid, ...lowerTerms);
      if (win && win.body_len > SNIPPET_HEAD_FAST_CHARS && lowerTerms.length > 0) {
        const headStartPos =
          win.hit_pos > SNIPPET_LEADING_CONTEXT_CHARS
            ? win.hit_pos - SNIPPET_LEADING_CONTEXT_CHARS
            : 1;
        const crossesHeadBoundary =
          win.hit_pos > 0 && headStartPos - 1 + SNIPPET_WINDOW_CHARS > SNIPPET_HEAD_FAST_CHARS;
        if (win.hit_pos === 0) {
          win = scanBodyChunksForSnippet(chunkStmt, sliceStmt, row.fts_rowid, win.body_len, lowerTerms) ?? win;
        } else if (crossesHeadBoundary) {
          const sliceRow = sliceStmt.get(headStartPos, SNIPPET_WINDOW_CHARS, row.fts_rowid);
          if (sliceRow) {
            win = { body_len: win.body_len, hit_pos: win.hit_pos, window_text: sliceRow.window_text };
          }
        }
      }
      if (!win || !win.window_text) {
        snippets.set(row.fts_rowid, "");
        continue;
      }
      const startPos =
        win.hit_pos > SNIPPET_LEADING_CONTEXT_CHARS
          ? win.hit_pos - SNIPPET_LEADING_CONTEXT_CHARS
          : 1;
      const normalized = win.window_text.replace(/\s+/g, " ").trim();
      if (!normalized) {
        snippets.set(row.fts_rowid, "");
        continue;
      }
      const prefix = startPos > 1 ? "…" : "";
      const suffix = startPos - 1 + SNIPPET_WINDOW_CHARS < win.body_len ? "…" : "";
      const highlighted = highlightBoundedSnippet(normalized, terms);
      snippets.set(row.fts_rowid, `${prefix}${highlighted}${suffix}`);
    }
  } finally {
    headStmt.finalize();
    chunkStmt.finalize();
    sliceStmt.finalize();
  }
  return snippets;
}

function resolveEntitySubtypesFilter(options: SearchFtsOptions | undefined): readonly string[] | undefined {
  if (options?.entitySubtype && options.entitySubtypes) {
    return options.entitySubtypes.filter((s) => s === options.entitySubtype);
  }
  if (options?.entitySubtype) return [options.entitySubtype];
  return options?.entitySubtypes;
}
function loadTagsByEntity(ctx: SqliteRepoContext, 
    workspaceId: WorkspaceId,
    rows: readonly RawSearchFtsRow[],
  ): Map<string, string[]> {
    const idsByType = new Map<OpenEntityType, string[]>();
    for (const row of rows) {
      const list = idsByType.get(row.entity_type) ?? [];
      list.push(row.entity_id);
      idsByType.set(row.entity_type, list);
    }
    const merged = new Map<string, string[]>();
    for (const [entityType, entityIds] of idsByType.entries()) {
      const loaded = loadTagsForEntitiesSync(ctx.db, workspaceId, entityType, entityIds);
      for (const [entityId, tags] of loaded.entries()) {
        merged.set(`${entityType}:${entityId}`, tags);
      }
    }
    return merged;
}

function buildSearchQuerySpec(ctx: SqliteRepoContext, 
    workspaceId: WorkspaceId,
    query: string,
    options: SearchFtsOptions,
    fingerprint: string,
  ): {
    readonly whereSql: string;
    readonly keysetClause: string;
    readonly params: Array<string | number>;
    readonly limit: number;
  } | null {
    const cursor = options.cursor ? decodeSearchCursor(options.cursor, fingerprint) : null;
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
      whereClauses.push(
        "(d.id IS NULL OR d.visibility = 'user')",
        "(NOT (si.entity_type >= 'custom:' AND si.entity_type < 'custom;') OR er.visibility = 'user')",
      );
    }

    const params: Array<string | number> = [
      query.trim().slice(0, MAX_FTS_QUERY_INPUT_CHARS).toLowerCase(),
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

    const limit = Math.min(Math.max(options.limit ?? 25, 1), 100);
    const keysetClause = cursor ? "WHERE (rank > ? OR (rank = ? AND entity_key > ?))" : "";
    if (cursor) params.push(cursor.rank, cursor.rank, cursor.entityKey);
    params.push(limit + 1);
    return { whereSql: whereClauses.join(" AND "), keysetClause, params, limit };
}

function mapSearchRowToHit(
  row: RawSearchFtsRow,
  snippet: string,
  tags: readonly string[],
): SearchHit {
    let documentId: SearchHit["documentId"] = null;
    if (row.entity_type === CORE_ENTITY_TYPES.byKey.Document) documentId = asDocumentId(row.entity_id);
    else if (row.entity_type === CORE_ENTITY_TYPES.byKey.OutlineNode) documentId = asDocumentId(row.scope_root_id);

    return {
      entityType: row.entity_type,
      entityId: row.entity_id,
      entitySubtype: row.entity_subtype,
      documentId,
      nodeId: row.entity_type === CORE_ENTITY_TYPES.byKey.OutlineNode ? asOutlineNodeId(row.entity_id) : null,
      projectId: row.project_id ? asProjectId(row.project_id) : null,
      spaceId: asSpaceId(row.space_id),
      kind: row.entity_type === CORE_ENTITY_TYPES.byKey.Document && row.entity_subtype ? (row.entity_subtype as DocumentKind) : null,
      trustTier: row.trust_tier,
      title: row.title,
      snippet,
      tags,
      score: Math.abs(row.rank),
      updatedAt: row.updated_at || nowIso(),
    };
}

function runPaginatedSearchSync(ctx: SqliteRepoContext, 
    workspaceId: WorkspaceId,
    query: string,
    options: SearchFtsOptions = {},
  ): SearchFtsPageResult {
    const fingerprint = resolveSearchFingerprint(workspaceId, query, options);
    const spec = buildSearchQuerySpec(ctx, workspaceId, query, options, fingerprint);
    if (!spec) return { hits: [], nextCursor: null, hasMore: false };

    const rows = ctx.sqlite
      .query<RawSearchFtsRow, Array<string | number>>(
        `WITH ranked AS (
           SELECT
             search_fts.rowid AS fts_rowid,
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
             ((CASE WHEN instr(lower(search_fts.title), ?) > 0 THEN -50.0 ELSE 0.0 END) +
               bm25(search_fts, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 5.0, 1.0, 2.0)) AS rank
           FROM search_fts
           INNER JOIN search_index si ON si.entity_key = search_fts.entity_key
           INNER JOIN objects er ON er.type_id = si.entity_type AND er.id = si.entity_id
           LEFT JOIN documents d ON (si.entity_type = 'document' AND d.id = si.entity_id) OR (si.entity_type = 'outline_node' AND d.id = si.scope_root_id)
           WHERE ${spec.whereSql}
         )
         SELECT * FROM ranked
         ${spec.keysetClause}
         ORDER BY rank ASC, entity_key ASC
         LIMIT ?`,
      )
      .all(...spec.params);

    if (rows.length === 0) return { hits: [], nextCursor: null, hasMore: false };

    const hasMore = rows.length > spec.limit;
    const pageRows = hasMore ? rows.slice(0, spec.limit) : rows;
    const lastRow = pageRows[pageRows.length - 1];
    const nextCursor = hasMore && lastRow ? encodeSearchCursor(lastRow.rank, lastRow.entity_key, fingerprint) : null;
    const snippetsByRowid = loadBoundedSnippetsForRows(ctx, pageRows, query);
    const tagsMap = loadTagsByEntity(ctx, workspaceId, pageRows);
    const hits = pageRows.map((row) =>
      mapSearchRowToHit(
        row,
        snippetsByRowid.get(row.fts_rowid) ?? "",
        tagsMap.get(`${row.entity_type}:${row.entity_id}`) ?? [],
      ),
    );
    return { hits, nextCursor, hasMore };
}

export function createSearchFtsOps(ctx: SqliteRepoContext) {
  return {



  searchFts(
    workspaceId: WorkspaceId,
    query: string,
    options?: SearchFtsOptions,
  ): Promise<readonly SearchHit[]> {
    return syncToPromise(() => runPaginatedSearchSync(ctx, workspaceId, query, options).hits);
  },
  searchFtsPaginated(
    workspaceId: WorkspaceId,
    query: string,
    options?: SearchFtsOptions,
  ): Promise<SearchFtsPageResult> {
    return syncToPromise(() => runPaginatedSearchSync(ctx, workspaceId, query, options));
  },
  upsertSearchIndexAndFts(entry: UpsertSearchIndexFtsInput): Promise<void> {
    return ctx.tx.runAtomic(() => upsertSearchIndexAndFtsSync(ctx.sqlite, entry));
  },
  deleteEntitySearchIndex(entityType: OpenEntityType, entityId: string): Promise<void> {
    return ctx.tx.runAtomic(() =>
      deleteEntitySearchIndexSync(ctx.sqlite, entityType, entityId),
    );
  },
  deleteSearchIndexByScopeRoot(scopeRootId: string): Promise<void> {
    return ctx.tx.runAtomic(() =>
      deleteSearchIndexByScopeRootSync(ctx.sqlite, scopeRootId),
    );
  },
  deleteSearchIndexByScopeRootAndType(scopeRootId: string, entityType: OpenEntityType): Promise<void> {
    return ctx.tx.runAtomic(() =>
      deleteSearchIndexByScopeRootAndTypeSync(ctx.sqlite, scopeRootId, entityType),
    );
  },
  deleteFtsByEntityKeyPrefix(prefix: string): Promise<void> {
    return ctx.tx.runAtomic(() => deleteSearchIndexByPrefixSync(ctx.sqlite, prefix));
  },
  };
}
