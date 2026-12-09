import type { Database } from "bun:sqlite";
import { computeSyncEntityChecksum, createClientDeterministicId, ID_PREFIXES } from "@inkade/core";
import type { SyncChangeRecordInput } from "../ports/sync.port.ts";

export interface SyncDocMeta {
  readonly spaceId: string;
  readonly kind: string;
  readonly visibility: string;
  readonly trashedAt: string | null;
}

export function ensureSyncWorkspaceStateSync(
  sqlite: Database,
  workspaceId: string,
  ts: string,
): {
  readonly workspaceId: string;
  readonly syncEpoch: string;
  readonly currentSeq: number;
  readonly minRetainedSeq: number;
  readonly updatedAt: string;
} {
  const existing = sqlite
    .query<
      {
        workspace_id: string;
        sync_epoch: string;
        current_seq: number;
        min_retained_seq: number;
        updated_at: string;
      },
      [string]
    >(
      `SELECT workspace_id, sync_epoch, current_seq, min_retained_seq, updated_at
       FROM sync_workspace_state
       WHERE workspace_id = ?`,
    )
    .get(workspaceId);

  if (existing) {
    return {
      workspaceId: existing.workspace_id,
      syncEpoch: existing.sync_epoch,
      currentSeq: Number(existing.current_seq),
      minRetainedSeq: Number(existing.min_retained_seq),
      updatedAt: existing.updated_at,
    };
  }

  const epoch = createClientDeterministicId(ID_PREFIXES.event);
  sqlite
    .query(
      `INSERT OR IGNORE INTO sync_workspace_state (
         workspace_id, sync_epoch, current_seq, min_retained_seq, updated_at
       ) VALUES (?, ?, 0, 0, ?)`,
    )
    .run(workspaceId, epoch, ts);

  const created = sqlite
    .query<
      {
        workspace_id: string;
        sync_epoch: string;
        current_seq: number;
        min_retained_seq: number;
        updated_at: string;
      },
      [string]
    >(
      `SELECT workspace_id, sync_epoch, current_seq, min_retained_seq, updated_at
       FROM sync_workspace_state
       WHERE workspace_id = ?`,
    )
    .get(workspaceId)!;

  return {
    workspaceId: created.workspace_id,
    syncEpoch: created.sync_epoch,
    currentSeq: Number(created.current_seq),
    minRetainedSeq: Number(created.min_retained_seq),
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
      { space_id: string; kind: string; visibility: string; trashed_at: string | null },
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

interface PreviousSyncSnapshotRow {
  readonly space_id: string | null;
  readonly prev_space_ids_json: string | null;
  readonly prev_kind: string | null;
  readonly prev_tags_json: string | null;
}

/** Last recorded revocation snapshot before the current changelog row replaces it. */
function lookupPreviousSyncSnapshotStmt(sqlite: Database) {
  return sqlite.query<PreviousSyncSnapshotRow, [string, string, string]>(
    `SELECT space_id, prev_space_ids_json, prev_kind, prev_tags_json FROM sync_changelog
     WHERE workspace_id = ? AND entity_type = ? AND entity_id = ?`,
  );
}

/** Document kind (existence probe) and its current tags, captured before the row is overwritten. */
function lookupDocumentKindStmt(sqlite: Database) {
  return sqlite.query<{ kind: string }, [string, string]>(
    `SELECT kind FROM documents WHERE workspace_id = ? AND id = ?`,
  );
}

function lookupDocumentTagsStmt(sqlite: Database) {
  return sqlite.query<{ tag: string }, [string]>(
    `SELECT tag FROM document_tags WHERE document_id = ? ORDER BY tag ASC`,
  );
}

function parseStringArray(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((value): value is string => typeof value === "string");
  } catch {
    // intentional-fallback: a corrupt historical snapshot degrades to "unknown" (null), never
    // silently claiming the document had no tags/spaces.
    return [];
  }
}

function serializeSortedSet(values: ReadonlySet<string>): string {
  return JSON.stringify([...values].sort());
}

/**
 * Atomically records sync changelog entries (with per-entity overwrite compression so table
 * size stays strictly O(entities)) and updates `sync_entity_checksums` inside the active SQLite tx.
 */
export function recordSyncChangeSync(
  sqlite: Database,
  workspaceId: string,
  entries: readonly SyncChangeRecordInput[],
): number {
  if (entries.length === 0) {
    return 0;
  }

  const ts = entries[0]?.occurredAt ?? new Date().toISOString();
  const state = ensureSyncWorkspaceStateSync(sqlite, workspaceId, ts);
  let seq = state.currentSeq;

  // The changelog still carries the pre-move space even when a caller migrated checksums first.
  const lookupPreviousSnapshotStmt = lookupPreviousSyncSnapshotStmt(sqlite);
  const lookupDocKindStmt = lookupDocumentKindStmt(sqlite);
  const lookupDocTagsStmt = lookupDocumentTagsStmt(sqlite);

  const upsertChangelogStmt = sqlite.query(
    `INSERT INTO sync_changelog (
       workspace_id, entity_type, entity_id, sync_seq, space_id, prev_space_id,
       prev_space_ids_json, prev_kind, prev_tags_json, op, occurred_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(workspace_id, entity_type, entity_id)
     DO UPDATE SET
       sync_seq = excluded.sync_seq,
       space_id = excluded.space_id,
       prev_space_id = excluded.prev_space_id,
       prev_space_ids_json = excluded.prev_space_ids_json,
       prev_kind = excluded.prev_kind,
       prev_tags_json = excluded.prev_tags_json,
       op = excluded.op,
       occurred_at = excluded.occurred_at`,
  );

  const upsertChecksumStmt = sqlite.query(
    `INSERT INTO sync_entity_checksums (
       workspace_id, entity_type, entity_id, document_id, space_id, kind, visibility,
       bucket, entity_seq, hash_hi, hash_lo
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(workspace_id, entity_type, entity_id)
     DO UPDATE SET
       document_id = excluded.document_id,
       space_id = excluded.space_id,
       kind = excluded.kind,
       visibility = excluded.visibility,
       bucket = excluded.bucket,
       entity_seq = excluded.entity_seq,
       hash_hi = excluded.hash_hi,
       hash_lo = excluded.hash_lo`,
  );

  const deleteChecksumStmt = sqlite.query(
    `DELETE FROM sync_entity_checksums
     WHERE workspace_id = ? AND entity_type = ? AND entity_id = ?`,
  );

  const deleteDocumentChildChecksumsStmt = sqlite.query(
    `DELETE FROM sync_entity_checksums
     WHERE workspace_id = ? AND document_id = ?`,
  );

  for (const entry of entries) {
    // Hidden system documents never sync to clients.
    if (entry.visibility === "system_hidden") {
      continue;
    }

    seq += 1;
    const occurredAt = entry.occurredAt ?? ts;
    const previous = lookupPreviousSnapshotStmt.get(
      workspaceId,
      entry.entityType,
      entry.entityId,
    );

    // Cumulative space history: every space the entity ever occupied (including the immediate
    // previous one) so A->B->C->D never loses the A-scoped revocation tombstone.
    const previousSpaceIds = new Set(parseStringArray(previous?.prev_space_ids_json));
    if (previous?.space_id) previousSpaceIds.add(previous.space_id);

    let previousKind = previous?.prev_kind ?? null;
    let previousTagsJson = previous?.prev_tags_json ?? null;
    if (entry.entityType === "document") {
      const docRow = lookupDocKindStmt.get(workspaceId, entry.entityId);
      const previousTags = new Set(parseStringArray(previous?.prev_tags_json));
      // Only claim "known tags" when we can actually observe the document or already hold a
      // historical snapshot; otherwise keep NULL so scoped pulls fail closed via rebootstrap.
      const tagsKnown = docRow !== null || previousTagsJson !== null;
      if (docRow !== null) {
        for (const row of lookupDocTagsStmt.all(entry.entityId)) previousTags.add(row.tag);
      }
      previousKind = entry.kind ?? docRow?.kind ?? previousKind;
      previousTagsJson = tagsKnown ? serializeSortedSet(previousTags) : null;
    }

    upsertChangelogStmt.run(
      workspaceId,
      entry.entityType,
      entry.entityId,
      seq,
      entry.spaceId ?? null,
      previous?.space_id ?? null,
      serializeSortedSet(previousSpaceIds),
      previousKind,
      previousTagsJson,
      entry.op,
      occurredAt,
    );

    if (entry.op === "put") {
      const { bucket, hashHi, hashLo } = computeSyncEntityChecksum(entry.entityId, seq);
      upsertChecksumStmt.run(
        workspaceId,
        entry.entityType,
        entry.entityId,
        entry.documentId ?? (entry.entityType === "document" ? entry.entityId : null),
        entry.spaceId ?? null,
        entry.kind ?? null,
        entry.visibility ?? null,
        bucket,
        seq,
        hashHi,
        hashLo,
      );
    } else {
      deleteChecksumStmt.run(workspaceId, entry.entityType, entry.entityId);
      if (entry.entityType === "document") {
        // Explicit cascade purge so SQLite ON DELETE CASCADE never leaves orphan child checksums.
        deleteDocumentChildChecksumsStmt.run(workspaceId, entry.entityId);
      }
    }
  }

  if (seq !== state.currentSeq) {
    sqlite
      .query(
        `UPDATE sync_workspace_state
         SET current_seq = ?, updated_at = ?
         WHERE workspace_id = ?`,
      )
      .run(seq, ts, workspaceId);
  }

  return seq;
}

/**
 * Re-indexes all active child entities of a restored document back into sync_changelog and
 * sync_entity_checksums inside the restore transaction.
 */
export function recordRestoredDocumentChildrenSync(
  sqlite: Database,
  workspaceId: string,
  doc: {
    readonly id: string;
    readonly spaceId: string;
    readonly kind: string;
    readonly visibility: string;
  },
  ts: string,
): void {
  if (doc.visibility === "system_hidden") return;

  const entries: SyncChangeRecordInput[] = [];
  const common = {
    documentId: doc.id,
    spaceId: doc.spaceId,
    kind: doc.kind,
    visibility: doc.visibility,
    occurredAt: ts,
  };

  for (const row of sqlite
    .query<{ id: string }, [string]>(
      "SELECT id FROM outline_nodes WHERE document_id = ? AND deleted_at IS NULL",
    )
    .all(doc.id)) {
    entries.push({ entityType: "outline_node", entityId: row.id, op: "put", ...common });
  }
  for (const row of sqlite
    .query<{ id: string }, [string, string]>(
      "SELECT id FROM document_highlights WHERE workspace_id = ? AND document_id = ?",
    )
    .all(workspaceId, doc.id)) {
    entries.push({ entityType: "document_highlight", entityId: row.id, op: "put", ...common });
  }
  for (const row of sqlite
    .query<{ id: string }, [string, string]>(
      "SELECT id FROM highlight_comments WHERE workspace_id = ? AND document_id = ?",
    )
    .all(workspaceId, doc.id)) {
    entries.push({ entityType: "highlight_comment", entityId: row.id, op: "put", ...common });
  }
  for (const row of sqlite
    .query<{ id: string }, [string, string]>(
      "SELECT id FROM attachments WHERE workspace_id = ? AND document_id = ?",
    )
    .all(workspaceId, doc.id)) {
    entries.push({ entityType: "attachment_meta", entityId: row.id, op: "put", ...common });
  }
  for (const row of sqlite
    .query<{ id: string }, [string, string]>(
      "SELECT id FROM document_assets WHERE workspace_id = ? AND companion_document_id = ?",
    )
    .all(workspaceId, doc.id)) {
    entries.push({ entityType: "document_asset", entityId: row.id, op: "put", ...common });
  }
  for (const row of sqlite
    .query<{ id: string }, [string, string]>(
      "SELECT id FROM document_artifacts WHERE workspace_id = ? AND document_id = ? AND deleted_at IS NULL",
    )
    .all(workspaceId, doc.id)) {
    entries.push({ entityType: "document_artifact", entityId: row.id, op: "put", ...common });
  }
  for (const row of sqlite
    .query<{ id: string }, [string, string]>(
      "SELECT id FROM ade_thread_bindings WHERE workspace_id = ? AND document_id = ?",
    )
    .all(workspaceId, doc.id)) {
    entries.push({ entityType: "thread_binding", entityId: row.id, op: "put", ...common });
  }

  if (entries.length > 0) {
    recordSyncChangeSync(sqlite, workspaceId, entries);
  }
}

/**
 * Updates cached space_id in sync_entity_checksums when a document moves across spaces.
 */
export function updateDocumentChildrenSpaceInChecksumsSync(
  sqlite: Database,
  workspaceId: string,
  documentId: string,
  nextSpaceId: string,
): void {
  sqlite
    .query(
      `UPDATE sync_entity_checksums
       SET space_id = ?
       WHERE workspace_id = ? AND document_id = ?`,
    )
    .run(nextSpaceId, workspaceId, documentId);
}
