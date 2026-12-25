import {
  asSpaceId,
  computeScopeHash,
  CORE_ENTITY_TYPES,
  DOCUMENT_VISIBILITIES,
  ENTITY_SYNC_CLASSES,
  getEntitySyncMetadata,
  InkadeError,
  isPlainRecord,
  isTrustTierScopedEntityType,
  matchesEntityTypePattern,
  normalizeTagKey,
  resolveAllowedSpaceIds,
  resolveSyncProtocolRange,
  sha256Hex,
  SYNC_CHANGELOG_OPS,
  SYNC_ENTITY_TYPES,
  SYNC_MAX_BATCH_BYTES,
  SYNC_OVERSIZE_ENTITY_BYTES,
  type ContentTrustTier,
  type EntityTypePattern,
  type OpenEntityType,
  type SpaceId,
  type SyncEntityType,
  type SyncPullEntityRecord,
  type SyncPullOversizeMeta,
  type TokenScope,
} from "@inkade/core";
import type {
  InkadeDbKernel,
  SyncChangelogRow,
  SyncHydratedEntityItem,
  SyncScopeFilter,
} from "@inkade/db";
import type { Principal } from "../../../types.ts";
import { resolvePrincipalActorKey } from "../../scope-guard.ts";
import { createSyncProtocolRangeMismatchError } from "../protocol-mismatch.ts";
import {
  BASE64URL_RE,
  MAX_CACHED_PLANS,
  PLAN_TTL_MS,
  pullCursorSchema,
  isZeroSpaceScope,
  type SyncPullCursor,
} from "./types.ts";

const GLOBAL_UNSPACED_ENTITY_TYPES: ReadonlySet<OpenEntityType> = new Set([
  CORE_ENTITY_TYPES.byKey.Workspace,
  CORE_ENTITY_TYPES.byKey.ObjectType,
  CORE_ENTITY_TYPES.byKey.DocumentTemplate,
  CORE_ENTITY_TYPES.byKey.WorkspaceTag,
  CORE_ENTITY_TYPES.byKey.UserPreferences,
  CORE_ENTITY_TYPES.byKey.CalendarEvent,
  CORE_ENTITY_TYPES.byKey.ContextPack,
  CORE_ENTITY_TYPES.byKey.SavedView,
]);

function isGlobalUnspacedChangelogRow(row: SyncChangelogRow): boolean {
  if (row.spaceId !== null) return false;
  if (GLOBAL_UNSPACED_ENTITY_TYPES.has(row.entityType)) return true;
  if (row.entityType === CORE_ENTITY_TYPES.byKey.WorkflowState || row.entityType === CORE_ENTITY_TYPES.byKey.EntityPropertySchema) {
    return row.scopeRootType !== CORE_ENTITY_TYPES.byKey.Space && row.scopeRootType !== CORE_ENTITY_TYPES.byKey.Project;
  }
  return false;
}

const NON_ROOT_CLASS_A_ENTITY_TYPES: readonly SyncEntityType[] = [
  ...SYNC_ENTITY_TYPES.values.filter((entityType) => {
    const meta = getEntitySyncMetadata(entityType);
    return meta?.syncClass === ENTITY_SYNC_CLASSES.byKey.A && !meta.cvrRoot;
  }),
  "attachment_meta",
];

/**
 * Forces Mode C CVR to trigger a clean rebootstrap when `allowedEntityTypes` or `tagAllowlist`
 * can hide non-root synced entities that 4-root CVR vectors cannot individually revoke.
 */
export function shouldForceCvrRebootstrapForScope(scope: TokenScope): boolean {
  if (scope.tagAllowlist !== undefined) {
    return true;
  }
  if (scope.allowedTrustTiers !== undefined) {
    return true;
  }
  const allowedPatterns = scope.allowedEntityTypes;
  if (allowedPatterns === undefined) {
    return false;
  }
  return NON_ROOT_CLASS_A_ENTITY_TYPES.some(
    (entityType) =>
      !allowedPatterns.some((pattern) => matchesEntityTypePattern(entityType, pattern)),
  );
}

/**
 * Computes the server pull `scopeHash` with an `"nr:"` prefix whenever the scope can hide
 * non-root Class A entities (`tagAllowlist`, `allowedTrustTiers`, or restricted
 * `allowedEntityTypes`). Lets `pullCvrReconcileCore` detect scope expansion from a
 * non-root-restricted scope back to an unrestricted scope while leaving pure space-set
 * changes on incremental Mode C CVR.
 */
export function computePullScopeHash(scope: TokenScope): string {
  const baseHash = computeScopeHash(scope);
  return shouldForceCvrRebootstrapForScope(scope) ? `nr:${baseHash}` : baseHash;
}

export function isEmptySyncScope(scope: SyncScopeFilter): boolean {
  return (
    isZeroSpaceScope(scope) ||
    (scope.allowedEntityTypes !== undefined && scope.allowedEntityTypes.length === 0) ||
    (scope.tagAllowlist !== undefined && scope.tagAllowlist.length === 0) ||
    (scope.allowedTrustTiers !== undefined && scope.allowedTrustTiers.length === 0)
  );
}

export async function resolveSyncScopeFilter(
  kernel: Pick<InkadeDbKernel, "getCachedWorkspaceSpaces">,
  principal: Principal,
): Promise<SyncScopeFilter> {
  const allSpaces = await kernel.getCachedWorkspaceSpaces(principal.workspaceId);
  const allowedSpaces = resolveAllowedSpaceIds(principal.scope, allSpaces);
  return {
    allowedSpaceIds: allowedSpaces === "*" ? "*" : [...allowedSpaces],
    ...(principal.scope.allowedEntityTypes !== undefined
      ? { allowedEntityTypes: principal.scope.allowedEntityTypes }
      : {}),
    ...(principal.scope.tagAllowlist !== undefined
      ? { tagAllowlist: principal.scope.tagAllowlist }
      : {}),
    ...(principal.scope.allowedTrustTiers !== undefined
      ? { allowedTrustTiers: principal.scope.allowedTrustTiers }
      : {}),
    principalKey: resolvePrincipalActorKey(principal),
  };
}

export function negotiateProtocolVersion(minVersion: number, maxVersion: number): number {
  const resolution = resolveSyncProtocolRange(minVersion, maxVersion);
  if (resolution.kind === "invalid") {
    throw new InkadeError("VALIDATION_ERROR", "Invalid sync protocol version range");
  }
  if (resolution.kind === "mismatch") {
    throw createSyncProtocolRangeMismatchError(minVersion, maxVersion);
  }
  return resolution.version;
}

export function resolveMaxBatchBytes(requested: number | undefined): number {
  if (requested === undefined) return SYNC_MAX_BATCH_BYTES;
  if (!Number.isFinite(requested) || requested <= 0) {
    throw new InkadeError("VALIDATION_ERROR", "maxBytes must be a positive number");
  }
  return Math.min(Math.floor(requested), SYNC_MAX_BATCH_BYTES);
}

export function encodeCursor(cursor: SyncPullCursor): string {
  return Buffer.from(JSON.stringify(cursor), "utf8").toString("base64url");
}

export function decodeCursor(raw: string): SyncPullCursor {
  if (!BASE64URL_RE.test(raw)) {
    throw new InkadeError("VALIDATION_ERROR", "Invalid sync pull cursor");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(raw, "base64url").toString("utf8"));
  } catch {
    throw new InkadeError("VALIDATION_ERROR", "Malformed sync pull cursor");
  }
  const result = pullCursorSchema.safeParse(parsed);
  if (!result.success) {
    throw new InkadeError("VALIDATION_ERROR", "Invalid sync pull cursor payload");
  }
  return result.data;
}

function extractOversizeMeta(data: unknown): SyncPullOversizeMeta | undefined {
  if (!isPlainRecord(data)) return undefined;
  const title = typeof data.title === "string" ? data.title : undefined;
  const version = typeof data.version === "number" ? data.version : undefined;
  const updatedAt = typeof data.updatedAt === "string" ? data.updatedAt : undefined;
  const kind = typeof data.kind === "string" ? data.kind : undefined;
  if (title === undefined && version === undefined && updatedAt === undefined && kind === undefined) {
    return undefined;
  }
  return {
    ...(title !== undefined ? { title } : {}),
    ...(version !== undefined ? { version } : {}),
    ...(updatedAt !== undefined ? { updatedAt } : {}),
    ...(kind !== undefined ? { kind } : {}),
  };
}

export function entityLookupKey(entityType: OpenEntityType, entityId: string): string {
  return `${entityType}\0${entityId}`;
}

function isDestinationEntityAllowed(
  dstType: unknown,
  dstSpaceId: unknown,
  scope: SyncScopeFilter,
): boolean {
  if (scope.allowedSpaceIds !== "*" && typeof dstSpaceId === "string") {
    if (!scope.allowedSpaceIds.includes(asSpaceId(dstSpaceId))) {
      return false;
    }
  }
  if (scope.allowedEntityTypes !== undefined && typeof dstType === "string") {
    const matches = scope.allowedEntityTypes.some((pattern) =>
      matchesEntityTypePattern(dstType, pattern),
    );
    if (!matches) {
      return false;
    }
  }
  return true;
}

export function redactPullEntityData(
  entityType: OpenEntityType,
  data: unknown,
  scope?: SyncScopeFilter,
): unknown {
  if (entityType !== CORE_ENTITY_TYPES.byKey.EntityLink || !scope || !isPlainRecord(data)) {
    return data;
  }
  if (isDestinationEntityAllowed(data.dstType, data.dstSpaceId, scope)) {
    return data;
  }
  // Hide cross-space / disallowed target existence and anchor quotes when only the source is in scope.
  return {
    ...data,
    dstId: null,
    dstSpaceId: null,
    dstUnresolvedKey: null,
    anchor: null,
  };
}

export function toHydratedPullRecord(
  item: SyncHydratedEntityItem,
  scope?: SyncScopeFilter,
): SyncPullEntityRecord {
  const safeData = redactPullEntityData(item.entityType, item.data, scope);
  const serialized = JSON.stringify(safeData) ?? "null";
  const byteSize = Buffer.byteLength(serialized, "utf8");
  if (byteSize > SYNC_OVERSIZE_ENTITY_BYTES) {
    const meta = extractOversizeMeta(safeData);
    return {
      entityType: item.entityType,
      entityId: item.entityId,
      op: "put",
      syncSeq: item.syncSeq,
      scopeRootType: item.scopeRootType,
      scopeRootId: item.scopeRootId,
      spaceId: item.spaceId,
      oversize: true,
      contentUrl: `/api/v1/sync/entities/${item.entityType}/${encodeURIComponent(item.entityId)}`,
      contentSha256: sha256Hex(serialized),
      byteSize,
      ...(meta ? { meta } : {}),
    };
  }
  return {
    entityType: item.entityType,
    entityId: item.entityId,
    op: "put",
    syncSeq: item.syncSeq,
    scopeRootType: item.scopeRootType,
    scopeRootId: item.scopeRootId,
    spaceId: item.spaceId,
    data: safeData,
  };
}

export function measureRecordBytes(record: SyncPullEntityRecord): number {
  return Buffer.byteLength(JSON.stringify(record), "utf8");
}

function historicalSpaceIds(row: SyncChangelogRow): readonly SpaceId[] {
  const prevSpaceIds = row.prevSpaceIds as readonly SpaceId[] | null | undefined;
  if (prevSpaceIds && prevSpaceIds.length > 0) {
    return prevSpaceIds;
  }
  return row.prevSpaceId !== null ? [row.prevSpaceId] : [];
}

function rowMatchesEntityTypePatterns(
  row: SyncChangelogRow,
  patterns: readonly EntityTypePattern[] | undefined,
): boolean {
  if (patterns === undefined) return true;
  if (patterns.length === 0) return false;
  const prevSubtypes = (row.prevSubtypes as readonly string[] | null | undefined) ?? [];
  const customSubtypes = (row.entitySubtype ? [row.entitySubtype, ...prevSubtypes] : prevSubtypes).filter(
    (subtype) => subtype.startsWith("custom:"),
  );
  return patterns.some(
    (pattern) =>
      matchesEntityTypePattern(row.entityType, pattern) ||
      customSubtypes.some((subtype) => matchesEntityTypePattern(subtype, pattern)),
  );
}

function isTagGatedChangelogRow(row: SyncChangelogRow): boolean {
  const rootType = row.scopeRootType ?? row.entityType;
  return (
    Boolean(getEntitySyncMetadata(row.entityType)?.supportsTagScope) ||
    Boolean(getEntitySyncMetadata(rootType)?.supportsTagScope) ||
    row.entityType === CORE_ENTITY_TYPES.byKey.WorkspaceTag
  );
}

function rowMatchesTagAllowlist(
  row: SyncChangelogRow,
  tagAllowlist: readonly string[] | undefined,
): boolean {
  if (tagAllowlist === undefined || !isTagGatedChangelogRow(row)) return true;
  const allowedTags = new Set(
    tagAllowlist.map(normalizeTagKey).filter((tag) => tag.length > 0),
  );
  if (allowedTags.size === 0) return false;
  if (row.entityType === CORE_ENTITY_TYPES.byKey.WorkspaceTag) {
    return allowedTags.has(normalizeTagKey(row.entityId));
  }
  const prevTags: unknown = row.prevTags;
  if (!Array.isArray(prevTags)) return false;
  return prevTags.some(
    (tag: unknown) => typeof tag === "string" && allowedTags.has(normalizeTagKey(tag)),
  );
}

function isTrustTierGatedChangelogRow(row: SyncChangelogRow): boolean {
  return (
    isTrustTierScopedEntityType(row.entityType) ||
    isTrustTierScopedEntityType(row.scopeRootType)
  );
}

function rowMatchesTrustTierAllowlist(
  row: SyncChangelogRow,
  allowedTrustTiers: readonly ContentTrustTier[] | undefined,
): boolean {
  if (allowedTrustTiers === undefined || !isTrustTierGatedChangelogRow(row)) return true;
  if (allowedTrustTiers.length === 0) return false;
  const prevTrustTiers: unknown = row.prevTrustTiers;
  if (!Array.isArray(prevTrustTiers)) return false;
  return prevTrustTiers.some(
    (tier: unknown) => typeof tier === "string" && allowedTrustTiers.includes(tier as ContentTrustTier),
  );
}

function isSpaceAllowedForChangelogRow(row: SyncChangelogRow, scope: SyncScopeFilter): boolean {
  if (scope.allowedSpaceIds === "*") return true;
  if (row.spaceId === null) return isGlobalUnspacedChangelogRow(row);
  return scope.allowedSpaceIds.includes(row.spaceId);
}

function isScopedEntityTombstoneVisible(row: SyncChangelogRow, scope: SyncScopeFilter): boolean {
  if (row.entityType === CORE_ENTITY_TYPES.byKey.UserPreferences && row.entityId !== scope.principalKey) return false;
  if (getEntitySyncMetadata(row.entityType)?.syncClass !== ENTITY_SYNC_CLASSES.byKey.A) return false;
  if (!rowMatchesEntityTypePatterns(row, scope.allowedEntityTypes)) return false;
  if (!rowMatchesTagAllowlist(row, scope.tagAllowlist)) return false;
  return rowMatchesTrustTierAllowlist(row, scope.allowedTrustTiers);
}

/**
 * True when a `del` row cannot be classified because its historical metadata snapshot is missing.
 * Fails closed and forces rebootstrap so clients converge via CVR instead of retaining stale rows.
 */
export function needsScopedDeleteRebootstrap(
  row: SyncChangelogRow,
  scope: SyncScopeFilter,
): boolean {
  if (row.op !== SYNC_CHANGELOG_OPS.byKey.Del || getEntitySyncMetadata(row.entityType)?.syncClass !== ENTITY_SYNC_CLASSES.byKey.A) {
    return false;
  }
  if (
    scope.tagAllowlist !== undefined &&
    isTagGatedChangelogRow(row) &&
    (row.prevTags === null || row.prevTags === undefined)
  ) {
    return true;
  }
  return (
    scope.allowedTrustTiers !== undefined &&
    isTrustTierGatedChangelogRow(row) &&
    (row.prevTrustTiers === null || row.prevTrustTiers === undefined)
  );
}

/**
 * True when an un-hydratable `put` row predates trust-tier snapshots and therefore cannot be
 * classified without risking either a stale trusted entity or an existence oracle.
 */
export function needsScopedPutRebootstrap(
  row: SyncChangelogRow,
  scope: SyncScopeFilter,
): boolean {
  if (row.op !== SYNC_CHANGELOG_OPS.byKey.Put || getEntitySyncMetadata(row.entityType)?.syncClass !== ENTITY_SYNC_CLASSES.byKey.A) {
    return false;
  }
  return (
    scope.allowedTrustTiers !== undefined &&
    isTrustTierGatedChangelogRow(row) &&
    (row.prevTrustTiers === null || row.prevTrustTiers === undefined)
  );
}

export function isChangelogDeleteVisible(row: SyncChangelogRow, scope: SyncScopeFilter): boolean {
  if (isEmptySyncScope(scope)) return false;
  if (row.entityType === CORE_ENTITY_TYPES.byKey.UserPreferences) return row.entityId === scope.principalKey;
  if (!isSpaceAllowedForChangelogRow(row, scope)) return false;
  if (!rowMatchesEntityTypePatterns(row, scope.allowedEntityTypes)) return false;
  if (!rowMatchesTagAllowlist(row, scope.tagAllowlist)) return false;
  return rowMatchesTrustTierAllowlist(row, scope.allowedTrustTiers);
}

/**
 * Decides whether an un-hydratable `put` changelog row must become a content-free `del` tombstone
 * because `allowedEntityTypes` / `tagAllowlist` / visibility no longer permits it in the same space.
 */
export function isScopeRestrictedEntityPutTombstoneVisible(
  row: SyncChangelogRow,
  scope: SyncScopeFilter,
): boolean {
  if (row.op !== SYNC_CHANGELOG_OPS.byKey.Put || isEmptySyncScope(scope)) {
    return false;
  }
  if (row.entityType === CORE_ENTITY_TYPES.byKey.UserPreferences && row.entityId !== scope.principalKey) {
    return false;
  }
  const hasFilterRestriction =
    scope.allowedEntityTypes !== undefined ||
    scope.tagAllowlist !== undefined ||
    scope.allowedTrustTiers !== undefined ||
    row.visibility === DOCUMENT_VISIBILITIES.byKey.SystemHidden;
  if (!hasFilterRestriction || !isSpaceAllowedForChangelogRow(row, scope)) {
    return false;
  }
  if (scope.allowedEntityTypes !== undefined && !rowMatchesEntityTypePatterns(row, scope.allowedEntityTypes)) {
    return false;
  }
  return isScopedEntityTombstoneVisible(row, scope);
}

/**
 * Decides whether an un-hydratable `put` changelog row must become a content-free `del` tombstone
 * because a Class A entity left the principal's allowed space set (`prevSpaceIds`).
 */
export function isScopeRevokedEntityPut(row: SyncChangelogRow, scope: SyncScopeFilter): boolean {
  if (
    row.op !== SYNC_CHANGELOG_OPS.byKey.Put ||
    isEmptySyncScope(scope) ||
    scope.allowedSpaceIds === "*"
  ) {
    return false;
  }
  if (getEntitySyncMetadata(row.entityType)?.syncClass !== ENTITY_SYNC_CLASSES.byKey.A) {
    return false;
  }
  if (row.spaceId !== null && scope.allowedSpaceIds.includes(row.spaceId)) {
    return false;
  }
  const wasInAllowedSpace = historicalSpaceIds(row).some((spaceId) =>
    scope.allowedSpaceIds.includes(spaceId),
  );
  if (!wasInAllowedSpace) {
    return false;
  }
  if (scope.allowedEntityTypes !== undefined && !rowMatchesEntityTypePatterns(row, scope.allowedEntityTypes)) {
    return false;
  }
  return isScopedEntityTombstoneVisible(row, scope);
}

export function cvrPutTierRank(entityType: OpenEntityType): number {
  return getEntitySyncMetadata(entityType)?.dependencyTier ?? 6;
}

export function setBoundedCacheEntry<T extends { readonly createdAt: number }>(
  cache: Map<string, T>,
  key: string,
  value: T,
  nowMs: number,
): void {
  for (const [k, v] of cache) {
    if (nowMs - v.createdAt > PLAN_TTL_MS) {
      cache.delete(k);
    }
  }
  if (cache.size >= MAX_CACHED_PLANS && !cache.has(key)) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey !== undefined) cache.delete(oldestKey);
  }
  cache.set(key, value);
}
