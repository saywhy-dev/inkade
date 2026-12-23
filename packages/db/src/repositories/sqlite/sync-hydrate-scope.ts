import {
  asSpaceId,
  CORE_ENTITY_TYPES,
  DOCUMENT_VISIBILITIES,
  matchesEntityTypePattern,
  normalizeTagKey,
  TRUST_TIER_ENTITY_TYPES,
  type ContentTrustTier,
  type DocumentVisibility,
  type EntityTypePattern,
  type OpenEntityType,
  type SpaceId,
} from "@inkade/core";
import type { SyncScopeFilter } from "./stores/sync-audit/types.ts";
import { type SqliteRepoContext } from "./helpers/index.ts";
import { lowerTagKeyExpr } from "./helpers/query-index-expressions.ts";

export interface ScopedDocumentMetaRow {
  readonly id: string;
  readonly spaceId: string;
  readonly kind: string;
  readonly visibility: DocumentVisibility;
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

const GLOBAL_UNSPACED_TYPES = [
  CORE_ENTITY_TYPES.byKey.Workspace,
  CORE_ENTITY_TYPES.byKey.ObjectType,
  CORE_ENTITY_TYPES.byKey.DocumentTemplate,
  CORE_ENTITY_TYPES.byKey.WorkspaceTag,
  CORE_ENTITY_TYPES.byKey.UserPreferences,
  CORE_ENTITY_TYPES.byKey.CalendarEvent,
  CORE_ENTITY_TYPES.byKey.ContextPack,
] as const;
const GLOBAL_UNSPACED_TYPES_PH = GLOBAL_UNSPACED_TYPES.map(() => "?").join(", ");

const TRUST_TIER_ENTITY_TYPE_LIST = [...TRUST_TIER_ENTITY_TYPES];
const TRUST_TIER_ENTITY_TYPES_PH = TRUST_TIER_ENTITY_TYPE_LIST.map(() => "?").join(", ");

const TAG_GATED_ROOT_TYPES = [
  CORE_ENTITY_TYPES.byKey.Document,
  CORE_ENTITY_TYPES.byKey.OutlineNode,
  CORE_ENTITY_TYPES.byKey.Project,
  CORE_ENTITY_TYPES.byKey.Task,
] as const;
const TAG_GATED_ROOT_TYPES_PH = TAG_GATED_ROOT_TYPES.map(() => "?").join(", ");

const TAG_GATED_ENTITY_TYPES = [
  ...TAG_GATED_ROOT_TYPES,
  CORE_ENTITY_TYPES.byKey.EntityTag,
] as const;
const TAG_GATED_ENTITY_TYPES_PH = TAG_GATED_ENTITY_TYPES.map(() => "?").join(", ");

const OPTIONAL_SPACE_SCOPED_TYPES = [
  CORE_ENTITY_TYPES.byKey.WorkflowState,
  CORE_ENTITY_TYPES.byKey.EntityPropertySchema,
] as const;
const OPTIONAL_SPACE_SCOPED_TYPES_PH = OPTIONAL_SPACE_SCOPED_TYPES.map(() => "?").join(", ");

const SPACE_OR_PROJECT_TYPES = [
  CORE_ENTITY_TYPES.byKey.Space,
  CORE_ENTITY_TYPES.byKey.Project,
] as const;
const SPACE_OR_PROJECT_TYPES_PH = SPACE_OR_PROJECT_TYPES.map(() => "?").join(", ");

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
    entityType.startsWith("custom:") || TRUST_TIER_ENTITY_TYPES.has(entityType);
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
  if (doc.trashedAt !== null || doc.visibility !== DOCUMENT_VISIBILITIES.byKey.User) return false;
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
      (${tableAlias}.scope_root_type NOT IN (${TAG_GATED_ROOT_TYPES_PH})
        AND NOT (${tableAlias}.scope_root_type >= 'custom:' AND ${tableAlias}.scope_root_type < 'custom;')
        AND ${tableAlias}.entity_type NOT IN (${TAG_GATED_ENTITY_TYPES_PH})
        AND NOT (${tableAlias}.entity_type >= 'custom:' AND ${tableAlias}.entity_type < 'custom;'))
      OR EXISTS (
        SELECT 1 FROM entity_tags et
        WHERE et.workspace_id = ${tableAlias}.workspace_id
          AND et.deleted_at IS NULL
          AND ${lowerTagKeyExpr("et")} IN (${ph})
          AND (
            (et.entity_type = ${tableAlias}.entity_type AND et.entity_id = ${tableAlias}.entity_id)
            OR (et.entity_type = ${tableAlias}.scope_root_type AND et.entity_id = ${tableAlias}.scope_root_id)
          )
      )
    )`,
  );
  params.push(...TAG_GATED_ROOT_TYPES, ...TAG_GATED_ENTITY_TYPES, ...normalizedAllowlist);
}

function appendTrustTierWhere(
  clauses: string[],
  params: Array<string | number>,
  allowlist: readonly ContentTrustTier[] | undefined,
  tableAlias: string,
): void {
  if (allowlist === undefined) return;
  const trustScoped = `(${tableAlias}.entity_type IN (${TRUST_TIER_ENTITY_TYPES_PH})
    OR (${tableAlias}.entity_type >= 'custom:' AND ${tableAlias}.entity_type < 'custom;'))`;
  if (allowlist.length === 0) {
    clauses.push(`NOT ${trustScoped}`);
    params.push(...TRUST_TIER_ENTITY_TYPE_LIST);
    return;
  }
  // Full boolean expression: a trust-scoped row must carry an allowed tier; all others pass.
  clauses.push(
    `(NOT ${trustScoped} OR ${tableAlias}.trust_tier IN (${allowlist.map(() => "?").join(", ")}))`,
  );
  params.push(...TRUST_TIER_ENTITY_TYPE_LIST, ...allowlist);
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
    const unspacedGlobalExpr = `(${tableAlias}.space_id IS NULL AND (${tableAlias}.entity_type IN (${GLOBAL_UNSPACED_TYPES_PH}) OR ${tableAlias}.entity_type = 'saved_view' OR (${tableAlias}.entity_type IN (${OPTIONAL_SPACE_SCOPED_TYPES_PH}) AND ${tableAlias}.scope_root_type NOT IN (${SPACE_OR_PROJECT_TYPES_PH}))))`;
    const unspacedParams: readonly string[] = [
      ...GLOBAL_UNSPACED_TYPES,
      ...OPTIONAL_SPACE_SCOPED_TYPES,
      ...SPACE_OR_PROJECT_TYPES,
    ];
    if (scope.allowedSpaceIds.length === 0) {
      clauses.push(unspacedGlobalExpr);
      params.push(...unspacedParams);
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
      params.push(...unspacedParams, ...scope.allowedSpaceIds, ...scope.allowedSpaceIds);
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
