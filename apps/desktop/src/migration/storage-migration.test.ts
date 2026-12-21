import { describe, expect, test } from "bun:test";
import {
  asWorkspaceId,
  LEGACY_LOCAL_SYNC_STORAGE_VERSION,
  LEGACY_WIRE_PROTOCOL_VERSION,
  parseStorageMigrationRecord,
  sha256Hex,
  shouldResumeStorageMigrationForward,
  SYNC_MAX_PROTOCOL_VERSION,
} from "@inkade/core";
import {
  createScheduledMarkdownMirror,
  MIRROR_JOURNAL_FILENAME,
  MIRROR_MANIFEST_FILENAME,
  MIRROR_MANIFEST_VERSION,
  type MarkdownMirrorManifest,
  type MirrorFileSystem,
} from "../markdown-mirror.ts";
import {
  LocalToRemoteMigrationError,
  migrateLocalToRemote,
} from "../migration-engine.ts";
import { InMemoryMigrationCheckpointStore } from "./checkpoint.ts";
import {
  assertDesktopStorageWriterCurrent,
  DESKTOP_CHECKPOINT_FILENAME,
  DESKTOP_STORAGE_MIGRATION_RECORD_FILENAME,
  DesktopStorageMigrationError,
  runDesktopStorageMigration,
  type DesktopStorageMigrationStageHookEvent,
} from "./storage-migration.ts";
import type { MigrationCheckpoint, MigrationClientLike } from "./types.ts";

class MemoryMirrorFs implements MirrorFileSystem {
  readonly files = new Map<string, string>();
  failWritePattern: RegExp | null = null;
  failWriteError: Error | null = null;

  mkdir(): Promise<void> {
    return Promise.resolve();
  }

  readFile(filePath: string): Promise<string | null> {
    return Promise.resolve(this.files.get(filePath) ?? null);
  }

  writeFile(filePath: string, content: string): Promise<void> {
    if (this.failWritePattern?.test(filePath) && this.failWriteError) {
      const err = this.failWriteError;
      this.failWritePattern = null;
      this.failWriteError = null;
      return Promise.reject(err);
    }
    this.files.set(filePath, content);
    return Promise.resolve();
  }

  unlink(filePath: string): Promise<void> {
    this.files.delete(filePath);
    return Promise.resolve();
  }
}

function makeV3Checkpoint(): MigrationCheckpoint {
  return {
    mode: "merge_existing",
    clientId: "cli_desktop_v3_keep",
    targetWorkspaceId: asWorkspaceId("ws_desktop_mig"),
    idMapEntries: [["doc_old", "doc_new"]],
    redirectedDocumentEntries: [],
    completedBlobSha256s: ["a".repeat(64)],
    completedMutationIds: ["mut_1", "mut_2"],
    completedAttachmentIds: ["att_1"],
    skippedAttachmentIds: [],
    nextClientSeq: 42,
    writtenRanges: [
      {
        entityType: "document",
        count: 2,
        firstId: "doc_1",
        lastId: "doc_2",
        ids: ["doc_1", "doc_2"],
      },
    ],
    storageVersion: LEGACY_LOCAL_SYNC_STORAGE_VERSION,
    protocolVersion: LEGACY_WIRE_PROTOCOL_VERSION,
  };
}

function makeManifest(): MarkdownMirrorManifest {
  return {
    version: MIRROR_MANIFEST_VERSION,
    mirroredAt: "2026-12-20T00:00:00.000Z",
    documentCount: 1,
    sha256ByDocId: { doc_1: sha256Hex("# Doc 1") },
    relativePathByDocId: { doc_1: "general/doc-1.md" },
    conflicts: [],
  };
}

function seedDesktopDir(targetDir: string, fs: MemoryMirrorFs): void {
  fs.files.set(`${targetDir}/${DESKTOP_CHECKPOINT_FILENAME}`, JSON.stringify(makeV3Checkpoint()));
  fs.files.set(`${targetDir}/${MIRROR_MANIFEST_FILENAME}`, JSON.stringify(makeManifest()));
  fs.files.set(
    `${targetDir}/${MIRROR_JOURNAL_FILENAME}`,
    JSON.stringify({
      version: 1,
      mirroredAt: "2026-12-20T00:00:00.000Z",
      files: { doc_1: { path: "general/doc-1.md", sha256: sha256Hex("# Doc 1") } },
    }),
  );
}

describe("apps/desktop six-stage v3->v4 storage migration and checkpoint guard", () => {
  test("migrateLocalToRemote fails closed on unmigrated v3 MigrationCheckpoint without overwriting checkpoint store", async () => {
    const store = new InMemoryMigrationCheckpointStore();
    const v3Checkpoint = makeV3Checkpoint();
    await store.save("run_v3", v3Checkpoint);

    let caught: unknown = null;
    try {
      await migrateLocalToRemote({
        mode: "merge_existing",
        checkpointStore: store,
        checkpointKey: "run_v3",
        localClient: {} as MigrationClientLike,
        remoteClient: {} as MigrationClientLike,
      });
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(LocalToRemoteMigrationError);
    expect((caught as LocalToRemoteMigrationError).code).toBe("STORAGE_MIGRATION_REQUIRED");
    const storedAfter = await store.load("run_v3");
    expect(storedAfter?.clientId).toBe("cli_desktop_v3_keep");
    expect(storedAfter?.nextClientSeq).toBe(42);
    expect(storedAfter?.protocolVersion).toBe(LEGACY_WIRE_PROTOCOL_VERSION);
  });

  test("executes all 6 stages pausing ScheduledMarkdownMirrorController and preserving checkpoint identity", async () => {
    const targetDir = "/virtual/desktop-mirror";
    const fs = new MemoryMirrorFs();
    seedDesktopDir(targetDir, fs);
    const controller = createScheduledMarkdownMirror({
      intervalMs: 60_000,
      runMirror: () => Promise.resolve({ ok: true }),
    });
    controller.start();
    expect(controller.isScheduled()).toBe(true);
    let wasPausedDuringCopy = false;

    try {
      const result = await runDesktopStorageMigration({
        fs,
        targetDir,
        mirrorController: controller,
        onStage: (stage) => {
          if (stage === "after_copy") {
            wasPausedDuringCopy = !controller.isScheduled();
          }
        },
      });

      expect(wasPausedDuringCopy).toBe(true);
      expect(controller.isScheduled()).toBe(true);
      expect(result.status).toBe("migrated");
      expect(result.record.surface).toBe("desktop");
      expect(result.record.phase).toBe("completed");
      expect(result.record.clientIdHash).toBe(sha256Hex("cli_desktop_v3_keep"));
      expect(result.checkpoint?.clientId).toBe("cli_desktop_v3_keep");
      expect(result.checkpoint?.nextClientSeq).toBe(42);
      expect(result.checkpoint?.completedMutationIds).toEqual(["mut_1", "mut_2"]);
      expect(result.checkpoint?.writtenRanges).toHaveLength(1);
      expect(result.checkpoint?.storageVersion).toBe(4);
      expect(result.checkpoint?.protocolVersion).toBe(SYNC_MAX_PROTOCOL_VERSION);
      expect(fs.files.has(`${targetDir}/${DESKTOP_CHECKPOINT_FILENAME}.v3-backup`)).toBe(false);
    } finally {
      controller.stop();
    }
  });

  test("Fault 1 (crash recovery): pre-commit retains v3; post-commit resumes forward without rollback", async () => {
    for (const crashAt of ["after_copy", "after_reconcile"] as const) {
      const targetDir = `/virtual/crash-pre-${crashAt}`;
      const fs = new MemoryMirrorFs();
      seedDesktopDir(targetDir, fs);

      let crashErr: unknown = null;
      try {
        await runDesktopStorageMigration({
          fs,
          targetDir,
          onStage: (stage) => {
            if (stage === crashAt) throw new Error(`crash ${crashAt}`);
          },
        });
      } catch (err) {
        crashErr = err;
      }
      expect(crashErr).toBeInstanceOf(Error);
      expect((crashErr as Error).message).toContain(`crash ${crashAt}`);

      const cp = JSON.parse(
        fs.files.get(`${targetDir}/${DESKTOP_CHECKPOINT_FILENAME}`) ?? "{}",
      ) as MigrationCheckpoint;
      expect(cp.protocolVersion).toBe(LEGACY_WIRE_PROTOCOL_VERSION);
      expect(cp.nextClientSeq).toBe(42);
      expect(fs.files.has(`${targetDir}/${DESKTOP_CHECKPOINT_FILENAME}.v4-staging`)).toBe(false);
    }

    const postStages: readonly DesktopStorageMigrationStageHookEvent[] = [
      "after_commit_record",
      "after_pointer_switch",
      "after_verify",
      "after_cleanup",
    ];
    for (const crashAt of postStages) {
      const targetDir = `/virtual/crash-post-${crashAt}`;
      const fs = new MemoryMirrorFs();
      seedDesktopDir(targetDir, fs);

      let crashErr: unknown = null;
      try {
        await runDesktopStorageMigration({
          fs,
          targetDir,
          onStage: (stage) => {
            if (stage === crashAt) throw new Error(`crash ${crashAt}`);
          },
        });
      } catch (err) {
        crashErr = err;
      }
      expect(crashErr).toBeInstanceOf(Error);
      expect((crashErr as Error).message).toContain(`crash ${crashAt}`);

      const rawRec = fs.files.get(`${targetDir}/${DESKTOP_STORAGE_MIGRATION_RECORD_FILENAME}`) ?? null;
      const parsed = parseStorageMigrationRecord(rawRec);
      expect(parsed?.ok && shouldResumeStorageMigrationForward(parsed.value)).toBe(true);

      const resumed = await runDesktopStorageMigration({ fs, targetDir });
      expect(resumed.status).toBe("resumed_completed");
      expect(resumed.record.phase).toBe("completed");
      expect(resumed.checkpoint?.clientId).toBe("cli_desktop_v3_keep");
      expect(resumed.checkpoint?.nextClientSeq).toBe(42);
    }
  });

  test("Fault 2 (ENOSPC / QuotaExceededError): cleans staging and keeps v3 checkpoint/manifest/journal intact", async () => {
    const targetDir = "/virtual/desktop-enospc";
    const fs = new MemoryMirrorFs();
    seedDesktopDir(targetDir, fs);
    fs.failWritePattern = /\.v4-staging$/;
    fs.failWriteError = Object.assign(new Error("ENOSPC: disk full"), {
      name: "QuotaExceededError",
      code: "ENOSPC",
    });

    let caught: unknown = null;
    try {
      await runDesktopStorageMigration({ fs, targetDir });
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(DesktopStorageMigrationError);
    expect((caught as DesktopStorageMigrationError).code).toBe("QUOTA_EXCEEDED");
    expect(fs.files.has(`${targetDir}/${DESKTOP_CHECKPOINT_FILENAME}.v4-staging`)).toBe(false);
    const cp = JSON.parse(
      fs.files.get(`${targetDir}/${DESKTOP_CHECKPOINT_FILENAME}`) ?? "{}",
    ) as MigrationCheckpoint;
    expect(cp.clientId).toBe("cli_desktop_v3_keep");
    expect(cp.nextClientSeq).toBe(42);
    expect(cp.protocolVersion).toBe(LEGACY_WIRE_PROTOCOL_VERSION);
  });

  test("Fault 3 (concurrency) & Fault 4 (stale writer): serializes concurrent migrations and blocks stale generation", async () => {
    const targetDir = "/virtual/desktop-concurrent";
    const fs = new MemoryMirrorFs();
    seedDesktopDir(targetDir, fs);

    const [first, second] = await Promise.all([
      runDesktopStorageMigration({ fs, targetDir }),
      runDesktopStorageMigration({ fs, targetDir }),
    ]);

    expect([first.status, second.status].sort()).toEqual(["already_completed", "migrated"]);
    expect(first.checkpoint?.clientId).toBe("cli_desktop_v3_keep");
    expect(second.checkpoint?.nextClientSeq).toBe(42);

    let staleErr: unknown = null;
    try {
      await assertDesktopStorageWriterCurrent({ fs, targetDir, expectedGeneration: 0 });
    } catch (err) {
      staleErr = err;
    }
    expect(staleErr).toBeInstanceOf(DesktopStorageMigrationError);
    expect((staleErr as DesktopStorageMigrationError).code).toBe("STALE_WRITER");
  });

  test("F6: supports mirror-only directory migration, enforces mirror writer fence, and invokes rename when available", async () => {
    const targetDir = "/virtual/desktop-mirror-only";
    const fs = new MemoryMirrorFs();
    const renamed: Array<readonly [string, string]> = [];
    const atomicFs: MirrorFileSystem & { rename(from: string, to: string): Promise<void> } = {
      mkdir: () => fs.mkdir(),
      readFile: (p) => fs.readFile(p),
      writeFile: (p, c) => fs.writeFile(p, c),
      unlink: (p) => fs.unlink(p),
      rename(from, to) {
        renamed.push([from, to]);
        const content = fs.files.get(from);
        if (content === undefined) return Promise.reject(new Error(`ENOENT: ${from}`));
        fs.files.set(to, content);
        fs.files.delete(from);
        return Promise.resolve();
      },
    };
    fs.files.set(`${targetDir}/${MIRROR_MANIFEST_FILENAME}`, JSON.stringify(makeManifest()));
    fs.files.set(
      `${targetDir}/${MIRROR_JOURNAL_FILENAME}`,
      JSON.stringify({
        version: 1,
        mirroredAt: "2026-12-20T00:00:00.000Z",
        files: { doc_1: { path: "general/doc-1.md", sha256: sha256Hex("# Doc 1") } },
      }),
    );

    const migResult = await runDesktopStorageMigration({ fs: atomicFs, targetDir });
    expect(migResult.status).toBe("migrated");
    expect(migResult.record.phase).toBe("completed");
    expect(migResult.checkpoint).toBeNull();
    expect(renamed.length).toBeGreaterThan(0);

    // Markdown mirror must fail closed on stale writer generation or corrupt migration record.
    const { runMarkdownEscapeMirror } = await import("../markdown-mirror.ts");
    let mirrorErr: unknown = null;
    try {
      await runMarkdownEscapeMirror({
        fs: atomicFs,
        targetDir,
        spaces: [{ id: "spc_1", slug: "general", name: "General" }],
        pullAllDocuments: () => Promise.resolve([]),
        expectedWriterGeneration: 0,
      });
    } catch (err) {
      mirrorErr = err;
    }
    expect(mirrorErr).toBeInstanceOf(Error);

    // Tauri mirror fs must expose rename invoking mirror_rename.
    const { createTauriMirrorFileSystem } = await import("../mirror-tauri-fs.ts");
    const calls: Array<{ command: string; args?: Record<string, unknown> | undefined }> = [];
    const tauriFs = createTauriMirrorFileSystem({
      invoke: <T = unknown>(command: string, args?: Record<string, unknown>): Promise<T> => {
        calls.push({ command, args });
        if (command === "mirror_authorize_root") return Promise.resolve("/tmp/mirror" as T);
        return Promise.resolve(undefined as T);
      },
    });
    await tauriFs.authorizeRoot("h_1");
    expect(typeof (tauriFs as { rename?: unknown }).rename).toBe("function");
    await (tauriFs as { rename(a: string, b: string): Promise<void> }).rename(
      "/tmp/mirror/a.staging",
      "/tmp/mirror/a.json",
    );
    expect(calls.some((c) => c.command === "mirror_rename")).toBe(true);
  });

  test("loadOrMigrateCheckpoint defaults unversioned legacy checkpoint fromStorageVersion to LEGACY=3 and upgrades to v4", async () => {
    const targetDir = "/virtual/desktop-unversioned";
    const fs = new MemoryMirrorFs();
    const store = new InMemoryMigrationCheckpointStore();
    const unversioned: MigrationCheckpoint = {
      mode: "merge_existing",
      clientId: "cli_desktop_unversioned",
      targetWorkspaceId: asWorkspaceId("ws_desktop_mig"),
      idMapEntries: [],
      redirectedDocumentEntries: [],
      completedBlobSha256s: [],
      completedMutationIds: ["mut_legacy_u1"],
      completedAttachmentIds: [],
      skippedAttachmentIds: [],
      nextClientSeq: 5,
      writtenRanges: [],
    };
    await store.save("run_unversioned", unversioned);
    fs.files.set(`${targetDir}/${DESKTOP_CHECKPOINT_FILENAME}`, JSON.stringify(unversioned));
    fs.files.set(`${targetDir}/${MIRROR_MANIFEST_FILENAME}`, JSON.stringify(makeManifest()));
    fs.files.set(
      `${targetDir}/${MIRROR_JOURNAL_FILENAME}`,
      JSON.stringify({
        version: 1,
        mirroredAt: "2026-12-20T00:00:00.000Z",
        files: { doc_1: { path: "general/doc-1.md", sha256: sha256Hex("# Doc 1") } },
      }),
    );

    let err: unknown = null;
    try {
      await migrateLocalToRemote({
        mode: "merge_existing",
        checkpointStore: store,
        checkpointKey: "run_unversioned",
        autoMigrateStorage: { fs, targetDir },
        localClient: {} as MigrationClientLike,
        remoteClient: {} as MigrationClientLike,
      });
    } catch (caught) {
      err = caught;
    }
    expect(err).not.toBeNull();
    expect(err instanceof LocalToRemoteMigrationError && err.code === "STORAGE_MIGRATION_REQUIRED").toBe(false);

    const recordRaw = fs.files.get(`${targetDir}/${DESKTOP_STORAGE_MIGRATION_RECORD_FILENAME}`);
    expect(recordRaw).toBeTruthy();
    const parsed = parseStorageMigrationRecord(recordRaw ?? null);
    expect(parsed?.ok).toBe(true);
    if (parsed?.ok) {
      expect(parsed.value.fromStorageVersion).toBe(LEGACY_LOCAL_SYNC_STORAGE_VERSION);
      expect(parsed.value.toStorageVersion).toBe(4);
      expect(parsed.value.phase).toBe("completed");
    }
  });
});
