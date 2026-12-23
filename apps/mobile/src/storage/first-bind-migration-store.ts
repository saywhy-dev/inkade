import { isPlainRecord } from "@inkade/core";
import type { SqliteExecutor } from "@inkade/sync-engine/sqlite-adapter";
import {
  isLocalVaultId,
  resolveLocalVaultMigrationDbName,
  type LocalVaultId,
} from "./local-vault-id.ts";
import type {
  FirstBindMigrationBindingTuple,
  FirstBindMigrationPhase,
} from "./local-vault-registry.ts";
import { applyMobileSqlitePragmas } from "./sync-sqlite-maintenance.ts";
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
  bound_at TEXT,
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

export type MigrationBlobMapStatus = "pending" | "in_flight" | "uploaded" | "bound" | "failed";

export interface MigrationBlobMapRow {
  readonly runId: string;
  readonly localBlobId: string;
  readonly sha256: string;
  readonly byteSize: number;
  readonly remoteBlobId: string | null;
  readonly status: MigrationBlobMapStatus;
  readonly lastError: string | null;
  readonly boundAt?: string | null | undefined;
  readonly updatedAt: string;
}

export type MigrationEntityMapStatus = "in_flight" | "committed" | "failed";

export interface MigrationEntityMapRow {
  readonly runId: string;
  readonly entityType: string;
  readonly localId: string;
  readonly remoteId: string;
  readonly idempotencyKey: string;
  readonly status: MigrationEntityMapStatus;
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

const VALID_MIGRATION_PHASES: ReadonlySet<string> = new Set<FirstBindMigrationPhase>([
  "preflight",
  "local_backup",
  "upload_blobs",
  "commit_entities",
  "verify_readback",
  "atomic_switch",
  "completed",
  "aborted",
  "blocked_non_empty",
  "blocked_auth",
  "paused_retryable",
]);
const VALID_BLOB_MAP_STATUSES: ReadonlySet<string> = new Set<MigrationBlobMapStatus>([
  "pending",
  "in_flight",
  "uploaded",
  "bound",
  "failed",
]);
const VALID_ENTITY_MAP_STATUSES: ReadonlySet<string> = new Set<MigrationEntityMapStatus>([
  "in_flight",
  "committed",
  "failed",
]);

function isExpoSqliteOpenModule(value: unknown): value is ExpoSqliteOpenModule {
  if (!isPlainRecord(value)) return false;
  return typeof value["openDatabaseAsync"] === "function";
}

function readRequiredString(row: Record<string, unknown>, field: string, table: string): string {
  const value = row[field];
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new Error(`Corrupt ${table} row: expected non-empty string for "${field}"`);
  }
  return value;
}

function readAllowEmptyString(row: Record<string, unknown>, field: string, table: string): string {
  const value = row[field];
  if (typeof value !== "string") {
    throw new Error(`Corrupt ${table} row: expected string for "${field}"`);
  }
  return value;
}

function readNullableString(
  row: Record<string, unknown>,
  field: string,
  table: string,
): string | null {
  const value = row[field];
  if (value === null || value === undefined) return null;
  if (typeof value !== "string") {
    throw new Error(`Corrupt ${table} row: expected string or null for "${field}"`);
  }
  return value;
}

function readNonNegativeByteSize(row: Record<string, unknown>, field: string, table: string): number {
  const value = row[field];
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    throw new Error(`Corrupt ${table} row: expected non-negative finite number for "${field}"`);
  }
  return value;
}

function assertRowObject(row: unknown, table: string): Record<string, unknown> {
  if (!isPlainRecord(row)) {
    throw new Error(`Corrupt ${table} row: expected object`);
  }
  return row;
}

function mapRunRow(rawRow: RawRunRow): MigrationRunRow {
  const row = assertRowObject(rawRow, "migration_runs");
  const sourceVaultId = readRequiredString(row, "source_vault_id", "migration_runs");
  if (!isLocalVaultId(sourceVaultId)) {
    throw new Error(`Corrupt migration_runs row: invalid source_vault_id "${sourceVaultId}"`);
  }
  const phase = readRequiredString(row, "phase", "migration_runs");
  if (!VALID_MIGRATION_PHASES.has(phase)) {
    throw new Error(`Corrupt migration_runs row: invalid phase "${phase}"`);
  }
  return {
    runId: readRequiredString(row, "run_id", "migration_runs"),
    sourceVaultId,
    binding: {
      targetOrigin: readRequiredString(row, "target_origin", "migration_runs"),
      serverInstanceId: readNullableString(row, "target_server_instance_id", "migration_runs"),
      workspaceId: readRequiredString(row, "target_workspace_id", "migration_runs"),
      principalKey: readRequiredString(row, "target_principal_key", "migration_runs"),
    },
    phase: phase as FirstBindMigrationPhase,
    resumeFromPhase: readNullableString(row, "resume_from_phase", "migration_runs"),
    backupZipPath: readNullableString(row, "backup_zip_path", "migration_runs"),
    backupSha256: readNullableString(row, "backup_sha256", "migration_runs"),
    nonEmptyDecision: readNullableString(row, "non_empty_decision", "migration_runs"),
    errorCode: readNullableString(row, "error_code", "migration_runs"),
    errorMessage: readNullableString(row, "error_message", "migration_runs"),
    updatedAt: readRequiredString(row, "updated_at", "migration_runs"),
  };
}

function mapBlobMapRow(rawRow: RawBlobMapRow): MigrationBlobMapRow {
  const row = assertRowObject(rawRow, "migration_blob_map");
  const status = readRequiredString(row, "status", "migration_blob_map");
  if (!VALID_BLOB_MAP_STATUSES.has(status)) {
    throw new Error(`Corrupt migration_blob_map row: invalid status "${status}"`);
  }
  const remoteBlobId = readNullableString(row, "remote_blob_id", "migration_blob_map");
  if ((status === "uploaded" || status === "bound") && (!remoteBlobId || !remoteBlobId.trim())) {
    throw new Error(
      `Corrupt migration_blob_map row: status "${status}" requires non-empty remote_blob_id`,
    );
  }
  return {
    runId: readRequiredString(row, "run_id", "migration_blob_map"),
    localBlobId: readRequiredString(row, "local_blob_id", "migration_blob_map"),
    sha256: readRequiredString(row, "sha256", "migration_blob_map"),
    byteSize: readNonNegativeByteSize(row, "byte_size", "migration_blob_map"),
    remoteBlobId,
    status: status as MigrationBlobMapStatus,
    lastError: readNullableString(row, "last_error", "migration_blob_map"),
    boundAt: readNullableString(row, "bound_at", "migration_blob_map"),
    updatedAt: readRequiredString(row, "updated_at", "migration_blob_map"),
  };
}

function mapEntityMapRow(rawRow: RawEntityMapRow): MigrationEntityMapRow {
  const row = assertRowObject(rawRow, "migration_entity_map");
  const status = readRequiredString(row, "status", "migration_entity_map");
  if (!VALID_ENTITY_MAP_STATUSES.has(status)) {
    throw new Error(`Corrupt migration_entity_map row: invalid status "${status}"`);
  }
  const remoteId = readAllowEmptyString(row, "remote_id", "migration_entity_map");
  if (status === "committed" && !remoteId.trim()) {
    throw new Error(
      'Corrupt migration_entity_map row: status "committed" requires non-empty remote_id',
    );
  }
  return {
    runId: readRequiredString(row, "run_id", "migration_entity_map"),
    entityType: readRequiredString(row, "entity_type", "migration_entity_map"),
    localId: readRequiredString(row, "local_id", "migration_entity_map"),
    remoteId,
    idempotencyKey: readRequiredString(row, "idempotency_key", "migration_entity_map"),
    status: status as MigrationEntityMapStatus,
  };
}

async function ensureMigrationSchemaColumns(executor: SqliteExecutor): Promise<void> {
  const columns = await executor.all<{ readonly name?: unknown }>(
    "PRAGMA table_info(migration_blob_map)",
  );
  const hasBoundAt = columns.some((col) => col.name === "bound_at");
  if (!hasBoundAt) {
    await executor.exec("ALTER TABLE migration_blob_map ADD COLUMN bound_at TEXT;");
  }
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
    await applyMobileSqlitePragmas(executor, dbName);
  }
  await executor.exec(MIGRATION_SCHEMA_SQL);
  await ensureMigrationSchemaColumns(executor);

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
        "SELECT * FROM migration_runs ORDER BY updated_at DESC, rowid DESC LIMIT 1",
      );
      return row ? mapRunRow(row) : null;
    },
    async listRuns(): Promise<MigrationRunRow[]> {
      const rows = await executor.all<RawRunRow>(
        "SELECT * FROM migration_runs ORDER BY updated_at DESC, rowid DESC",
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
          run_id, local_blob_id, sha256, byte_size, remote_blob_id, status, last_error, bound_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(run_id, local_blob_id) DO UPDATE SET
          remote_blob_id = excluded.remote_blob_id,
          status = excluded.status,
          last_error = excluded.last_error,
          bound_at = excluded.bound_at,
          updated_at = excluded.updated_at`,
        [
          row.runId,
          row.localBlobId,
          row.sha256,
          row.byteSize,
          row.remoteBlobId,
          row.status,
          row.lastError,
          row.boundAt ?? null,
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
