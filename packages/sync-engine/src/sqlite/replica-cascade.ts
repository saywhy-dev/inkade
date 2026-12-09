import type { EntityDeleteRef, SqliteExecutor, StoredSyncEntity } from "../types/index.ts";
import {
  buildCascadeCandidateFilters,
  type CascadeCandidateFilter,
} from "../core/replica-consistency.ts";
import {
  makeReplicaEntityKey,
  mapReplicaEntityRow,
  SELECT_REPLICA_ENTITY_COLUMNS,
  type ReplicaEntityRow,
} from "./replica-mappers.ts";

/**
 * Loads only the indexed candidate rows the shared pure cascade resolver can possibly need.
 *
 * The resolver is a pure function over an entity set, so it stays the single source of truth for
 * cascade semantics; the store merely supplies a superset of the rows it inspects instead of the
 * whole replica (which made a 300-tombstone page take 6 s on a 20 000-entity replica).
 */
export async function loadCascadeCandidatesInTx(
  executor: SqliteExecutor,
  del: EntityDeleteRef,
): Promise<StoredSyncEntity[]> {
  const filters = buildCascadeCandidateFilters(del);
  if (filters.length === 0) return [];

  const rowsByKey = new Map<string, ReplicaEntityRow>();
  for (const filter of filters) {
    await queryCascadeFilter(executor, filter, rowsByKey);
  }

  if (del.entityType === "space") {
    // Second cascade hop: children that only carry `documentId` (spaceId = null).
    const documentIds = [...rowsByKey.values()]
      .filter((row) => row.entity_type === "document" && row.space_id === del.entityId)
      .map((row) => row.entity_id);
    for (let offset = 0; offset < documentIds.length; offset += 400) {
      const chunk = documentIds.slice(offset, offset + 400);
      const placeholders = chunk.map(() => "?").join(", ");
      const rows = await executor.all<ReplicaEntityRow>(
        `SELECT ${SELECT_REPLICA_ENTITY_COLUMNS}
         FROM local_replica_entities
         WHERE document_id IN (${placeholders})`,
        chunk,
      );
      for (const row of rows) {
        rowsByKey.set(row.entity_key, row);
      }
    }
  }

  return [...rowsByKey.values()].map((row) => mapReplicaEntityRow(row));
}

async function queryCascadeFilter(
  executor: SqliteExecutor,
  filter: CascadeCandidateFilter,
  rowsByKey: Map<string, ReplicaEntityRow>,
): Promise<void> {
  const clauses: string[] = [];
  const params: unknown[] = [];
  if (filter.entityType !== undefined && filter.entityId !== undefined) {
    // Primary-key probe: `entity_key` is `${entityType}:${entityId}`, so the root row is an index
    // seek instead of an `entity_type + entity_id` table scan (no such index exists).
    clauses.push("entity_key = ?");
    params.push(makeReplicaEntityKey(filter.entityType, filter.entityId));
  } else {
    if (filter.entityType !== undefined) {
      clauses.push("entity_type = ?");
      params.push(filter.entityType);
    }
    if (filter.documentId !== undefined) {
      clauses.push("document_id = ?");
      params.push(filter.documentId);
    }
    if (filter.spaceId !== undefined) {
      clauses.push("space_id = ?");
      params.push(filter.spaceId);
    }
  }
  if (clauses.length === 0) return;
  const rows = await executor.all<ReplicaEntityRow>(
    `SELECT ${SELECT_REPLICA_ENTITY_COLUMNS}
     FROM local_replica_entities
     WHERE ${clauses.join(" AND ")}`,
    params,
  );
  for (const row of rows) {
    rowsByKey.set(row.entity_key, row);
  }
}
