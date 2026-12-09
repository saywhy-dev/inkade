import { isPlainRecord, type SyncEntityType } from "@inkade/core";
import type { EntityDeleteRef, StoredSyncEntity } from "../types/index.ts";

/**
 * Single source of truth for local replica mutation semantics.
 *
 * Web (IndexedDB), Native-First Mobile (SQLite) and the in-memory test/virtual store MUST share
 * these two rules byte-for-byte: any divergence permanently drifts a device away from the
 * server-authoritative checksum buckets (`computeLocalBucketChecksums`).
 */

/**
 * Monotonic admission guard.
 *
 * - `syncSeq = 0` marks an optimistic local write. It is always admitted (and re-sequenced by
 *   {@link normalizeIncomingReplicaEntity}) so a local edit is never silently dropped only because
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
  if (incoming.syncSeq === 0 && existing !== null && existing !== undefined && existing.syncSeq > 0) {
    return existing.syncSeq;
  }
  return incoming.syncSeq;
}

/**
 * Durable-watermark admission guard for pull pages.
 *
 * The server scans the changelog strictly after the client watermark (`sync_seq > lastSyncSeq`), so
 * an entry at or below that watermark is a replayed change the client already superseded (for
 * example a page produced before a CVR reconcile revoked the entity — its tombstone sits at a
 * strictly higher sequence). Admitting such an entry would resurrect a revoked document with a
 * stale `syncSeq`, so it must be dropped. `syncSeq = 0` optimistic writes and a missing watermark
 * are never filtered.
 */
export function isReplicaEntrySupersededByPullWatermark(
  entrySyncSeq: number,
  appliedSeqFloor: number | null | undefined,
): boolean {
  if (appliedSeqFloor === null || appliedSeqFloor === undefined || appliedSeqFloor <= 0) {
    return false;
  }
  if (entrySyncSeq <= 0) {
    return false;
  }
  return entrySyncSeq <= appliedSeqFloor;
}

function replicaEntityKey(entityType: SyncEntityType, entityId: string): string {
  return `${entityType}:${entityId}`;
}

/**
 * One indexed candidate lookup a store must run to gather every row the pure cascade resolver
 * might need. `entityType` without `entityId` means "every row of this type" (the highlight-comment
 * hop, whose `highlightId` lives inside the JSON payload and has no column index).
 */
export interface CascadeCandidateFilter {
  readonly entityType?: SyncEntityType | undefined;
  readonly entityId?: string | undefined;
  readonly documentId?: string | undefined;
  readonly spaceId?: string | undefined;
}

/**
 * Narrow, index-friendly candidate filters for {@link collectCascadeDeleteKeys}.
 *
 * Loading the whole replica per tombstone is O(deletes × replica) — a 300-tombstone page took 6 s on
 * a 20 000-entity replica. Every cascade branch can be expressed as a handful of indexed lookups on
 * the columns each store already indexes, and the union of those lookups is a strict superset of the
 * rows the pure resolver inspects, so the resolved key set is byte-identical.
 *
 * The `space` branch has a second hop (children carrying only `documentId`), so stores must also run
 * the same `documentId` filter for every document id discovered by the first hop.
 */
export function buildCascadeCandidateFilters(
  del: EntityDeleteRef,
): readonly CascadeCandidateFilter[] {
  if (del.entityType === "document") {
    return [
      { entityType: "document", entityId: del.entityId },
      { documentId: del.entityId },
    ];
  }
  if (del.entityType === "space") {
    return [
      { entityType: "space", entityId: del.entityId },
      { spaceId: del.entityId },
    ];
  }
  if (del.entityType === "document_highlight") {
    return [
      { entityType: "document_highlight", entityId: del.entityId },
      { entityType: "highlight_comment" },
    ];
  }
  // Every other entity type deletes exactly its own key: no candidate query is needed at all.
  return [];
}

/**
 * Resolves the complete set of replica keys a tombstone must delete, identical on every store:
 *
 * - `document` -> the document row + every entity carrying its `documentId` (outline nodes,
 *   highlights, comments, attachments, assets, artifacts, thread bindings, ...).
 * - `space` -> the space row, every entity in that space, **and every child of those documents
 *   that carries only `documentId` (`spaceId = null`)** — the second cascade hop.
 * - `document_highlight` -> the highlight row + every `highlight_comment` whose data points at it.
 * - every other entity type -> exactly its own key.
 *
 * The caller supplies the full entity set for the store; the helper is pure and therefore shared by
 * Memory / SQLite / IndexedDB without any network or IO.
 */
export function collectCascadeDeleteKeys(
  del: EntityDeleteRef,
  entities: readonly StoredSyncEntity[],
): Set<string> {
  const keysToDelete = new Set<string>();
  // Always include the root key: deletion is idempotent even when the row is already gone.
  keysToDelete.add(replicaEntityKey(del.entityType, del.entityId));

  if (del.entityType === "document") {
    for (const entity of entities) {
      if (entity.documentId === del.entityId) {
        keysToDelete.add(entity.key);
      } else if (entity.entityType === "document" && entity.entityId === del.entityId) {
        keysToDelete.add(entity.key);
      }
    }
    return keysToDelete;
  }

  if (del.entityType === "space") {
    const documentIdsInSpace = new Set<string>();
    for (const entity of entities) {
      const isSpaceRoot = entity.entityType === "space" && entity.entityId === del.entityId;
      if (isSpaceRoot || entity.spaceId === del.entityId) {
        keysToDelete.add(entity.key);
      }
      if (entity.entityType === "document" && entity.spaceId === del.entityId) {
        documentIdsInSpace.add(entity.entityId);
      }
    }
    for (const entity of entities) {
      if (entity.documentId !== null && documentIdsInSpace.has(entity.documentId)) {
        keysToDelete.add(entity.key);
      }
    }
    return keysToDelete;
  }

  if (del.entityType === "document_highlight") {
    for (const entity of entities) {
      if (
        entity.entityType === "highlight_comment" &&
        isPlainRecord(entity.data) &&
        entity.data.highlightId === del.entityId
      ) {
        keysToDelete.add(entity.key);
      }
    }
    return keysToDelete;
  }

  return keysToDelete;
}
