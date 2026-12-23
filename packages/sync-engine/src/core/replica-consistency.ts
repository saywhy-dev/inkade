import type { OpenEntityType } from "@inkade/core";
import {
  CORE_ENTITY_TYPES,
  getEntitySyncMetadata,
  isCustomEntityType,
  isPlainRecord,
} from "@inkade/core/pure";
import type { EntityDeleteRef, StoredSyncEntity } from "../types/index.ts";

/**
 * Single source of truth for local replica mutation semantics.
 *
 * Web (IndexedDB), Native-First Mobile (SQLite) and the in-memory test/virtual store MUST share
 * these rules byte-for-byte: any divergence permanently drifts a device away from the
 * server-authoritative checksum buckets (`computeLocalBucketChecksums`).
 */

/**
 * Monotonic admission guard.
 *
 * - `syncSeq = 0` marks an optimistic local write. It is always admitted (and re-sequenced by
 *   `resolveAppliedReplicaSyncSeq`) so a local edit is never silently dropped only because
 *   it has not been assigned a server sequence yet.
 * - Otherwise a strictly older version, or an equal version with a strictly older server seq, is
 *   stale and skipped.
 * - When either side has a null version, sequence order alone decides.
 */
export interface ReplicaMonotonicSnapshot {
  readonly version: number | null;
  readonly syncSeq: number;
}

export function shouldApplyIncomingReplicaEntity(
  existing: ReplicaMonotonicSnapshot | null | undefined,
  incoming: ReplicaMonotonicSnapshot,
): boolean {
  if (existing === null || existing === undefined) {
    return true;
  }
  if (incoming.syncSeq === 0) {
    return true;
  }
  if (incoming.version !== null && existing.version !== null) {
    if (incoming.version < existing.version) {
      return false;
    }
    if (incoming.version === existing.version && incoming.syncSeq < existing.syncSeq) {
      return false;
    }
    return true;
  }
  return incoming.syncSeq >= existing.syncSeq;
}

/**
 * A `syncSeq = 0` optimistic write is stored with the currently known server sequence so a later
 * equal-version server row is not incorrectly treated as older. Every store must apply the same
 * normalization before persisting.
 */
export function resolveAppliedReplicaSyncSeq(
  incoming: ReplicaMonotonicSnapshot,
  existing: ReplicaMonotonicSnapshot | null | undefined,
): number {
  if (
    incoming.syncSeq === 0 &&
    existing !== null &&
    existing !== undefined &&
    existing.syncSeq > 0
  ) {
    return existing.syncSeq;
  }
  return incoming.syncSeq;
}

/**
 * Durable-watermark admission guard for pull pages.
 *
 * The server scans the changelog strictly after the client watermark (`sync_seq > lastSyncSeq`), so
 * an entry at or below that watermark is a replayed change the client already superseded. Admitting
 * such an entry would resurrect a revoked entity with a stale `syncSeq`, so it must be dropped.
 */
export function isReplicaEntrySupersededByPullWatermark(
  entrySyncSeq: number,
  appliedSeqFloor: number | null | undefined,
): boolean {
  if (typeof appliedSeqFloor !== "number" || appliedSeqFloor < 1 || entrySyncSeq < 1) {
    return false;
  }
  return entrySyncSeq <= appliedSeqFloor;
}

function replicaEntityKey(entityType: OpenEntityType, entityId: string): string {
  return `${entityType}:${entityId}`;
}

const POLYMORPHIC_DISCRIMINATOR_FIELDS: Readonly<Record<string, string>> = {
  entityId: "entityType",
  targetId: "targetType",
  srcId: "srcType",
  scopeId: "scopeType",
  objectId: "objectType",
};

const SCOPE_ROOT_DIRECT_TYPES = new Set<OpenEntityType>([
  CORE_ENTITY_TYPES.byKey.Document,
  CORE_ENTITY_TYPES.byKey.Project,
]);

interface CascadeRuleRef {
  readonly entityType: OpenEntityType;
  readonly viaField: string;
}

function getCascadeRules(entityType: OpenEntityType): readonly CascadeRuleRef[] {
  return getEntitySyncMetadata(entityType)?.cascadeOnDelete ?? [];
}

function hasOutgoingCascade(entityType: OpenEntityType): boolean {
  return getCascadeRules(entityType).length > 0;
}

/**
 * One indexed candidate lookup a store runs to gather rows the pure cascade resolver needs.
 */
export interface CascadeCandidateFilter {
  readonly entityType?: OpenEntityType | undefined;
  readonly entityId?: string | undefined;
  readonly scopeRootId?: string | undefined;
  readonly spaceId?: string | undefined;
}

/**
 * Registry-driven candidate filters for one tombstone hop.
 *
 * `space`, `project`, and `document` children all carry indexed `spaceId` or `scopeRootId`
 * columns, keeping bulk deletes O(affected subtree) instead of O(deletes × replica).
 * `task` cascades include child `task` rows (`parentTaskId` uses child's own `scopeRootId`), and
 * fine-grained or custom roots (`outline_node`, `entity_comment`, `object_blob`, `document_asset`,
 * `project_milestone`, `custom:*`) declare the target child types whose rows may share a different root column.
 */
export function buildCascadeCandidateFilters(
  del: EntityDeleteRef,
): readonly CascadeCandidateFilter[] {
  const rules = getCascadeRules(del.entityType);
  if (rules.length === 0) {
    return [];
  }

  const filters: CascadeCandidateFilter[] = [
    { entityType: del.entityType, entityId: del.entityId },
    { scopeRootId: del.entityId },
  ];

  if (del.entityType === CORE_ENTITY_TYPES.byKey.Space) {
    filters.push({ spaceId: del.entityId });
    return filters;
  }
  if (del.entityType === CORE_ENTITY_TYPES.byKey.Task) {
    filters.push({ entityType: CORE_ENTITY_TYPES.byKey.Task });
    return filters;
  }
  if (SCOPE_ROOT_DIRECT_TYPES.has(del.entityType)) {
    return filters;
  }

  const seenTypes = new Set<OpenEntityType>();
  for (const rule of rules) {
    if (!seenTypes.has(rule.entityType)) {
      seenTypes.add(rule.entityType);
      filters.push({ entityType: rule.entityType });
    }
  }
  return filters;
}

function matchesCascadeViaField(
  parent: EntityDeleteRef,
  viaField: string,
  data: Record<string, unknown>,
): boolean {
  if (viaField === "targetId" && isPlainRecord(data.target)) {
    if (
      data.target.entityType === parent.entityType &&
      data.target.entityId === parent.entityId
    ) {
      return true;
    }
  }
  const discriminatorField = POLYMORPHIC_DISCRIMINATOR_FIELDS[viaField];
  if (discriminatorField !== undefined) {
    return (
      data[discriminatorField] === parent.entityType && data[viaField] === parent.entityId
    );
  }
  return data[viaField] === parent.entityId;
}

function doesEntityCascadeFromParent(
  parent: EntityDeleteRef,
  rules: readonly CascadeRuleRef[],
  candidate: StoredSyncEntity,
): boolean {
  if (parent.entityType === CORE_ENTITY_TYPES.byKey.Space && candidate.spaceId === parent.entityId) {
    return true;
  }
  if (
    candidate.scopeRootType === parent.entityType &&
    candidate.scopeRootId === parent.entityId
  ) {
    return true;
  }
  if (!isPlainRecord(candidate.data)) {
    return false;
  }
  const data = candidate.data;
  for (const rule of rules) {
    if (candidate.entityType === rule.entityType && matchesCascadeViaField(parent, rule.viaField, data)) {
      return true;
    }
  }
  return false;
}

/**
 * Computes the transitive, cycle-safe cascade deletion closure for a tombstone strictly from
 * `@inkade/core`'s `ENTITY_REGISTRY` (`cascadeOnDelete`, `scopeRootType`/`scopeRootId`, `spaceId`).
 */
export function collectCascadeDeleteKeys(
  del: EntityDeleteRef,
  entities: readonly StoredSyncEntity[],
): Set<string> {
  const rootKey = replicaEntityKey(del.entityType, del.entityId);
  const keysToDelete = new Set<string>([rootKey]);
  const visited = new Set<string>([rootKey]);
  const queue: EntityDeleteRef[] = [del];

  for (const parent of queue) {
    const rules = getCascadeRules(parent.entityType);

    for (const candidate of entities) {
      if (visited.has(candidate.key)) continue;
      if (!doesEntityCascadeFromParent(parent, rules, candidate)) continue;
      visited.add(candidate.key);
      keysToDelete.add(candidate.key);
      if (hasOutgoingCascade(candidate.entityType)) {
        queue.push({ entityType: candidate.entityType, entityId: candidate.entityId });
      }
    }
  }

  return keysToDelete;
}

interface CandidateFilterTracker {
  readonly entityKeys: Set<string>;
  readonly scopeRoots: Set<string>;
  readonly spaces: Set<string>;
  readonly entityTypes: Set<OpenEntityType>;
}

function filterUnseenCandidates(
  rawFilters: readonly CascadeCandidateFilter[],
  tracker: CandidateFilterTracker,
): CascadeCandidateFilter[] {
  const unseen: CascadeCandidateFilter[] = [];
  for (const filter of rawFilters) {
    if (filter.entityType !== undefined && filter.entityId !== undefined) {
      const key = replicaEntityKey(filter.entityType, filter.entityId);
      if (tracker.entityKeys.has(key)) continue;
      tracker.entityKeys.add(key);
      unseen.push(filter);
    } else if (filter.scopeRootId !== undefined) {
      if (tracker.scopeRoots.has(filter.scopeRootId)) continue;
      tracker.scopeRoots.add(filter.scopeRootId);
      unseen.push(filter);
    } else if (filter.spaceId !== undefined) {
      if (tracker.spaces.has(filter.spaceId)) continue;
      tracker.spaces.add(filter.spaceId);
      unseen.push(filter);
    } else if (filter.entityType !== undefined) {
      if (tracker.entityTypes.has(filter.entityType)) continue;
      tracker.entityTypes.add(filter.entityType);
      unseen.push(filter);
    }
  }
  return unseen;
}

function buildNextHopFilters(rows: readonly StoredSyncEntity[]): CascadeCandidateFilter[] {
  const filters: CascadeCandidateFilter[] = [];
  for (const row of rows) {
    filters.push({ scopeRootId: row.entityId });
    if (row.scopeRootId !== null) {
      filters.push({ scopeRootId: row.scopeRootId });
    }
    if (row.entityType === CORE_ENTITY_TYPES.byKey.Space) {
      filters.push({ spaceId: row.entityId });
    } else if (row.entityType === CORE_ENTITY_TYPES.byKey.Task) {
      filters.push({ entityType: CORE_ENTITY_TYPES.byKey.Task });
    } else if (
      row.entityType === CORE_ENTITY_TYPES.byKey.AttachmentMeta ||
      row.entityType === CORE_ENTITY_TYPES.byKey.ObjectBlob ||
      isCustomEntityType(row.entityType) ||
      row.scopeRootId === null
    ) {
      for (const rule of getCascadeRules(row.entityType)) {
        filters.push({ entityType: rule.entityType });
      }
    }
  }
  return filters;
}

/**
 * Shared multi-hop BFS cascade resolver for indexed SQLite replica stores. Guarantees
 * identical closure semantics with `collectCascadeDeleteKeys` while never reading full tables.
 */
export async function resolveCascadeDeleteKeysWithLoader(
  del: EntityDeleteRef,
  loadByFilters: (filters: readonly CascadeCandidateFilter[]) => Promise<readonly StoredSyncEntity[]>,
): Promise<Set<string>> {
  const rootKey = replicaEntityKey(del.entityType, del.entityId);
  const initialFilters = buildCascadeCandidateFilters(del);
  if (initialFilters.length === 0) {
    return new Set([rootKey]);
  }

  const tracker: CandidateFilterTracker = {
    entityKeys: new Set(),
    scopeRoots: new Set(),
    spaces: new Set(),
    entityTypes: new Set(),
  };
  const byKey = new Map<string, StoredSyncEntity>();
  const visited = new Set<string>([rootKey]);
  const keysToDelete = new Set<string>([rootKey]);
  let frontier: EntityDeleteRef[] = [del];
  let pendingFilters = filterUnseenCandidates(initialFilters, tracker);

  while (true) {
    if (pendingFilters.length > 0) {
      const loaded = await loadByFilters(pendingFilters);
      for (const row of loaded) {
        byKey.set(row.key, row);
      }
    }

    const nextFrontierRows: StoredSyncEntity[] = [];
    for (const parent of frontier) {
      const rules = getCascadeRules(parent.entityType);
      for (const candidate of byKey.values()) {
        if (visited.has(candidate.key)) continue;
        if (!doesEntityCascadeFromParent(parent, rules, candidate)) continue;
        visited.add(candidate.key);
        keysToDelete.add(candidate.key);
        if (hasOutgoingCascade(candidate.entityType)) {
          nextFrontierRows.push(candidate);
        }
      }
    }

    if (nextFrontierRows.length === 0) {
      break;
    }
    frontier = nextFrontierRows.map((row) => ({
      entityType: row.entityType,
      entityId: row.entityId,
    }));
    pendingFilters = filterUnseenCandidates(buildNextHopFilters(nextFrontierRows), tracker);
  }

  return keysToDelete;
}
