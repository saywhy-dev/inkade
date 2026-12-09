import type { SqliteExecutor, SyncDiagnosticEntry } from "../types/index.ts";
import { mapDiagnosticRow, type DiagnosticRow } from "./outbox-mappers.ts";

/** Diagnostics are a bounded debug ring, never an unbounded log. */
const DIAGNOSTICS_RING_CAPACITY = 50;

/** Appends one diagnostic and trims the ring buffer. Must run inside a transaction. */
export async function appendDiagnosticSql(
  executor: SqliteExecutor,
  entry: SyncDiagnosticEntry,
): Promise<void> {
  await executor.run(
    `INSERT INTO local_sync_diagnostics (id, timestamp, level, phase, message, detail_json)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [
      entry.id,
      entry.timestamp,
      entry.level,
      entry.phase,
      entry.message,
      entry.detail !== undefined ? JSON.stringify(entry.detail) : null,
    ],
  );
  await executor.run(
    `DELETE FROM local_sync_diagnostics
     WHERE seq NOT IN (
       SELECT seq FROM local_sync_diagnostics ORDER BY seq DESC LIMIT ?
     )`,
    [DIAGNOSTICS_RING_CAPACITY],
  );
}

export async function listDiagnosticsSql(
  executor: SqliteExecutor,
): Promise<SyncDiagnosticEntry[]> {
  const rows = await executor.all<DiagnosticRow>(
    `SELECT id, timestamp, level, phase, message, detail_json
     FROM local_sync_diagnostics
     ORDER BY seq ASC`,
  );
  return rows.map(mapDiagnosticRow);
}
