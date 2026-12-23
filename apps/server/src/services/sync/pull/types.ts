import { z } from "zod";
import {
  getEntitySyncMetadata,
  syncPullCursorSchema,
  type OpenEntityType,
  type SpaceId,
  type SyncBootstrapPullMode,
} from "@inkade/core";
import type {
  InkadeDbKernel,
  SyncBootstrapCandidate,
  SyncScopeFilter,
} from "@inkade/db";

export interface SyncPullServiceDeps {
  readonly kernel: InkadeDbKernel;
  readonly getServerInstanceId: () => string;
}

export interface SyncOversizeEntityResult {
  readonly entityType: OpenEntityType;
  readonly entityId: string;
  readonly contentSha256: string;
  readonly data: unknown;
}

export const HYDRATE_CHUNK_SIZE = 64;
export const CHANGELOG_CHUNK_LIMIT = 200;
export const MAX_CACHED_PLANS = 32;
export const PLAN_TTL_MS = 15 * 60 * 1000;
export const BASE64URL_RE = /^[A-Za-z0-9_-]+$/;

export const pullCursorSchema = syncPullCursorSchema;

type SyncPullCursor = z.infer<typeof pullCursorSchema>;

interface EntityKeysetAnchor {
  readonly tier?: number | undefined;
  readonly entityType: OpenEntityType;
  readonly entityId: string;
}

function resolveKeysetTier(key: {
  readonly tier?: number | undefined;
  readonly entityType: string;
}): number {
  return key.tier ?? getEntitySyncMetadata(key.entityType)?.dependencyTier ?? 6;
}

/**
 * Deterministic total order over `(dependencyTier, entityType, entityId)`.
 *
 * Guarantees Tier 1 (`object_type`) and Tier 2 (`entity_property_schema`) strictly precede Tier 4
 * (`custom:*`) and keeps keyset resume binary-search monotonic across plan cache evictions.
 */
export function compareEntityKey(
  a: { readonly tier?: number | undefined; readonly entityType: string; readonly entityId: string },
  b: { readonly tier?: number | undefined; readonly entityType: string; readonly entityId: string },
): number {
  const tierDiff = resolveKeysetTier(a) - resolveKeysetTier(b);
  if (tierDiff !== 0) {
    return tierDiff;
  }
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
  for (; lo < hi; ) {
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
      readonly entityType: OpenEntityType;
      readonly entityId: string;
      readonly syncSeq: number;
    }
  | {
      readonly op: "del";
      readonly entityType: OpenEntityType;
      readonly entityId: string;
      readonly syncSeq: number;
      readonly scopeRootType: OpenEntityType;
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
  mode: SyncBootstrapPullMode,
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
