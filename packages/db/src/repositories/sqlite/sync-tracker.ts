import type { Database } from "bun:sqlite";
import {
  asWorkspaceId,
  computeSyncEntityChecksum,
  CORE_ENTITY_TYPES,
  createClientDeterministicId,
  DOCUMENT_VISIBILITIES,
  getEntitySyncMetadata,
  ID_PREFIXES,
  isTrustTierScopedEntityType,
  SYNC_CHANGELOG_OPS,
  type DocumentVisibility,
  type OpenEntityType,
  type SpaceId,
} from "@inkade/core";
import type { SyncChangeRecordInput, SyncWorkspaceStateRecord } from "./stores/sync-audit/types.ts";
import { nowIso } from "./helpers/common.ts";
import {
  collectRestoredChildEntriesSync,
  lookupEntityMetaForSync,
  lookupEntityTagsStmt,
  lookupPreviousSyncSnapshotStmt,
  parseStringArray,
  serializeSortedSet,
  type EntitySyncMetaSnapshot,
  type PreviousSyncSnapshotRow,
  type SyncRestoreScopeRoot,
} from "./sync-tracker-lookups.ts";

export interface SyncDocMeta {
  readonly spaceId: string;
  readonly kind: string;
  readonly visibility: DocumentVisibility;
  readonly trashedAt: string | null;
}

export function ensureSyncWorkspaceStateSync(
  sqlite: Database,
  workspaceId: string,
  ts: string,
): SyncWorkspaceStateRecord {
  const existing = sqlite
    .query<
      {
        workspace_id: string;
        sync_epoch: string;
        current_seq: number;
        min_retained_seq: number;
        schema_version: number;
        updated_at: string;
      },
      [string]
    >(
      `SELECT workspace_id, sync_epoch, current_seq, min_retained_seq, schema_version, updated_at
       FROM sync_workspace_state
       WHERE workspace_id = ?`,
    )
    .get(workspaceId);

  if (existing) {
    return {
      workspaceId: asWorkspaceId(existing.workspace_id),
      syncEpoch: existing.sync_epoch,
      currentSeq: Number(existing.current_seq),
      minRetainedSeq: Number(existing.min_retained_seq),
      schemaVersion: Number(existing.schema_version),
      updatedAt: existing.updated_at,
    };
  }

  const epoch = createClientDeterministicId(ID_PREFIXES.event);
  sqlite
    .query(
      `INSERT OR IGNORE INTO sync_workspace_state (
         workspace_id, sync_epoch, current_seq, min_retained_seq, schema_version, updated_at
       ) VALUES (?, ?, 0, 0, 1, ?)`,
    )
    .run(workspaceId, epoch, ts);

  const created = sqlite
    .query<
      {
        workspace_id: string;
        sync_epoch: string;
        current_seq: number;
        min_retained_seq: number;
        schema_version: number;
        updated_at: string;
      },
      [string]
    >(
      `SELECT workspace_id, sync_epoch, current_seq, min_retained_seq, schema_version, updated_at
       FROM sync_workspace_state
       WHERE workspace_id = ?`,
    )
    .get(workspaceId);
  if (!created) {
    throw new Error(`sync_workspace_state row for workspace "${workspaceId}" not found after creation`);
  }

  return {
    workspaceId: asWorkspaceId(created.workspace_id),
    syncEpoch: created.sync_epoch,
    currentSeq: Number(created.current_seq),
    minRetainedSeq: Number(created.min_retained_seq),
    schemaVersion: Number(created.schema_version),
    updatedAt: created.updated_at,
  };
}

export function lookupDocumentMetaForSync(
  sqlite: Database,
  workspaceId: string,
  documentId: string,
): SyncDocMeta | null {
  const row = sqlite
    .query<
      { space_id: string; kind: string; visibility: DocumentVisibility; trashed_at: string | null },
      [string, string]
    >(
      `SELECT space_id, kind, visibility, trashed_at
       FROM documents
       WHERE workspace_id = ? AND id = ?`,
    )
    .get(workspaceId, documentId);
  if (!row) return null;
  return {
    spaceId: row.space_id,
    kind: row.kind,
    visibility: row.visibility,
    trashedAt: row.trashed_at,
  };
}

export function deleteScopeRootChildChecksumsSync(
  sqlite: Database,
  workspaceId: string,
  scopeRootType: OpenEntityType,
  scopeRootId: string,
): void {
  sqlite
    .query(
      `DELETE FROM sync_entity_checksums
       WHERE workspace_id = ? AND scope_root_type = ? AND scope_root_id = ?`,
    )
    .run(workspaceId, scopeRootType, scopeRootId);
}

export function updateEntityChildrenSpaceInChecksumsSync(
  sqlite: Database,
  workspaceId: string,
  scopeRootType: OpenEntityType,
  scopeRootId: string,
  nextSpaceId: SpaceId,
): void {
  sqlite
    .query(
      `UPDATE sync_entity_checksums
       SET space_id = ?
       WHERE workspace_id = ? AND scope_root_type = ? AND scope_root_id = ?`,
    )
    .run(nextSpaceId, workspaceId, scopeRootType, scopeRootId);
}

function prepareSyncMutationStmts(sqlite: Database) {
  return {
    lookupPreviousStmt: lookupPreviousSyncSnapshotStmt(sqlite),
    lookupTagsStmt: lookupEntityTagsStmt(sqlite),
    upsertChangelogStmt: sqlite.query(
      `INSERT INTO sync_changelog (
         workspace_id, entity_type, entity_id, sync_seq, scope_root_type, scope_root_id,
         space_id, entity_subtype, visibility, prev_space_id, prev_space_ids_json,
         prev_subtypes_json, prev_tags_json, prev_trust_tiers_json, op, occurred_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(workspace_id, entity_type, entity_id)
       DO UPDATE SET
         sync_seq = excluded.sync_seq,
         scope_root_type = excluded.scope_root_type,
         scope_root_id = excluded.scope_root_id,
         space_id = excluded.space_id,
         entity_subtype = excluded.entity_subtype,
         visibility = excluded.visibility,
         prev_space_id = excluded.prev_space_id,
         prev_space_ids_json = excluded.prev_space_ids_json,
         prev_subtypes_json = excluded.prev_subtypes_json,
         prev_tags_json = excluded.prev_tags_json,
         prev_trust_tiers_json = excluded.prev_trust_tiers_json,
         op = excluded.op,
         occurred_at = excluded.occurred_at`,
    ),
    upsertChecksumStmt: sqlite.query(
      `INSERT INTO sync_entity_checksums (
         workspace_id, entity_type, entity_id, scope_root_type, scope_root_id, space_id,
         entity_subtype, visibility, trust_tier, bucket, entity_seq, hash_hi, hash_lo
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(workspace_id, entity_type, entity_id)
       DO UPDATE SET
         scope_root_type = excluded.scope_root_type,
         scope_root_id = excluded.scope_root_id,
         space_id = excluded.space_id,
         entity_subtype = excluded.entity_subtype,
         visibility = excluded.visibility,
         trust_tier = excluded.trust_tier,
         bucket = excluded.bucket,
         entity_seq = excluded.entity_seq,
         hash_hi = excluded.hash_hi,
         hash_lo = excluded.hash_lo`,
    ),
    deleteChecksumStmt: sqlite.query(
      `DELETE FROM sync_entity_checksums WHERE workspace_id = ? AND entity_type = ? AND entity_id = ?`,
    ),
  };
}

/**
 * Lazily resolves the scope root's live meta exactly once per change record. Tags and trust tiers
 * both need it, so a single lookup replaces one query per helper.
 */
function createRootMetaLookup(
  sqlite: Database,
  workspaceId: string,
  entry: SyncChangeRecordInput,
  liveMeta: EntitySyncMetaSnapshot,
): () => EntitySyncMetaSnapshot {
  const isSelfRoot =
    entry.scopeRootType === entry.entityType && entry.scopeRootId === entry.entityId;
  let cached: EntitySyncMetaSnapshot | null = null;
  return () => {
    if (isSelfRoot) return liveMeta;
    cached ??= lookupEntityMetaForSync(
      sqlite,
      workspaceId,
      entry.scopeRootType,
      entry.scopeRootId,
    );
    return cached;
  };
}

function resolveEntryTagsJsonSync(
  workspaceId: string,
  entry: SyncChangeRecordInput,
  liveMeta: EntitySyncMetaSnapshot,
  previous: PreviousSyncSnapshotRow | null | undefined,
  lookupTagsStmt: ReturnType<typeof lookupEntityTagsStmt>,
  resolveRootMeta: () => EntitySyncMetaSnapshot,
): string | null {
  const entityDesc = getEntitySyncMetadata(entry.entityType);
  const rootDesc = getEntitySyncMetadata(entry.scopeRootType);
  if (!entityDesc?.supportsTags && !rootDesc?.supportsTags) return previous?.prev_tags_json ?? null;

  const isSelfRoot = entry.scopeRootType === entry.entityType && entry.scopeRootId === entry.entityId;
  const rootMeta = resolveRootMeta();
  const tagsKnown = liveMeta.exists || rootMeta.exists || (previous?.prev_tags_json ?? null) !== null;
  if (!tagsKnown) return null;

  const previousTags = new Set(parseStringArray(previous?.prev_tags_json));
  if (liveMeta.exists) {
    for (const row of lookupTagsStmt.all(workspaceId, entry.entityType, entry.entityId)) previousTags.add(row.tag_key);
  }
  if (rootMeta.exists && !isSelfRoot) {
    for (const row of lookupTagsStmt.all(workspaceId, entry.scopeRootType, entry.scopeRootId)) previousTags.add(row.tag_key);
  }
  return serializeSortedSet(previousTags);
}

function resolveEntryTrustTiersJsonSync(
  entry: SyncChangeRecordInput,
  liveMeta: EntitySyncMetaSnapshot,
  previous: PreviousSyncSnapshotRow | null | undefined,
  resolveRootMeta: () => EntitySyncMetaSnapshot,
): string | null {
  if (
    !isTrustTierScopedEntityType(entry.entityType) &&
    !isTrustTierScopedEntityType(entry.scopeRootType)
  ) {
    return null;
  }
  const trustTiers = new Set(parseStringArray(previous?.prev_trust_tiers_json));
  // The live tier wins; only a record without one needs the scope root's tier.
  const currentTier = liveMeta.trustTier ?? resolveRootMeta().trustTier;
  if (currentTier) trustTiers.add(currentTier);
  return trustTiers.size > 0 ? serializeSortedSet(trustTiers) : null;
}

function applySingleSyncChangeSync(
  sqlite: Database,
  workspaceId: string,
  entry: SyncChangeRecordInput,
  seq: number,
  ts: string,
  stmts: ReturnType<typeof prepareSyncMutationStmts>,
): void {
  const occurredAt = entry.occurredAt ?? ts;
  const previous = stmts.lookupPreviousStmt.get(workspaceId, entry.entityType, entry.entityId);
  const previousSpaceIds = new Set(parseStringArray(previous?.prev_space_ids_json));
  if (previous?.space_id) previousSpaceIds.add(previous.space_id);
  if (entry.prevSpaceId && entry.prevSpaceId !== (entry.spaceId ?? null)) previousSpaceIds.add(entry.prevSpaceId);
  const effectivePrevSpaceId = previous?.space_id ?? (entry.prevSpaceId !== (entry.spaceId ?? null) ? entry.prevSpaceId ?? null : null);

  const liveMeta = lookupEntityMetaForSync(sqlite, workspaceId, entry.entityType, entry.entityId);
  const resolvedSubtype = entry.entitySubtype ?? liveMeta.entitySubtype ?? null;
  const previousSubtypes = new Set(parseStringArray(previous?.prev_subtypes_json));
  if (previous?.entity_subtype) previousSubtypes.add(previous.entity_subtype);
  if (resolvedSubtype) previousSubtypes.add(resolvedSubtype);

  const resolveRootMeta = createRootMetaLookup(sqlite, workspaceId, entry, liveMeta);
  const previousTagsJson = resolveEntryTagsJsonSync(
    workspaceId,
    entry,
    liveMeta,
    previous,
    stmts.lookupTagsStmt,
    resolveRootMeta,
  );
  const previousTrustTiersJson = resolveEntryTrustTiersJsonSync(
    entry,
    liveMeta,
    previous,
    resolveRootMeta,
  );
  stmts.upsertChangelogStmt.run(
    workspaceId, entry.entityType, entry.entityId, seq, entry.scopeRootType, entry.scopeRootId,
    entry.spaceId ?? null, resolvedSubtype, entry.visibility ?? null, effectivePrevSpaceId,
    serializeSortedSet(previousSpaceIds), serializeSortedSet(previousSubtypes), previousTagsJson,
    previousTrustTiersJson, entry.op, occurredAt,
  );

  if (entry.op === SYNC_CHANGELOG_OPS.byKey.Put) {
    const { bucket, hashHi, hashLo } = computeSyncEntityChecksum(entry.entityId, seq);
    stmts.upsertChecksumStmt.run(
      workspaceId, entry.entityType, entry.entityId, entry.scopeRootType, entry.scopeRootId,
      entry.spaceId ?? null, resolvedSubtype, entry.visibility ?? null, liveMeta.trustTier, bucket, seq, hashHi, hashLo,
    );
    return;
  }

  stmts.deleteChecksumStmt.run(workspaceId, entry.entityType, entry.entityId);
  const entityDesc = getEntitySyncMetadata(entry.entityType);
  if (entityDesc?.cvrRoot || (entityDesc?.restoreChildScopes.length ?? 0) > 0) {
    deleteScopeRootChildChecksumsSync(sqlite, workspaceId, entry.entityType, entry.entityId);
  }
}

/**
 * Atomically records sync changelog entries (with per-entity overwrite compression so table
 * size stays strictly O(entities)) and updates `sync_entity_checksums` inside the active SQLite tx.
 */
export function recordSyncChangeSync(
  sqlite: Database,
  workspaceId: string,
  inputs: readonly SyncChangeRecordInput[],
  now?: string,
  options?: { readonly skipSchemaVersionBump?: boolean | undefined },
): number {
  if (inputs.length === 0) return 0;
  const ts = now ?? inputs[0]?.occurredAt ?? nowIso();
  const state = ensureSyncWorkspaceStateSync(sqlite, workspaceId, ts);
  let seq = state.currentSeq;
  let schemaVersionDelta = 0;
  const stmts = prepareSyncMutationStmts(sqlite);

  for (const entry of inputs) {
    if (entry.visibility === DOCUMENT_VISIBILITIES.byKey.SystemHidden && entry.op === SYNC_CHANGELOG_OPS.byKey.Put) continue;
    seq += 1;
    if (!options?.skipSchemaVersionBump && entry.entityType === CORE_ENTITY_TYPES.byKey.ObjectType) {
      schemaVersionDelta += 1;
    }
    applySingleSyncChangeSync(sqlite, workspaceId, entry, seq, ts, stmts);
  }

  if (seq !== state.currentSeq) {
    sqlite
      .query(
        `UPDATE sync_workspace_state
         SET current_seq = ?, schema_version = schema_version + ?, updated_at = ?
         WHERE workspace_id = ?`,
      )
      .run(seq, schemaVersionDelta, ts, workspaceId);
  }
  return seq;
}

/**
 * Re-indexes active child entities of a restored scope root (driven by `ENTITY_REGISTRY`)
 * into `sync_changelog` and `sync_entity_checksums` inside the active transaction.
 */
export function recordRestoredEntityChildrenSync(
  sqlite: Database,
  workspaceId: string,
  scopeRoot: SyncRestoreScopeRoot,
): void {
  const ts = nowIso();
  const entries = collectRestoredChildEntriesSync(sqlite, workspaceId, scopeRoot, ts);
  if (entries.length > 0) {
    recordSyncChangeSync(sqlite, workspaceId, entries, ts);
  }
}
