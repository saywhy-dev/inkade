import type { Database } from "bun:sqlite";
import {
  tokenizeForSearch,
  type ContentTrustTier,
  type OpenEntityType,
} from "@inkade/core";
import { escapeSqlLike } from "./common.ts";

export const FTS_COLUMN_NAMES = [
  "entity_key",
  "workspace_id",
  "entity_type",
  "entity_id",
  "scope_root_id",
  "space_id",
  "entity_subtype",
  "title",
  "body",
  "tokens",
] as const;

export type FtsColumnName = (typeof FTS_COLUMN_NAMES)[number];

const FTS_COLUMN_WEIGHTS: Readonly<Record<FtsColumnName, number>> = {
  entity_key: 0,
  workspace_id: 0,
  entity_type: 0,
  entity_id: 0,
  scope_root_id: 0,
  space_id: 0,
  entity_subtype: 0,
  title: 10,
  body: 1,
  tokens: 4,
};

/** 0-based column index of `body` inside `search_fts` for SQLite `snippet(search_fts, 8, ...)` calls. */
export const FTS_BODY_COLUMN_INDEX = FTS_COLUMN_NAMES.indexOf("body");

/** Builds a `bm25(...)` expression whose argument weights stay aligned with `FTS_COLUMN_NAMES`. */
export function buildFtsBm25Sql(tableAlias = "search_fts"): string {
  const weights = FTS_COLUMN_NAMES.map((col) => String(FTS_COLUMN_WEIGHTS[col]));
  return `bm25(${[tableAlias, ...weights].join(", ")})`;
}

export interface UpsertSearchIndexAndFtsParams {
  readonly entityKey: string;
  readonly workspaceId: string;
  readonly entityType: OpenEntityType;
  readonly entitySubtype?: string | null | undefined;
  readonly entityId: string;
  readonly scopeRootId: string;
  readonly projectId?: string | null | undefined;
  readonly spaceId: string;
  readonly trustTier?: ContentTrustTier | undefined;
  readonly trashedAt?: string | null | undefined;
  readonly updatedAt: string;
  readonly title: string;
  readonly body: string;
}

export function upsertSearchIndexAndFtsSync(
  sqlite: Database,
  params: UpsertSearchIndexAndFtsParams,
): void {
  const entitySubtype = params.entitySubtype ?? null;
  const projectId = params.projectId ?? null;
  const trustTier: ContentTrustTier = params.trustTier ?? "owner_authored";
  const trashedAt = params.trashedAt ?? null;
  const tokens = tokenizeForSearch(`${params.title} ${params.body}`);

  sqlite
    .query(
      `INSERT INTO search_index (
        entity_key, workspace_id, entity_type, entity_subtype, entity_id,
        scope_root_id, project_id, space_id, trust_tier, trashed_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(entity_key) DO UPDATE SET
        entity_subtype = excluded.entity_subtype,
        scope_root_id = excluded.scope_root_id,
        project_id = excluded.project_id,
        space_id = excluded.space_id,
        trust_tier = excluded.trust_tier,
        trashed_at = excluded.trashed_at,
        updated_at = excluded.updated_at`,
    )
    .run(
      params.entityKey,
      params.workspaceId,
      params.entityType,
      entitySubtype,
      params.entityId,
      params.scopeRootId,
      projectId,
      params.spaceId,
      trustTier,
      trashedAt,
      params.updatedAt,
    );

  sqlite.query("DELETE FROM search_fts WHERE entity_key = ?").run(params.entityKey);
  sqlite
    .query(
      `INSERT INTO search_fts (
        entity_key, workspace_id, entity_type, entity_id, scope_root_id, space_id, entity_subtype, title, body, tokens
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      params.entityKey,
      params.workspaceId,
      params.entityType,
      params.entityId,
      params.scopeRootId,
      params.spaceId,
      entitySubtype,
      params.title,
      params.body,
      tokens,
    );
}

export function deleteEntitySearchIndexSync(
  sqlite: Database,
  entityType: OpenEntityType,
  entityId: string,
): void {
  sqlite
    .query("DELETE FROM search_fts WHERE entity_type = ? AND entity_id = ?")
    .run(entityType, entityId);
  sqlite
    .query("DELETE FROM search_index WHERE entity_type = ? AND entity_id = ?")
    .run(entityType, entityId);
}

export function deleteSearchIndexByScopeRootSync(sqlite: Database, scopeRootId: string): void {
  sqlite.query("DELETE FROM search_fts WHERE scope_root_id = ?").run(scopeRootId);
  sqlite.query("DELETE FROM search_index WHERE scope_root_id = ?").run(scopeRootId);
}

export function deleteSearchIndexByPrefixSync(sqlite: Database, prefix: string): void {
  if (!prefix) return;
  const escaped = escapeSqlLike(prefix);
  sqlite.query("DELETE FROM search_fts WHERE entity_key LIKE ? ESCAPE '\\'").run(`${escaped}%`);
  sqlite.query("DELETE FROM search_index WHERE entity_key LIKE ? ESCAPE '\\'").run(`${escaped}%`);
}
