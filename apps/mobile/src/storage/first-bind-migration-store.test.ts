import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import type { SqliteExecutor } from "@inkade/sync-engine/sqlite-adapter";
import {
  installExpoSqliteMock,
  resetMockSqliteDbs,
} from "../test-utils/rn-module-mocks.ts";
import { createLocalVaultId } from "./local-vault-id.ts";
import { openFirstBindMigrationStore } from "./first-bind-migration-store.ts";

function makeMemoryExecutor(db: Database, seenSql?: string[]): SqliteExecutor {
  type SqlBindings = Parameters<ReturnType<Database["prepare"]>["run"]>;
  return {
    exec: (sql) => {
      seenSql?.push(sql);
      db.exec(sql);
      return Promise.resolve();
    },
    run: (sql, params = []) => {
      seenSql?.push(sql);
      const info = db.prepare(sql).run(...(params as SqlBindings));
      return Promise.resolve({ changes: info.changes, lastInsertRowid: Number(info.lastInsertRowid) });
    },
    get: <T>(sql: string, params: readonly unknown[] = []) => {
      seenSql?.push(sql);
      return Promise.resolve((db.prepare(sql).get(...(params as SqlBindings)) as T | undefined) ?? null);
    },
    all: <T>(sql: string, params: readonly unknown[] = []) => {
      seenSql?.push(sql);
      return Promise.resolve(db.prepare(sql).all(...(params as SqlBindings)) as T[]);
    },
  };
}

describe("first-bind-migration-store", () => {
  test("migrates legacy companion DB without bound_at idempotently and round-trips bound/in_flight states", async () => {
    const db = new Database(":memory:");
    const vaultId = createLocalVaultId();
    try {
      db.exec(`
        CREATE TABLE migration_blob_map (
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
      `);
      const executor = makeMemoryExecutor(db);
      const store1 = await openFirstBindMigrationStore(vaultId, { executor });
      await store1.upsertBlobMap({
        runId: "run_1",
        localBlobId: "att_1",
        sha256: "a".repeat(64),
        byteSize: 42,
        remoteBlobId: "att_r_1",
        status: "bound",
        lastError: null,
        boundAt: "2026-12-23T01:02:03.000Z",
        updatedAt: "2026-12-23T01:02:03.000Z",
      });
      await store1.upsertEntityMap({
        runId: "run_1",
        entityType: "document",
        localId: "doc_1",
        remoteId: "",
        idempotencyKey: "mig:run_1:document:doc_1",
        status: "in_flight",
      });
      await store1.close();

      // Opening a second time is idempotent (does not fail on existing bound_at column).
      const store2 = await openFirstBindMigrationStore(vaultId, { executor });
      const blobRow = await store2.getBlobMap("run_1", "att_1");
      expect(blobRow?.status).toBe("bound");
      expect(blobRow?.boundAt).toBe("2026-12-23T01:02:03.000Z");
      const entityRow = await store2.getEntityMap("run_1", "document", "doc_1");
      expect(entityRow?.status).toBe("in_flight");
      expect(entityRow?.remoteId).toBe("");
      await store2.close();
    } finally {
      db.close();
    }
  });

  test("validates rows strictly at runtime instead of blind casts", async () => {
    const db = new Database(":memory:");
    const vaultId = createLocalVaultId();
    try {
      const store = await openFirstBindMigrationStore(vaultId, {
        executor: makeMemoryExecutor(db),
      });

      const expectRejectedMessage = async (promise: Promise<unknown>, substr: string) => {
        let message = "";
        try {
          await promise;
        } catch (err) {
          message = err instanceof Error ? err.message : String(err);
        }
        expect(message).toContain(substr);
      };

      db.prepare(
        `INSERT INTO migration_runs (
          run_id, source_vault_id, target_origin, target_server_instance_id,
          target_workspace_id, target_principal_key, phase, resume_from_phase,
          backup_zip_path, backup_sha256, non_empty_decision, error_code, error_message, updated_at
        ) VALUES ('r_bad_vault', 'not-a-vault-id', 'https://a.test', NULL, 'ws_1', 'token:t', 'preflight', NULL, NULL, NULL, NULL, NULL, NULL, '2026-12-23T00:00:00.000Z')`,
      ).run();
      await expectRejectedMessage(store.getRun("r_bad_vault"), "invalid source_vault_id");

      db.prepare(
        `INSERT INTO migration_runs (
          run_id, source_vault_id, target_origin, target_server_instance_id,
          target_workspace_id, target_principal_key, phase, resume_from_phase,
          backup_zip_path, backup_sha256, non_empty_decision, error_code, error_message, updated_at
        ) VALUES ('r_bad_phase', ?, 'https://a.test', NULL, 'ws_1', 'token:t', 'bogus', NULL, NULL, NULL, NULL, NULL, NULL, '2026-12-23T00:00:00.000Z')`,
      ).run(vaultId);
      await expectRejectedMessage(store.getRun("r_bad_phase"), "invalid phase");

      db.prepare(
        `INSERT INTO migration_blob_map (
          run_id, local_blob_id, sha256, byte_size, remote_blob_id, status, last_error, bound_at, updated_at
        ) VALUES ('r1', 'b_missing_remote', 'abc', 10, NULL, 'bound', NULL, NULL, '2026-12-23T00:00:00.000Z')`,
      ).run();
      await expectRejectedMessage(store.getBlobMap("r1", "b_missing_remote"), "remote_blob_id");

      db.prepare(
        `INSERT INTO migration_blob_map (
          run_id, local_blob_id, sha256, byte_size, remote_blob_id, status, last_error, bound_at, updated_at
        ) VALUES ('r1', 'b_neg_size', 'abc', -5, NULL, 'in_flight', NULL, NULL, '2026-12-23T00:00:00.000Z')`,
      ).run();
      await expectRejectedMessage(store.getBlobMap("r1", "b_neg_size"), "byte_size");

      db.prepare(
        `INSERT INTO migration_entity_map (
          run_id, entity_type, local_id, remote_id, idempotency_key, status
        ) VALUES ('r1', 'document', 'd_empty', '', 'mig:r1:document:d_empty', 'committed')`,
      ).run();
      await expectRejectedMessage(store.getEntityMap("r1", "document", "d_empty"), "remote_id");

      await store.close();
    } finally {
      db.close();
    }
  });

  test("applies mobile SQLite pragmas when opening via expo-sqlite", async () => {
    const seenSql: string[] = [];
    const vaultId = createLocalVaultId();
    installExpoSqliteMock({
      onSql: (_dbName, sql) => {
        seenSql.push(sql);
      },
    });
    try {
      const store = await openFirstBindMigrationStore(vaultId);
      expect(seenSql.some((s) => /PRAGMA busy_timeout/i.test(s))).toBe(true);
      expect(seenSql.some((s) => /PRAGMA foreign_keys/i.test(s))).toBe(true);
      expect(seenSql.some((s) => /PRAGMA wal_autocheckpoint/i.test(s))).toBe(true);
      await store.close();
    } finally {
      resetMockSqliteDbs();
      installExpoSqliteMock();
    }
  });
});
