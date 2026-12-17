import type { EntityRef } from "@inkade/core";
import type {
  EntityDeleteRef,
  SqliteExecutor,
  StoredSyncEntity,
} from "../types/index.ts";
import {
  resolveCascadeDeleteKeysWithLoader,
  type CascadeCandidateFilter,
} from "../core/replica-consistency.ts";
import {
  makeReplicaEntityKey,
  mapReplicaEntityRow,
  SELECT_REPLICA_ENTITY_COLUMNS,
  type ReplicaEntityRow,
} from "./replica-mappers.ts";

export interface ResolvedCascadeDeleteSet {
  readonly keysToDelete: Set<string>;
  readonly loadedEntityRefs: ReadonlyMap<string, EntityRef>;
  readonly queriedCandidates: boolean;
}

/**
 * Resolves the full transitive cascade delete set inside the caller's transaction using the
 * shared BFS resolver and indexed SQL queries only (never full-table scans).
 */
export async function resolveCascadeDeleteKeysInTx(
  executor: SqliteExecutor,
  del: EntityDeleteRef,
): Promise<ResolvedCascadeDeleteSet> {
  const loadedEntityRefs = new Map<string, EntityRef>();
  let queriedCandidates = false;
  const keysToDelete = await resolveCascadeDeleteKeysWithLoader(del, async (filters) => {
    queriedCandidates = true;
    const entities = await loadCascadeFilterBatchInTx(executor, filters);
    for (const entity of entities) {
      loadedEntityRefs.set(entity.key, {
        entityType: entity.entityType,
        entityId: entity.entityId,
      });
    }
    return entities;
  });
  return { keysToDelete, loadedEntityRefs, queriedCandidates };
}

async function loadCascadeFilterBatchInTx(
  executor: SqliteExecutor,
  filters: readonly CascadeCandidateFilter[],
): Promise<StoredSyncEntity[]> {
  const rowsByKey = new Map<string, ReplicaEntityRow>();
  const entityKeys: string[] = [];
  const scopeRootIds: string[] = [];
  const extraFilters: CascadeCandidateFilter[] = [];

  for (const filter of filters) {
    if (filter.entityType !== undefined && filter.entityId !== undefined) {
      entityKeys.push(makeReplicaEntityKey(filter.entityType, filter.entityId));
    } else if (filter.scopeRootId !== undefined) {
      scopeRootIds.push(filter.scopeRootId);
    } else {
      extraFilters.push(filter);
    }
  }

  for (const entityKey of entityKeys) {
    const row = await executor.get<ReplicaEntityRow>(
      `SELECT ${SELECT_REPLICA_ENTITY_COLUMNS}
       FROM local_replica_entities
       WHERE entity_key = ?`,
      [entityKey],
    );
    if (row) rowsByKey.set(row.entity_key, row);
  }

  for (let offset = 0; offset < scopeRootIds.length; offset += 400) {
    const chunk = scopeRootIds.slice(offset, offset + 400);
    const placeholders = chunk.map(() => "?").join(", ");
    const rows = await executor.all<ReplicaEntityRow>(
      `SELECT ${SELECT_REPLICA_ENTITY_COLUMNS}
       FROM local_replica_entities
       WHERE scope_root_id IN (${placeholders})`,
      chunk,
    );
    for (const row of rows) {
      rowsByKey.set(row.entity_key, row);
    }
  }

  for (const filter of extraFilters) {
    await queryExtraCascadeFilter(executor, filter, rowsByKey);
  }

  return [...rowsByKey.values()].map((row) => mapReplicaEntityRow(row));
}

async function queryExtraCascadeFilter(
  executor: SqliteExecutor,
  filter: CascadeCandidateFilter,
  rowsByKey: Map<string, ReplicaEntityRow>,
): Promise<void> {
  const clauses: string[] = [];
  const params: unknown[] = [];
  if (filter.entityType !== undefined) {
    clauses.push("entity_type = ?");
    params.push(filter.entityType);
  }
  if (filter.spaceId !== undefined) {
    clauses.push("space_id = ?");
    params.push(filter.spaceId);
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
