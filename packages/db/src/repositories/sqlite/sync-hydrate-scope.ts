import {
  asSpaceId,
  matchesEntityTypePattern,
  normalizeTagKey,
  type ContentTrustTier,
  type EntityTypePattern,
  type OpenEntityType,
  type SpaceId,
} from "@inkade/core";
import type { SyncScopeFilter } from "./stores/sync-audit/types.ts";
import { type SqliteRepoContext } from "./helpers/index.ts";

export interface ScopedDocumentMetaRow {
  readonly id: string;
  readonly spaceId: string;
  readonly kind: string;
  readonly visibility: string;
  readonly trashedAt: string | null;
  readonly trustTier?: ContentTrustTier | null | undefined;
}

export interface ScopedEntityRootMeta {
  readonly entityType: OpenEntityType;
  readonly entityId: string;
  readonly scopeRootType: OpenEntityType;
  readonly scopeRootId: string;
  readonly spaceId: string;
}

const GLOBAL_UNSPACED_TYPES_SQL =
  "('workspace', 'object_type', 'document_template', 'workspace_tag', 'user_preferences', 'calendar_event', 'context_pack')";

const TRUST_TIER_ENTITY_TYPES_SQL = "('document', 'outline_node', 'task', 'entity_comment')";

const TAG_GATED_ROOT_TYPES_SQL = "('document', 'outline_node', 'project', 'task')";

export function isEntitySpaceAllowed(
  spaceId: string | null,
  scope: SyncScopeFilter,
): boolean {
  if (scope.allowedSpaceIds === "*") return true;
  if (spaceId === null) return false;
  return scope.allowedSpaceIds.includes(asSpaceId(spaceId));
}

export function isEntityOrNullableSpaceAllowed(
  spaceId: string | null,
  scope: SyncScopeFilter,
): boolean {
  if (spaceId === null) return true;
  return isEntitySpaceAllowed(spaceId, scope);
}

export function isEntityTypeAllowed(
  entityType: OpenEntityType,
  entitySubtype: string | null,
  scope: SyncScopeFilter,
): boolean {
  if (scope.allowedEntityTypes === undefined) return true;
  if (scope.allowedEntityTypes.length === 0) return false;
  return scope.allowedEntityTypes.some(
    (pattern: EntityTypePattern) =>
      matchesEntityTypePattern(entityType, pattern) ||
      (entitySubtype !== null && matchesEntityTypePattern(entitySubtype, pattern)),
  );
}

/** Trust-scoped entity classes must carry an allowed trust tier; other classes are unaffected. */
export function isTrustTierAllowed(
  entityType: OpenEntityType,
  trustTier: ContentTrustTier | null | undefined,
  scope: SyncScopeFilter,
): boolean {
  const allowlist = scope.allowedTrustTiers;
  if (allowlist === undefined) return true;
  const trustScoped =
    entityType.startsWith("custom:") ||
    ["document", "outline_node", "task", "entity_comment"].includes(entityType);
  if (!trustScoped) return true;
  if (allowlist.length === 0) return false;
  return trustTier !== null && trustTier !== undefined && allowlist.includes(trustTier);
}

export function isTagsAllowed(
  tags: readonly string[],
  scope: SyncScopeFilter,
): boolean {
  if (scope.tagAllowlist === undefined) return true;
  const allowedTags = new Set(
    scope.tagAllowlist.map(normalizeTagKey).filter((tag) => tag.length > 0),
  );
  if (allowedTags.size === 0) return false;
  return tags.some((tag) => allowedTags.has(normalizeTagKey(tag)));
}

export function isDocAllowedByScope(
  doc: ScopedDocumentMetaRow,
  tags: readonly string[],
  scope: SyncScopeFilter,
): boolean {
  if (doc.trashedAt !== null || doc.visibility !== "user") return false;
  if (!isEntitySpaceAllowed(doc.spaceId, scope)) return false;
  if (!isEntityTypeAllowed("document", doc.kind, scope)) return false;
  if (!isTrustTierAllowed("document", doc.trustTier, scope)) return false;
  return isTagsAllowed(tags, scope);
}

export function isScopeRestricted(scope: SyncScopeFilter): boolean {
  return (
    scope.allowedSpaceIds !== "*" ||
    scope.allowedEntityTypes !== undefined ||
    scope.tagAllowlist !== undefined ||
    scope.allowedTrustTiers !== undefined
  );
}

export function filterAllowedSpaceIds(
  spaceIds: readonly SpaceId[],
  scope: SyncScopeFilter,
): readonly SpaceId[] {
  if (scope.allowedSpaceIds === "*") return spaceIds;
  return spaceIds.filter((sid) => scope.allowedSpaceIds.includes(sid));
}

function appendEntityTypesWhere(
  clauses: string[],
  params: Array<string | number>,
  patterns: readonly EntityTypePattern[] | undefined,
  tableAlias: string,
): void {
  if (patterns === undefined) return;
  if (patterns.length === 0) {
    clauses.push("0 = 1");
    return;
  }
  if (patterns.includes("*")) return;

  const exact: string[] = [];
  let allowCustomWildcard = false;
  for (const pat of patterns) {
    if (pat === "custom:*") allowCustomWildcard = true;
    else exact.push(pat);
  }
  const parts: string[] = [];
  if (exact.length > 0) {
    const ph = exact.map(() => "?").join(", ");
    parts.push(`${tableAlias}.entity_type IN (${ph})`);
    parts.push(`${tableAlias}.entity_subtype IN (${ph})`);
    params.push(...exact, ...exact);
  }
  if (allowCustomWildcard) {
    parts.push(`(${tableAlias}.entity_type >= 'custom:' AND ${tableAlias}.entity_type < 'custom;')`);
    parts.push(`(${tableAlias}.entity_subtype >= 'custom:' AND ${tableAlias}.entity_subtype < 'custom;')`);
  }
  clauses.push(parts.length > 0 ? `(${parts.join(" OR ")})` : "0 = 1");
}

function appendTagAllowlistWhere(
  clauses: string[],
  params: Array<string | number>,
  tagAllowlist: readonly string[] | undefined,
  tableAlias: string,
): void {
  if (tagAllowlist === undefined) return;
  const normalizedAllowlist = [
    ...new Set(tagAllowlist.map(normalizeTagKey).filter((tag) => tag.length > 0)),
  ];
  if (normalizedAllowlist.length === 0) {
    // Fail closed: an explicitly empty tag allowlist matches zero rows, never a metadata fallback.
    clauses.push("0 = 1");
    return;
  }

  const ph = normalizedAllowlist.map(() => "?").join(", ");
  // D4 Option 1: authorization tagAllowlist uses exact normalized key equality (no prefix expansion).
  clauses.push(
    `(${tableAlias}.entity_type != 'workspace_tag' OR LOWER(${tableAlias}.entity_id) IN (${ph}))`,
  );
  params.push(...normalizedAllowlist);

  clauses.push(
    `(
      (${tableAlias}.scope_root_type NOT IN ${TAG_GATED_ROOT_TYPES_SQL}
        AND NOT (${tableAlias}.scope_root_type >= 'custom:' AND ${tableAlias}.scope_root_type < 'custom;')
        AND ${tableAlias}.entity_type NOT IN ('document', 'outline_node', 'project', 'task', 'entity_tag')
        AND NOT (${tableAlias}.entity_type >= 'custom:' AND ${tableAlias}.entity_type < 'custom;'))
      OR EXISTS (
        SELECT 1 FROM entity_tags et
        WHERE et.workspace_id = ${tableAlias}.workspace_id
          AND et.deleted_at IS NULL
          AND LOWER(et.tag_key) IN (${ph})
          AND (
            (et.entity_type = ${tableAlias}.entity_type AND et.entity_id = ${tableAlias}.entity_id)
            OR (et.entity_type = ${tableAlias}.scope_root_type AND et.entity_id = ${tableAlias}.scope_root_id)
          )
      )
    )`,
  );
  params.push(...normalizedAllowlist);
}

function appendTrustTierWhere(
  clauses: string[],
  params: Array<string | number>,
  allowlist: readonly ContentTrustTier[] | undefined,
  tableAlias: string,
): void {
  if (allowlist === undefined) return;
  const trustScoped = `(${tableAlias}.entity_type IN ${TRUST_TIER_ENTITY_TYPES_SQL}
    OR (${tableAlias}.entity_type >= 'custom:' AND ${tableAlias}.entity_type < 'custom;'))`;
  if (allowlist.length === 0) {
    clauses.push(`NOT ${trustScoped}`);
    return;
  }
  // Full boolean expression: a trust-scoped row must carry an allowed tier; all others pass.
  clauses.push(
    `(NOT ${trustScoped} OR ${tableAlias}.trust_tier IN (${allowlist.map(() => "?").join(", ")}))`,
  );
  params.push(...allowlist);
}

/**
 * Builds SQLite scope pushdown clauses against `sync_entity_checksums` (or compatible alias).
 */
export function buildSyncScopeWhereSql(
  scope: SyncScopeFilter,
  tableAlias = "c",
): { readonly clauses: string[]; readonly params: (string | number)[] } {
  const clauses: string[] = [];
  const params: (string | number)[] = [];

  if (scope.tagAllowlist !== undefined && scope.tagAllowlist.length === 0) {
    return { clauses: ["0 = 1"], params: [] };
  }

  clauses.push(`(${tableAlias}.visibility IS NULL OR ${tableAlias}.visibility = 'user')`);
  clauses.push(`(${tableAlias}.entity_type != 'user_preferences' OR ${tableAlias}.entity_id = ?)`);
  params.push(scope.principalKey);

  if (scope.allowedSpaceIds !== "*") {
    const unspacedGlobalExpr = `(${tableAlias}.space_id IS NULL AND (${tableAlias}.entity_type IN ${GLOBAL_UNSPACED_TYPES_SQL} OR ${tableAlias}.entity_type = 'saved_view' OR (${tableAlias}.entity_type IN ('workflow_state', 'entity_property_schema') AND ${tableAlias}.scope_root_type NOT IN ('space', 'project'))))`;
    if (scope.allowedSpaceIds.length === 0) {
      clauses.push(unspacedGlobalExpr);
    } else {
      const ph = scope.allowedSpaceIds.map(() => "?").join(", ");
      clauses.push(
        `(${unspacedGlobalExpr}
          OR ${tableAlias}.space_id IN (${ph})
          OR (${tableAlias}.entity_type = 'attachment_meta' AND EXISTS (
            SELECT 1 FROM object_blobs ea
            WHERE ea.workspace_id = ${tableAlias}.workspace_id
              AND ea.blob_id = ${tableAlias}.entity_id
              AND ea.deleted_at IS NULL
              AND ea.space_id IN (${ph})
          )))`,
      );
      params.push(...scope.allowedSpaceIds, ...scope.allowedSpaceIds);
    }
  }

  appendEntityTypesWhere(clauses, params, scope.allowedEntityTypes, tableAlias);
  appendTagAllowlistWhere(clauses, params, scope.tagAllowlist, tableAlias);
  appendTrustTierWhere(clauses, params, scope.allowedTrustTiers, tableAlias);

  return { clauses, params };
}

export type AllowedDocMetaMap = Map<string, { readonly spaceId: string; readonly kind: string }>;

export function loadAllowedDocMetaMap(
  ctx: SqliteRepoContext,
  workspaceId: string,
  docIds: readonly string[],
  scope: SyncScopeFilter,
  loadRows: (
    ctx: SqliteRepoContext,
    workspaceId: string,
    ids: readonly string[],
  ) => readonly ScopedDocumentMetaRow[],
  loadTags: (
    ctx: SqliteRepoContext,
    workspaceId: string,
    docIds: readonly string[],
  ) => ReadonlyMap<string, readonly string[]>,
): AllowedDocMetaMap {
  const uniqueIds = [...new Set(docIds)];
  const allowed: AllowedDocMetaMap = new Map();
  if (uniqueIds.length === 0) return allowed;

  const docRows = loadRows(ctx, workspaceId, uniqueIds);
  const tagsMap =
    scope.tagAllowlist !== undefined
      ? loadTags(ctx, workspaceId, docRows.map((row) => row.id))
      : new Map<string, readonly string[]>();

  for (const row of docRows) {
    if (isDocAllowedByScope(row, tagsMap.get(row.id) ?? [], scope)) {
      allowed.set(row.id, { spaceId: row.spaceId, kind: row.kind });
    }
  }
  return allowed;
}
