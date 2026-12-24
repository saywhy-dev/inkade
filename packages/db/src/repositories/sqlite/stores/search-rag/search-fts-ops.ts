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
  BOUND_CURSOR_DOMAINS,
} from "@inkade/core";
import {
  deleteEntitySearchIndexSync,
  deleteSearchIndexByPrefixSync,
  deleteSearchIndexByScopeRootSync,
  loadTagsForEntitiesSync,
  nowIso,
  upsertSearchIndexAndFtsSync,
  type SqliteRepoContext,
} from "../../helpers/index.ts";
import { buildFtsBm25Sql, deleteSearchIndexByScopeRootAndTypeSync } from "../../helpers/fts.ts";
import { buildSqlEntityScopePushdown } from "../../scope-pushdown.ts";
import {
  hasPendingIndexJobsForWorkspaceSync,
  listPendingIndexDocsForScopeSync,
  type PendingRyowDocumentRow,
} from "./index-jobs-ops.ts";
import type { SearchFtsOptions, SearchFtsPageResult, UpsertSearchIndexFtsInput } from "../search-rag.store.ts";

const SNIPPET_LEADING_CONTEXT_CHARS = 80;
const SNIPPET_WINDOW_CHARS = 220;
const SNIPPET_HEAD_PROBE_CHARS = 4_096;
const SNIPPET_HEAD_FAST_CHARS = 65_536;
const SNIPPET_BATCH_CHUNK_SIZE = 50;
const SNIPPET_YIELD_BUDGET_MS = 8;
const MAX_HIGHLIGHT_MARKS = 8;
const MAX_SNIPPET_SQL_TERMS = 4;

function yieldMacrotask(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function findFirstTermIndex(lowerText: string, lowerTerms: readonly string[]): number {
  for (const term of lowerTerms) {
    const idx = lowerText.indexOf(term);
    if (idx >= 0) return idx;
  }
  return -1;
}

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
  readonly ryow_snippet?: string | undefined;
}

const RYOW_MAX_PENDING_DOCS = 32;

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
    domain: BOUND_CURSOR_DOMAINS.byKey.SearchFts,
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
    domain: BOUND_CURSOR_DOMAINS.byKey.SearchFts,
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

function computeSliceOverlap(lowerTerms: readonly string[]): number {
  const maxTermLen = lowerTerms.reduce((max, term) => Math.max(max, term.length), 0);
  return Math.min(
    SNIPPET_HEAD_FAST_CHARS - 4_096,
    Math.max(SNIPPET_WINDOW_CHARS + SNIPPET_LEADING_CONTEXT_CHARS, maxTermLen + SNIPPET_WINDOW_CHARS),
  );
}

function buildWindowFromFullText(fullText: string, hitIndex0: number): RawSnippetWindowRow {
  const bodyLen = fullText.length;
  const startPos0 = Math.max(0, hitIndex0 - SNIPPET_LEADING_CONTEXT_CHARS);
  return {
    body_len: bodyLen,
    hit_pos: hitIndex0 + 1,
    window_text: fullText.slice(startPos0, Math.min(bodyLen, startPos0 + SNIPPET_WINDOW_CHARS)),
  };
}

function matchAllTermsInTextSlices(
  fullText: string,
  lowerTerms: readonly string[],
  titleLower: string,
): { readonly allMatched: boolean; readonly firstBodyWindow: RawSnippetWindowRow | null } {
  const inTitle = lowerTerms.map((term) => titleLower.includes(term));
  const bodyHitIndices = new Array<number>(lowerTerms.length).fill(-1);
  let remainingRequired = inTitle.filter((hit) => !hit).length;

  const bodyLen = fullText.length;
  if (bodyLen > 0 && lowerTerms.length > 0) {
    const overlap = computeSliceOverlap(lowerTerms);
    const stride = Math.max(4_096, SNIPPET_HEAD_FAST_CHARS - overlap);
    let offset = 0;
    while (offset < bodyLen) {
      const end = Math.min(bodyLen, offset + SNIPPET_HEAD_FAST_CHARS);
      const lowerChunk = fullText.slice(offset, end).toLowerCase();
      for (let i = 0; i < lowerTerms.length; i += 1) {
        const prevHit = bodyHitIndices[i];
        if (prevHit !== undefined && prevHit >= 0) continue;
        const term = lowerTerms[i];
        if (term === undefined) continue;
        const idx = lowerChunk.indexOf(term);
        if (idx >= 0) {
          bodyHitIndices[i] = offset + idx;
          if (!inTitle[i]) remainingRequired -= 1;
        }
      }
      const firstTermHit = bodyHitIndices[0];
      if (remainingRequired === 0 && (firstTermHit !== undefined && firstTermHit >= 0)) {
        break;
      }
      if (end >= bodyLen) break;
      offset += stride;
    }
  }

  if (remainingRequired > 0) {
    return { allMatched: false, firstBodyWindow: null };
  }
  const firstMatchPos = bodyHitIndices.findIndex((pos) => pos >= 0);
  const firstIdx = firstMatchPos >= 0 ? bodyHitIndices[firstMatchPos] : undefined;
  return {
    allMatched: true,
    firstBodyWindow:
      firstIdx !== undefined && firstIdx >= 0 ? buildWindowFromFullText(fullText, firstIdx) : null,
  };
}

function countUnicodeCodePoints(text: string): number {
  let count = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        i += 1;
      }
    }
    count += 1;
  }
  return count;
}

const FTS_ROW_SCOPE_GUARD_SQL = `
  WHERE search_fts.rowid = exp.fts_rowid
    AND search_fts.entity_key = exp.entity_key
    AND search_fts.workspace_id = ?
    AND search_fts.space_id = exp.space_id
    AND EXISTS (
      SELECT 1
      FROM search_index si
      INNER JOIN objects er ON er.type_id = si.entity_type AND er.id = si.entity_id
      LEFT JOIN documents d ON (si.entity_type = 'document' AND d.id = si.entity_id)
        OR (si.entity_type = 'outline_node' AND d.id = si.scope_root_id)
      WHERE si.entity_key = search_fts.entity_key
        AND si.workspace_id = search_fts.workspace_id
        AND si.space_id = search_fts.space_id
        AND si.trust_tier = exp.trust_tier
        AND si.trashed_at IS NULL
        AND er.trashed_at IS NULL
        AND (? = 1 OR (
          (d.id IS NULL OR d.visibility = 'user')
          AND (NOT (si.entity_type >= 'custom:' AND si.entity_type < 'custom;') OR er.visibility = 'user')
        ))
    )`;

function loadSnippetColumnBatch(
  ctx: SqliteRepoContext,
  workspaceId: WorkspaceId,
  includeSystemFlag: number,
  batchRows: readonly RawSearchFtsRow[],
  valueExpr: string,
): Map<number, string> {
  const result = new Map<number, string>();
  if (batchRows.length === 0) return result;
  const valuesPlaceholders = batchRows.map(() => "(?, ?, ?, ?)").join(", ");
  const params: Array<string | number> = [];
  for (const row of batchRows) {
    params.push(row.fts_rowid, row.entity_key, row.space_id, row.trust_tier);
  }
  params.push(workspaceId, includeSystemFlag);
  const fetched = ctx.sqlite
    .query<{ fts_rowid: number; val: string }, Array<string | number>>(
      `WITH expected(fts_rowid, entity_key, space_id, trust_tier) AS (
         VALUES ${valuesPlaceholders}
       )
       SELECT search_fts.rowid AS fts_rowid, ${valueExpr} AS val
       FROM expected exp
       INNER JOIN search_fts ON search_fts.rowid = exp.fts_rowid${FTS_ROW_SCOPE_GUARD_SQL}`,
    )
    .all(...params);
  for (const row of fetched) {
    result.set(row.fts_rowid, row.val);
  }
  return result;
}

type ProbeSnippetOutcome =
  | { readonly kind: "done"; readonly snippet: string }
  | { readonly kind: "needs_full_body"; readonly hitIndex0: number };

function resolveProbeOnlySnippet(
  probeText: string,
  terms: readonly string[],
  lowerTerms: readonly string[],
): ProbeSnippetOutcome {
  const hasMoreBody = countUnicodeCodePoints(probeText) > SNIPPET_HEAD_PROBE_CHARS;
  const hitIndex0 =
    lowerTerms.length > 0 ? findFirstTermIndex(probeText.toLowerCase(), lowerTerms) : -1;

  if (hitIndex0 >= 0) {
    const startPos0 = Math.max(0, hitIndex0 - SNIPPET_LEADING_CONTEXT_CHARS);
    const windowEnd0 = startPos0 + SNIPPET_WINDOW_CHARS;
    if (!hasMoreBody || windowEnd0 < probeText.length) {
      return {
        kind: "done",
        snippet: formatBoundedHighlightedSnippet(
          probeText.slice(startPos0, windowEnd0),
          startPos0 > 0,
          windowEnd0 < probeText.length,
          terms,
        ),
      };
    }
    return { kind: "needs_full_body", hitIndex0 };
  }

  if (hasMoreBody && lowerTerms.length > 0) {
    return { kind: "needs_full_body", hitIndex0: -1 };
  }

  return {
    kind: "done",
    snippet: formatBoundedHighlightedSnippet(
      probeText.slice(0, SNIPPET_WINDOW_CHARS),
      false,
      probeText.length > SNIPPET_WINDOW_CHARS,
      terms,
    ),
  };
}

function loadBoundedSnippetWindowForRow(
  ctx: SqliteRepoContext,
  workspaceId: WorkspaceId,
  includeSystemFlag: number,
  item: PendingFullBodyItem,
  terms: readonly string[],
  lowerTerms: readonly string[],
): string | undefined {
  const { row, probeText, hitIndex0 } = item;
  const cteParams: Array<string | number> = [
    row.fts_rowid,
    row.entity_key,
    row.space_id,
    row.trust_tier,
  ];
  const scopeParams: Array<string | number> = [workspaceId, includeSystemFlag];
  const baseCte = `WITH expected(fts_rowid, entity_key, space_id, trust_tier) AS (VALUES (?, ?, ?, ?))`;

  if (hitIndex0 >= 0) {
    const hitCp1 = countUnicodeCodePoints(probeText.slice(0, hitIndex0)) + 1;
    const startPos1 = Math.max(1, hitCp1 - SNIPPET_LEADING_CONTEXT_CHARS);
    const fetched = ctx.sqlite
      .query<{ body_len: number; window_text: string }, Array<string | number>>(
        `${baseCte}
         SELECT length(search_fts.body) AS body_len,
                substr(search_fts.body, ?, ?) AS window_text
         FROM expected exp
         INNER JOIN search_fts ON search_fts.rowid = exp.fts_rowid${FTS_ROW_SCOPE_GUARD_SQL}`,
      )
      .get(...cteParams, startPos1, SNIPPET_WINDOW_CHARS, ...scopeParams);
    if (!fetched) return undefined;
    if (!fetched.window_text) return "";
    return formatBoundedHighlightedSnippet(
      fetched.window_text,
      startPos1 > 1,
      startPos1 - 1 + SNIPPET_WINDOW_CHARS < fetched.body_len,
      terms,
    );
  }

  // Locate the first matching term entirely inside SQLite without loading the full 2 MiB body into JS.
  // Try exact `instr(body, term)` first so lowercase ASCII, CJK, and emoji avoid a full `lower(body)` allocation.
  const sqlTermCount = Math.min(terms.length, lowerTerms.length, MAX_SNIPPET_SQL_TERMS);
  let located: { readonly body_len: number; readonly hit_pos: number } | null | undefined;
  let exists = false;
  for (let i = 0; i < sqlTermCount; i += 1) {
    const rawTerm = terms[i] ?? "";
    const term = lowerTerms[i] ?? "";
    if (!term) continue;
    const exactHit = ctx.sqlite
      .query<{ body_len: number; hit_pos: number }, Array<string | number>>(
        `${baseCte}
         SELECT length(search_fts.body) AS body_len,
                instr(search_fts.body, ?) AS hit_pos
         FROM expected exp
         INNER JOIN search_fts ON search_fts.rowid = exp.fts_rowid${FTS_ROW_SCOPE_GUARD_SQL}`,
      )
      .get(...cteParams, term, ...scopeParams);
    if (!exactHit) return undefined;
    exists = true;
    if (exactHit.hit_pos > 0) {
      located = exactHit;
      break;
    }
    if (rawTerm && rawTerm !== term) {
      const rawHit = ctx.sqlite
        .query<{ body_len: number; hit_pos: number }, Array<string | number>>(
          `${baseCte}
           SELECT length(search_fts.body) AS body_len,
                  instr(search_fts.body, ?) AS hit_pos
           FROM expected exp
           INNER JOIN search_fts ON search_fts.rowid = exp.fts_rowid${FTS_ROW_SCOPE_GUARD_SQL}`,
        )
        .get(...cteParams, rawTerm, ...scopeParams);
      if (!rawHit) return undefined;
      if (rawHit.hit_pos > 0) {
        located = rawHit;
        break;
      }
    }
    if (!/[a-z]/.test(term)) continue;
    const ciHit = ctx.sqlite
      .query<{ body_len: number; hit_pos: number }, Array<string | number>>(
        `${baseCte}
         SELECT length(search_fts.body) AS body_len,
                instr(lower(search_fts.body), ?) AS hit_pos
         FROM expected exp
         INNER JOIN search_fts ON search_fts.rowid = exp.fts_rowid${FTS_ROW_SCOPE_GUARD_SQL}`,
      )
      .get(...cteParams, term, ...scopeParams);
    if (!ciHit) return undefined;
    if (ciHit.hit_pos > 0) {
      located = ciHit;
      break;
    }
  }
  if (!exists) return undefined;
  if (located && located.hit_pos > 0) {
    const startPos1 = Math.max(1, located.hit_pos - SNIPPET_LEADING_CONTEXT_CHARS);
    const winRow = ctx.sqlite
      .query<{ window_text: string }, Array<string | number>>(
        `${baseCte}
         SELECT substr(search_fts.body, ?, ?) AS window_text
         FROM expected exp
         INNER JOIN search_fts ON search_fts.rowid = exp.fts_rowid${FTS_ROW_SCOPE_GUARD_SQL}`,
      )
      .get(...cteParams, startPos1, SNIPPET_WINDOW_CHARS, ...scopeParams);
    if (!winRow) return undefined;
    return formatBoundedHighlightedSnippet(
      winRow.window_text,
      startPos1 > 1,
      startPos1 - 1 + SNIPPET_WINDOW_CHARS < located.body_len,
      terms,
    );
  }

  return formatBoundedHighlightedSnippet(
    probeText.slice(0, SNIPPET_WINDOW_CHARS),
    false,
    probeText.length > SNIPPET_WINDOW_CHARS,
    terms,
  );
}

interface PendingFullBodyItem {
  readonly row: RawSearchFtsRow;
  readonly probeText: string;
  readonly hitIndex0: number;
}

async function yieldIfBudgetExceeded(
  ctx: SqliteRepoContext,
  sliceStart: number,
): Promise<{ readonly yielded: boolean; readonly nextSliceStart: number }> {
  const canYieldNow = !ctx.tx.isInTransaction() && !ctx.sqlite.inTransaction;
  if (!canYieldNow || performance.now() - sliceStart < SNIPPET_YIELD_BUDGET_MS) {
    return { yielded: false, nextSliceStart: sliceStart };
  }
  await yieldMacrotask();
  await ctx.tx.waitForActiveTransactionToSettle();
  return { yielded: true, nextSliceStart: performance.now() };
}

async function loadBoundedSnippetsForRows(
  ctx: SqliteRepoContext,
  workspaceId: WorkspaceId,
  includeSystem: boolean,
  rows: readonly RawSearchFtsRow[],
  rawQuery: string,
): Promise<Map<number, string>> {
  const snippets = new Map<number, string>();
  if (rows.length === 0) return snippets;
  const terms = extractFtsSearchTerms(rawQuery);
  const lowerTerms = terms.map((t) => t.toLowerCase());
  const includeSystemFlag = includeSystem ? 1 : 0;
  const probeExpr = `substr(search_fts.body, 1, ${SNIPPET_HEAD_PROBE_CHARS + 1})`;
  let sliceStart = performance.now();

  for (let chunkStart = 0; chunkStart < rows.length; chunkStart += SNIPPET_BATCH_CHUNK_SIZE) {
    const chunk = rows.slice(chunkStart, chunkStart + SNIPPET_BATCH_CHUNK_SIZE);
    let probeByRowid = loadSnippetColumnBatch(ctx, workspaceId, includeSystemFlag, chunk, probeExpr);
    const pendingFullBody: PendingFullBodyItem[] = [];

    for (let idx = 0; idx < chunk.length; idx += 1) {
      if (chunkStart > 0 || idx > 0) {
        const yieldRes = await yieldIfBudgetExceeded(ctx, sliceStart);
        sliceStart = yieldRes.nextSliceStart;
        if (yieldRes.yielded) {
          probeByRowid = loadSnippetColumnBatch(
            ctx,
            workspaceId,
            includeSystemFlag,
            chunk.slice(idx),
            probeExpr,
          );
        }
      }
      const row = chunk[idx];
      if (!row) continue;
      const probeText = probeByRowid.get(row.fts_rowid);
      if (probeText === undefined) continue;
      if (!probeText) {
        snippets.set(row.fts_rowid, "");
        continue;
      }
      const outcome = resolveProbeOnlySnippet(probeText, terms, lowerTerms);
      if (outcome.kind === "done") {
        snippets.set(row.fts_rowid, outcome.snippet);
      } else {
        pendingFullBody.push({ row, probeText, hitIndex0: outcome.hitIndex0 });
      }
    }

    if (pendingFullBody.length === 0) continue;
    for (const item of pendingFullBody) {
      const preFullYield = await yieldIfBudgetExceeded(ctx, sliceStart);
      sliceStart = preFullYield.nextSliceStart;
      const snippet = loadBoundedSnippetWindowForRow(
        ctx,
        workspaceId,
        includeSystemFlag,
        item,
        terms,
        lowerTerms,
      );
      if (snippet === undefined) continue;
      snippets.set(item.row.fts_rowid, snippet);
    }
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

function formatBoundedHighlightedSnippet(
  windowText: string,
  hasPrefix: boolean,
  hasSuffix: boolean,
  terms: readonly string[],
): string {
  if (!windowText) return "";
  const normalized = windowText.replace(/\s+/g, " ").trim();
  if (!normalized) return "";
  const prefix = hasPrefix ? "…" : "";
  const suffix = hasSuffix ? "…" : "";
  return `${prefix}${highlightBoundedSnippet(normalized, terms)}${suffix}`;
}

async function collectRyowPendingMatches(
  ctx: SqliteRepoContext,
  workspaceId: WorkspaceId,
  includeSystem: boolean,
  pendingDocs: readonly PendingRyowDocumentRow[],
  rawQuery: string,
): Promise<RawSearchFtsRow[]> {
  const terms = extractFtsSearchTerms(rawQuery);
  const lowerTerms = terms.map((t) => t.toLowerCase());
  if (pendingDocs.length === 0 || lowerTerms.length === 0) return [];

  const includeSystemFlag = includeSystem ? 1 : 0;
  const docBodyQuery = ctx.sqlite.query<
    { content_text: string },
    [string, string, string, string, number]
  >(
    `SELECT d.content_text
     FROM documents d
     INNER JOIN objects er ON er.type_id = 'document' AND er.id = d.id
     WHERE d.id = ?
       AND d.workspace_id = ?
       AND d.space_id = ?
       AND d.trust_tier = ?
       AND d.trashed_at IS NULL
       AND er.trashed_at IS NULL
       AND (? = 1 OR d.visibility = 'user')`,
  );
  const queryLower = rawQuery.trim().slice(0, MAX_FTS_QUERY_INPUT_CHARS).toLowerCase();
  const matched: RawSearchFtsRow[] = [];
  let sliceStart = performance.now();

  for (let i = 0; i < pendingDocs.length; i += 1) {
    const canYieldNow = !ctx.tx.isInTransaction() && !ctx.sqlite.inTransaction;
    if (i > 0 && canYieldNow && performance.now() - sliceStart >= SNIPPET_YIELD_BUDGET_MS) {
      await yieldMacrotask();
      await ctx.tx.waitForActiveTransactionToSettle();
      sliceStart = performance.now();
    }
    const doc = pendingDocs[i];
    if (!doc) continue;
    const titleLower = doc.title.toLowerCase();
    const docBodyRow = docBodyQuery.get(
      doc.entityId,
      workspaceId,
      doc.spaceId,
      doc.trustTier,
      includeSystemFlag,
    );
    if (!docBodyRow) continue;
    const body = docBodyRow.content_text;
    const { allMatched, firstBodyWindow } = matchAllTermsInTextSlices(
      body,
      lowerTerms,
      titleLower,
    );
    if (!allMatched) continue;
    let snippet = "";
    if (firstBodyWindow) {
      const startPos0 = Math.max(0, firstBodyWindow.hit_pos - 1 - SNIPPET_LEADING_CONTEXT_CHARS);
      snippet = formatBoundedHighlightedSnippet(
        firstBodyWindow.window_text,
        startPos0 > 0,
        startPos0 + SNIPPET_WINDOW_CHARS < firstBodyWindow.body_len,
        terms,
      );
    } else if (body.length > 0) {
      snippet = formatBoundedHighlightedSnippet(
        body.slice(0, SNIPPET_WINDOW_CHARS),
        false,
        body.length > SNIPPET_WINDOW_CHARS,
        terms,
      );
    }
    const trimmedTitleLower = titleLower.trim();
    let titleBonus = 0.0;
    if (queryLower.length > 0) {
      if (trimmedTitleLower === queryLower) {
        titleBonus = -1000.0;
      } else if (trimmedTitleLower.startsWith(queryLower)) {
        titleBonus = -500.0;
      } else if (titleLower.includes(queryLower)) {
        titleBonus = -50.0;
      }
    }
    matched.push({
      fts_rowid: -(i + 1),
      entity_key: doc.entityKey,
      entity_type: doc.entityType,
      entity_subtype: doc.entitySubtype,
      entity_id: doc.entityId,
      scope_root_id: doc.scopeRootId,
      project_id: doc.projectId,
      space_id: doc.spaceId,
      trust_tier: doc.trustTier,
      updated_at: doc.updatedAt,
      title: doc.title,
      rank: titleBonus - lowerTerms.length,
      ryow_snippet: snippet,
    });
  }
  return matched;
}

function buildSearchQuerySpec(ctx: SqliteRepoContext, 
    workspaceId: WorkspaceId,
    query: string,
    options: SearchFtsOptions,
    fingerprint: string,
    excludePendingKeys: boolean,
  ): {
    readonly whereSql: string;
    readonly keysetClause: string;
    readonly cursor: { readonly rank: number; readonly entityKey: string } | null;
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
    if (excludePendingKeys) {
      whereClauses.push(
        "NOT EXISTS (SELECT 1 FROM pending_index_jobs pij WHERE pij.entity_key = si.entity_key)",
      );
    }
    if (!options.includeSystem) {
      whereClauses.push(
        "(d.id IS NULL OR d.visibility = 'user')",
        "(NOT (si.entity_type >= 'custom:' AND si.entity_type < 'custom;') OR er.visibility = 'user')",
      );
    }

    const queryLower = query.trim().slice(0, MAX_FTS_QUERY_INPUT_CHARS).toLowerCase();
    const params: Array<string | number> = [
      queryLower,
      queryLower,
      queryLower,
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
    return { whereSql: whereClauses.join(" AND "), keysetClause, cursor, params, limit };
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

async function runPaginatedSearch(
  ctx: SqliteRepoContext,
  workspaceId: WorkspaceId,
  query: string,
  options: SearchFtsOptions = {},
): Promise<SearchFtsPageResult> {
    const fingerprint = resolveSearchFingerprint(workspaceId, query, options);
    const hasPending = hasPendingIndexJobsForWorkspaceSync(ctx, workspaceId);
    const spec = buildSearchQuerySpec(ctx, workspaceId, query, options, fingerprint, hasPending);
    if (!spec) return { hits: [], nextCursor: null, hasMore: false };

    const ftsRows = ctx.sqlite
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
             ((CASE
                 WHEN lower(trim(search_fts.title)) = ? THEN -1000.0
                 WHEN instr(lower(trim(search_fts.title)), ?) = 1 THEN -500.0
                 WHEN instr(lower(search_fts.title), ?) > 0 THEN -50.0
                 ELSE 0.0
               END) +
               ${buildFtsBm25Sql("search_fts")}) AS rank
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

    let mergedRows = ftsRows;
    const includeSystem = Boolean(options.includeSystem);
    if (hasPending) {
      const pendingDocs = listPendingIndexDocsForScopeSync(
        ctx,
        workspaceId,
        options,
        RYOW_MAX_PENDING_DOCS,
      );
      const ryowRows = (
        await collectRyowPendingMatches(ctx, workspaceId, includeSystem, pendingDocs, query)
      ).filter((row) =>
        spec.cursor
          ? row.rank > spec.cursor.rank ||
            (row.rank === spec.cursor.rank && row.entity_key > spec.cursor.entityKey)
          : true,
      );
      if (ryowRows.length > 0) {
        mergedRows = [...ftsRows, ...ryowRows].sort((a, b) => {
          if (a.rank !== b.rank) return a.rank - b.rank;
          if (a.entity_key < b.entity_key) return -1;
          if (a.entity_key > b.entity_key) return 1;
          return 0;
        });
      }
    }

    if (mergedRows.length === 0) return { hits: [], nextCursor: null, hasMore: false };

    const hasMore = mergedRows.length > spec.limit;
    const pageRows = hasMore ? mergedRows.slice(0, spec.limit) : mergedRows;
    const lastRow = pageRows[pageRows.length - 1];
    const nextCursor = hasMore && lastRow ? encodeSearchCursor(lastRow.rank, lastRow.entity_key, fingerprint) : null;
    const ftsPageRows = pageRows.filter((row) => row.fts_rowid > 0);
    const snippetsByRowid = await loadBoundedSnippetsForRows(
      ctx,
      workspaceId,
      includeSystem,
      ftsPageRows,
      query,
    );
    const livePageRows = pageRows.filter(
      (row) => row.fts_rowid <= 0 || snippetsByRowid.has(row.fts_rowid),
    );
    const tagsMap = loadTagsByEntity(ctx, workspaceId, livePageRows);
    const hits = livePageRows.map((row) =>
      mapSearchRowToHit(
        row,
        row.ryow_snippet ?? snippetsByRowid.get(row.fts_rowid) ?? "",
        tagsMap.get(`${row.entity_type}:${row.entity_id}`) ?? [],
      ),
    );
    return { hits, nextCursor, hasMore };
}

export function createSearchFtsOps(ctx: SqliteRepoContext) {
  return {



  async searchFts(
    workspaceId: WorkspaceId,
    query: string,
    options?: SearchFtsOptions,
  ): Promise<readonly SearchHit[]> {
    return (await runPaginatedSearch(ctx, workspaceId, query, options)).hits;
  },
  searchFtsPaginated(
    workspaceId: WorkspaceId,
    query: string,
    options?: SearchFtsOptions,
  ): Promise<SearchFtsPageResult> {
    return runPaginatedSearch(ctx, workspaceId, query, options);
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
