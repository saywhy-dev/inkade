import type { Database } from "bun:sqlite";

export interface PreviousSyncSnapshotRow {
  readonly space_id: string | null;
  readonly prev_space_ids_json: string | null;
  readonly prev_kind: string | null;
  readonly prev_tags_json: string | null;
}

/** Last recorded revocation snapshot before the current changelog row replaces it. */
export function lookupPreviousSyncSnapshotStmt(sqlite: Database) {
  return sqlite.query<PreviousSyncSnapshotRow, [string, string, string]>(
    `SELECT space_id, prev_space_ids_json, prev_kind, prev_tags_json FROM sync_changelog
     WHERE workspace_id = ? AND entity_type = ? AND entity_id = ?`,
  );
}

/** Document kind (existence probe) and its current tags, captured before the row is overwritten. */
export function lookupDocumentKindStmt(sqlite: Database) {
  return sqlite.query<{ kind: string }, [string, string]>(
    `SELECT kind FROM documents WHERE workspace_id = ? AND id = ?`,
  );
}

export function lookupDocumentTagsStmt(sqlite: Database) {
  return sqlite.query<{ tag: string }, [string]>(
    `SELECT tag FROM document_tags WHERE document_id = ? ORDER BY tag ASC`,
  );
}

export function parseStringArray(raw: string | null | undefined): string[] {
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

export function serializeSortedSet(values: ReadonlySet<string>): string {
  return JSON.stringify([...values].sort());
}
