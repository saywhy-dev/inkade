import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { asDocumentId, sha256Hex } from "@inkade/core";
import {
  createLocalVaultSession,
  deriveMobileSessionMode,
} from "../api/local-vault-session.ts";
import {
  readReplicaDocument,
} from "@inkade/client-runtime";
import {
  assertLocalOnlyCapabilityAllowed,
  isLocalOnlyRestrictedCapability,
  isMobileLocalVaultEnabled,
  LocalOnlyCapabilityError,
  MOBILE_LOCAL_VAULT_ENABLED,
  setMobileLocalVaultEnabledForTesting,
} from "../shell/local-vault-flag.ts";
import {
  ensureRnModuleMocks,
  installExpoSqliteMock,
  resetMockSqliteDbs,
} from "../test-utils/rn-module-mocks.ts";
import { MOBILE_KV_KEYS } from "./keys.ts";
import { removeKvKey, writeKvString } from "./kv.ts";
import {
  LocalVaultBlobIntegrityError,
  LocalVaultBlobStore,
  type LocalVaultFileSystem,
} from "./local-vault-blobs.ts";
import {
  createLocalVaultId,
  formatLocalVaultBlobStorageRef,
  isLocalVaultDbName,
  isLocalVaultId,
  parseLocalVaultBlobStorageRef,
  resolveLocalVaultDbName,
  resolveLocalVaultMigrationDbName,
  resolveLocalVaultPaths,
} from "./local-vault-id.ts";
import {
  clearFirstBindMigrationCheckpoint,
  readActiveSessionModeIntent,
  readFirstBindMigrationCheckpoint,
  readLocalVaultRegistry,
  registerLocalVault,
  updateLocalVaultStatus,
  writeActiveSessionModeIntent,
  writeFirstBindMigrationCheckpoint,
} from "./local-vault-registry.ts";
import {
  closeLocalVaultStore,
  LOCAL_VAULT_COMMIT_SEQ_META_KEY,
  LOCAL_VAULT_PROPERTY_INDEX_VERSION,
  LOCAL_VAULT_PROPERTY_INDEX_VERSION_META_KEY,
  LocalVaultReadOnlyError,
  openLocalVaultStore,
  resetLocalVaultHandleCacheForTesting,
} from "./local-vault-store.ts";
import {
  createExpoSqliteExecutor,
  listAccessibleMobileSyncDbNames,
  listPersistedKnownMobileSyncDbs,
  listPersistedMobileNamespaceSnapshots,
  MOBILE_SYNC_SCHEMA_CONTRACT_KEY,
  recordKnownMobileSyncDb,
  type ExpoSqliteBindValue,
  type ExpoSqliteDatabaseLike,
  type ExpoSqliteStatementTarget,
} from "./sync-sqlite-store.ts";

function openDiskSqliteExecutor(filePath: string): {
  readonly executor: ReturnType<typeof createExpoSqliteExecutor>;
  readonly close: () => void;
} {
  const db = new Database(filePath);
  const target: ExpoSqliteStatementTarget = {
    execAsync: (sql) => {
      db.exec(sql);
      return Promise.resolve();
    },
    runAsync: (sql, params: ExpoSqliteBindValue[]) => {
      const res = db.query(sql).run(...params);
      return Promise.resolve({ changes: res.changes, lastInsertRowId: Number(res.lastInsertRowid) });
    },
    getFirstAsync: <T>(sql: string, params: ExpoSqliteBindValue[]) =>
      Promise.resolve((db.query(sql).get(...params) as T | undefined) ?? null),
    getAllAsync: <T>(sql: string, params: ExpoSqliteBindValue[]) =>
      Promise.resolve(db.query(sql).all(...params) as T[]),
  };
  const wrapped: ExpoSqliteDatabaseLike = {
    ...target,
    databasePath: filePath,
    async withExclusiveTransactionAsync(task) {
      db.exec("BEGIN IMMEDIATE");
      try {
        await task(target);
        db.exec("COMMIT");
      } catch (err) {
        db.exec("ROLLBACK");
        throw err;
      }
    },
    closeAsync: () => {
      db.close();
      return Promise.resolve();
    },
  };
  return { executor: createExpoSqliteExecutor(wrapped), close: () => db.close() };
}

function createInMemoryVaultFs(): {
  readonly fs: LocalVaultFileSystem;
  readonly files: Map<string, Uint8Array>;
  corruptNextRead?: string | undefined;
} {
  const files = new Map<string, Uint8Array>();
  const state = {
    files,
    corruptNextRead: undefined as string | undefined,
    fs: {
      ensureDir: () => Promise.resolve(),
      writeBytes: (rel: string, bytes: Uint8Array) => {
        files.set(rel, bytes.slice());
        return Promise.resolve();
      },
      readBytes: (rel: string) => {
        if (state.corruptNextRead === rel) {
          state.corruptNextRead = undefined;
          return Promise.resolve(new Uint8Array([0xde, 0xad, 0xbe, 0xef]));
        }
        const existing = files.get(rel);
        return Promise.resolve(existing ? existing.slice() : null);
      },
      getSize: (rel: string) => {
        const existing = files.get(rel);
        return Promise.resolve(existing ? existing.byteLength : null);
      },
      exists: (rel: string) => Promise.resolve(files.has(rel)),
      rename: (from: string, to: string) => {
        const existing = files.get(from);
        if (!existing) {
          return Promise.reject(new Error(`ENOENT: ${from}`));
        }
        files.set(to, existing);
        files.delete(from);
        return Promise.resolve();
      },
      deleteFile: (rel: string) => {
        files.delete(rel);
        return Promise.resolve();
      },
      listFiles: (dir: string) => {
        const prefix = dir.endsWith("/") ? dir : `${dir}/`;
        const names: string[] = [];
        for (const key of files.keys()) {
          if (key.startsWith(prefix)) {
            const rest = key.slice(prefix.length);
            if (!rest.includes("/")) names.push(rest);
          }
        }
        return Promise.resolve(names);
      },
    },
  };
  return state;
}

describe("local vault persistence layer (S4.2 · K08)", () => {
  beforeAll(async () => {
    await ensureRnModuleMocks();
  });

  beforeEach(() => {
    installExpoSqliteMock();
    resetMockSqliteDbs();
    resetLocalVaultHandleCacheForTesting();
    setMobileLocalVaultEnabledForTesting(null);
    removeKvKey(MOBILE_KV_KEYS.localVaultRegistry);
    removeKvKey(MOBILE_KV_KEYS.activeSessionMode);
    removeKvKey(MOBILE_KV_KEYS.firstBindMigrationState);
    removeKvKey(MOBILE_KV_KEYS.syncKnownNamespaces);
  });

  afterEach(() => {
    resetLocalVaultHandleCacheForTesting();
    resetMockSqliteDbs();
    setMobileLocalVaultEnabledForTesting(null);
  });

  test("local vault IDs, DB names, paths, and blob refs are strictly disjoint from remote namespaces", () => {
    const id1 = createLocalVaultId(1_700_000_000_000);
    const id2 = createLocalVaultId(1_700_000_000_000);
    expect(isLocalVaultId(id1)).toBe(true);
    expect(isLocalVaultId(id2)).toBe(true);
    expect(id1).not.toBe(id2);
    expect(id1.length).toBe(38);
    expect(isLocalVaultId("default")).toBe(false);
    expect(isLocalVaultId("a1b2c3d4e5f6a1b2c3d4e5f6")).toBe(false);
    expect(isLocalVaultId(id1.toUpperCase())).toBe(false);

    const dbName = resolveLocalVaultDbName(id1);
    const migrationDbName = resolveLocalVaultMigrationDbName(id1);
    expect(dbName).toBe(`inkade-sync-${id1}.db`);
    expect(isLocalVaultDbName(dbName)).toBe(true);
    expect(isLocalVaultDbName(migrationDbName)).toBe(true);
    expect(isLocalVaultDbName("inkade-mobile-sync.db")).toBe(false);
    expect(isLocalVaultDbName("inkade-sync-0123456789abcdef01234567.db")).toBe(false);

    const paths = resolveLocalVaultPaths(id1);
    expect(paths.rootDir).toBe(`inkade-local-vaults/${id1}`);
    expect(paths.attachmentsDir).toBe(`inkade-local-vaults/${id1}/attachments`);
    expect(paths.tmpDir).toBe(`inkade-local-vaults/${id1}/tmp`);
    expect(paths.backupsDir).toBe(`inkade-local-vaults/${id1}/backups`);

    const sha = sha256Hex("hello blob");
    const ref = formatLocalVaultBlobStorageRef(id1, sha);
    expect(ref).toBe(`local-fs:inkade-local-vaults/${id1}/attachments/${sha}`);
    expect(parseLocalVaultBlobStorageRef(ref)).toEqual({
      vaultId: id1,
      sha256: sha,
      relativePath: `inkade-local-vaults/${id1}/attachments/${sha}`,
    });
    expect(parseLocalVaultBlobStorageRef("opfs:inkade-blobs/ns/att")).toBeNull();
  });

  test("registry, session mode intent, and checkpoint fail closed on corrupt JSON", () => {
    const vaultId = createLocalVaultId();
    expect(readLocalVaultRegistry()).toEqual({ status: "missing" });
    const reg = registerLocalVault(vaultId, { nowIso: "2026-12-23T00:00:00.000Z" });
    expect(reg.activeVaultId).toBe(vaultId);
    expect(reg.vaults[0]?.status).toBe("active");

    const updated = updateLocalVaultStatus(vaultId, "migrated_snapshot", {
      clearActiveIfMatches: true,
      nowIso: "2026-12-23T00:05:00.000Z",
    });
    expect(updated.activeVaultId).toBeNull();
    expect(updated.vaults[0]?.status).toBe("migrated_snapshot");

    writeActiveSessionModeIntent("local_only");
    expect(readActiveSessionModeIntent()).toBe("local_only");
    writeActiveSessionModeIntent("remote");
    expect(readActiveSessionModeIntent()).toBe("remote");

    writeFirstBindMigrationCheckpoint({
      version: 1,
      runId: "run_1",
      sourceVaultId: vaultId,
      phase: "preflight",
      binding: null,
      updatedAt: "2026-12-23T00:01:00.000Z",
    });
    expect(readFirstBindMigrationCheckpoint().status).toBe("ok");
    clearFirstBindMigrationCheckpoint();
    expect(readFirstBindMigrationCheckpoint().status).toBe("missing");

    writeKvString(MOBILE_KV_KEYS.localVaultRegistry, "{corrupt");
    expect(readLocalVaultRegistry().status).toBe("corrupt");
    expect(() => registerLocalVault(createLocalVaultId())).toThrow(/corrupt/i);

    writeKvString(MOBILE_KV_KEYS.firstBindMigrationState, "{\"version\":99}");
    expect(readFirstBindMigrationCheckpoint().status).toBe("corrupt");
    expect(() =>
      writeFirstBindMigrationCheckpoint({
        version: 1,
        runId: "run_2",
        sourceVaultId: vaultId,
        phase: "preflight",
        binding: null,
        updatedAt: "2026-12-23T00:02:00.000Z",
      }),
    ).toThrow(/corrupt/i);
  });

  test("local vault DBs are excluded from remote sync registry, purge lists, and D5 snapshots", async () => {
    const vaultId = createLocalVaultId();
    const dbName = resolveLocalVaultDbName(vaultId);
    await recordKnownMobileSyncDb(dbName);
    await recordKnownMobileSyncDb("inkade-sync-0123456789abcdef01234567.db");

    const known = await listPersistedKnownMobileSyncDbs();
    expect(known).not.toContain(dbName);
    expect(known).toContain("inkade-sync-0123456789abcdef01234567.db");

    const accessible = await listAccessibleMobileSyncDbNames([vaultId]);
    expect(accessible.all).not.toContain(dbName);

    // Even if a local vault DB name is forcibly injected into KV, snapshot scanner skips it.
    writeKvString(
      MOBILE_KV_KEYS.syncKnownNamespaces,
      JSON.stringify([dbName, "inkade-sync-0123456789abcdef01234567.db"]),
    );
    const snapshots = await listPersistedMobileNamespaceSnapshots("active_remote_ns");
    expect(snapshots.map((s) => s.namespace)).not.toContain(dbName);
  });

  test("local-only session performs full offline CRUD, incremental outline nodeId edits, FTS5 search, and survives restart", async () => {
    const vaultId = createLocalVaultId();
    const memFs = createInMemoryVaultFs();
    const invalidations: string[] = [];

    const tmpDir = mkdtempSync(join(tmpdir(), "inkade-lv-persist-"));
    const dbPath = join(tmpDir, resolveLocalVaultDbName(vaultId));
    const disk1 = openDiskSqliteExecutor(dbPath);
    const handle1 = await openLocalVaultStore(vaultId, { executor: disk1.executor });
    const session = await createLocalVaultSession({
      vaultId,
      storeHandle: handle1,
      blobFs: memFs.fs,
      invalidationSink: {
        invalidateQueries: () => {
          invalidations.push("invalidate");
          return Promise.resolve();
        },
      },
    });

    expect(session.mode).toBe("local_only");
    expect(session.principal.kind).toBe("local_vault");
    expect(session.principal.canWrite).toBe(true);

    await session.writer.upsertSpace({ id: "spc_notes", slug: "notes", name: "Notes" });
    await session.writer.upsertDocument({
      id: "doc_art_1",
      spaceId: "spc_notes",
      kind: "article",
      title: "Offline Quantum Draft",
      contentMarkdown: "Resilient airplane mode knowledge base entry.",
      tags: ["offline", "architecture"],
      properties: { priority: 2, reviewed: true },
    });
    await session.writer.upsertDailyNote({
      id: "doc_daily_1",
      spaceId: "spc_notes",
      dailyDate: "2026-12-23",
      contentMarkdown: "Daily reflection note.",
    });
    await session.writer.upsertDocument({
      id: "doc_out_1",
      spaceId: "spc_notes",
      kind: "outline",
      title: "Project Outline",
      contentMarkdown: "",
    });
    await session.writer.patchOutlineNodes("doc_out_1", [
      { op: "upsert", node: { id: "nod_keep_1", orderKey: "a0", contentMarkdown: "Stable root node" } },
      { op: "upsert", node: { id: "nod_edit_2", parentNodeId: "nod_keep_1", orderKey: "a1", contentMarkdown: "Initial child" } },
    ]);
    await session.writer.patchOutlineNodes("doc_out_1", [
      { op: "upsert", node: { id: "nod_edit_2", parentNodeId: "nod_keep_1", orderKey: "a1", contentMarkdown: "Updated child text" } },
    ]);

    await session.writer.upsertProject({ id: "prj_1", spaceId: "spc_notes", title: "Local Vault" });
    await session.writer.upsertTask({
      id: "tsk_1",
      spaceId: "spc_notes",
      title: "Ship S4.2",
      projectId: "prj_1",
      tags: ["milestone"],
    });
    await session.writer.toggleTaskCompleted("tsk_1", true);
    await session.writer.upsertCustomObject({
      entityType: "custom:book",
      id: "obj_1",
      spaceId: "spc_notes",
      title: "Designing Data-Intensive Applications",
      data: { author: "Martin Kleppmann", rating: 5 },
      tags: ["systems"],
    });
    await session.writer.upsertEntityLink({
      id: "lnk_1",
      srcType: "document",
      srcId: "doc_art_1",
      srcSpaceId: "spc_notes",
      dstType: "project",
      dstId: "prj_1",
      dstSpaceId: "spc_notes",
      relationKind: "relates_to",
    });

    const blobPayload = new TextEncoder().encode("immutable attachment bytes for local vault");
    const savedBlob = await session.blobs.putBlob({
      attachmentId: "att_1",
      documentId: "doc_art_1",
      filename: "diagram.txt",
      mimeType: "text/plain",
      bytes: blobPayload,
    });
    expect(savedBlob.sha256).toBe(sha256Hex(blobPayload));
    expect(savedBlob.blobStorageRef).toBe(formatLocalVaultBlobStorageRef(vaultId, savedBlob.sha256));

    // Must never enqueue into remote outbox mutations.
    expect(await session.stores.outboxStore.getPendingCount()).toBe(0);
    const seqRow = await session.stores.executor.get<{ readonly value_text: string }>(
      "SELECT value_text FROM local_outbox_meta WHERE key = ?",
      [LOCAL_VAULT_COMMIT_SEQ_META_KEY],
    );
    expect(Number(seqRow?.value_text ?? "0")).toBeGreaterThanOrEqual(10);

    // Local FTS5 search finds article and outline node content offline.
    const hits = await session.writer.searchLocal("airplane");
    expect(hits.some((h) => h.id === "doc_art_1")).toBe(true);
    const outlineHits = await session.writer.searchLocal("Updated child");
    expect(outlineHits.some((h) => h.id === "doc_out_1")).toBe(true);

    // Trash removes document from FTS5; restore puts it back.
    await session.writer.trashDocument("doc_art_1");
    expect((await session.writer.searchLocal("airplane")).some((h) => h.id === "doc_art_1")).toBe(false);
    await session.writer.restoreDocument("doc_art_1");
    expect((await session.writer.searchLocal("airplane")).some((h) => h.id === "doc_art_1")).toBe(true);

    expect(invalidations.length).toBeGreaterThan(0);

    // Simulate process kill & cold reopen on the same underlying SQLite file + sidecar FS.
    await session.dispose();
    disk1.close();
    const disk2 = openDiskSqliteExecutor(dbPath);
    const handle2 = await openLocalVaultStore(vaultId, { executor: disk2.executor });
    const reopened = await createLocalVaultSession({ vaultId, storeHandle: handle2, blobFs: memFs.fs });
    try {
      const doc = await reopened.observedReplicaStore.getEntity<{ readonly title: string }>(
        "document",
        "doc_art_1",
      );
      expect(doc?.data.title).toBe("Offline Quantum Draft");

      const rootNode = await reopened.observedReplicaStore.getEntity<{ readonly contentMarkdown: string }>(
        "outline_node",
        "nod_keep_1",
      );
      const childNode = await reopened.observedReplicaStore.getEntity<{ readonly contentMarkdown: string }>(
        "outline_node",
        "nod_edit_2",
      );
      expect(rootNode?.data.contentMarkdown).toBe("Stable root node");
      expect(childNode?.data.contentMarkdown).toBe("Updated child text");

      const task = await reopened.observedReplicaStore.getEntity<{ readonly statusId: string }>("task", "tsk_1");
      expect(task?.data.statusId).toBe("done");

      const verified = await reopened.blobs.readVerifiedBlob("att_1");
      expect(verified.bytes).toEqual(blobPayload);
      expect(verified.record.sha256).toBe(savedBlob.sha256);

      // Update tags & delete link/task/project/space/doc cleanly.
      await reopened.writer.setEntityTags("document", "doc_art_1", ["renamed-tag"]);
      await reopened.writer.deleteEntityLink("lnk_1");
      await reopened.writer.deleteCustomObject("custom:book", "obj_1");
      await reopened.writer.deleteTask("tsk_1");
      await reopened.writer.deleteProject("prj_1");
      await reopened.writer.deleteDocument("doc_daily_1");
      await reopened.writer.deleteSpace("spc_notes");
      expect(await reopened.observedReplicaStore.getEntity("task", "tsk_1")).toBeNull();
    } finally {
      await reopened.dispose();
      disk2.close();
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test("write-ahead blob store deduplicates, detects corruption, enforces budget, and cleans orphan .part files", async () => {
    const vaultId = createLocalVaultId();
    const memFs = createInMemoryVaultFs();
    const handle = await openLocalVaultStore(vaultId);
    try {
      const blobs = new LocalVaultBlobStore({
        handle,
        fs: memFs.fs,
        maxSingleBlobBytes: 100,
        maxTotalBlobBytes: 150,
      });

      const payload = new TextEncoder().encode("same-content");
      const first = await blobs.putBlob({
        attachmentId: "att_a",
        filename: "a.bin",
        mimeType: "application/octet-stream",
        bytes: payload,
      });
      const second = await blobs.putBlob({
        attachmentId: "att_b",
        filename: "b.bin",
        mimeType: "application/octet-stream",
        bytes: payload,
      });
      expect(first.sha256).toBe(second.sha256);
      const attachmentEntries = [...memFs.files.keys()].filter((k) => k.includes("/attachments/"));
      expect(attachmentEntries).toHaveLength(1);

      // Deleting one reference preserves the deduplicated content-addressed file.
      await blobs.deleteBlob("att_a");
      expect((await blobs.readVerifiedBlob("att_b")).bytes).toEqual(payload);

      // Budget exceeded fails closed.
      let budgetError: unknown = null;
      try {
        await blobs.putBlob({
          attachmentId: "att_big",
          filename: "big.bin",
          mimeType: "application/octet-stream",
          bytes: new Uint8Array(120),
        });
      } catch (err) {
        budgetError = err;
      }
      expect(budgetError).toBeInstanceOf(LocalVaultBlobIntegrityError);

      // Corrupt sidecar bytes fail verification on read.
      const finalPath = `${blobs.paths.attachmentsDir}/${first.sha256}`;
      memFs.files.set(finalPath, new Uint8Array([1, 2, 3, 4]));
      let integrityError: unknown = null;
      try {
        await blobs.readVerifiedBlob("att_b");
      } catch (err) {
        integrityError = err;
      }
      expect(integrityError).toMatchObject({
        code: "BLOB_INTEGRITY_FAILED",
        reason: "hash_mismatch",
      });

      // Orphan .part cleanup.
      memFs.files.set(`${blobs.paths.tmpDir}/orphan-1.part`, new Uint8Array([9]));
      expect(await blobs.cleanupOrphanTempParts()).toBe(1);
    } finally {
      await closeLocalVaultStore(vaultId);
    }
  });

  test("schema mismatch keeps local vault read-only instead of dropping replica data", async () => {
    const vaultId = createLocalVaultId();
    const tmpDir = mkdtempSync(join(tmpdir(), "inkade-lv-mismatch-"));
    const dbPath = join(tmpDir, resolveLocalVaultDbName(vaultId));
    const disk1 = openDiskSqliteExecutor(dbPath);
    const handle1 = await openLocalVaultStore(vaultId, { executor: disk1.executor });
    const initial = await createLocalVaultSession({ vaultId, storeHandle: handle1 });
    await initial.writer.upsertDocument({
      id: "doc_preserved",
      spaceId: "spc_1",
      kind: "article",
      title: "Must Survive Mismatch",
      contentMarkdown: "Never drop me.",
    });
    await initial.stores.executor.run(
      "INSERT INTO local_outbox_meta (key, value_text) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value_text = excluded.value_text",
      [MOBILE_SYNC_SCHEMA_CONTRACT_KEY, "999:stale-hash"],
    );
    await initial.dispose();
    disk1.close();

    const disk2 = openDiskSqliteExecutor(dbPath);
    const handle2 = await openLocalVaultStore(vaultId, { executor: disk2.executor });
    const reopened = await createLocalVaultSession({ vaultId, storeHandle: handle2 });
    try {
      expect(reopened.handle.readOnlyDueToSchemaMismatch).toBe(true);
      expect(reopened.principal.canWrite).toBe(false);
      const doc = await reopened.observedReplicaStore.getEntity<{ readonly title: string }>(
        "document",
        "doc_preserved",
      );
      expect(doc?.data.title).toBe("Must Survive Mismatch");

      let readOnlyErr: unknown = null;
      try {
        await reopened.writer.upsertDocument({
          id: "doc_new",
          spaceId: "spc_1",
          kind: "article",
          title: "Should Block",
        });
      } catch (err) {
        readOnlyErr = err;
      }
      expect(readOnlyErr).toBeInstanceOf(LocalVaultReadOnlyError);
    } finally {
      await reopened.dispose();
      disk2.close();
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test("feature flag defaults true, capability guard blocks network-only features, and session mode derives all 5 states", () => {
    expect(MOBILE_LOCAL_VAULT_ENABLED).toBe(true);
    expect(isMobileLocalVaultEnabled()).toBe(true);
    setMobileLocalVaultEnabledForTesting(false);
    expect(isMobileLocalVaultEnabled()).toBe(false);
    setMobileLocalVaultEnabledForTesting(null);
    expect(isMobileLocalVaultEnabled()).toBe(true);

    expect(isLocalOnlyRestrictedCapability("cloud_transcription")).toBe(true);
    expect(isLocalOnlyRestrictedCapability("web_clip_ingest")).toBe(true);
    expect(isLocalOnlyRestrictedCapability("share_links")).toBe(true);
    expect(isLocalOnlyRestrictedCapability("remote_permissions")).toBe(true);
    expect(isLocalOnlyRestrictedCapability("remote_ai_briefing")).toBe(true);
    expect(isLocalOnlyRestrictedCapability("realtime_sse")).toBe(true);
    expect(isLocalOnlyRestrictedCapability("workspace_switch")).toBe(true);
    expect(isLocalOnlyRestrictedCapability("local_note_edit")).toBe(false);

    expect(() => assertLocalOnlyCapabilityAllowed("local_only", "cloud_transcription")).toThrow(
      LocalOnlyCapabilityError,
    );
    expect(() => assertLocalOnlyCapabilityAllowed("bound_online", "cloud_transcription")).not.toThrow();

    expect(
      deriveMobileSessionMode({
        hasRemoteCredentials: false,
        hasActiveLocalVault: true,
        isOnline: false,
        sessionExpired: false,
        protocolMismatchBlocked: false,
        remoteBootSucceeded: false,
        hasOfflineCachedWhoami: false,
      }),
    ).toBe("local_only");
    expect(
      deriveMobileSessionMode({
        hasRemoteCredentials: true,
        hasActiveLocalVault: false,
        isOnline: true,
        sessionExpired: false,
        protocolMismatchBlocked: false,
        remoteBootSucceeded: true,
        hasOfflineCachedWhoami: true,
      }),
    ).toBe("bound_online");
    expect(
      deriveMobileSessionMode({
        hasRemoteCredentials: true,
        hasActiveLocalVault: false,
        isOnline: false,
        sessionExpired: false,
        protocolMismatchBlocked: false,
        remoteBootSucceeded: false,
        hasOfflineCachedWhoami: true,
      }),
    ).toBe("bound_offline");
    expect(
      deriveMobileSessionMode({
        hasRemoteCredentials: true,
        hasActiveLocalVault: true,
        isOnline: true,
        sessionExpired: true,
        protocolMismatchBlocked: false,
        remoteBootSucceeded: false,
        hasOfflineCachedWhoami: true,
      }),
    ).toBe("auth_expired");
    expect(
      deriveMobileSessionMode({
        hasRemoteCredentials: true,
        hasActiveLocalVault: true,
        isOnline: true,
        sessionExpired: false,
        protocolMismatchBlocked: true,
        remoteBootSucceeded: true,
        hasOfflineCachedWhoami: true,
      }),
    ).toBe("protocol_blocked");
    expect(
      deriveMobileSessionMode({
        hasRemoteCredentials: false,
        hasActiveLocalVault: false,
        isOnline: true,
        sessionExpired: false,
        protocolMismatchBlocked: false,
        remoteBootSucceeded: false,
        hasOfflineCachedWhoami: false,
      }),
    ).toBeNull();
  });

  test("EXT-19/EXT-20/M6/L6-P2-22/23/L6-P3-27: blob mutex, corrupt sidecar self-heal, bind changes check, checkpoint enum validation, clock rollback ID, backslash DB name, live canWrite", async () => {
    // L6-P2-22: monotonicity on clock rollback & backslash DB path handling
    const tFuture = 1_900_000_000_000;
    const idA = createLocalVaultId(tFuture);
    const idB = createLocalVaultId(tFuture - 60_000);
    expect(idB > idA).toBe(true);
    expect(isLocalVaultDbName(`C:\\vaults\\${resolveLocalVaultDbName(idA)}`)).toBe(true);

    // L6-P3-27: prototype-safe capability check
    expect(isLocalOnlyRestrictedCapability("toString")).toBe(false);
    expect(isLocalOnlyRestrictedCapability("constructor")).toBe(false);

    // M6: checkpoint enum validation fails closed
    writeKvString(
      MOBILE_KV_KEYS.firstBindMigrationState,
      JSON.stringify({
        version: 1,
        runId: "r1",
        sourceVaultId: idA,
        phase: "blocked_non_empty",
        nonEmptyDecision: "bogus_decision",
        binding: null,
        updatedAt: "2026-12-23T00:00:00.000Z",
      }),
    );
    expect(readFirstBindMigrationCheckpoint().status).toBe("corrupt");
    writeKvString(
      MOBILE_KV_KEYS.firstBindMigrationState,
      JSON.stringify({
        version: 1,
        runId: "r2",
        sourceVaultId: idA,
        phase: "paused_retryable",
        resumeFromPhase: "completed",
        binding: null,
        updatedAt: "2026-12-23T00:00:00.000Z",
      }),
    );
    expect(readFirstBindMigrationCheckpoint().status).toBe("corrupt");

    // EXT-19 & EXT-20: self-healing corrupt final sidecar + mutex serialization + bindBlobToDocument check
    const vaultId = createLocalVaultId();
    const memFs = createInMemoryVaultFs();
    const handle = await openLocalVaultStore(vaultId);
    let throwFence = false;
    const session = await createLocalVaultSession({
      vaultId,
      storeHandle: handle,
      blobFs: memFs.fs,
      isWriteAllowed: () => {
        if (throwFence) throw new Error("fence boom");
        return true;
      },
    });
    try {
      const payload = new TextEncoder().encode("self-heal-content");
      const saved = await session.blobs.putBlob({
        attachmentId: "att_heal_1",
        filename: "h.txt",
        mimeType: "text/plain",
        bytes: payload,
      });
      const finalPath = `${session.blobs.paths.attachmentsDir}/${saved.sha256}`;
      // Corrupt final sidecar bytes; re-putting same content must self-heal it.
      memFs.files.set(finalPath, new Uint8Array([0x00, 0x01, 0x02]));
      await session.blobs.putBlob({
        attachmentId: "att_heal_2",
        filename: "h2.txt",
        mimeType: "text/plain",
        bytes: payload,
      });
      expect((await session.blobs.readVerifiedBlob("att_heal_2")).bytes).toEqual(payload);

      // Binding missing attachment must throw (changes !== 1).
      let bindErr: unknown = null;
      try {
        await session.blobs.bindBlobToDocument("att_does_not_exist", "doc_1");
      } catch (err) {
        bindErr = err;
      }
      expect(bindErr).toBeInstanceOf(LocalVaultBlobIntegrityError);

      // EXT-34: explicit bindBlobToEntity persists task/document entityType even without tsk_ prefix,
      // while legacy NULL entity_type infers "task" for tsk_* and "document" otherwise.
      await session.blobs.bindBlobToEntity("att_heal_1", "task", "custom_task_id");
      const explicitTaskBlob = await session.blobs.getBlobRecord("att_heal_1");
      expect(explicitTaskBlob?.entityType).toBe("task");
      expect(explicitTaskBlob?.documentId).toBe("custom_task_id");

      await session.blobs.bindBlobToDocument("att_heal_2", "doc_wrapped");
      const wrappedDocBlob = await session.blobs.getBlobRecord("att_heal_2");
      expect(wrappedDocBlob?.entityType).toBe("document");
      expect(wrappedDocBlob?.documentId).toBe("doc_wrapped");

      await session.stores.executor.run(
        "UPDATE local_pending_blobs SET entity_type = NULL, document_id = ? WHERE attachment_id = ?",
        ["tsk_legacy_1", "att_heal_1"],
      );
      await session.stores.executor.run(
        "UPDATE local_pending_blobs SET entity_type = NULL, document_id = ? WHERE attachment_id = ?",
        ["doc_legacy_1", "att_heal_2"],
      );
      expect((await session.blobs.getBlobRecord("att_heal_1"))?.entityType).toBe("task");
      expect((await session.blobs.getBlobRecord("att_heal_2"))?.entityType).toBe("document");

      // L6-P2-23: live canWrite + throwing isWriteAllowed fails closed
      expect(session.principal.canWrite).toBe(true);
      session.handle.setFrozen(true);
      expect(session.principal.canWrite).toBe(false);
      session.handle.setFrozen(false);
      expect(session.principal.canWrite).toBe(true);
      throwFence = true;
      let fenceErr: unknown = null;
      try {
        await session.writer.upsertSpace({ id: "spc_blocked", slug: "blocked", name: "Blocked" });
      } catch (err) {
        fenceErr = err;
      }
      expect(fenceErr).toBeInstanceOf(LocalVaultReadOnlyError);
    } finally {
      await session.dispose();
    }
    expect(session.principal.canWrite).toBe(false);
  });

  test("Slice 0.3: rebuilds legacy v1 property index on open using orthogonal version key and skips writes when idempotent, mismatched, or frozen", async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "inkade-lv-prop-rebuild-"));
    const vaultId = createLocalVaultId();
    const dbPath = join(tmpDir, resolveLocalVaultDbName(vaultId));
    const seedV1Vault = async (targetPath: string, opts?: { readonly contractOverride?: string }) => {
      const disk = openDiskSqliteExecutor(targetPath);
      const handle = await openLocalVaultStore(vaultId, { executor: disk.executor });
      const origContract = await handle.stores.executor.get<{ readonly value_text: string }>(
        "SELECT value_text FROM local_outbox_meta WHERE key = ?",
        [MOBILE_SYNC_SCHEMA_CONTRACT_KEY],
      );
      await handle.stores.executor.run(
        "DELETE FROM local_outbox_meta WHERE key = ?",
        [LOCAL_VAULT_PROPERTY_INDEX_VERSION_META_KEY],
      );
      await handle.stores.executor.run(
        `INSERT INTO local_replica_entities (
          entity_key, entity_type, entity_id, space_id, scope_root_type, scope_root_id,
          sync_seq, version, updated_at, data_json, oversize
        ) VALUES ('document:doc_legacy', 'document', 'doc_legacy', 'spc_1', 'document', 'doc_legacy', 1, 1, '2026-12-23T00:00:00.000Z', ?, 0)`,
        [JSON.stringify({ properties: { price: 12.3456, badDate: "2026-99-99" } })],
      );
      await handle.stores.executor.run(
        `INSERT INTO local_replica_entities (
          entity_key, entity_type, entity_id, space_id, scope_root_type, scope_root_id,
          sync_seq, version, updated_at, data_json, oversize
        ) VALUES ('custom:book:obj_legacy', 'custom:book', 'obj_legacy', 'spc_1', 'custom:book', 'obj_legacy', 2, 1, '2026-12-23T00:00:00.000Z', ?, 0)`,
        [JSON.stringify({ data: { score: -2.5 } })],
      );
      await handle.stores.executor.run(
        "DELETE FROM local_replica_property_index",
      );
      await handle.stores.executor.run(
        `INSERT INTO local_replica_property_index (
          entity_key, entity_type, entity_id, space_id, field_key, value_index,
          value_text, value_num_int, value_date, value_bool, updated_at
        ) VALUES ('document:doc_legacy', 'document', 'doc_legacy', 'spc_1', 'price', 0, '12.3456', 12, NULL, NULL, '2026-12-23T00:00:00.000Z')`,
      );
      if (opts?.contractOverride) {
        await handle.stores.executor.run(
          "INSERT INTO local_outbox_meta (key, value_text) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value_text = excluded.value_text",
          [MOBILE_SYNC_SCHEMA_CONTRACT_KEY, opts.contractOverride],
        );
      }
      await handle.close();
      disk.close();
      return origContract?.value_text ?? null;
    };

    const wrapWriteSpy = (base: ReturnType<typeof openDiskSqliteExecutor>["executor"]) => {
      const writes: string[] = [];
      const executor: typeof base = {
        ...base,
        run: (sql, params) => {
          writes.push(sql);
          return base.run(sql, params);
        },
        ...(typeof base.transaction === "function"
          ? {
              transaction: <T,>(fn: (tx: typeof base) => T | Promise<T>) =>
                base.transaction
                  ? base.transaction((tx) =>
                      fn({
                        ...tx,
                        run: (sql, params) => {
                          writes.push(sql);
                          return tx.run(sql, params);
                        },
                      }),
                    )
                  : Promise.reject(new Error("Missing transaction")),
            }
          : {}),
      };
      return { executor, writes };
    };

    try {
      // 1) Normal legacy v1 vault rebuilds to 10,000x scale and preserves MOBILE_SYNC_SCHEMA_CONTRACT_KEY.
      const originalContract = await seedV1Vault(dbPath);
      expect(originalContract).not.toBeNull();
      const disk2 = openDiskSqliteExecutor(dbPath);
      const handle2 = await openLocalVaultStore(vaultId, { executor: disk2.executor });
      expect(handle2.readOnlyDueToSchemaMismatch).toBe(false);
      expect(handle2.isFrozen()).toBe(false);
      const rebuiltRows = await handle2.stores.executor.all<{
        readonly entity_key: string;
        readonly field_key: string;
        readonly value_num_int: number | null;
        readonly value_date: string | null;
      }>(
        "SELECT entity_key, field_key, value_num_int, value_date FROM local_replica_property_index ORDER BY entity_key, field_key",
      );
      expect(rebuiltRows).toEqual([
        { entity_key: "custom:book:obj_legacy", field_key: "score", value_num_int: -25000, value_date: null },
        { entity_key: "document:doc_legacy", field_key: "badDate", value_num_int: null, value_date: null },
        { entity_key: "document:doc_legacy", field_key: "price", value_num_int: 123456, value_date: null },
      ]);
      expect(
        await handle2.stores.executor.get<{ readonly value_text: string }>(
          "SELECT value_text FROM local_outbox_meta WHERE key = ?",
          [LOCAL_VAULT_PROPERTY_INDEX_VERSION_META_KEY],
        ),
      ).toEqual({ value_text: LOCAL_VAULT_PROPERTY_INDEX_VERSION });
      expect(
        await handle2.stores.executor.get<{ readonly value_text: string }>(
          "SELECT value_text FROM local_outbox_meta WHERE key = ?",
          [MOBILE_SYNC_SCHEMA_CONTRACT_KEY],
        ),
      ).toEqual({ value_text: originalContract! });
      await handle2.close();
      disk2.close();

      // 2) Second open performs 0 writes (idempotent).
      const disk3 = openDiskSqliteExecutor(dbPath);
      const spy3 = wrapWriteSpy(disk3.executor);
      const handle3 = await openLocalVaultStore(vaultId, { executor: spy3.executor });
      expect(spy3.writes).toEqual([]);
      await handle3.close();
      disk3.close();

      // 3) Schema mismatch skips rebuild with 0 writes.
      const mismatchPath = join(tmpDir, "mismatch.db");
      await seedV1Vault(mismatchPath, { contractOverride: "999:stale-hash" });
      const diskMismatch = openDiskSqliteExecutor(mismatchPath);
      const spyMismatch = wrapWriteSpy(diskMismatch.executor);
      const handleMismatch = await openLocalVaultStore(vaultId, { executor: spyMismatch.executor });
      expect(handleMismatch.readOnlyDueToSchemaMismatch).toBe(true);
      expect(spyMismatch.writes).toEqual([]);
      expect(
        await handleMismatch.stores.executor.get(
          "SELECT value_text FROM local_outbox_meta WHERE key = ?",
          [LOCAL_VAULT_PROPERTY_INDEX_VERSION_META_KEY],
        ),
      ).toBeNull();
      expect(
        await handleMismatch.stores.executor.get<{ readonly value_num_int: number }>(
          "SELECT value_num_int FROM local_replica_property_index WHERE entity_key = 'document:doc_legacy'",
        ),
      ).toEqual({ value_num_int: 12 });
      await handleMismatch.close();
      diskMismatch.close();

      // 4) Frozen vault states (corrupt registry, migrated_snapshot, archived) skip rebuild with 0 writes.
      const frozenPath = join(tmpDir, "frozen.db");
      await seedV1Vault(frozenPath);
      const frozenScenarios: readonly (() => void)[] = [
        () => writeKvString(MOBILE_KV_KEYS.localVaultRegistry, "{corrupt-json"),
        () => {
          removeKvKey(MOBILE_KV_KEYS.localVaultRegistry);
          registerLocalVault(vaultId, { nowIso: "2026-12-23T00:00:00.000Z" });
          updateLocalVaultStatus(vaultId, "migrated_snapshot", { nowIso: "2026-12-23T00:01:00.000Z" });
        },
        () => {
          removeKvKey(MOBILE_KV_KEYS.localVaultRegistry);
          registerLocalVault(vaultId, { nowIso: "2026-12-23T00:00:00.000Z" });
          updateLocalVaultStatus(vaultId, "archived", { nowIso: "2026-12-23T00:01:00.000Z" });
        },
      ];
      for (const setupFrozen of frozenScenarios) {
        setupFrozen();
        const diskFrozen = openDiskSqliteExecutor(frozenPath);
        const spyFrozen = wrapWriteSpy(diskFrozen.executor);
        const handleFrozen = await openLocalVaultStore(vaultId, { executor: spyFrozen.executor });
        expect(handleFrozen.isFrozen()).toBe(true);
        expect(spyFrozen.writes).toEqual([]);
        expect(
          await handleFrozen.stores.executor.get(
            "SELECT value_text FROM local_outbox_meta WHERE key = ?",
            [LOCAL_VAULT_PROPERTY_INDEX_VERSION_META_KEY],
          ),
        ).toBeNull();
        expect(
          await handleFrozen.stores.executor.get<{ readonly value_num_int: number }>(
            "SELECT value_num_int FROM local_replica_property_index WHERE entity_key = 'document:doc_legacy'",
          ),
        ).toEqual({ value_num_int: 12 });
        await handleFrozen.close();
        diskFrozen.close();
      }
    } finally {
      removeKvKey(MOBILE_KV_KEYS.localVaultRegistry);
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test("C-P2-24: LocalVaultWriter.upsertDocument persists all explicit DocumentRecord fields and passes strict replica codec", async () => {
    const vaultId = createLocalVaultId();
    const handle = await openLocalVaultStore(vaultId);
    const session = await createLocalVaultSession({ vaultId, storeHandle: handle });
    try {
      await session.writer.upsertSpace({ id: "spc_codec", slug: "codec", name: "Codec" });
      await session.writer.upsertDocument({
        id: "doc_codec_1",
        spaceId: "spc_codec",
        kind: "article",
        title: "Strict Codec Roundtrip",
        contentMarkdown: "Body text",
      });

      // Raw SQLite row keeps omitted_by_design fields absent while persisting roundtrip triage=null.
      const rawRow = await session.stores.executor.get<{ readonly data_json: string }>(
        "SELECT data_json FROM local_replica_entities WHERE entity_type = 'document' AND entity_id = ?",
        ["doc_codec_1"],
      );
      expect(rawRow).not.toBeNull();
      const persisted = JSON.parse(rawRow!.data_json) as Record<string, unknown>;
      for (const omitted of [
        "ownerAttestedAt",
        "ownerAttestedBy",
        "ownerAttestedHash",
        "trashGeneration",
      ]) {
        expect(Object.prototype.hasOwnProperty.call(persisted, omitted)).toBe(false);
      }
      expect(persisted["triage"]).toBeNull();

      // Normalized replicaStore read fills all 5 explicit DocumentRecord fields for strict codec.
      const raw = await session.handle.stores.replicaStore.getEntity("document", "doc_codec_1");
      expect(raw).not.toBeNull();
      const rawData = raw!.data as Record<string, unknown>;
      for (const field of [
        "ownerAttestedAt",
        "ownerAttestedBy",
        "ownerAttestedHash",
        "trashGeneration",
        "triage",
      ]) {
        expect(rawData[field]).not.toBeUndefined();
      }
      expect(rawData["ownerAttestedAt"]).toBeNull();
      expect(rawData["ownerAttestedBy"]).toBeNull();
      expect(rawData["ownerAttestedHash"]).toBeNull();
      expect(rawData["trashGeneration"]).toBeNull();
      expect(rawData["triage"]).toBeNull();

      const warnCalls: unknown[][] = [];
      const origWarn = console.warn;
      console.warn = (...args: unknown[]) => {
        warnCalls.push(args);
      };
      let readBack: Awaited<ReturnType<typeof readReplicaDocument>>;
      try {
        readBack = await readReplicaDocument(
          session.handle.stores.replicaStore,
          asDocumentId("doc_codec_1"),
        );
      } finally {
        console.warn = origWarn;
      }
      expect(warnCalls).toEqual([]);
      expect(readBack).not.toBeNull();
      expect(readBack?.title).toBe("Strict Codec Roundtrip");
    } finally {
      await session.dispose();
    }
  });
});
