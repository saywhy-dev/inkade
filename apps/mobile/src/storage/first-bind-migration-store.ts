import type { SqliteExecutor } from "@inkade/sync-engine/sqlite-adapter";
import {
  resolveLocalVaultMigrationDbName,
  type LocalVaultId,
} from "./local-vault-id.ts";
import type {
  FirstBindMigrationBindingTuple,
  FirstBindMigrationPhase,
} from "./local-vault-registry.ts";
import {
  createExpoSqliteExecutor,
  type ExpoSqliteDatabaseLike,
} from "./sync-sqlite-store.ts";

const MIGRATION_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS migration_runs (
  run_id TEXT PRIMARY KEY,
  source_vault_id TEXT NOT NULL,
  target_origin TEXT NOT NULL,
  target_server_instance_id TEXT,
  target_workspace_id TEXT NOT NULL,
  target_principal_key TEXT NOT NULL,
  phase TEXT NOT NULL,
  resume_from_phase TEXT,
  backup_zip_path TEXT,
  backup_sha256 TEXT,
  non_empty_decision TEXT,
  error_code TEXT,
  error_message TEXT,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS migration_blob_map (
  run_id TEXT NOT NULL,
  local_blob_id TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  byte_size INTEGER NOT NULL,
  remote_blob_id TEXT,
  status TEXT NOT NULL,
  last_error TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (run_id, local_blob_id)
);

CREATE TABLE IF NOT EXISTS migration_entity_map (
  run_id TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  local_id TEXT NOT NULL,
  remote_id TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  status TEXT NOT NULL,
  PRIMARY KEY (run_id, entity_type, local_id)
);
`;

export interface MigrationRunRow {
  readonly runId: string;
  readonly sourceVaultId: LocalVaultId;
  readonly binding: FirstBindMigrationBindingTuple;
  readonly phase: FirstBindMigrationPhase;
  readonly resumeFromPhase?: string | null | undefined;
  readonly backupZipPath: string | null;
  readonly backupSha256: string | null;
  readonly nonEmptyDecision: string | null;
  readonly errorCode: string | null;
  readonly errorMessage: string | null;
  readonly updatedAt: string;
}

export interface MigrationBlobMapRow {
  readonly runId: string;
  readonly localBlobId: string;
  readonly sha256: string;
  readonly byteSize: number;
  readonly remoteBlobId: string | null;
  readonly status: "pending" | "uploaded" | "failed";
  readonly lastError: string | null;
  readonly updatedAt: string;
}

export interface MigrationEntityMapRow {
  readonly runId: string;
  readonly entityType: string;
  readonly localId: string;
  readonly remoteId: string;
  readonly idempotencyKey: string;
  readonly status: "committed" | "failed";
}

export interface FirstBindMigrationStore {
  readonly vaultId: LocalVaultId;
  readonly dbName: string;
  getRun(runId: string): Promise<MigrationRunRow | null>;
  getLatestRun(): Promise<MigrationRunRow | null>;
  listRuns(): Promise<MigrationRunRow[]>;
  upsertRun(row: MigrationRunRow): Promise<void>;
  getBlobMap(runId: string, localBlobId: string): Promise<MigrationBlobMapRow | null>;
  listBlobMaps(runId: string): Promise<MigrationBlobMapRow[]>;
  upsertBlobMap(row: MigrationBlobMapRow): Promise<void>;
  getEntityMap(runId: string, entityType: string, localId: string): Promise<MigrationEntityMapRow | null>;
  listEntityMaps(runId: string): Promise<MigrationEntityMapRow[]>;
  upsertEntityMap(row: MigrationEntityMapRow): Promise<void>;
  close(): Promise<void>;
}

interface RawRunRow {
  readonly run_id: string;
  readonly source_vault_id: string;
  readonly target_origin: string;
  readonly target_server_instance_id: string | null;
  readonly target_workspace_id: string;
  readonly target_principal_key: string;
  readonly phase: string;
  readonly resume_from_phase: string | null;
  readonly backup_zip_path: string | null;
  readonly backup_sha256: string | null;
  readonly non_empty_decision: string | null;
  readonly error_code: string | null;
  readonly error_message: string | null;
  readonly updated_at: string;
}

interface RawBlobMapRow {
  readonly run_id: string;
  readonly local_blob_id: string;
  readonly sha256: string;
  readonly byte_size: number;
  readonly remote_blob_id: string | null;
  readonly status: string;
  readonly last_error: string | null;
  readonly updated_at: string;
}

interface RawEntityMapRow {
  readonly run_id: string;
  readonly entity_type: string;
  readonly local_id: string;
  readonly remote_id: string;
  readonly idempotency_key: string;
  readonly status: string;
}

interface ExpoSqliteOpenModule {
  openDatabaseAsync(dbName: string): Promise<ExpoSqliteDatabaseLike>;
}

function isExpoSqliteOpenModule(value: unknown): value is ExpoSqliteOpenModule {
  if (!value || typeof value !== "object") return false;
  return typeof (value as { readonly openDatabaseAsync?: unknown }).openDatabaseAsync === "function";
}

function mapRunRow(row: RawRunRow): MigrationRunRow {
  return {
    runId: row.run_id,
    sourceVaultId: row.source_vault_id as LocalVaultId,
    binding: {
      targetOrigin: row.target_origin,
      serverInstanceId: row.target_server_instance_id,
      workspaceId: row.target_workspace_id,
      principalKey: row.target_principal_key,
    },
    phase: row.phase as FirstBindMigrationPhase,
    resumeFromPhase: row.resume_from_phase,
    backupZipPath: row.backup_zip_path,
    backupSha256: row.backup_sha256,
    nonEmptyDecision: row.non_empty_decision,
    errorCode: row.error_code,
    errorMessage: row.error_message,
    updatedAt: row.updated_at,
  };
}

function mapBlobMapRow(row: RawBlobMapRow): MigrationBlobMapRow {
  return {
    runId: row.run_id,
    localBlobId: row.local_blob_id,
    sha256: row.sha256,
    byteSize: Number(row.byte_size),
    remoteBlobId: row.remote_blob_id,
    status: row.status as MigrationBlobMapRow["status"],
    lastError: row.last_error,
    updatedAt: row.updated_at,
  };
}

function mapEntityMapRow(row: RawEntityMapRow): MigrationEntityMapRow {
  return {
    runId: row.run_id,
    entityType: row.entity_type,
    localId: row.local_id,
    remoteId: row.remote_id,
    idempotencyKey: row.idempotency_key,
    status: row.status as MigrationEntityMapRow["status"],
  };
}

export function isSameMigrationBindingTuple(
  a: FirstBindMigrationBindingTuple,
  b: FirstBindMigrationBindingTuple,
): boolean {
  return (
    a.targetOrigin === b.targetOrigin &&
    (a.serverInstanceId ?? null) === (b.serverInstanceId ?? null) &&
    a.workspaceId === b.workspaceId &&
    a.principalKey === b.principalKey
  );
}

/**
 * Opens the dedicated companion migration SQLite database
 * `inkade-local-vault-migration-<vaultId>.db` so migration checkpoints and
 * `(entity_type, local_id) -> remote_id` mappings never pollute the source vault.
 */
export async function openFirstBindMigrationStore(
  vaultId: LocalVaultId,
  options?: { readonly executor?: SqliteExecutor | undefined },
): Promise<FirstBindMigrationStore> {
  const dbName = resolveLocalVaultMigrationDbName(vaultId);
  let db: ExpoSqliteDatabaseLike | null = null;
  let executor: SqliteExecutor;
  if (options?.executor) {
    executor = options.executor;
  } else {
    const loaded: unknown = await import("expo-sqlite");
    if (!isExpoSqliteOpenModule(loaded)) {
      throw new Error("expo-sqlite runtime unavailable");
    }
    db = await loaded.openDatabaseAsync(dbName);
    executor = createExpoSqliteExecutor(db);
  }
  await executor.exec(MIGRATION_SCHEMA_SQL);

  return {
    vaultId,
    dbName,
    async getRun(runId: string): Promise<MigrationRunRow | null> {
      const row = await executor.get<RawRunRow>(
        "SELECT * FROM migration_runs WHERE run_id = ?",
        [runId],
      );
      return row ? mapRunRow(row) : null;
    },
    async getLatestRun(): Promise<MigrationRunRow | null> {
      const row = await executor.get<RawRunRow>(
        "SELECT * FROM migration_runs ORDER BY updated_at DESC LIMIT 1",
      );
      return row ? mapRunRow(row) : null;
    },
    async listRuns(): Promise<MigrationRunRow[]> {
      const rows = await executor.all<RawRunRow>(
        "SELECT * FROM migration_runs ORDER BY updated_at DESC",
      );
      return rows.map(mapRunRow);
    },
    async upsertRun(row: MigrationRunRow): Promise<void> {
      await executor.run(
        `INSERT INTO migration_runs (
          run_id, source_vault_id, target_origin, target_server_instance_id,
          target_workspace_id, target_principal_key, phase, resume_from_phase, backup_zip_path,
          backup_sha256, non_empty_decision, error_code, error_message, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(run_id) DO UPDATE SET
          phase = excluded.phase,
          resume_from_phase = excluded.resume_from_phase,
          backup_zip_path = excluded.backup_zip_path,
          backup_sha256 = excluded.backup_sha256,
          non_empty_decision = excluded.non_empty_decision,
          error_code = excluded.error_code,
          error_message = excluded.error_message,
          updated_at = excluded.updated_at`,
        [
          row.runId,
          row.sourceVaultId,
          row.binding.targetOrigin,
          row.binding.serverInstanceId,
          row.binding.workspaceId,
          row.binding.principalKey,
          row.phase,
          row.resumeFromPhase ?? null,
          row.backupZipPath,
          row.backupSha256,
          row.nonEmptyDecision,
          row.errorCode,
          row.errorMessage,
          row.updatedAt,
        ],
      );
    },
    async getBlobMap(runId: string, localBlobId: string): Promise<MigrationBlobMapRow | null> {
      const row = await executor.get<RawBlobMapRow>(
        "SELECT * FROM migration_blob_map WHERE run_id = ? AND local_blob_id = ?",
        [runId, localBlobId],
      );
      return row ? mapBlobMapRow(row) : null;
    },
    async listBlobMaps(runId: string): Promise<MigrationBlobMapRow[]> {
      const rows = await executor.all<RawBlobMapRow>(
        "SELECT * FROM migration_blob_map WHERE run_id = ? ORDER BY local_blob_id ASC",
        [runId],
      );
      return rows.map(mapBlobMapRow);
    },
    async upsertBlobMap(row: MigrationBlobMapRow): Promise<void> {
      await executor.run(
        `INSERT INTO migration_blob_map (
          run_id, local_blob_id, sha256, byte_size, remote_blob_id, status, last_error, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(run_id, local_blob_id) DO UPDATE SET
          remote_blob_id = excluded.remote_blob_id,
          status = excluded.status,
          last_error = excluded.last_error,
          updated_at = excluded.updated_at`,
        [
          row.runId,
          row.localBlobId,
          row.sha256,
          row.byteSize,
          row.remoteBlobId,
          row.status,
          row.lastError,
          row.updatedAt,
        ],
      );
    },
    async getEntityMap(
      runId: string,
      entityType: string,
      localId: string,
    ): Promise<MigrationEntityMapRow | null> {
      const row = await executor.get<RawEntityMapRow>(
        "SELECT * FROM migration_entity_map WHERE run_id = ? AND entity_type = ? AND local_id = ?",
        [runId, entityType, localId],
      );
      return row ? mapEntityMapRow(row) : null;
    },
    async listEntityMaps(runId: string): Promise<MigrationEntityMapRow[]> {
      const rows = await executor.all<RawEntityMapRow>(
        "SELECT * FROM migration_entity_map WHERE run_id = ? ORDER BY entity_type ASC, local_id ASC",
        [runId],
      );
      return rows.map(mapEntityMapRow);
    },
    async upsertEntityMap(row: MigrationEntityMapRow): Promise<void> {
      await executor.run(
        `INSERT INTO migration_entity_map (
          run_id, entity_type, local_id, remote_id, idempotency_key, status
        ) VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(run_id, entity_type, local_id) DO UPDATE SET
          remote_id = excluded.remote_id,
          idempotency_key = excluded.idempotency_key,
          status = excluded.status`,
        [row.runId, row.entityType, row.localId, row.remoteId, row.idempotencyKey, row.status],
      );
    },
    async close(): Promise<void> {
      if (db && typeof db.closeAsync === "function") {
        await db.closeAsync();
      }
    },
  };
}
