import { Database } from "bun:sqlite";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  asAttachmentId,
  asDocumentId,
  asSpaceId,
  asWorkspaceId,
  computeSyncNamespaceId,
  ENTITY_TYPE_MANIFEST_HASH,
  isStorageMigrationTerminalComplete,
  LEGACY_LOCAL_SYNC_STORAGE_VERSION,
  LOCAL_SYNC_STORAGE_VERSION,
  parseStorageMigrationRecord,
  sha256Hex,
  shouldResumeStorageMigrationForward,
  STORAGE_MIGRATION_RECORD_SCHEMA_VERSION,
} from "@inkade/core";
import { computeSyncNamespace } from "@inkade/sync-engine";
import { ensureSqliteSyncSchema } from "@inkade/sync-engine/sqlite-adapter";
import { createOfflineSyncController } from "../api/offline-sync-controller.ts";
import { createOfflineFallbackWhoami } from "../store/whoami-cache.ts";
import {
  ensureRnModuleMocks,
  installExpoSqliteMock,
  installOfflineShellNativeMock,
  resetMockOfflineShellState,
  resetRnMocks,
} from "../test-utils/rn-module-mocks.ts";
import { MOBILE_KV_KEYS, MOBILE_KV_PREFIXES } from "./keys.ts";
import { listKvKeys, readKvString, removeKvKey, writeKvString, writeKvStringStrict } from "./kv.ts";
import {
  MobileStorageMigrationError,
  readMobileStorageMigrationRecord,
  resetMobileStorageMigrationStateForTesting,
  rollbackIncompleteMobileStorageMigration,
  runMobileStorageMigration,
  scanMobileLegacyNamespaceCandidates,
  type MobileStorageMigrationFaultPoint,
  type MobileStorageMigrationKvAdapter,
  type MobileSyncStorageIdentity,
} from "./mobile-storage-migration.ts";
import { purgeMobileUserKvData } from "./session-purge.ts";
import {
  createExpoSqliteExecutor,
  DEFAULT_MOBILE_SYNC_DB_NAME,
  getMobileNativePathGeneration,
  getSharedMobileSyncStores,
  MOBILE_SYNC_REGISTRY_DB_NAME,
  MOBILE_SYNC_SCHEMA_CONTRACT_KEY,
  resetMobileSqliteHandleRegistryForTesting,
  resolveMobileSyncDbName,
  type ExpoSqliteBindValue,
  type ExpoSqliteDatabaseLike,
  type ExpoSqliteStatementTarget,
} from "./sync-sqlite-store.ts";

const TEST_IDENTITY: MobileSyncStorageIdentity = {
  serverOrigin: "https://Notes.Example.com/",
  serverInstanceId: "srv_mobile_mig_1",
  workspaceId: asWorkspaceId("ws_mig_1"),
  principalId: "user:usr_mig_1",
};

interface FileDbHooks {
  onSql?: ((dbName: string, sql: string) => void) | undefined;
  beforeQuery?: ((dbName: string, sql: string) => Promise<void> | void) | undefined;
  onDelete?: ((dbName: string) => Promise<void> | void) | undefined;
}

let tempDir = "";
let activeFileHooks: FileDbHooks = {};
const openFileDbs = new Map<string, { db: Database; closed: boolean }>();

function fileDbPath(dbName: string): string {
  return join(tempDir, dbName);
}

async function expectRejected(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (err) {
    return err;
  }
  throw new Error("Expected promise to reject");
}

function removeDbFilesFromDisk(dbName: string): void {
  const base = fileDbPath(dbName);
  for (const suffix of ["", "-wal", "-shm"]) {
    const candidate = `${base}${suffix}`;
    if (existsSync(candidate)) {
      unlinkSync(candidate);
    }
  }
}

function closeTrackedFileDb(dbName: string): void {
  const existing = openFileDbs.get(dbName);
  if (existing && !existing.closed) {
    existing.closed = true;
    existing.db.close();
  }
  openFileDbs.delete(dbName);
}

function closeAllTrackedFileDbs(): void {
  for (const name of [...openFileDbs.keys()]) {
    closeTrackedFileDb(name);
  }
}

function openFileBackedExpoSqlite(dbName: string): ExpoSqliteDatabaseLike {
  const existing = openFileDbs.get(dbName);
  if (existing && !existing.closed) {
    closeTrackedFileDb(dbName);
  }
  const fullPath = fileDbPath(dbName);
  const db = new Database(fullPath, { create: true });
  const record = { db, closed: false };
  openFileDbs.set(dbName, record);
  let txDepth = 0;

  const runGuarded = async <T>(sql: string, op: () => T): Promise<T> => {
    if (record.closed) {
      throw new Error(`SQLite database "${dbName}" is closed`);
    }
    activeFileHooks.onSql?.(dbName, sql);
    if (activeFileHooks.beforeQuery) {
      await activeFileHooks.beforeQuery(dbName, sql);
    }
    if (record.closed) {
      throw new Error(`SQLite database "${dbName}" is closed`);
    }
    return op();
  };

  const target: ExpoSqliteStatementTarget = {
    execAsync: (source) =>
      runGuarded(source, () => {
        db.exec(source);
      }),
    runAsync: (source, params) =>
      runGuarded(source, () => {
        const res = db.query(source).run(...params);
        return { changes: res.changes, lastInsertRowId: Number(res.lastInsertRowid) };
      }),
    getFirstAsync: <T>(source: string, params: ExpoSqliteBindValue[]): Promise<T | null> =>
      runGuarded(source, () => (db.query(source).get(...params) as T | undefined) ?? null),
    getAllAsync: <T>(source: string, params: ExpoSqliteBindValue[]): Promise<T[]> =>
      runGuarded(source, () => db.query(source).all(...params) as T[]),
  };

  return {
    ...target,
    databasePath: fullPath,
    async withExclusiveTransactionAsync(task) {
      if (record.closed) {
        throw new Error(`SQLite database "${dbName}" is closed`);
      }
      if (txDepth > 0) {
        await task(target);
        return;
      }
      txDepth += 1;
      db.exec("BEGIN IMMEDIATE");
      try {
        await task(target);
        db.exec("COMMIT");
      } catch (err) {
        db.exec("ROLLBACK");
        throw err;
      } finally {
        txDepth -= 1;
      }
    },
    async closeAsync() {
      if (record.closed) return;
      record.closed = true;
      db.close();
      if (openFileDbs.get(dbName) === record) {
        openFileDbs.delete(dbName);
      }
      await Promise.resolve();
    },
  };
}

function installFileBackedExpoSqliteMock(): void {
  void mock.module("expo-sqlite", () => ({
    openDatabaseAsync: (dbName: string) => Promise.resolve(openFileBackedExpoSqlite(dbName)),
    deleteDatabaseAsync: async (dbName: string) => {
      await activeFileHooks.onDelete?.(dbName);
      closeTrackedFileDb(dbName);
      removeDbFilesFromDisk(dbName);
    },
  }));
}

function clearAllTestKv(): void {
  for (const key of listKvKeys()) {
    removeKvKey(key);
  }
}

interface SeededFixture {
  readonly v3Namespace: string;
  readonly v3DbName: string;
  readonly v4Namespace: string;
  readonly v4DbName: string;
  readonly clientId: string;
  readonly blobBytes: Uint8Array;
  readonly blobSha256: string;
  readonly voiceFilePath: string;
  readonly corruptDraftKey: string;
  readonly corruptDraftRaw: string;
  readonly validDraftKey: string;
  readonly validDraftRaw: string;
  readonly isolatedDraftKey: string;
  readonly isolatedDraftRaw: string;
}

async function seedLegacyV3Fixture(
  overrideV3Namespace?: string,
  options?: { readonly includeReplicaRows?: boolean; readonly storageVersion?: number },
): Promise<SeededFixture> {
  const fromVer = options?.storageVersion ?? 3;
  const v3Namespace =
    overrideV3Namespace ??
    computeSyncNamespace({
      serverOrigin: TEST_IDENTITY.serverOrigin,
      serverInstanceId: TEST_IDENTITY.serverInstanceId,
      workspaceId: asWorkspaceId(TEST_IDENTITY.workspaceId),
      principalId: TEST_IDENTITY.principalId,
      storageVersion: fromVer,
    });
  const v4Namespace = computeSyncNamespace({
    serverOrigin: TEST_IDENTITY.serverOrigin,
    serverInstanceId: TEST_IDENTITY.serverInstanceId,
    workspaceId: asWorkspaceId(TEST_IDENTITY.workspaceId),
    principalId: TEST_IDENTITY.principalId,
    storageVersion: 4,
  });
  const v3DbName = resolveMobileSyncDbName(v3Namespace);
  const v4DbName = resolveMobileSyncDbName(v4Namespace);
  const clientId = "cli_mobile_legacy_v3_keep_exact";
  const blobBytes = new Uint8Array([10, 20, 30, 40, 50, 60, 70, 80, 90, 255]);
  const blobSha256 = sha256Hex(blobBytes);

  const db = new Database(fileDbPath(v3DbName), { create: true });
  try {
    db.exec("PRAGMA journal_mode = WAL;");
    const exec = createExpoSqliteExecutor({
      execAsync: (sql) => {
        db.exec(sql);
        return Promise.resolve();
      },
      runAsync: (sql, params) => {
        const res = db.query(sql).run(...params);
        return Promise.resolve({ changes: res.changes, lastInsertRowId: Number(res.lastInsertRowid) });
      },
      getFirstAsync: <T>(sql: string, params: ExpoSqliteBindValue[]) =>
        Promise.resolve((db.query(sql).get(...params) as T | undefined) ?? null),
      getAllAsync: <T>(sql: string, params: ExpoSqliteBindValue[]) =>
        Promise.resolve(db.query(sql).all(...params) as T[]),
    });
    await ensureSqliteSyncSchema(exec);

    db.query("INSERT INTO local_outbox_meta (key, value_text) VALUES (?, ?)").run(
      MOBILE_SYNC_SCHEMA_CONTRACT_KEY,
      `${fromVer}:${ENTITY_TYPE_MANIFEST_HASH}`,
    );
    db.query("INSERT INTO local_outbox_meta (key, value_text) VALUES (?, ?)").run(
      "client_seq",
      "7",
    );
    db.query("INSERT INTO local_outbox_meta (key, value_text) VALUES (?, ?)").run(
      "client_id",
      clientId,
    );

    const opDoc = JSON.stringify({
      op: "object.patch",
      entityType: "document",
      entityId: asDocumentId("doc_mig_1"),
      patch: { title: "Unsynced V3 Title" },
    });
    db.query(
      `INSERT INTO local_outbox_mutations (
        mutation_id, client_id, client_seq, partition_key, group_id, depends_on_json, op_json,
        status, retry_count, next_retry_at, created_at, updated_at,
        derived_from_mutation_id, sent_content_snapshot, last_error_code, last_error_message, conflict_detail_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      "mut_v3_1",
      clientId,
      5,
      "doc:doc_mig_1",
      null,
      "[]",
      opDoc,
      "pending",
      1,
      0,
      "2026-12-20T00:00:00.000Z",
      "2026-12-20T00:01:00.000Z",
      null,
      null,
      null,
      null,
      null,
    );

    db.query(
      `INSERT INTO local_dead_letters (
        mutation_id, client_id, client_seq, partition_key, group_id, depends_on_json,
        derived_from_mutation_id, op_json, error_code, error_message, failed_at, retryable
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      "mut_dl_1",
      clientId,
      2,
      "doc:doc_dl_1",
      null,
      "[]",
      null,
      opDoc,
      "VALIDATION_FAILED",
      "Kept dead letter",
      "2026-12-20T00:02:00.000Z",
      0,
    );

    db.query(
      `INSERT INTO local_pending_blobs (
        attachment_id, document_id, filename, mime_type, byte_size, sha256, bytes_blob,
        status, created_at, orphaned_at, last_error, blob_storage_ref
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      asAttachmentId("att_mig_1"),
      asDocumentId("doc_mig_1"),
      "voice-note.m4a",
      "audio/mp4",
      blobBytes.byteLength,
      blobSha256,
      blobBytes,
      "pending_upload",
      "2026-12-20T00:03:00.000Z",
      null,
      null,
      null,
    );

    db.query(
      `INSERT INTO local_client_aliases (entity_type, client_entity_id, canonical_entity_id)
       VALUES (?, ?, ?)`,
    ).run("document", "doc_tmp_1", "doc_canon_1");

    db.query(
      `INSERT INTO local_merge_reviews (
        id, document_id, base_version, merged_version, base_content_markdown,
        merged_content_markdown, orphaned_comment_ids_json, merged_at, dismissed
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run("mrv_1", "doc_mig_1", 1, 2, "base", "merged", "[]", "2026-12-20T00:04:00.000Z", 0);

    db.query(
      `INSERT INTO local_sync_diagnostics (id, timestamp, level, phase, message, detail_json)
       VALUES (?, ?, ?, ?, ?, ?)`,
    ).run("diag_1", "2026-12-20T00:05:00.000Z", "info", "push", "v3 diagnostic", null);

    db.query(
      `INSERT INTO local_rpc_dedup (request_id, session_generation, result_json, created_at)
       VALUES (?, ?, ?, ?)`,
    ).run("rpc_1", 1, '{"ok":true}', 1700000000000);

    if (options?.includeReplicaRows !== false) {
      db.query(
        `INSERT INTO local_replica_entities (
          entity_key, entity_type, entity_id, space_id, scope_root_type, scope_root_id,
          sync_seq, version, updated_at, data_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        "document:doc_mig_1",
        "document",
        "doc_mig_1",
        asSpaceId("spc_daily"),
        "document",
        "doc_mig_1",
        4,
        1,
        "2026-12-20T00:00:00.000Z",
        '{"id":"doc_mig_1"}',
      );
    }
  } finally {
    db.close();
  }

  // Register v3 in known namespaces KV and registry DB.
  writeKvString(MOBILE_KV_KEYS.syncKnownNamespaces, JSON.stringify([v3DbName]));
  const regDb = new Database(fileDbPath(MOBILE_SYNC_REGISTRY_DB_NAME), { create: true });
  try {
    regDb.exec(
      "CREATE TABLE IF NOT EXISTS known_sync_namespaces (db_name TEXT PRIMARY KEY, updated_at TEXT NOT NULL);",
    );
    regDb
      .query(
        "INSERT OR REPLACE INTO known_sync_namespaces (db_name, updated_at) VALUES (?, ?)",
      )
      .run(v3DbName, "2026-12-20T00:00:00.000Z");
  } finally {
    regDb.close();
  }

  // Seed preserved global/user KV keys + local voice audio file + valid & corrupt crash drafts.
  const voiceFilePath = join(tempDir, "pending-voice-1.m4a");
  writeFileSync(voiceFilePath, new Uint8Array([1, 2, 3, 4, 5]));
  writeKvString(
    MOBILE_KV_KEYS.credentials,
    JSON.stringify({ baseUrl: TEST_IDENTITY.serverOrigin, authMode: "token", token: "tok_keep" }),
  );
  writeKvString(
    MOBILE_KV_KEYS.whoamiCache,
    JSON.stringify({ version: 3, whoami: createOfflineFallbackWhoami("token", "ws_mig_1") }),
  );
  writeKvString(
    MOBILE_KV_KEYS.sessionGenerationFence,
    JSON.stringify({
      generation: 3,
      endpoint: "https://notes.example.com",
      accountId: "user:usr_mig_1",
      sessionId: "token:tok_keep",
      ownerKey: "https://notes.example.com::user:usr_mig_1",
      reason: "user_confirmed",
      retryPending: false,
      quarantinedNamespaces: [],
      fencedAt: "2026-12-20T00:00:00.000Z",
    }),
  );
  writeKvString(
    MOBILE_KV_KEYS.pendingVoiceQueue,
    JSON.stringify([
      {
        id: "vq_keep_1",
        asset: { persistedUri: voiceFilePath, uri: voiceFilePath, filename: "pending-voice-1.m4a" },
      },
    ]),
  );

  const validDraftKey = `${MOBILE_KV_PREFIXES.crashDraft}doc_valid`;
  const validDraftRaw = JSON.stringify({
    docId: "doc_valid",
    baseVersion: 2,
    markdown: "# Unsaved valid draft",
    updatedAt: 1700000001000,
  });
  writeKvString(validDraftKey, validDraftRaw);

  const corruptDraftKey = `${MOBILE_KV_PREFIXES.crashDraft}doc_corrupt`;
  const corruptDraftRaw = "{corrupt-draft-preserve-verbatim";
  writeKvString(corruptDraftKey, corruptDraftRaw);

  const isolatedDraftKey = `${MOBILE_KV_PREFIXES.isolatedPersonalDraft}owner%3A1`;
  const isolatedDraftRaw = JSON.stringify([{ id: "iso_1", contentMarkdown: "keep me" }]);
  writeKvString(isolatedDraftKey, isolatedDraftRaw);

  return {
    v3Namespace,
    v3DbName,
    v4Namespace,
    v4DbName,
    clientId,
    blobBytes,
    blobSha256,
    voiceFilePath,
    corruptDraftKey,
    corruptDraftRaw,
    validDraftKey,
    validDraftRaw,
    isolatedDraftKey,
    isolatedDraftRaw,
  };
}

function readDbMetaContract(dbName: string): string | null {
  const path = fileDbPath(dbName);
  if (!existsSync(path)) return null;
  const db = new Database(path, { readonly: true });
  try {
    const row = db
      .query("SELECT value_text FROM local_outbox_meta WHERE key = ?")
      .get(MOBILE_SYNC_SCHEMA_CONTRACT_KEY) as { value_text?: string } | null;
    return row?.value_text ?? null;
  } finally {
    db.close();
  }
}

function readDbTableCount(dbName: string, table: string): number {
  const path = fileDbPath(dbName);
  if (!existsSync(path)) return -1;
  const db = new Database(path, { readonly: true });
  try {
    const row = db.query(`SELECT COUNT(*) AS cnt FROM ${table}`).get() as { cnt: number };
    return row.cnt;
  } finally {
    db.close();
  }
}

function simulateColdRestart(): void {
  closeAllTrackedFileDbs();
  resetMobileSqliteHandleRegistryForTesting();
  resetMobileStorageMigrationStateForTesting();
}

describe("@inkade/mobile six-stage v3->v4 storage migration", () => {
  beforeAll(async () => {
    await ensureRnModuleMocks();
  });

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), "inkade-mobile-mig-"));
    activeFileHooks = {};
    resetRnMocks();
    resetMockOfflineShellState();
    clearAllTestKv();
    resetMobileSqliteHandleRegistryForTesting();
    resetMobileStorageMigrationStateForTesting();
    installFileBackedExpoSqliteMock();
    installOfflineShellNativeMock({
      verifyDatabaseFilesRemoved: (dbNameOrPath) => {
        const base = dbNameOrPath.startsWith("/") ? dbNameOrPath : fileDbPath(dbNameOrPath);
        return Promise.resolve(
          ["", "-wal", "-shm"]
            .map((suffix) => `${base}${suffix}`)
            .filter((candidate) => existsSync(candidate)),
        );
      },
    });
  });

  afterEach(() => {
    closeAllTrackedFileDbs();
    activeFileHooks = {};
    resetMobileSqliteHandleRegistryForTesting();
    resetMobileStorageMigrationStateForTesting();
    clearAllTestKv();
    if (tempDir && existsSync(tempDir)) {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  afterAll(() => {
    closeAllTrackedFileDbs();
    installExpoSqliteMock();
    installOfflineShellNativeMock();
    resetMockOfflineShellState();
  });

  test("default v4 migration migrates legacy v3 fixture atomically without DROP_REPLICA_ZONE_SQL and is a no-op on empty devices", async () => {
    expect(LOCAL_SYNC_STORAGE_VERSION).toBe(4);
    expect(LEGACY_LOCAL_SYNC_STORAGE_VERSION).toBe(3);
    const emptyRes = await runMobileStorageMigration({ identity: TEST_IDENTITY });
    expect(emptyRes.status).toBe("noop");
    expect(emptyRes.dropReplicaZoneTriggered).toBe(false);
    expect(readKvString(MOBILE_KV_KEYS.storageMigrationV3ToV4)).toBeNull();

    const fixture = await seedLegacyV3Fixture();
    const res = await runMobileStorageMigration({ identity: TEST_IDENTITY });
    expect(res.status).toBe("migrated");
    expect(res.dropReplicaZoneTriggered).toBe(false);
    expect(existsSync(fileDbPath(fixture.v4DbName))).toBe(true);
    expect(readKvString(MOBILE_KV_KEYS.storageMigrationV3ToV4)).not.toBeNull();

    const idempotent = await runMobileStorageMigration({ identity: TEST_IDENTITY });
    expect(idempotent.status).toBe("already_completed");
    expect(idempotent.dropReplicaZoneTriggered).toBe(false);
  });

  test("scans 32-hex, 24-hex, and default inkade-mobile-sync.db legacy candidates (DEC-3)", () => {
    const scan = scanMobileLegacyNamespaceCandidates(TEST_IDENTITY, 3, 4);
    const expected32Instance = computeSyncNamespaceId(
      "srv_mobile_mig_1",
      TEST_IDENTITY.workspaceId,
      TEST_IDENTITY.principalId,
      3,
    );
    const expected32Origin = computeSyncNamespaceId(
      TEST_IDENTITY.serverOrigin,
      TEST_IDENTITY.workspaceId,
      TEST_IDENTITY.principalId,
      3,
    );
    const expected24 = computeSyncNamespace({
      serverOrigin: TEST_IDENTITY.serverOrigin,
      serverInstanceId: TEST_IDENTITY.serverInstanceId,
      workspaceId: asWorkspaceId(TEST_IDENTITY.workspaceId),
      principalId: TEST_IDENTITY.principalId,
      storageVersion: 3,
    });
    expect(scan.v3Hex32Candidates).toContain(expected32Instance);
    expect(scan.v3Hex32Candidates).toContain(expected32Origin);
    expect(scan.v3Hex24Candidates).toContain(expected24);
    expect(scan.candidateDbNames).toContain(resolveMobileSyncDbName(expected32Instance));
    expect(scan.candidateDbNames).toContain(resolveMobileSyncDbName(expected24));
    expect(scan.candidateDbNames).toContain(DEFAULT_MOBILE_SYNC_DB_NAME);
    expect(scan.targetDbName).toMatch(/^inkade-sync-[A-Za-z0-9_-]+\.db$/);
  });

  test("executes all 6 stages atomically while migrating a 32-hex v3 DB without DROP_REPLICA_ZONE_SQL or KV/audio loss", async () => {
    const v3Hex32 = computeSyncNamespaceId(
      TEST_IDENTITY.serverInstanceId ?? TEST_IDENTITY.serverOrigin,
      TEST_IDENTITY.workspaceId,
      TEST_IDENTITY.principalId,
      3,
    );
    const fixture = await seedLegacyV3Fixture(v3Hex32);
    const sqlLog: { dbName: string; sql: string }[] = [];
    const v3ContractHolder: { value: string | null } = { value: null };
    const observedPhases: string[] = [];

    activeFileHooks = {
      onSql: (dbName, sql) => {
        sqlLog.push({ dbName, sql });
      },
    };

    const result = await runMobileStorageMigration({
      identity: TEST_IDENTITY,
      fromStorageVersion: 3,
      toStorageVersion: 4,
      verifyVoiceFileExists: (uri) => existsSync(uri),
      onStageEvent: (stage, record) => {
        observedPhases.push(`${stage}:${record?.phase ?? "none"}`);
        if (stage === "stage5_verify") {
          v3ContractHolder.value = readDbMetaContract(fixture.v3DbName);
        }
      },
    });

    expect(result.status).toBe("migrated");
    expect(result.fromDbName).toBe(fixture.v3DbName);
    expect(result.toDbName).toBe(fixture.v4DbName);
    expect(result.dropReplicaZoneTriggered).toBe(false);
    expect(result.record).not.toBeNull();
    expect(result.record?.schemaVersion).toBe(STORAGE_MIGRATION_RECORD_SCHEMA_VERSION);
    expect(result.record?.surface).toBe("mobile");
    expect(result.record?.phase).toBe("completed");
    expect(result.record?.committedAt).not.toBeNull();
    expect(result.record?.completedAt).not.toBeNull();
    expect(isStorageMigrationTerminalComplete(result.record!)).toBe(true);
    expect(result.record?.clientIdHash).toBe(sha256Hex(fixture.clientId));
    expect(result.record?.counts).toEqual({
      outbox: 1,
      deadLetters: 1,
      pendingBlobs: 1,
      aliases: 1,
      drafts: 3,
    });

    // Checkpoint ran on v3 and zero DROP_REPLICA_ZONE SQL ran anywhere.
    expect(
      sqlLog.some(
        (entry) =>
          entry.dbName === fixture.v3DbName &&
          entry.sql.toUpperCase().includes("WAL_CHECKPOINT(TRUNCATE)"),
      ),
    ).toBe(true);
    expect(
      sqlLog.some((entry) =>
        /DROP\s+TABLE\s+IF\s+EXISTS\s+LOCAL_REPLICA_(?:ENTITIES|META|FTS|FTS_ROWID_MAP|PROPERTY_INDEX|TAGS)\b/i.test(
          entry.sql,
        ),
      ),
    ).toBe(false);

    // v3 contract was never mutated prior to deletion; v4 received the new contract.
    expect(v3ContractHolder.value).toBe(`3:${ENTITY_TYPE_MANIFEST_HASH}`);
    expect(readDbMetaContract(fixture.v4DbName)).toBe(`4:${ENTITY_TYPE_MANIFEST_HASH}`);

    // v3 deleted physically only after Stage 5 verification; v4 holds every outbox table intact.
    expect(existsSync(fileDbPath(fixture.v3DbName))).toBe(false);
    expect(existsSync(fileDbPath(fixture.v4DbName))).toBe(true);
    expect(readDbTableCount(fixture.v4DbName, "local_outbox_mutations")).toBe(1);
    expect(readDbTableCount(fixture.v4DbName, "local_dead_letters")).toBe(1);
    expect(readDbTableCount(fixture.v4DbName, "local_pending_blobs")).toBe(1);
    expect(readDbTableCount(fixture.v4DbName, "local_client_aliases")).toBe(1);
    expect(readDbTableCount(fixture.v4DbName, "local_merge_reviews")).toBe(1);
    expect(readDbTableCount(fixture.v4DbName, "local_sync_diagnostics")).toBe(1);
    expect(readDbTableCount(fixture.v4DbName, "local_rpc_dedup")).toBe(1);

    const v4Db = new Database(fileDbPath(fixture.v4DbName), { readonly: true });
    try {
      const mutRow = v4Db
        .query("SELECT mutation_id, client_id, client_seq FROM local_outbox_mutations")
        .get() as { mutation_id: string; client_id: string; client_seq: number };
      expect(mutRow).toEqual({
        mutation_id: "mut_v3_1",
        client_id: fixture.clientId,
        client_seq: 5,
      });
      const blobRow = v4Db
        .query("SELECT sha256, bytes_blob FROM local_pending_blobs WHERE attachment_id = ?")
        .get("att_mig_1") as { sha256: string; bytes_blob: Uint8Array };
      expect(blobRow.sha256).toBe(fixture.blobSha256);
      expect(sha256Hex(new Uint8Array(blobRow.bytes_blob))).toBe(fixture.blobSha256);
    } finally {
      v4Db.close();
    }

    // Registry DB and known namespaces KV include v4.
    const knownKv = JSON.parse(readKvString(MOBILE_KV_KEYS.syncKnownNamespaces) ?? "[]") as string[];
    expect(knownKv).toContain(fixture.v4DbName);
    const regDb = new Database(fileDbPath(MOBILE_SYNC_REGISTRY_DB_NAME), { readonly: true });
    try {
      const regRow = regDb
        .query("SELECT db_name FROM known_sync_namespaces WHERE db_name = ?")
        .get(fixture.v4DbName) as { db_name?: string } | null;
      expect(regRow?.db_name).toBe(fixture.v4DbName);
    } finally {
      regDb.close();
    }

    // Global/user KV, audio file, corrupt draft, and isolated draft remain completely intact.
    expect(existsSync(fixture.voiceFilePath)).toBe(true);
    expect(Array.from(await Bun.file(fixture.voiceFilePath).bytes())).toEqual([1, 2, 3, 4, 5]);
    expect(readKvString(fixture.corruptDraftKey)).toBe(fixture.corruptDraftRaw);
    expect(readKvString(fixture.validDraftKey)).toBe(fixture.validDraftRaw);
    expect(readKvString(fixture.isolatedDraftKey)).toBe(fixture.isolatedDraftRaw);
    expect(readKvString(MOBILE_KV_KEYS.credentials)).not.toBeNull();
    expect(readKvString(MOBILE_KV_KEYS.whoamiCache)).not.toBeNull();
    expect(readKvString(MOBILE_KV_KEYS.sessionGenerationFence)).not.toBeNull();

    expect(observedPhases.some((p) => p.endsWith(":committed"))).toBe(true);
    expect(observedPhases.some((p) => p.endsWith(":verified"))).toBe(true);
    expect(observedPhases.some((p) => p.endsWith(":completed"))).toBe(true);
    const persisted = parseStorageMigrationRecord(readKvString(MOBILE_KV_KEYS.storageMigrationV3ToV4));
    expect(persisted?.ok).toBe(true);
  });

  test("fails closed in Stage 1 on corrupt generation fence and corrupt migration record without deleting raw KV", async () => {
    await seedLegacyV3Fixture();
    const corruptFence = "{bad-fence-json";
    writeKvString(MOBILE_KV_KEYS.sessionGenerationFence, corruptFence);

    const fenceErr = await expectRejected(
      runMobileStorageMigration({
        identity: TEST_IDENTITY,
        fromStorageVersion: 3,
        toStorageVersion: 4,
      }),
    );
    expect(fenceErr).toMatchObject({ code: "CORRUPT_GENERATION_FENCE" });
    expect(readKvString(MOBILE_KV_KEYS.sessionGenerationFence)).toBe(corruptFence);

    removeKvKey(MOBILE_KV_KEYS.sessionGenerationFence);
    const corruptRecord = '{"schemaVersion":99,"surface":"mobile"}';
    writeKvString(MOBILE_KV_KEYS.storageMigrationV3ToV4, corruptRecord);

    const recordErr = await expectRejected(
      runMobileStorageMigration({
        identity: TEST_IDENTITY,
        fromStorageVersion: 3,
        toStorageVersion: 4,
      }),
    );
    expect(recordErr).toMatchObject({ code: "CORRUPT_MIGRATION_RECORD" });
    expect(readKvString(MOBILE_KV_KEYS.storageMigrationV3ToV4)).toBe(corruptRecord);
    expect(readMobileStorageMigrationRecord().status).toBe("corrupt");
  });

  test("fault #1 (pre-commit crashes in stages 2, 3, and 4-before-record): rolls back to intact v3 and cleans partial v4", async () => {
    const preCommitPoints: readonly MobileStorageMigrationFaultPoint[] = [
      "stage2_copy_outbox",
      "stage2_copy_blobs",
      "stage3_reconcile",
      "stage4_before_record_write",
    ];
    for (const point of preCommitPoints) {
      closeAllTrackedFileDbs();
      clearAllTestKv();
      resetMobileSqliteHandleRegistryForTesting();
      resetMobileStorageMigrationStateForTesting();
      if (existsSync(tempDir)) rmSync(tempDir, { recursive: true, force: true });
      tempDir = mkdtempSync(join(tmpdir(), "inkade-mobile-mig-pre-"));

      const fixture = await seedLegacyV3Fixture();
      const preCommitErr = await expectRejected(
        runMobileStorageMigration({
          identity: TEST_IDENTITY,
          fromStorageVersion: 3,
          toStorageVersion: 4,
          faultInjector: (hit) => {
            if (hit === point) throw new Error(`Simulated crash at ${point}`);
          },
        }),
      );
      expect(preCommitErr).toBeInstanceOf(MobileStorageMigrationError);

      simulateColdRestart();
      const rollback = await rollbackIncompleteMobileStorageMigration();
      expect(rollback.cleanedTargetDbName).toBeNull(); // Already cleaned on abort
      expect(existsSync(fileDbPath(fixture.v4DbName))).toBe(false);
      expect(existsSync(fileDbPath(fixture.v3DbName))).toBe(true);
      expect(readDbTableCount(fixture.v3DbName, "local_outbox_mutations")).toBe(1);
      expect(readDbTableCount(fixture.v3DbName, "local_pending_blobs")).toBe(1);
      expect(readDbMetaContract(fixture.v3DbName)).toBe(`3:${ENTITY_TYPE_MANIFEST_HASH}`);
      expect(existsSync(fixture.voiceFilePath)).toBe(true);
      expect(readKvString(fixture.corruptDraftKey)).toBe(fixture.corruptDraftRaw);

      // Retrying after rollback succeeds cleanly from intact v3.
      const retry = await runMobileStorageMigration({
        identity: TEST_IDENTITY,
        fromStorageVersion: 3,
        toStorageVersion: 4,
      });
      expect(retry.status).toBe("migrated");
      expect(existsSync(fileDbPath(fixture.v4DbName))).toBe(true);
      expect(existsSync(fileDbPath(fixture.v3DbName))).toBe(false);
    }
  });

  test("fault #1 (post-commit crashes in stage 4-after-record and stage 6): resumes forward via shouldResumeStorageMigrationForward", async () => {
    const fixture = await seedLegacyV3Fixture();

    const afterCommitErr = await expectRejected(
      runMobileStorageMigration({
        identity: TEST_IDENTITY,
        fromStorageVersion: 3,
        toStorageVersion: 4,
        faultInjector: (point) => {
          if (point === "stage4_after_record_write") {
            throw new Error("Simulated crash right after committing record");
          }
        },
      }),
    );
    expect(afterCommitErr).toBeInstanceOf(Error);
    expect((afterCommitErr as Error).message).toContain("committing record");

    simulateColdRestart();
    const afterCommitCrash = readMobileStorageMigrationRecord();
    expect(afterCommitCrash.status).toBe("ok");
    if (afterCommitCrash.status !== "ok") throw new Error("expected ok record");
    expect(afterCommitCrash.record.phase).toBe("committed");
    expect(shouldResumeStorageMigrationForward(afterCommitCrash.record)).toBe(true);
    expect(existsSync(fileDbPath(fixture.v3DbName))).toBe(true);
    expect(existsSync(fileDbPath(fixture.v4DbName))).toBe(true);

    // Even before local storage version constant is bumped, resume runs forward from Stage 5.
    const resumed = await runMobileStorageMigration({
      identity: TEST_IDENTITY,
      fromStorageVersion: 3,
      toStorageVersion: 3,
    });
    expect(resumed.status).toBe("resumed_completed");
    expect(resumed.record?.phase).toBe("completed");
    expect(existsSync(fileDbPath(fixture.v3DbName))).toBe(false);
    expect(existsSync(fileDbPath(fixture.v4DbName))).toBe(true);
    expect(readDbMetaContract(fixture.v4DbName)).toBe(`4:${ENTITY_TYPE_MANIFEST_HASH}`);

    // Stage 6 mid-cleanup crash after phase="verified".
    closeAllTrackedFileDbs();
    clearAllTestKv();
    resetMobileSqliteHandleRegistryForTesting();
    resetMobileStorageMigrationStateForTesting();
    if (existsSync(tempDir)) rmSync(tempDir, { recursive: true, force: true });
    tempDir = mkdtempSync(join(tmpdir(), "inkade-mobile-mig-s6-"));
    const fixture2 = await seedLegacyV3Fixture();
    let deleteAttempts = 0;

    const stage6Err = await expectRejected(
      runMobileStorageMigration({
        identity: TEST_IDENTITY,
        fromStorageVersion: 3,
        toStorageVersion: 4,
        faultInjector: (point) => {
          if (point === "stage6_during_cleanup" && deleteAttempts === 0) {
            deleteAttempts += 1;
            throw new Error("Simulated crash during Stage 6 cleanup");
          }
        },
      }),
    );
    expect(stage6Err).toBeInstanceOf(Error);
    expect((stage6Err as Error).message).toContain("Stage 6");

    simulateColdRestart();
    const verifiedRec = readMobileStorageMigrationRecord();
    expect(verifiedRec.status).toBe("ok");
    if (verifiedRec.status !== "ok") throw new Error("expected ok record");
    expect(verifiedRec.record.phase).toBe("verified");
    expect(shouldResumeStorageMigrationForward(verifiedRec.record)).toBe(true);

    const resumedStage6 = await runMobileStorageMigration({
      identity: TEST_IDENTITY,
      fromStorageVersion: 3,
      toStorageVersion: 4,
    });
    expect(resumedStage6.status).toBe("resumed_completed");
    expect(resumedStage6.record?.phase).toBe("completed");
    expect(existsSync(fileDbPath(fixture2.v3DbName))).toBe(false);
    expect(existsSync(fileDbPath(fixture2.v4DbName))).toBe(true);
  });

  test("fault #2 (disk full ENOSPC / SQLITE_FULL): aborts cleanly, deletes partial v4, preserves v3, voice files, and corrupt drafts", async () => {
    const fixture = await seedLegacyV3Fixture();
    activeFileHooks = {
      beforeQuery: (dbName, sql) => {
        if (
          dbName === fixture.v4DbName &&
          /INSERT\s+INTO\s+"?local_pending_blobs"?/i.test(sql)
        ) {
          const err = Object.assign(new Error("SQLITE_FULL: database or disk is full"), {
            code: "SQLITE_FULL",
          });
          throw err;
        }
      },
    };

    const sqliteFullErr = await expectRejected(
      runMobileStorageMigration({
        identity: TEST_IDENTITY,
        fromStorageVersion: 3,
        toStorageVersion: 4,
      }),
    );
    expect(sqliteFullErr).toMatchObject({ code: "DISK_FULL", recoverable: true });

    expect(existsSync(fileDbPath(fixture.v4DbName))).toBe(false);
    expect(existsSync(fileDbPath(fixture.v3DbName))).toBe(true);
    expect(readDbTableCount(fixture.v3DbName, "local_outbox_mutations")).toBe(1);
    expect(readDbTableCount(fixture.v3DbName, "local_pending_blobs")).toBe(1);
    expect(existsSync(fixture.voiceFilePath)).toBe(true);
    expect(readKvString(fixture.corruptDraftKey)).toBe(fixture.corruptDraftRaw);

    // Also verify KV ENOSPC during migration record write leaves v3 & voice files untouched.
    activeFileHooks = {};
    const failingKv: MobileStorageMigrationKvAdapter = {
      read: readKvString,
      writeStrict: (key, value) => {
        if (key === MOBILE_KV_KEYS.storageMigrationV3ToV4) {
          throw Object.assign(new Error("ENOSPC: no space left on device"), { code: "ENOSPC" });
        }
        writeKvStringStrict(key, value);
      },
      remove: removeKvKey,
      listKeys: listKvKeys,
    };
    const kvFullErr = await expectRejected(
      runMobileStorageMigration({
        identity: TEST_IDENTITY,
        fromStorageVersion: 3,
        toStorageVersion: 4,
        kv: failingKv,
      }),
    );
    expect(kvFullErr).toMatchObject({ code: "DISK_FULL", recoverable: true });
    expect(existsSync(fileDbPath(fixture.v4DbName))).toBe(false);
    expect(existsSync(fileDbPath(fixture.v3DbName))).toBe(true);
    expect(existsSync(fixture.voiceFilePath)).toBe(true);
    expect(readKvString(fixture.corruptDraftKey)).toBe(fixture.corruptDraftRaw);
  });

  test("fault #3 (double cold-start race): serializes concurrent migrations with single-writer mutex and preserves clientId", async () => {
    const fixture = await seedLegacyV3Fixture();
    let stage2Entries = 0;

    const [r1, r2] = await Promise.all([
      runMobileStorageMigration({
        identity: TEST_IDENTITY,
        fromStorageVersion: 3,
        toStorageVersion: 4,
        onStageEvent: (stage) => {
          if (stage === "stage2_copy") stage2Entries += 1;
        },
        faultInjector: async (point) => {
          if (point === "stage2_copy_outbox") {
            await new Promise((resolve) => setTimeout(resolve, 25));
          }
        },
      }),
      runMobileStorageMigration({
        identity: TEST_IDENTITY,
        fromStorageVersion: 3,
        toStorageVersion: 4,
        onStageEvent: (stage) => {
          if (stage === "stage2_copy") stage2Entries += 1;
        },
      }),
    ]);

    expect(stage2Entries).toBe(1);
    const statuses = [r1.status, r2.status].sort();
    expect(statuses).toEqual(["already_completed", "migrated"]);
    expect(r1.toDbName).toBe(fixture.v4DbName);
    expect(r2.toDbName).toBe(fixture.v4DbName);
    expect(r1.record?.clientIdHash).toBe(sha256Hex(fixture.clientId));
    expect(r2.record?.clientIdHash).toBe(sha256Hex(fixture.clientId));

    const v4Db = new Database(fileDbPath(fixture.v4DbName), { readonly: true });
    try {
      const metaClient = v4Db
        .query("SELECT value_text FROM local_outbox_meta WHERE key = 'client_id'")
        .get() as { value_text: string };
      expect(metaClient.value_text).toBe(fixture.clientId);
      expect(readDbTableCount(fixture.v4DbName, "local_outbox_mutations")).toBe(1);
    } finally {
      v4Db.close();
    }
  });

  test("fault #4 (stale writer): rejects delayed writes from pre-commit nativePathGeneration without polluting v3 or v4", async () => {
    const fixture = await seedLegacyV3Fixture();
    const staleStores = await getSharedMobileSyncStores(fixture.v3Namespace);
    const genBefore = getMobileNativePathGeneration();
    let staleWriteError: unknown = null;
    let staleMetaWriteError: unknown = null;
    let v3CountAtStage5 = -1;

    await runMobileStorageMigration({
      identity: TEST_IDENTITY,
      fromStorageVersion: 3,
      toStorageVersion: 4,
      faultInjector: async (point) => {
        if (point === "stage5_verify") {
          try {
            await staleStores.executor.run(
              "INSERT INTO local_outbox_meta (key, value_text) VALUES (?, ?)",
              ["stale_key", "should_fail"],
            );
          } catch (err) {
            staleMetaWriteError = err;
          }
          try {
            await staleStores.outboxStore.enqueue({
              mutationId: "mut_stale_writer",
              clientId: "cli_stale",
              clientSeq: 99,
              partitionKey: "doc:stale",
              dependsOn: [],
              op: {
                op: "object.patch",
                entityType: "document",
                entityId: asDocumentId("doc_stale"),
                patch: { title: "Stale Write" },
              },
              status: "pending",
              retryCount: 0,
              nextRetryAt: 0,
              createdAt: "2026-12-20T01:00:00.000Z",
              updatedAt: "2026-12-20T01:00:00.000Z",
              groupId: null,
              derivedFromMutationId: null,
              sentContentSnapshot: null,
              lastErrorCode: null,
              lastErrorMessage: null,
              conflictDetail: null,
            });
          } catch (err) {
            staleWriteError = err;
          }
          v3CountAtStage5 = readDbTableCount(fixture.v3DbName, "local_outbox_mutations");
        }
      },
    });

    expect(getMobileNativePathGeneration()).toBeGreaterThan(genBefore);
    expect(staleMetaWriteError).not.toBeNull();
    expect(staleWriteError).not.toBeNull();
    expect(v3CountAtStage5).toBe(1);
    expect(readDbTableCount(fixture.v4DbName, "local_outbox_mutations")).toBe(1);

    // Reopening the retired v3 namespace directly after completion also fails closed.
    const reopenErr = await expectRejected(getSharedMobileSyncStores(fixture.v3Namespace));
    expect(reopenErr).toBeInstanceOf(Error);
    expect((reopenErr as Error).message).toMatch(/stale|migrated|closed/i);

    // OfflineSyncController also refuses to open/write against the retired v3 namespace.
    const ctrl = createOfflineSyncController({
      getStores: () => Promise.resolve(staleStores),
      getConnection: () => ({
        status: "connected",
        baseUrl: TEST_IDENTITY.serverOrigin,
        authMode: "token",
        token: "tok_keep",
        whoami: createOfflineFallbackWhoami("token", TEST_IDENTITY.workspaceId),
      }),
      createTransport: () => {
        throw new Error("Transport must never be called for a stale migrated namespace");
      },
      setSyncState: () => undefined,
    });
    const ctrlErr = await expectRejected(ctrl.flushOfflineQueueNow(false));
    expect(ctrlErr).toBeInstanceOf(Error);
    expect((ctrlErr as Error).message).toMatch(/stale|migrated|closed/i);
  });

  test("purgeMobileUserKvData preserves the storageMigrationV3ToV4 record key", () => {
    const serialized = JSON.stringify({
      schemaVersion: STORAGE_MIGRATION_RECORD_SCHEMA_VERSION,
      surface: "mobile",
      fromStorageVersion: 3,
      toStorageVersion: 4,
      fromNamespace: "v3_ns",
      toNamespace: "v4_ns",
      phase: "committed",
      startedAt: "2026-12-20T00:00:00.000Z",
      updatedAt: "2026-12-20T00:00:00.000Z",
      committedAt: "2026-12-20T00:00:00.000Z",
      completedAt: null,
      checksums: {},
      counts: { outbox: 0, deadLetters: 0, pendingBlobs: 0, aliases: 0, drafts: 0 },
      clientIdHash: null,
      lastError: null,
    });
    writeKvString(MOBILE_KV_KEYS.storageMigrationV3ToV4, serialized);
    purgeMobileUserKvData();
    expect(readKvString(MOBILE_KV_KEYS.storageMigrationV3ToV4)).toBe(serialized);
  });

  test("F7: cleans up pre-commit crash partial v4 DB on restart, fails on missing voice file, and inspects v3 without DROP_REPLICA_ZONE_SQL", async () => {
    const fixture = await seedLegacyV3Fixture();
    // 1. Missing voice queue file must throw RECONCILIATION_FAILED instead of ignoring verifyExists return value.
    const voiceErr = await expectRejected(
      runMobileStorageMigration({
        identity: TEST_IDENTITY,
        fromStorageVersion: 3,
        toStorageVersion: 4,
        verifyVoiceFileExists: () => false,
      }),
    );
    expect(voiceErr).toBeInstanceOf(MobileStorageMigrationError);
    expect((voiceErr as MobileStorageMigrationError).code).toBe("RECONCILIATION_FAILED");
    expect(existsSync(fileDbPath(fixture.v3DbName))).toBe(true);
    expect(readDbMetaContract(fixture.v3DbName)).toBe(`3:${ENTITY_TYPE_MANIFEST_HASH}`);

    // 2. Simulate SIGKILL mid-copy leaving partial v4 DB + 'copying' record; next run must clean it up first.
    const {
      inspectSingleMobileSyncNamespace,
      openRawMobileSqliteExecutor,
      recordKnownMobileSyncDb,
    } = await import("./sync-sqlite-store.ts");
    const rawTarget = await openRawMobileSqliteExecutor(fixture.v4DbName);
    await rawTarget.executor.exec("CREATE TABLE IF NOT EXISTS partial_junk (id TEXT);");
    await rawTarget.close();
    await recordKnownMobileSyncDb(fixture.v4DbName);
    writeKvString(
      MOBILE_KV_KEYS.storageMigrationV3ToV4,
      JSON.stringify({
        schemaVersion: STORAGE_MIGRATION_RECORD_SCHEMA_VERSION,
        surface: "mobile",
        fromStorageVersion: 3,
        toStorageVersion: 4,
        fromNamespace: fixture.v3Namespace,
        toNamespace: fixture.v4Namespace,
        phase: "copying",
        startedAt: "2026-12-20T00:00:00.000Z",
        updatedAt: "2026-12-20T00:00:00.000Z",
        committedAt: null,
        completedAt: null,
        checksums: {},
        counts: { outbox: 0, deadLetters: 0, pendingBlobs: 0, aliases: 0, drafts: 0 },
        clientIdHash: null,
        lastError: null,
      }),
    );
    const noopCleanup = await runMobileStorageMigration({
      identity: TEST_IDENTITY,
      fromStorageVersion: 3,
      toStorageVersion: 3,
    });
    expect(noopCleanup.status).toBe("noop");
    expect(readMobileStorageMigrationRecord().status).toBe("missing");
    expect(existsSync(fileDbPath(fixture.v4DbName))).toBe(false);

    // 3. Inspecting an inactive v3 DB must not overwrite its contract or drop its replica zone.
    const counts = await inspectSingleMobileSyncNamespace(fixture.v3DbName);
    expect(counts.pending).toBe(1);
    expect(readDbMetaContract(fixture.v3DbName)).toBe(`3:${ENTITY_TYPE_MANIFEST_HASH}`);
  });
});
