import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import {
  openFirstBindMigrationStore,
  type FirstBindMigrationStore,
} from "../storage/first-bind-migration-store.ts";
import { MOBILE_KV_KEYS } from "../storage/keys.ts";
import { removeKvKey } from "../storage/kv.ts";
import type { LocalVaultFileSystem } from "../storage/local-vault-blobs.ts";
import {
  createLocalVaultId,
  resolveLocalVaultDbName,
  resolveLocalVaultMigrationDbName,
} from "../storage/local-vault-id.ts";
import {
  readActiveSessionModeIntent,
  readFirstBindMigrationCheckpoint,
  readLocalVaultRegistry,
  registerLocalVault,
  writeFirstBindMigrationCheckpoint,
} from "../storage/local-vault-registry.ts";
import {
  openLocalVaultStore,
  resetLocalVaultHandleCacheForTesting,
} from "../storage/local-vault-store.ts";
import {
  createExpoSqliteExecutor,
  type ExpoSqliteBindValue,
  type ExpoSqliteDatabaseLike,
  type ExpoSqliteStatementTarget,
} from "../storage/sync-sqlite-store.ts";
import {
  ensureRnModuleMocks,
  installExpoSqliteMock,
  resetMockSqliteDbs,
} from "../test-utils/rn-module-mocks.ts";
import {
  cancelFirstBindMigration,
  resumeFirstBindMigration,
  runFirstBindMigration,
  type FirstBindMigrationDeps,
  type MigrationEntityCounts,
} from "./first-bind-migration-runner.ts";
import { createLocalVaultSession } from "./local-vault-session.ts";

function openDiskExecutor(filePath: string): {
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

function createMemVaultFs(): LocalVaultFileSystem {
  const files = new Map<string, Uint8Array>();
  return {
    ensureDir: () => Promise.resolve(),
    writeBytes: (rel, bytes) => {
      files.set(rel, bytes.slice());
      return Promise.resolve();
    },
    readBytes: (rel) => {
      const hit = files.get(rel);
      return Promise.resolve(hit ? hit.slice() : null);
    },
    getSize: (rel) => {
      const hit = files.get(rel);
      return Promise.resolve(hit ? hit.byteLength : null);
    },
    exists: (rel) => Promise.resolve(files.has(rel)),
    rename: (from, to) => {
      const hit = files.get(from);
      if (!hit) return Promise.reject(new Error(`ENOENT: ${from}`));
      files.set(to, hit);
      files.delete(from);
      return Promise.resolve();
    },
    deleteFile: (rel) => {
      files.delete(rel);
      return Promise.resolve();
    },
    listFiles: () => Promise.resolve([]),
  };
}

const DEFAULT_BINDING = {
  targetOrigin: "https://inkade.example.com",
  serverInstanceId: "srv_1",
  workspaceId: "ws_target_1",
  principalKey: "user:usr_alice",
} as const;

interface FakeRemoteState {
  readonly blobsByKey: Map<string, string>;
  readonly entitiesByKey: Map<string, string>;
  readonly idempotencyKeys: string[];
  preflightCalls: number;
  uploadCalls: number;
  commitCalls: number;
  switched: boolean;
}

function createFakeRemote(): FakeRemoteState {
  return {
    blobsByKey: new Map(),
    entitiesByKey: new Map(),
    idempotencyKeys: [],
    preflightCalls: 0,
    uploadCalls: 0,
    commitCalls: 0,
    switched: false,
  };
}

function countsFromRemote(remote: FakeRemoteState): MigrationEntityCounts {
  let spaces = 0;
  let documents = 0;
  let outlineNodes = 0;
  let projects = 0;
  let tasks = 0;
  let links = 0;
  for (const key of remote.entitiesByKey.keys()) {
    if (key.includes(":space:")) spaces += 1;
    else if (key.includes(":document:")) documents += 1;
    else if (key.includes(":outline_node:")) outlineNodes += 1;
    else if (key.includes(":project:")) projects += 1;
    else if (key.includes(":task:")) tasks += 1;
    else if (key.includes(":entity_link:")) links += 1;
  }
  return {
    spaces,
    documents,
    outlineNodes,
    projects,
    tasks,
    links,
    blobs: remote.blobsByKey.size,
  };
}

async function seedSampleVault(
  vaultId: ReturnType<typeof createLocalVaultId>,
  vaultDbPath: string,
  fs: LocalVaultFileSystem,
) {
  const disk = openDiskExecutor(vaultDbPath);
  const handle = await openLocalVaultStore(vaultId, { executor: disk.executor });
  const session = await createLocalVaultSession({ vaultId, storeHandle: handle, blobFs: fs });
  await session.writer.upsertSpace({ id: "spc_1", slug: "notes", name: "Notes" });
  await session.writer.upsertDocument({
    id: "doc_1",
    spaceId: "spc_1",
    kind: "article",
    title: "Same Title",
    contentMarkdown: "First body",
  });
  await session.writer.upsertDocument({
    id: "doc_2",
    spaceId: "spc_1",
    kind: "article",
    title: "Same Title",
    contentMarkdown: "Second body — never merge by title",
  });
  await session.writer.upsertProject({ id: "prj_1", spaceId: "spc_1", title: "Alpha" });
  await session.writer.upsertTask({ id: "tsk_1", spaceId: "spc_1", title: "Verify", projectId: "prj_1" });
  await session.blobs.putBlob({
    attachmentId: "att_1",
    documentId: "doc_1",
    filename: "a.txt",
    mimeType: "text/plain",
    bytes: new TextEncoder().encode("blob-one"),
  });
  await session.blobs.putBlob({
    attachmentId: "att_2",
    documentId: "doc_2",
    filename: "b.txt",
    mimeType: "text/plain",
    bytes: new TextEncoder().encode("blob-two"),
  });
  registerLocalVault(vaultId);
  return { disk, session };
}

function buildDeps(
  runId: string,
  vaultId: ReturnType<typeof createLocalVaultId>,
  session: Awaited<ReturnType<typeof createLocalVaultSession>>,
  migrationStore: FirstBindMigrationStore,
  remote: FakeRemoteState,
  overrides?: Partial<FirstBindMigrationDeps>,
): FirstBindMigrationDeps {
  return {
    runId,
    sourceVaultId: vaultId,
    sourceHandle: session.handle,
    blobs: session.blobs,
    migrationStore,
    expectedBinding: DEFAULT_BINDING,
    preflight: () => {
      remote.preflightCalls += 1;
      return Promise.resolve({ state: "empty", binding: DEFAULT_BINDING, canWrite: true });
    },
    uploadBlob: ({ idempotencyKey, localBlobId }) => {
      remote.uploadCalls += 1;
      remote.idempotencyKeys.push(idempotencyKey);
      const existing = remote.blobsByKey.get(idempotencyKey);
      if (existing) return Promise.resolve({ remoteBlobId: existing });
      const remoteBlobId = `rblob_${localBlobId}`;
      remote.blobsByKey.set(idempotencyKey, remoteBlobId);
      return Promise.resolve({ remoteBlobId });
    },
    commitEntity: ({ idempotencyKey, localId }) => {
      remote.commitCalls += 1;
      remote.idempotencyKeys.push(idempotencyKey);
      const existing = remote.entitiesByKey.get(idempotencyKey);
      if (existing) return Promise.resolve({ remoteId: existing });
      const remoteId = `rem_${localId}`;
      remote.entitiesByKey.set(idempotencyKey, remoteId);
      return Promise.resolve({ remoteId });
    },
    readbackCounts: () => Promise.resolve(countsFromRemote(remote)),
    onAtomicSwitch: () => {
      remote.switched = true;
      return Promise.resolve();
    },
    ...overrides,
  };
}

describe("first-bind 6-phase migration runner (S4.2 · K09)", () => {
  let tmpDir: string;

  beforeAll(async () => {
    await ensureRnModuleMocks();
  });

  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), "inkade-mig-"));
    installExpoSqliteMock();
    resetMockSqliteDbs();
    resetLocalVaultHandleCacheForTesting();
    removeKvKey(MOBILE_KV_KEYS.localVaultRegistry);
    removeKvKey(MOBILE_KV_KEYS.activeSessionMode);
    removeKvKey(MOBILE_KV_KEYS.firstBindMigrationState);
  });

  afterEach(() => {
    resetLocalVaultHandleCacheForTesting();
    resetMockSqliteDbs();
    rmSync(tmpDir, { recursive: true, force: true });
  });

  test("scenario 1: mid-way network failure pauses retryably and resumes with zero loss and zero duplicates (preserving same-title docs)", async () => {
    const vaultId = createLocalVaultId();
    const fs = createMemVaultFs();
    const { disk, session } = await seedSampleVault(
      vaultId,
      join(tmpDir, resolveLocalVaultDbName(vaultId)),
      fs,
    );
    const migDisk = openDiskExecutor(join(tmpDir, resolveLocalVaultMigrationDbName(vaultId)));
    const migrationStore = await openFirstBindMigrationStore(vaultId, { executor: migDisk.executor });
    const remote = createFakeRemote();

    try {
      let failedOnce = false;
      const firstResult = await runFirstBindMigration(
        buildDeps("run_net_1", vaultId, session, migrationStore, remote, {
          commitEntity: ({ idempotencyKey, localId }) => {
            if (!failedOnce && remote.commitCalls === 2) {
              failedOnce = true;
              return Promise.reject(new Error("network connection lost"));
            }
            remote.commitCalls += 1;
            remote.idempotencyKeys.push(idempotencyKey);
            const remoteId = `rem_${localId}`;
            remote.entitiesByKey.set(idempotencyKey, remoteId);
            return Promise.resolve({ remoteId });
          },
        }),
      );
      expect(firstResult.phase).toBe("paused_retryable");
      expect(remote.blobsByKey.size).toBe(2);
      expect(remote.entitiesByKey.size).toBe(2);

      const resumed = await resumeFirstBindMigration(
        buildDeps("run_net_1", vaultId, session, migrationStore, remote),
      );
      expect(resumed.phase).toBe("completed");
      expect(remote.switched).toBe(true);
      expect(remote.uploadCalls).toBe(2);
      expect(remote.entitiesByKey.size).toBe(5);
      expect(remote.commitCalls).toBe(5);

      const reg = readLocalVaultRegistry();
      expect(reg.status).toBe("ok");
      if (reg.status === "ok") {
        expect(reg.value.vaults[0]?.status).toBe("migrated_snapshot");
        expect(reg.value.activeVaultId).toBeNull();
      }
      expect(readActiveSessionModeIntent()).toBe("remote");
    } finally {
      await migrationStore.close();
      migDisk.close();
      await session.dispose();
      disk.close();
    }
  });

  test("scenario 2: crash recovery after atomic_switch resumes forward to completed without rolling back", async () => {
    const vaultId = createLocalVaultId();
    const fs = createMemVaultFs();
    const { disk, session } = await seedSampleVault(
      vaultId,
      join(tmpDir, resolveLocalVaultDbName(vaultId)),
      fs,
    );
    const migPath = join(tmpDir, resolveLocalVaultMigrationDbName(vaultId));
    const migDisk1 = openDiskExecutor(migPath);
    const store1 = await openFirstBindMigrationStore(vaultId, { executor: migDisk1.executor });
    const remote = createFakeRemote();

    await store1.upsertRun({
      runId: "run_crash_fwd",
      sourceVaultId: vaultId,
      binding: DEFAULT_BINDING,
      phase: "atomic_switch",
      backupZipPath: `inkade-local-vaults/${vaultId}/backups/run_crash_fwd.zip`,
      backupSha256: "a".repeat(64),
      nonEmptyDecision: null,
      errorCode: null,
      errorMessage: null,
      updatedAt: "2026-12-23T02:00:00.000Z",
    });
    await store1.close();
    migDisk1.close();

    const migDisk2 = openDiskExecutor(migPath);
    const store2 = await openFirstBindMigrationStore(vaultId, { executor: migDisk2.executor });
    try {
      const recovered = await resumeFirstBindMigration(
        buildDeps("run_crash_fwd", vaultId, session, store2, remote),
      );
      expect(recovered.phase).toBe("completed");
      expect(remote.switched).toBe(true);
      expect(remote.preflightCalls).toBe(0);
      expect(remote.uploadCalls).toBe(0);
      expect(remote.commitCalls).toBe(0);
    } finally {
      await store2.close();
      migDisk2.close();
      await session.dispose();
      disk.close();
    }
  });

  test("scenario 3: cancel before atomic_switch marks aborted and unfreezes source vault", async () => {
    const vaultId = createLocalVaultId();
    const fs = createMemVaultFs();
    const { disk, session } = await seedSampleVault(
      vaultId,
      join(tmpDir, resolveLocalVaultDbName(vaultId)),
      fs,
    );
    const migDisk = openDiskExecutor(join(tmpDir, resolveLocalVaultMigrationDbName(vaultId)));
    const migrationStore = await openFirstBindMigrationStore(vaultId, { executor: migDisk.executor });
    const remote = createFakeRemote();
    try {
      const paused = await runFirstBindMigration(
        buildDeps("run_cancel_1", vaultId, session, migrationStore, remote, {
          uploadBlob: () => Promise.reject(new Error("offline")),
        }),
      );
      expect(paused.phase).toBe("paused_retryable");
      expect(session.handle.isFrozen()).toBe(true);

      await cancelFirstBindMigration(vaultId, {
        sourceHandle: session.handle,
        migrationStore,
      });
      expect(session.handle.isFrozen()).toBe(false);
      const cp = readFirstBindMigrationCheckpoint();
      expect(cp.status).toBe("ok");
      if (cp.status === "ok") {
        expect(cp.value.phase).toBe("aborted");
      }

      // Source vault accepts writes again after cancellation.
      await session.writer.upsertTask({ id: "tsk_after_cancel", spaceId: "spc_1", title: "Still local" });
      expect(await session.observedReplicaStore.getEntity("task", "tsk_after_cancel")).not.toBeNull();
    } finally {
      await migrationStore.close();
      migDisk.close();
      await session.dispose();
      disk.close();
    }
  });

  test("scenario 4: keepLocalOnly makes zero remote requests and leaves vault active", async () => {
    const vaultId = createLocalVaultId();
    const fs = createMemVaultFs();
    const { disk, session } = await seedSampleVault(
      vaultId,
      join(tmpDir, resolveLocalVaultDbName(vaultId)),
      fs,
    );
    const migDisk = openDiskExecutor(join(tmpDir, resolveLocalVaultMigrationDbName(vaultId)));
    const migrationStore = await openFirstBindMigrationStore(vaultId, { executor: migDisk.executor });
    const remote = createFakeRemote();
    try {
      const res = await runFirstBindMigration(
        buildDeps("run_keep_local", vaultId, session, migrationStore, remote, {
          keepLocalOnly: true,
        }),
      );
      expect(res.keptLocalOnly).toBe(true);
      expect(remote.preflightCalls).toBe(0);
      expect(remote.uploadCalls).toBe(0);
      expect(remote.commitCalls).toBe(0);
      expect(readActiveSessionModeIntent()).toBe("local_only");
    } finally {
      await migrationStore.close();
      migDisk.close();
      await session.dispose();
      disk.close();
    }
  });

  test("scenario 5: non-empty target workspace blocks with blocked_non_empty and never merges", async () => {
    const vaultId = createLocalVaultId();
    const fs = createMemVaultFs();
    const { disk, session } = await seedSampleVault(
      vaultId,
      join(tmpDir, resolveLocalVaultDbName(vaultId)),
      fs,
    );
    const migDisk = openDiskExecutor(join(tmpDir, resolveLocalVaultMigrationDbName(vaultId)));
    const migrationStore = await openFirstBindMigrationStore(vaultId, { executor: migDisk.executor });
    const remote = createFakeRemote();
    try {
      const res = await runFirstBindMigration(
        buildDeps("run_non_empty", vaultId, session, migrationStore, remote, {
          preflight: () =>
            Promise.resolve({
              state: "has_user_content",
              binding: DEFAULT_BINDING,
              canWrite: true,
            }),
        }),
      );
      expect(res.phase).toBe("blocked_non_empty");
      expect(res.errorCode).toBe("TARGET_NON_EMPTY");
      expect(remote.uploadCalls).toBe(0);
      expect(remote.commitCalls).toBe(0);
      expect(remote.switched).toBe(false);
    } finally {
      await migrationStore.close();
      migDisk.close();
      await session.dispose();
      disk.close();
    }
  });

  test("scenario 6: wrong account binding mismatch and 403 stop in blocked_auth without crossing vaults", async () => {
    const vaultId = createLocalVaultId();
    const fs = createMemVaultFs();
    const { disk, session } = await seedSampleVault(
      vaultId,
      join(tmpDir, resolveLocalVaultDbName(vaultId)),
      fs,
    );
    const migDisk = openDiskExecutor(join(tmpDir, resolveLocalVaultMigrationDbName(vaultId)));
    const migrationStore = await openFirstBindMigrationStore(vaultId, { executor: migDisk.executor });
    const remote = createFakeRemote();
    try {
      const paused = await runFirstBindMigration(
        buildDeps("run_auth_1", vaultId, session, migrationStore, remote, {
          uploadBlob: () => Promise.reject(new Error("transient outage")),
        }),
      );
      expect(paused.phase).toBe("paused_retryable");

      const wrongAccount = await resumeFirstBindMigration(
        buildDeps("run_auth_1", vaultId, session, migrationStore, remote, {
          expectedBinding: { ...DEFAULT_BINDING, principalKey: "user:usr_bob" },
        }),
      );
      expect(wrongAccount.phase).toBe("blocked_auth");
      expect(wrongAccount.errorCode).toBe("BINDING_TUPLE_MISMATCH");

      const forbidden = await runFirstBindMigration(
        buildDeps("run_auth_403", vaultId, session, migrationStore, remote, {
          preflight: () =>
            Promise.resolve({
              state: "empty",
              binding: DEFAULT_BINDING,
              canWrite: false,
            }),
        }),
      );
      expect(forbidden.phase).toBe("blocked_auth");
      expect(forbidden.errorCode).toBe("FORBIDDEN");
      expect(remote.commitCalls).toBe(0);
    } finally {
      await migrationStore.close();
      migDisk.close();
      await session.dispose();
      disk.close();
    }
  });

  test("regressions: stateful preflight resume, atomic_switch error irreversibility, dual-source cancel guard, deduped blob readback, cross-run isolation, and keepLocalOnly unfreeze", async () => {
    const vaultId = createLocalVaultId();
    const fs = createMemVaultFs();
    const { disk, session } = await seedSampleVault(
      vaultId,
      join(tmpDir, resolveLocalVaultDbName(vaultId)),
      fs,
    );
    // Add a third attachment with identical bytes to att_1 ("blob-one") to verify deduplicated remote blob readback.
    await session.blobs.putBlob({
      attachmentId: "att_dup_1",
      documentId: "doc_1",
      filename: "a-copy.txt",
      mimeType: "text/plain",
      bytes: new TextEncoder().encode("blob-one"),
    });

    const migDisk = openDiskExecutor(join(tmpDir, resolveLocalVaultMigrationDbName(vaultId)));
    const migrationStore = await openFirstBindMigrationStore(vaultId, { executor: migDisk.executor });
    const remote = createFakeRemote();
    const remoteBob = createFakeRemote();
    try {
      // 1. Run A commits 1 entity then fails mid-way -> stateful preflight returns has_user_content.
      let failOnce = true;
      const depsA = buildDeps("run_reg_a", vaultId, session, migrationStore, remote, {
        preflight: () =>
          Promise.resolve({
            state: remote.entitiesByKey.size > 0 ? "has_user_content" : "empty",
            binding: DEFAULT_BINDING,
            canWrite: true,
          }),
        commitEntity: ({ idempotencyKey, entityType, localId }) => {
          if (failOnce && remote.entitiesByKey.size >= 1) {
            failOnce = false;
            return Promise.reject(new Error("Mid-commit network drop"));
          }
          remote.commitCalls += 1;
          const remoteId = `rem_${entityType}_${localId}`;
          remote.entitiesByKey.set(idempotencyKey, remoteId);
          return Promise.resolve({ remoteId });
        },
      });
      const pausedA = await runFirstBindMigration(depsA);
      expect(pausedA.phase).toBe("paused_retryable");
      expect(session.handle.isFrozen()).toBe(true);

      // 2. keepLocalOnly unfreezes the frozen vault and aborts unfinished run so local writes work again.
      const kept = await runFirstBindMigration({ ...depsA, keepLocalOnly: true });
      expect(kept.phase).toBe("aborted");
      expect(kept.keptLocalOnly).toBe(true);
      expect(session.handle.isFrozen()).toBe(false);
      await session.writer.upsertTask({
        id: "tsk_after_keep_local",
        spaceId: "spc_1",
        title: "Writable after keepLocalOnly",
      });

      // 3. New Run B for Bob must NOT reuse Alice's run A blob/entity maps; deduped blobs must pass readback.
      const bobBinding = { ...DEFAULT_BINDING, principalKey: "user:usr_bob" };
      let failBobOnce = true;
      let failSwitchOnce = true;
      const depsB = buildDeps("run_reg_b", vaultId, session, migrationStore, remoteBob, {
        expectedBinding: bobBinding,
        preflight: () =>
          Promise.resolve({
            state: remoteBob.entitiesByKey.size > 0 ? "has_user_content" : "empty",
            binding: bobBinding,
            canWrite: true,
          }),
        commitEntity: ({ idempotencyKey, entityType, localId }) => {
          if (failBobOnce && remoteBob.entitiesByKey.size >= 1) {
            failBobOnce = false;
            return Promise.reject(new Error("Bob mid-commit drop"));
          }
          remoteBob.commitCalls += 1;
          const remoteId = `bob_rem_${entityType}_${localId}`;
          remoteBob.entitiesByKey.set(idempotencyKey, remoteId);
          return Promise.resolve({ remoteId });
        },
        onAtomicSwitch: () => {
          if (failSwitchOnce) {
            failSwitchOnce = false;
            return Promise.reject(new Error("Transient switch error"));
          }
          remoteBob.switched = true;
          return Promise.resolve();
        },
      });
      const pausedB = await runFirstBindMigration(depsB);
      expect(pausedB.phase).toBe("paused_retryable");
      // 3 local attachments with 2 unique sha256 hashes -> only 2 remote blob uploads.
      expect(remoteBob.uploadCalls).toBe(2);

      // 4. Resume B against stateful preflight (has_user_content) proceeds to atomic_switch; switch error keeps phase atomic_switch.
      const switchErr = await resumeFirstBindMigration(depsB);
      expect(switchErr.phase).toBe("atomic_switch");
      expect(session.handle.isFrozen()).toBe(true);

      // 5. Even if KV checkpoint were stale (verify_readback), cancelFirstBindMigration checks DB and refuses.
      const staleCp = readFirstBindMigrationCheckpoint();
      if (staleCp.status === "ok") {
        writeFirstBindMigrationCheckpoint({ ...staleCp.value, phase: "verify_readback", resumeFromPhase: "verify_readback" });
      }
      let cancelErrMessage = "";
      try {
        await cancelFirstBindMigration(vaultId, { sourceHandle: session.handle, migrationStore });
      } catch (err) {
        cancelErrMessage = err instanceof Error ? err.message : String(err);
      }
      expect(cancelErrMessage).toContain("atomic_switch");
      expect(session.handle.isFrozen()).toBe(true);

      // 6. Forward resume finishes cleanly.
      const completed = await resumeFirstBindMigration(depsB);
      expect(completed.phase).toBe("completed");
      expect(remoteBob.switched).toBe(true);
    } finally {
      await migrationStore.close();
      migDisk.close();
      await session.dispose();
      disk.close();
    }
  });

  test("regression (S4.3a): aborted run refuses resume/restart with same runId and never skips has_user_content preflight", async () => {
    const vaultId = createLocalVaultId();
    const fs = createMemVaultFs();
    const { disk, session } = await seedSampleVault(
      vaultId,
      join(tmpDir, resolveLocalVaultDbName(vaultId)),
      fs,
    );
    const migDisk = openDiskExecutor(join(tmpDir, resolveLocalVaultMigrationDbName(vaultId)));
    const migrationStore = await openFirstBindMigrationStore(vaultId, { executor: migDisk.executor });
    const remote = createFakeRemote();
    try {
      let failOnce = true;
      const paused = await runFirstBindMigration(
        buildDeps("run_aborted_guard", vaultId, session, migrationStore, remote, {
          commitEntity: ({ idempotencyKey, localId }) => {
            if (failOnce && remote.commitCalls >= 1) {
              failOnce = false;
              return Promise.reject(new Error("transient network drop"));
            }
            remote.commitCalls += 1;
            const remoteId = `rem_${localId}`;
            remote.entitiesByKey.set(idempotencyKey, remoteId);
            return Promise.resolve({ remoteId });
          },
        }),
      );
      expect(paused.phase).toBe("paused_retryable");
      expect(remote.entitiesByKey.size).toBe(1);

      await cancelFirstBindMigration(vaultId, {
        sourceHandle: session.handle,
        migrationStore,
      });

      const retryRemote = createFakeRemote();
      const nonEmptyDeps = buildDeps(
        "run_aborted_guard",
        vaultId,
        session,
        migrationStore,
        retryRemote,
        {
          preflight: () => {
            retryRemote.preflightCalls += 1;
            return Promise.resolve({
              state: "has_user_content",
              binding: DEFAULT_BINDING,
              canWrite: true,
            });
          },
        },
      );

      const resumed = await resumeFirstBindMigration(nonEmptyDeps);
      expect(resumed.phase).toBe("aborted");
      expect(resumed.errorCode).toBe("RUN_ABORTED_START_NEW_RUN");
      expect(retryRemote.preflightCalls).toBe(0);
      expect(retryRemote.uploadCalls).toBe(0);
      expect(retryRemote.commitCalls).toBe(0);
      expect(retryRemote.switched).toBe(false);

      const restarted = await runFirstBindMigration(nonEmptyDeps);
      expect(restarted.phase).toBe("aborted");
      expect(restarted.errorCode).toBe("RUN_ABORTED_START_NEW_RUN");
      expect(retryRemote.preflightCalls).toBe(0);

      // A brand-new runId must re-run preflight and block on has_user_content.
      const freshRun = await runFirstBindMigration({
        ...nonEmptyDeps,
        runId: "run_aborted_guard_fresh",
      });
      expect(freshRun.phase).toBe("blocked_non_empty");
      expect(freshRun.errorCode).toBe("TARGET_NON_EMPTY");
      expect(retryRemote.preflightCalls).toBe(1);
    } finally {
      await migrationStore.close();
      migDisk.close();
      await session.dispose();
      disk.close();
    }
  });

  test("regression (Seat2 P0-1): dual-source aborted check blocks resume when KV=aborted and SQLite=paused_retryable", async () => {
    const vaultId = createLocalVaultId();
    const fs = createMemVaultFs();
    const { disk, session } = await seedSampleVault(
      vaultId,
      join(tmpDir, resolveLocalVaultDbName(vaultId)),
      fs,
    );
    const migDisk = openDiskExecutor(join(tmpDir, resolveLocalVaultMigrationDbName(vaultId)));
    const migrationStore = await openFirstBindMigrationStore(vaultId, { executor: migDisk.executor });
    const remote = createFakeRemote();
    try {
      await migrationStore.upsertRun({
        runId: "run_kv_aborted",
        sourceVaultId: vaultId,
        binding: DEFAULT_BINDING,
        phase: "paused_retryable",
        resumeFromPhase: "commit_entities",
        backupZipPath: null,
        backupSha256: null,
        nonEmptyDecision: null,
        errorCode: "NETWORK",
        errorMessage: "transient",
        updatedAt: "2026-12-23T01:00:00.000Z",
      });
      writeFirstBindMigrationCheckpoint({
        version: 1,
        runId: "run_kv_aborted",
        sourceVaultId: vaultId,
        phase: "aborted",
        binding: DEFAULT_BINDING,
        errorCode: "USER_CANCELLED",
        updatedAt: "2026-12-23T01:01:00.000Z",
      });

      const res = await resumeFirstBindMigration(
        buildDeps("run_kv_aborted", vaultId, session, migrationStore, remote),
      );
      expect(res.phase).toBe("aborted");
      expect(res.errorCode).toBe("RUN_ABORTED_START_NEW_RUN");
      expect(remote.preflightCalls).toBe(0);
      expect(remote.uploadCalls).toBe(0);
      expect(remote.commitCalls).toBe(0);
    } finally {
      await migrationStore.close();
      migDisk.close();
      await session.dispose();
      disk.close();
    }
  });

  test("regression (Seat2 P0-2): pristine_seeded_only requires confirmation and local_backup with zero uploads re-checks has_user_content", async () => {
    const vaultId = createLocalVaultId();
    const fs = createMemVaultFs();
    const { disk, session } = await seedSampleVault(
      vaultId,
      join(tmpDir, resolveLocalVaultDbName(vaultId)),
      fs,
    );
    const migDisk = openDiskExecutor(join(tmpDir, resolveLocalVaultMigrationDbName(vaultId)));
    const migrationStore = await openFirstBindMigrationStore(vaultId, { executor: migDisk.executor });
    const remote = createFakeRemote();
    try {
      let purgeCalls = 0;
      const blocked = await runFirstBindMigration(
        buildDeps("run_pristine_unconfirmed", vaultId, session, migrationStore, remote, {
          confirmPurgePristineSeeds: false,
          preflight: () =>
            Promise.resolve({
              state: "pristine_seeded_only",
              binding: DEFAULT_BINDING,
              canWrite: true,
            }),
          purgePristineSeeds: () => {
            purgeCalls += 1;
            return Promise.resolve();
          },
        }),
      );
      expect(blocked.phase).toBe("blocked_non_empty");
      expect(blocked.errorCode).toBe("PRISTINE_SEEDS_CONFIRM_REQUIRED");
      expect(purgeCalls).toBe(0);
      expect(remote.uploadCalls).toBe(0);
      expect(remote.commitCalls).toBe(0);

      // local_backup with ZERO uploaded blobs/entities MUST re-run target emptiness check.
      await migrationStore.upsertRun({
        runId: "run_zero_upload_backup",
        sourceVaultId: vaultId,
        binding: DEFAULT_BINDING,
        phase: "paused_retryable",
        resumeFromPhase: "local_backup",
        backupZipPath: null,
        backupSha256: null,
        nonEmptyDecision: null,
        errorCode: "OFFLINE",
        errorMessage: "backup interrupted",
        updatedAt: "2026-12-23T01:00:00.000Z",
      });
      const zeroUploadRes = await resumeFirstBindMigration(
        buildDeps("run_zero_upload_backup", vaultId, session, migrationStore, remote, {
          preflight: () =>
            Promise.resolve({
              state: "has_user_content",
              binding: DEFAULT_BINDING,
              canWrite: true,
            }),
        }),
      );
      expect(zeroUploadRes.phase).toBe("blocked_non_empty");
      expect(zeroUploadRes.errorCode).toBe("TARGET_NON_EMPTY");
      expect(remote.uploadCalls).toBe(0);
      expect(remote.commitCalls).toBe(0);
    } finally {
      await migrationStore.close();
      migDisk.close();
      await session.dispose();
      disk.close();
    }
  });

  test("regression (Seat2 P1-2): binding mismatch and preflight errors preserve resumeFromPhase", async () => {
    const vaultId = createLocalVaultId();
    const fs = createMemVaultFs();
    const { disk, session } = await seedSampleVault(
      vaultId,
      join(tmpDir, resolveLocalVaultDbName(vaultId)),
      fs,
    );
    const migDisk = openDiskExecutor(join(tmpDir, resolveLocalVaultMigrationDbName(vaultId)));
    const migrationStore = await openFirstBindMigrationStore(vaultId, { executor: migDisk.executor });
    const remote = createFakeRemote();
    try {
      await migrationStore.upsertRun({
        runId: "run_preserve_resume",
        sourceVaultId: vaultId,
        binding: DEFAULT_BINDING,
        phase: "paused_retryable",
        resumeFromPhase: "commit_entities",
        backupZipPath: null,
        backupSha256: null,
        nonEmptyDecision: null,
        errorCode: "OFFLINE",
        errorMessage: "drop",
        updatedAt: "2026-12-23T01:00:00.000Z",
      });

      const mismatch = await resumeFirstBindMigration(
        buildDeps("run_preserve_resume", vaultId, session, migrationStore, remote, {
          expectedBinding: { ...DEFAULT_BINDING, principalKey: "user:usr_bob" },
        }),
      );
      expect(mismatch.phase).toBe("blocked_auth");
      expect(mismatch.errorCode).toBe("BINDING_TUPLE_MISMATCH");
      expect((await migrationStore.getRun("run_preserve_resume"))?.resumeFromPhase).toBe("commit_entities");

      const transientPreflightErr = await resumeFirstBindMigration(
        buildDeps("run_preserve_resume", vaultId, session, migrationStore, remote, {
          preflight: () => Promise.reject(Object.assign(new Error("Unauthorized"), { status: 401 })),
        }),
      );
      expect(transientPreflightErr.phase).toBe("blocked_auth");
      expect((await migrationStore.getRun("run_preserve_resume"))?.resumeFromPhase).toBe("commit_entities");
    } finally {
      await migrationStore.close();
      migDisk.close();
      await session.dispose();
      disk.close();
    }
  });

  test("regression (Seat1 P1-2): commit phase topologically sorts parent before child even when child ID < parent ID", async () => {
    const vaultId = createLocalVaultId();
    const fs = createMemVaultFs();
    const disk = openDiskExecutor(join(tmpDir, resolveLocalVaultDbName(vaultId)));
    const handle = await openLocalVaultStore(vaultId, { executor: disk.executor });
    const session = await createLocalVaultSession({ vaultId, storeHandle: handle, blobFs: fs });
    await session.writer.upsertSpace({ id: "spc_z_parent", slug: "z-parent", name: "Parent Space" });
    await session.writer.upsertSpace({ id: "spc_a_child", parentId: "spc_z_parent", slug: "a-child", name: "Child Space" });
    await session.writer.upsertDocument({ id: "doc_tree", spaceId: "spc_z_parent", kind: "outline", title: "Tree" });
    await session.writer.patchOutlineNodes("doc_tree", [
      { op: "upsert", node: { id: "nod_a_child", parentNodeId: "nod_z_parent", orderKey: "a1", contentMarkdown: "Child node" } },
      { op: "upsert", node: { id: "nod_z_parent", orderKey: "a0", contentMarkdown: "Parent node" } },
    ]);
    await session.writer.upsertTask({ id: "tsk_a_child", spaceId: "spc_z_parent", title: "Child task" });
    const childTaskRow = await session.handle.stores.replicaStore.getEntity("task", "tsk_a_child");
    expect(childTaskRow).not.toBeNull();
    await disk.executor.run(
      "UPDATE local_replica_entities SET data_json = ? WHERE entity_type = 'task' AND entity_id = 'tsk_a_child'",
      [JSON.stringify({ ...(childTaskRow!.data as Record<string, unknown>), parentTaskId: "tsk_z_parent" })],
    );
    await session.writer.upsertTask({ id: "tsk_z_parent", spaceId: "spc_z_parent", title: "Parent task" });

    const migDisk = openDiskExecutor(join(tmpDir, resolveLocalVaultMigrationDbName(vaultId)));
    const migrationStore = await openFirstBindMigrationStore(vaultId, { executor: migDisk.executor });
    const remote = createFakeRemote();
    const commitOrder: string[] = [];
    try {
      const res = await runFirstBindMigration(
        buildDeps("run_topo_order", vaultId, session, migrationStore, remote, {
          commitEntity: ({ idempotencyKey, entityType, localId }) => {
            commitOrder.push(`${entityType}:${localId}`);
            remote.commitCalls += 1;
            const remoteId = `rem_${localId}`;
            remote.entitiesByKey.set(idempotencyKey, remoteId);
            return Promise.resolve({ remoteId });
          },
        }),
      );
      expect(res.phase).toBe("completed");
      expect(commitOrder.indexOf("space:spc_z_parent")).toBeLessThan(commitOrder.indexOf("space:spc_a_child"));
      expect(commitOrder.indexOf("outline_node:nod_z_parent")).toBeLessThan(commitOrder.indexOf("outline_node:nod_a_child"));
      expect(commitOrder.indexOf("task:tsk_z_parent")).toBeLessThan(commitOrder.indexOf("task:tsk_a_child"));

      // Cycle detection fails closed instead of hanging.
      const { sortEntitiesTopologically } = await import("./first-bind-migration-helpers.ts");
      expect(() =>
        sortEntitiesTopologically([
          {
            key: "space:spc_cycle_a",
            entityType: "space",
            entityId: "spc_cycle_a",
            scopeRootType: "space",
            scopeRootId: "spc_cycle_a",
            spaceId: null,
            syncSeq: 1,
            updatedAt: "2026-12-23T00:00:00.000Z",
            version: 1,
            data: { id: "spc_cycle_a", parentId: "spc_cycle_b" },
          },
          {
            key: "space:spc_cycle_b",
            entityType: "space",
            entityId: "spc_cycle_b",
            scopeRootType: "space",
            scopeRootId: "spc_cycle_b",
            spaceId: null,
            syncSeq: 2,
            updatedAt: "2026-12-23T00:00:00.000Z",
            version: 1,
            data: { id: "spc_cycle_b", parentId: "spc_cycle_a" },
          },
        ]),
      ).toThrow(/Cyclic parent dependency/);
    } finally {
      await migrationStore.close();
      migDisk.close();
      await session.dispose();
      disk.close();
    }
  });

  test("regression (Seat1 P1-C): zero-map paused run at commit_entities MUST NOT bypass has_user_content gate", async () => {
    const vaultId = createLocalVaultId();
    const fs = createMemVaultFs();
    const { disk, session } = await seedSampleVault(
      vaultId,
      join(tmpDir, resolveLocalVaultDbName(vaultId)),
      fs,
    );
    const migDisk = openDiskExecutor(join(tmpDir, resolveLocalVaultMigrationDbName(vaultId)));
    const migrationStore = await openFirstBindMigrationStore(vaultId, { executor: migDisk.executor });
    const remote = createFakeRemote();
    try {
      await migrationStore.upsertRun({
        runId: "run_zero_map_commit",
        sourceVaultId: vaultId,
        binding: DEFAULT_BINDING,
        phase: "paused_retryable",
        resumeFromPhase: "commit_entities",
        backupZipPath: null,
        backupSha256: null,
        nonEmptyDecision: null,
        errorCode: "NETWORK",
        errorMessage: "dropped before any remote write",
        updatedAt: "2026-12-23T02:00:00.000Z",
      });
      const res = await resumeFirstBindMigration(
        buildDeps("run_zero_map_commit", vaultId, session, migrationStore, remote, {
          preflight: () => {
            remote.preflightCalls += 1;
            return Promise.resolve({
              state: "has_user_content",
              binding: DEFAULT_BINDING,
              canWrite: true,
            });
          },
        }),
      );
      expect(res.phase).toBe("blocked_non_empty");
      expect(res.errorCode).toBe("TARGET_NON_EMPTY");
      expect(remote.uploadCalls).toBe(0);
      expect(remote.commitCalls).toBe(0);
    } finally {
      await migrationStore.close();
      migDisk.close();
      await session.dispose();
      disk.close();
    }
  });
});
