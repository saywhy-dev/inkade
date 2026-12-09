import {
  asSpaceId,
  InkadeError,
  resolveAllowedSpaceIds,
  sha256Hex,
  SYNC_MAX_BATCH_BYTES,
  SYNC_MAX_PROTOCOL_VERSION,
  SYNC_MIN_PROTOCOL_VERSION,
  SYNC_OVERSIZE_ENTITY_BYTES,
  type SyncEntityType,
  type SyncPullEntityRecord,
  type SyncPullOversizeMeta,
} from "@inkade/core";
import type { SpaceRepo, SyncChangelogRow, SyncHydratedEntityItem, SyncScopeFilter } from "@inkade/db";
import type { Principal } from "../../../types.ts";
import { resolvePrincipalActorKey } from "../../scope-guard.ts";
import {
  BASE64URL_RE,
  MAX_CACHED_PLANS,
  PLAN_TTL_MS,
  pullCursorSchema,
  isZeroSpaceScope,
  type SyncPullCursor,
} from "./types.ts";

export { isZeroSpaceScope } from "./types.ts";

export async function resolveSyncScopeFilter(
  spaceRepo: SpaceRepo,
  principal: Principal,
): Promise<SyncScopeFilter> {
  const allSpaces = await spaceRepo.listSpaces(principal.workspaceId, {
    includeArchived: true,
  });
  const allowedSpaces = resolveAllowedSpaceIds(principal.scope, allSpaces);
  return {
    allowedSpaceIds: allowedSpaces === "*" ? "*" : [...allowedSpaces],
    ...(principal.scope.allowedKinds !== undefined
      ? { allowedKinds: principal.scope.allowedKinds }
      : {}),
    ...(principal.scope.tagAllowlist !== undefined
      ? { tagAllowlist: principal.scope.tagAllowlist }
      : {}),
    principalKey: resolvePrincipalActorKey(principal),
  };
}

export function negotiateProtocolVersion(minVersion: number, maxVersion: number): number {
  if (!Number.isInteger(minVersion) || !Number.isInteger(maxVersion) || minVersion > maxVersion) {
    throw new InkadeError("VALIDATION_ERROR", "Invalid sync protocol version range");
  }
  const overlapMin = Math.max(minVersion, SYNC_MIN_PROTOCOL_VERSION);
  const overlapMax = Math.min(maxVersion, SYNC_MAX_PROTOCOL_VERSION);
  if (overlapMin > overlapMax) {
    throw new InkadeError(
      "VALIDATION_ERROR",
      `Unsupported sync protocol version range [${minVersion}, ${maxVersion}]`,
    );
  }
  return overlapMax;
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

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function extractOversizeMeta(data: unknown): SyncPullOversizeMeta | undefined {
  if (!isPlainRecord(data)) return undefined;
  const title = typeof data.title === "string" ? data.title : undefined;
  const version = typeof data.version === "number" ? data.version : undefined;
  const updatedAt = typeof data.updatedAt === "string" ? data.updatedAt : undefined;
  const kind = typeof data.kind === "string" ? data.kind : undefined;
  if (
    title === undefined &&
    version === undefined &&
    updatedAt === undefined &&
    kind === undefined
  ) {
    return undefined;
  }
  return {
    ...(title !== undefined ? { title } : {}),
    ...(version !== undefined ? { version } : {}),
    ...(updatedAt !== undefined ? { updatedAt } : {}),
    ...(kind !== undefined ? { kind } : {}),
  };
}

export function entityLookupKey(entityType: SyncEntityType, entityId: string): string {
  return `${entityType}\0${entityId}`;
}

export function toHydratedPullRecord(item: SyncHydratedEntityItem): SyncPullEntityRecord {
  const serialized = JSON.stringify(item.data) ?? "null";
  const byteSize = Buffer.byteLength(serialized, "utf8");
  if (byteSize > SYNC_OVERSIZE_ENTITY_BYTES) {
    const meta = extractOversizeMeta(item.data);
    return {
      entityType: item.entityType,
      entityId: item.entityId,
      op: "put",
      syncSeq: item.syncSeq,
      spaceId: item.spaceId,
      documentId: item.documentId,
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
    spaceId: item.spaceId,
    documentId: item.documentId,
    data: item.data,
  };
}

export function measureRecordBytes(record: SyncPullEntityRecord): number {
  return Buffer.byteLength(JSON.stringify(record), "utf8");
}

/**
 * Spaces this entity has ever occupied. Falls back to the single legacy `prevSpaceId` column so
 * rows written before the cumulative migration keep their original tombstones.
 */
function historicalSpaceIds(row: SyncChangelogRow): readonly string[] {
  if (row.prevSpaceIds !== undefined && row.prevSpaceIds.length > 0) {
    return row.prevSpaceIds;
  }
  return row.prevSpaceId !== null ? [row.prevSpaceId] : [];
}

/**
 * A restricted token (`allowedKinds` / `tagAllowlist`) must still receive a content-free `del`
 * tombstone for a document it could previously observe: a trash, a kind change or a tag removal
 * leaves `scopeHash` untouched, so CVR never runs and the stale document would survive forever.
 *
 * Safety: only the document root tombstone is emitted (children cascade locally), and it carries
 * no body/metadata. `prev_kind` / `prev_tags_json` are cumulative snapshots of what the token could
 * have seen, so a document that was never inside the token's filter never produces an oracle.
 */
function isScopedDocumentTombstoneVisible(
  row: SyncChangelogRow,
  scope: SyncScopeFilter,
): boolean {
  const allowedKinds = scope.allowedKinds;
  const allowedTags = scope.tagAllowlist;
  if (allowedKinds === undefined && allowedTags === undefined) return true;

  const kindMatches =
    allowedKinds === undefined ||
    (row.prevKind !== null &&
      row.prevKind !== undefined &&
      allowedKinds.some((kind) => kind === row.prevKind));
  const tagsMatch =
    allowedTags === undefined ||
    (row.prevTags !== null &&
      row.prevTags !== undefined &&
      row.prevTags.some((tag) => allowedTags.includes(tag)));
  return kindMatches && tagsMatch;
}

/**
 * True when a `del` row cannot be classified because its historical metadata snapshot is missing
 * (rows written before the hardening migration). The caller must fail closed and force a
 * rebootstrap so the client converges via CVR instead of retaining an unprovable entity.
 */
export function needsScopedDeleteRebootstrap(
  row: SyncChangelogRow,
  scope: SyncScopeFilter,
): boolean {
  if (row.op !== "del" || row.entityType !== "document") {
    return false;
  }
  if (scope.allowedKinds === undefined && scope.tagAllowlist === undefined) {
    return false;
  }
  if (scope.allowedKinds !== undefined && (row.prevKind === null || row.prevKind === undefined)) {
    return true;
  }
  if (scope.tagAllowlist !== undefined && (row.prevTags === null || row.prevTags === undefined)) {
    return true;
  }
  return false;
}

export function isChangelogDeleteVisible(row: SyncChangelogRow, scope: SyncScopeFilter): boolean {
  if (isZeroSpaceScope(scope)) {
    return false;
  }
  if (row.entityType === "user_preferences") {
    return row.entityId === scope.principalKey;
  }
  if (scope.allowedSpaceIds !== "*") {
    if (row.spaceId === null) {
      return false;
    }
    if (!scope.allowedSpaceIds.includes(asSpaceId(row.spaceId))) {
      return false;
    }
  }
  if (
    row.entityType !== "space" &&
    (scope.allowedKinds !== undefined || scope.tagAllowlist !== undefined)
  ) {
    // Child rows are cascaded locally by the document tombstone; only document roots are judged.
    if (row.entityType !== "document") {
      return false;
    }
    return isScopedDocumentTombstoneVisible(row, scope);
  }
  return true;
}

/**
 * Decides whether an un-hydratable `put` changelog row must be turned into a content-free
 * `del` tombstone for a scoped principal.
 *
 * A scoped token that already replicated a document keeps it forever when the document leaves the
 * token's space scope: the `put` row no longer hydrates, the row is silently skipped, `scopeHash`
 * is unchanged so CVR never runs, and the full document body survives on the device until some
 * unrelated checksum repair happens to touch it.
 *
 * Safety: the emitted tombstone carries only `entityType + entityId + syncSeq` (no title, body,
 * space, kind or tag metadata), is restricted to `document` roots (children are cascaded locally by
 * `LocalReplicaStore` tombstone semantics), and is only produced for rows inside the same workspace.
 * `prev_space_ids_json` records the cumulative set of spaces the entity ever occupied, so a
 * document that moves A->B->C->D is still revoked from an A-scoped replica on the next pull. A
 * document that was created and edited exclusively outside the token's spaces never produces a
 * tombstone (no existence oracle).
 */
/**
 * Decides whether an un-hydratable `put` document row must become a content-free `del` tombstone
 * because the token's `allowedKinds` / `tagAllowlist` no longer matches it.
 *
 * `isScopeRevokedDocumentPut` only inspects spaces and returns immediately for a token without a
 * space restriction, so a tag- or kind-restricted token never received a revocation tombstone: the
 * owner removed the `work` tag, the `put` row stopped hydrating, `scopeHash` stayed unchanged (CVR
 * never runs), and the full document body survived on the device forever. `prev_kind` /
 * `prev_tags_json` are cumulative snapshots of what the token could observe, so a document that
 * never matched the filter still produces no existence oracle.
 */
export function isScopeRestrictedDocumentPutTombstoneVisible(
  row: SyncChangelogRow,
  scope: SyncScopeFilter,
): boolean {
  if (row.op !== "put" || row.entityType !== "document") {
    return false;
  }
  if (isZeroSpaceScope(scope)) {
    return false;
  }
  if (scope.allowedKinds === undefined && scope.tagAllowlist === undefined) {
    return false;
  }
  if (scope.allowedSpaceIds !== "*") {
    if (row.spaceId === null) {
      return false;
    }
    if (!scope.allowedSpaceIds.includes(asSpaceId(row.spaceId))) {
      return false;
    }
  }
  return isScopedDocumentTombstoneVisible(row, scope);
}

export function isScopeRevokedDocumentPut(row: SyncChangelogRow, scope: SyncScopeFilter): boolean {
  if (row.op !== "put" || row.entityType !== "document") {
    return false;
  }
  if (isZeroSpaceScope(scope) || scope.allowedSpaceIds === "*") {
    return false;
  }
  // Still visible in its current space: never revoke.
  if (row.spaceId !== null && scope.allowedSpaceIds.includes(asSpaceId(row.spaceId))) {
    return false;
  }
  return historicalSpaceIds(row).some((spaceId) =>
    scope.allowedSpaceIds.includes(asSpaceId(spaceId)),
  );
}

export function cvrPutTierRank(entityType: SyncEntityType): number {
  if (entityType === "space") return 0;
  if (entityType === "space_property_schema") return 1;
  if (entityType === "document") return 2;
  return 3;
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

/**
 * Server-authoritative Pull engine implementing SyncProtocolV1:
 * Mode A two-stage bootstrap with locked `bootstrapStartSeq`, Mode B delta & bucket repair,
 * Mode C lightweight root-container CVR reconciliation, and >400KB oversize streaming pointers.
 */
