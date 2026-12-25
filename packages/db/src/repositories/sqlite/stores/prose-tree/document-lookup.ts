import { and, asc, desc, eq, inArray, isNotNull, isNull, sql, type SQL } from "drizzle-orm";
import { asDocumentId, CORE_ENTITY_TYPES, DOCUMENT_KINDS, ignoreExpectedError, INBOX_FEED_KINDS, normalizeClipUrl, type DocumentId, type DocumentSummary } from "@inkade/core";
import { documents, entityComments } from "../../../../schema/sqlite.ts";
import type {
  FindDocumentBySourceUrlOptions,
  InboxCandidateDocumentCounts,
  ListInboxCandidateDocumentsOptions,
} from "./types.ts";
import { buildDocumentListConditions, DOCUMENT_SUMMARY_COLUMNS } from "./document-helpers.ts";
import { hydrateDocumentRowsSync } from "./document-hydrate.ts";
import { escapeSqlLike, type SqliteRepoContext } from "../../helpers/index.ts";
import { mapDocumentSummaryRow } from "../../mappers/documents.ts";
import { buildEntityScopeConditions } from "../../scope-pushdown.ts";

function buildSourceUrlScopeConditions(
  workspaceId: string,
  options: FindDocumentBySourceUrlOptions | undefined,
) {
  return buildDocumentListConditions(workspaceId, {
    ...(options?.spaceIds !== undefined ? { spaceIds: options.spaceIds } : {}),
    ...(options?.kind !== undefined ? { kind: options.kind } : {}),
    ...(options?.entitySubtypes !== undefined ? { entitySubtypes: options.entitySubtypes } : {}),
    ...(options?.allowedEntityTypes !== undefined
      ? { allowedEntityTypes: options.allowedEntityTypes }
      : {}),
    ...(options?.tagAllowlist !== undefined ? { tagAllowlist: options.tagAllowlist } : {}),
    includeTrashed: options?.includeTrashed ?? false,
    includeSystem: options?.includeSystem ?? false,
  });
}

function buildNormalizedSourceUrlPattern(targetNormalized: string): string | null {
  try {
    const parsed = new URL(targetNormalized);
    const proto = escapeSqlLike(parsed.protocol.toLowerCase());
    const host = escapeSqlLike(parsed.hostname.toLowerCase());
    const pathNoTrail = escapeSqlLike(parsed.pathname.replace(/\/+$/, ""));
    return `${proto}//${host}%${pathNoTrail}%`;
  } catch {
    // intentional-fallback: fall back to exact lowercase source_url comparison when URL parsing fails
    return null;
  }
}

const FRAGMENT_EXTRACTORS: ReadonlySet<string> = new Set([
  "extension-region-picker",
  "region-picker",
  "extension-selection",
  "extension-image",
]);

function isFragmentClipRow(row: typeof documents.$inferSelect): boolean {
  if (row.kind !== DOCUMENT_KINDS.byKey.Clip || !row.sourceMetaJson) return false;
  try {
    const parsed: unknown = JSON.parse(row.sourceMetaJson);
    if (typeof parsed !== "object" || parsed === null) return false;
    const extractor = (parsed as { extractor?: unknown }).extractor;
    return typeof extractor === "string" && FRAGMENT_EXTRACTORS.has(extractor);
  } catch (err) {
    ignoreExpectedError(err, "parse_invalid");
    return false;
  }
}

function selectPreferredSourceUrlRowSync(
  ctx: SqliteRepoContext,
  candidates: readonly (typeof documents.$inferSelect)[],
): typeof documents.$inferSelect | null {
  if (candidates.length === 0) return null;
  if (candidates.length === 1) return candidates[0] ?? null;

  const fullClips = candidates.filter((row) => !isFragmentClipRow(row));
  const pool = fullClips.length > 0 ? fullClips : candidates;
  if (pool.length === 1) return pool[0] ?? null;

  const commentCounts = new Map<string, number>();
  const poolIds = pool.map((row) => row.id);
  const countRows = ctx.db
    .select({
      targetId: entityComments.targetId,
      count: sql<number>`COUNT(*)`,
    })
    .from(entityComments)
    .where(
      and(
        eq(entityComments.workspaceId, pool[0]!.workspaceId),
        eq(entityComments.targetType, CORE_ENTITY_TYPES.byKey.Document),
        inArray(entityComments.targetId, poolIds),
        isNull(entityComments.deletedAt),
      ),
    )
    .groupBy(entityComments.targetId)
    .all();
  for (const r of countRows) {
    commentCounts.set(r.targetId, Number(r.count));
  }

  return (
    [...pool].sort((a, b) => {
      const aComments = commentCounts.get(a.id) ?? 0;
      const bComments = commentCounts.get(b.id) ?? 0;
      const aHasComments = aComments > 0 ? 1 : 0;
      const bHasComments = bComments > 0 ? 1 : 0;
      if (aHasComments !== bHasComments) return bHasComments - aHasComments;
      if (a.updatedAt !== b.updatedAt) return a.updatedAt < b.updatedAt ? 1 : -1;
      if (a.id === b.id) return 0;
      return a.id < b.id ? -1 : 1;
    })[0] ?? null
  );
}

function findNormalizedSourceUrlRowSync(
  ctx: SqliteRepoContext,
  trimmed: string,
  baseConditions: readonly SQL[],
  options: FindDocumentBySourceUrlOptions | undefined,
): typeof documents.$inferSelect | null {
  const conditions = [...baseConditions];
  if (!options?.matchNormalized) {
    const lowerTrimmed = trimmed.toLowerCase();
    const candidates = ctx.db
      .select()
      .from(documents)
      .where(
        and(
          ...conditions,
          sql`lower(trim(${documents.sourceUrl})) = ${lowerTrimmed}`,
        ),
      )
      .orderBy(desc(documents.updatedAt), asc(documents.id))
      .all();
    return selectPreferredSourceUrlRowSync(ctx, candidates);
  }

  const targetNormalized = normalizeClipUrl(trimmed);
  const likePattern = buildNormalizedSourceUrlPattern(targetNormalized);
  const matchCond = likePattern
    ? sql`(lower(trim(${documents.sourceUrl})) = ${trimmed.toLowerCase()} OR trim(${documents.sourceUrl}) LIKE ${likePattern} ESCAPE '\\')`
    : sql`lower(trim(${documents.sourceUrl})) = ${targetNormalized.toLowerCase()}`;

  const candidates = ctx.db
    .select()
    .from(documents)
    .where(and(...conditions, matchCond))
    .orderBy(desc(documents.updatedAt), asc(documents.id))
    .all();
  const matched = candidates.filter(
    (candidate) =>
      candidate.sourceUrl !== null &&
      candidate.sourceUrl.trim().length > 0 &&
      normalizeClipUrl(candidate.sourceUrl) === targetNormalized,
  );
  return selectPreferredSourceUrlRowSync(ctx, matched);
}

/** Resolves the source-URL lookup row (scope-gated, normalized-match aware). */
export function findDocumentBySourceUrlRowSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
  sourceUrl: string,
  options: FindDocumentBySourceUrlOptions | undefined,
): typeof documents.$inferSelect | null {
  const trimmed = sourceUrl.trim();
  if (!trimmed) return null;
  const baseConditions = buildSourceUrlScopeConditions(workspaceId, options);
  if (!baseConditions) return null;
  baseConditions.push(isNotNull(documents.sourceUrl));
  return findNormalizedSourceUrlRowSync(ctx, trimmed, baseConditions, options);
}

/** Loads the active daily outline id for a workspace + date. */
export function findActiveDailyDocumentIdSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
  dailyDate: string,
): DocumentId | null {
  const row = ctx.db
    .select({ id: documents.id })
    .from(documents)
    .where(
      and(
        eq(documents.workspaceId, workspaceId),
        eq(documents.dailyDate, dailyDate),
        isNull(documents.trashedAt),
      ),
    )
    .get();
  return row ? asDocumentId(row.id) : null;
}

function buildInboxScopeConditions(
  workspaceId: string,
  options: ListInboxCandidateDocumentsOptions | undefined,
): SQL[] | null {
  return buildEntityScopeConditions(
    workspaceId,
    ["document"],
    {
      spaceIds: options?.spaceIds,
      entitySubtypes: options?.entitySubtypes,
      allowedEntityTypes: options?.allowedEntityTypes,
      allowedTrustTiers: options?.allowedTrustTiers,
      tagAllowlist: options?.tagAllowlist,
      includeSystem: false,
      includeTrashed: false,
    },
    {
      workspaceCol: documents.workspaceId,
      spaceIdCol: documents.spaceId,
      entityIdCol: documents.id,
      fixedEntityType: CORE_ENTITY_TYPES.byKey.Document,
      entitySubtypeCol: documents.kind,
      trashedAtCol: documents.trashedAt,
      visibilityCol: documents.visibility,
      trustTierCol: documents.trustTier,
      allowedVisibilities: ["user"],
    },
  );
}

function buildInboxStreamPredicates(
  workspaceId: string,
  options: ListInboxCandidateDocumentsOptions | undefined,
): {
  readonly triageSql: SQL;
  readonly triageUnreadSql: SQL;
  readonly agentSql: SQL;
  readonly agentUnreadSql: SQL;
  readonly combinedSql: SQL;
} {
  const nowIso = options?.nowIso ?? new Date().toISOString();
  const markedUnreadSql = sql`EXISTS (SELECT 1 FROM document_triage dt WHERE dt.document_id = ${documents.id} AND dt.workspace_id = ${workspaceId} AND dt.marked_unread = 1)`;
  const triageOriginSql = options?.inboxSpaceId
    ? sql`(${documents.spaceId} = ${options.inboxSpaceId} OR ${documents.kind} = 'clip' OR ${markedUnreadSql})`
    : sql`(${documents.kind} = 'clip' OR ${markedUnreadSql})`;
  const archivedOrSnoozedSql = sql`EXISTS (SELECT 1 FROM document_triage dt WHERE dt.document_id = ${documents.id} AND dt.workspace_id = ${workspaceId} AND (dt.archived = 1 OR (dt.snoozed_until IS NOT NULL AND trim(dt.snoozed_until) != '' AND julianday(dt.snoozed_until) > julianday(${nowIso}))))`;
  const triageUnreadSql = sql`(${triageOriginSql} AND NOT ${archivedOrSnoozedSql})`;
  const triageSql = options?.includeRead ? triageOriginSql : triageUnreadSql;
  const agentUnreadSql = sql`${documents.unreadAgentUpdate} = 1`;
  const agentSql = options?.includeRead
    ? sql`(${agentUnreadSql} OR ${documents.lastEditedByType} = 'agent')`
    : agentUnreadSql;
  const waitingBindingSql = sql`EXISTS (SELECT 1 FROM ade_thread_bindings tb WHERE tb.target_type = 'document' AND tb.target_id = ${documents.id} AND tb.workspace_id = ${workspaceId} AND tb.released_at IS NULL AND (tb.status = 'waiting_input' OR tb.pending_approval_json IS NOT NULL))`;
  const combinedSql = sql`(${triageSql} OR ${agentSql} OR ${waitingBindingSql})`;
  return { triageSql, triageUnreadSql, agentSql, agentUnreadSql, combinedSql };
}

/** Lists scoped Inbox candidate documents using SQL keyset pagination ordered by `(updated_at DESC, id DESC)`. */
export function listInboxCandidateDocumentsSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
  options?: ListInboxCandidateDocumentsOptions,
): readonly DocumentSummary[] {
  const conditions = buildInboxScopeConditions(workspaceId, options);
  if (!conditions) return [];

  const preds = buildInboxStreamPredicates(workspaceId, options);
  if (options?.stream === INBOX_FEED_KINDS.byKey.Triage) {
    conditions.push(preds.triageSql);
  } else if (options?.stream === INBOX_FEED_KINDS.byKey.AgentUpdate) {
    conditions.push(preds.agentSql);
  } else {
    conditions.push(preds.combinedSql);
  }

  if (options?.before) {
    const { updatedAt, id } = options.before;
    conditions.push(
      sql`(${documents.updatedAt} < ${updatedAt} OR (${documents.updatedAt} = ${updatedAt} AND ${documents.id} < ${id}))`,
    );
  }

  let query = ctx.db
    .select(DOCUMENT_SUMMARY_COLUMNS)
    .from(documents)
    .where(and(...conditions))
    .orderBy(desc(documents.updatedAt), desc(documents.id))
    .$dynamic();
  if (typeof options?.limit === "number") {
    query = query.limit(options.limit);
  }
  return hydrateDocumentRowsSync(ctx, query.all(), mapDocumentSummaryRow);
}

/** Counts scoped Inbox triage and agent-update candidates directly in SQL without row caps. */
export function countInboxCandidateDocumentsSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
  options?: Omit<ListInboxCandidateDocumentsOptions, "limit" | "before" | "stream">,
): InboxCandidateDocumentCounts {
  const conditions = buildInboxScopeConditions(workspaceId, options);
  if (!conditions) {
    return { triage: 0, triageUnread: 0, agentUpdate: 0, agentUpdateUnread: 0 };
  }
  const preds = buildInboxStreamPredicates(workspaceId, options);
  const row = ctx.db
    .select({
      triage: sql<number>`COALESCE(SUM(CASE WHEN ${preds.triageSql} THEN 1 ELSE 0 END), 0)`,
      triageUnread: sql<number>`COALESCE(SUM(CASE WHEN ${preds.triageUnreadSql} THEN 1 ELSE 0 END), 0)`,
      agentUpdate: sql<number>`COALESCE(SUM(CASE WHEN ${preds.agentSql} THEN 1 ELSE 0 END), 0)`,
      agentUpdateUnread: sql<number>`COALESCE(SUM(CASE WHEN ${preds.agentUnreadSql} THEN 1 ELSE 0 END), 0)`,
    })
    .from(documents)
    .where(and(...conditions))
    .get();
  return {
    triage: Number(row?.triage ?? 0),
    triageUnread: Number(row?.triageUnread ?? 0),
    agentUpdate: Number(row?.agentUpdate ?? 0),
    agentUpdateUnread: Number(row?.agentUpdateUnread ?? 0),
  };
}
