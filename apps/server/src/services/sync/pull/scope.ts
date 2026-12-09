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
    // SyncChangelogRow has no document kind or tags (and hard-deleted rows cannot be loaded);
    // fail closed on delta tombstones and let Mode C cvr_reconcile prune client roots safely.
    return false;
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
 * `prev_space_id` records the entity space before the latest checksum overwrite, so a document that
 * moved out of an allowed space can be removed immediately, while a document that was created and
 * edited exclusively outside the token's spaces never produces a tombstone (no existence oracle).
 */
export function isScopeRevokedDocumentPut(row: SyncChangelogRow, scope: SyncScopeFilter): boolean {
  if (row.op !== "put" || row.entityType !== "document") {
    return false;
  }
  if (isZeroSpaceScope(scope) || scope.allowedSpaceIds === "*") {
    return false;
  }
  if (row.prevSpaceId === null) {
    return false;
  }
  return scope.allowedSpaceIds.includes(asSpaceId(row.prevSpaceId));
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
