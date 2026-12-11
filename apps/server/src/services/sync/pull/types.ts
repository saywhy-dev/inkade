import { z } from "zod";
import {
  SYNC_ENTITY_TYPES,
  type SpaceId,
  type SyncEntityType,
} from "@inkade/core";
import type {
  SpaceRepo,
  SyncBootstrapCandidate,
  SyncRepo,
  SyncScopeFilter,
} from "@inkade/db";

export interface SyncPullServiceDeps {
  readonly syncRepo: SyncRepo;
  readonly spaceRepo: SpaceRepo;
  readonly getServerInstanceId: () => string;
}

export interface SyncOversizeEntityResult {
  readonly entityType: SyncEntityType;
  readonly entityId: string;
  readonly contentSha256: string;
  readonly data: unknown;
}

export const HYDRATE_CHUNK_SIZE = 64;
export const CHANGELOG_CHUNK_LIMIT = 200;
export const MAX_CACHED_PLANS = 32;
export const PLAN_TTL_MS = 15 * 60 * 1000;
export const BASE64URL_RE = /^[A-Za-z0-9_-]+$/;
export const SYNC_ENTITY_TYPE_SET = new Set<string>(SYNC_ENTITY_TYPES);

export const pullCursorSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("bootstrap"),
    mode: z.enum(["bootstrap_hot", "bootstrap_full"]),
    snapshotSeq: z.number().int().min(0),
    syncEpoch: z.string().min(1),
    // Informational only: index of the next candidate in the snapshot that produced the cursor.
    // Never used as the resume anchor when a stable keyset anchor is present.
    offset: z.number().int().min(0),
    // Stable keyset anchor (last consumed `(entity_type, entity_id)`), survives plan-cache loss,
    // server restarts and concurrent writes that re-sequence `entity_seq`.
    afterEntityType: z.enum(SYNC_ENTITY_TYPES).optional(),
    afterEntityId: z.string().min(1).max(200).optional(),
  }),
  z.object({
    kind: z.literal("delta"),
    syncEpoch: z.string().min(1),
    afterSeq: z.number().int().min(0),
  }),
  z.object({
    kind: z.literal("bucket"),
    syncEpoch: z.string().min(1),
    entityType: z.enum(SYNC_ENTITY_TYPES),
    offset: z.number().int().min(0),
    // Stable keyset anchor inside the bucket (entity ids are unique per entity type).
    afterEntityId: z.string().min(1).max(200).optional(),
  }),
  z.object({
    kind: z.literal("cvr"),
    planId: z.string().min(1),
    syncEpoch: z.string().min(1),
    snapshotSeq: z.number().int().min(0),
    offset: z.number().int().min(0),
  }),
]);

type SyncPullCursor = z.infer<typeof pullCursorSchema>;

interface EntityKeysetAnchor {
  readonly entityType: SyncEntityType;
  readonly entityId: string;
}

/**
 * Deterministic total order over `(entity_type, entity_id)`.
 *
 * Entity ids are ASCII (`doc_…`, `nod_…`, base62), so JS UTF-16 code-unit comparison and SQLite's
 * default BINARY collation agree — the same order the repository emits and this service paginates.
 */
export function compareEntityKey(
  a: { readonly entityType: string; readonly entityId: string },
  b: { readonly entityType: string; readonly entityId: string },
): number {
  if (a.entityType !== b.entityType) {
    return a.entityType < b.entityType ? -1 : 1;
  }
  if (a.entityId === b.entityId) {
    return 0;
  }
  return a.entityId < b.entityId ? -1 : 1;
}

/**
 * Keyset resume: index of the first candidate whose key is strictly greater than the anchor.
 * Binary search, so it works even when the anchor entity itself has been deleted or re-sequenced.
 */
export function findKeysetResumeIndex(
  sorted: readonly { readonly entityType: string; readonly entityId: string }[],
  anchor: EntityKeysetAnchor,
): number {
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    const cand = sorted[mid];
    if (!cand) break;
    if (compareEntityKey(cand, anchor) <= 0) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  return lo;
}

type PullPlanItem =
  | {
      readonly op: "put";
      readonly entityType: SyncEntityType;
      readonly entityId: string;
      readonly syncSeq: number;
    }
  | {
      readonly op: "del";
      readonly entityType: SyncEntityType;
      readonly entityId: string;
      readonly syncSeq: number;
      readonly scopeRootType: SyncEntityType;
      readonly scopeRootId: string;
      readonly spaceId: SpaceId | null;
    };

interface CachedBootstrapPlan {
  readonly createdAt: number;
  readonly principalKey: string;
  readonly scopeHash: string;
  readonly candidates: readonly SyncBootstrapCandidate[];
}

interface CachedCvrPlan {
  readonly createdAt: number;
  readonly workspaceId: string;
  readonly principalKey: string;
  readonly scopeHash: string;
  readonly syncEpoch: string;
  readonly items: readonly PullPlanItem[];
}

/**
 * Returns `true` when the resolved scope allows zero workspace spaces (`spaceIds: []` or
 * empty resolved space set). Zero-space principals must not pull global/template entities.
 */
export function isZeroSpaceScope(scope: SyncScopeFilter): boolean {
  return scope.allowedSpaceIds !== "*" && scope.allowedSpaceIds.length === 0;
}

export function buildBootstrapCacheKey(
  workspaceId: string,
  principalKey: string,
  scopeHash: string,
  mode: "bootstrap_hot" | "bootstrap_full",
  snapshotSeq: number,
  syncEpoch: string,
): string {
  return `${workspaceId}\0${principalKey}\0${scopeHash}\0${mode}\0${snapshotSeq}\0${syncEpoch}`;
}

export function buildCvrCacheKey(
  workspaceId: string,
  principalKey: string,
  scopeHash: string,
  syncEpoch: string,
  planId: string,
): string {
  return `${workspaceId}\0${principalKey}\0${scopeHash}\0${syncEpoch}\0${planId}`;
}

export type { SyncPullCursor, EntityKeysetAnchor, PullPlanItem, CachedBootstrapPlan, CachedCvrPlan };

export interface PullRequestContext {
  readonly protocolVersion: number;
  readonly serverInstanceId: string;
  readonly scopeFilter: SyncScopeFilter;
  readonly scopeHash: string;
  readonly maxBytes: number;
}

export interface BootstrapCaches {
  readonly bootstrapCache: Map<string, CachedBootstrapPlan>;
  readonly cvrPlanCache: Map<string, CachedCvrPlan>;
}
