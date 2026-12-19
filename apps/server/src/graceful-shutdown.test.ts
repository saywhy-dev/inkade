import { describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
import { createInkadeApp } from "./app.ts";
import { gracefulStopListeningServer } from "./index.ts";
import { defineCommand } from "./application/command-contract.ts";
import { createExecutionContext } from "./application/execution-context.ts";
import {
  createTestApp,
  makeOwnerPrincipal,
  registerAutoCleanup,
  waitForCondition,
} from "./test/harness.ts";

registerAutoCleanup();

const STRONG_SECRET = "sz01-strong-random-secret-0123456789abcdef";

function withTempDir(fn: (dir: string) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "inkade-graceful-"));
  return fn(dir).finally(() => {
    rmSync(dir, { recursive: true, force: true });
  });
}

function plantStaleSyncBlob(dataDir: string, workspaceId: string, sha256: string): string {
  const actorDigest = "0".repeat(64);
  const blobDir = join(dataDir, "sync-staging", workspaceId, actorDigest, sha256);
  mkdirSync(blobDir, { recursive: true });
  writeFileSync(join(blobDir, "meta.json"), "{}");
  const past = new Date(Date.now() - 48 * 60 * 60 * 1000);
  utimesSync(join(blobDir, "meta.json"), past, past);
  utimesSync(blobDir, past, past);
  return blobDir;
}

describe("graceful shutdown, startup self-heal and sync blob pruning lifecycle", () => {
  test("shutdown rejects new requests, drains an in-flight request and deferred post-commit cleanup, then closes", async () => {
    const harness = await createTestApp({ prefix: "inkade-graceful-request-", inMemory: true });
    const instance = harness.instance;
    const owner = makeOwnerPrincipal();
    const doc = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "In-flight doc",
      contentMarkdown: "body",
      tags: [],
    });

    let requestEntered!: () => void;
    const requestEnteredPromise = new Promise<void>((resolve) => {
      requestEntered = resolve;
    });
    let releaseRequest!: () => void;
    const requestGate = new Promise<void>((resolve) => {
      releaseRequest = resolve;
    });
    const originalGetDocument = instance.services.document.getDocument.bind(
      instance.services.document,
    );
    instance.services.document.getDocument = async (...args) => {
      requestEntered();
      await requestGate;
      return originalGetDocument(...args);
    };

    const inFlight = instance.app.request(`http://localhost/api/v1/documents/${doc.id}`);
    await requestEnteredPromise;

    let cleanupStarted!: () => void;
    const cleanupStartedPromise = new Promise<void>((resolve) => {
      cleanupStarted = resolve;
    });
    let releaseCleanup!: () => void;
    const cleanupGate = new Promise<void>((resolve) => {
      releaseCleanup = resolve;
    });
    const slowCleanupCommand = defineCommand<{ readonly id: string }, undefined, string>({
      kind: "test.graceful_cleanup",
      mutating: false,
      mutatesSync: false,
      commit: ({ input, execCtx }) => {
        execCtx.postCommit?.enqueueCleanup("slow-graceful-cleanup", async () => {
          cleanupStarted();
          await cleanupGate;
        });
        return input.id;
      },
    });
    const pipelineRun = instance.services.commandPipeline.run(
      slowCleanupCommand,
      owner,
      { id: "cleanup-probe" },
      createExecutionContext({ transport: "rest" }),
    );
    await cleanupStartedPromise;

    let shutdownDone = false;
    const shutdownPromise = instance.shutdown({ graceMs: 2_000 }).then(() => {
      shutdownDone = true;
    });
    await Bun.sleep(20);
    expect(shutdownDone).toBe(false);

    releaseRequest();
    releaseCleanup();
    const response = await inFlight;
    expect(response.status).toBe(200);
    await response.arrayBuffer();
    await pipelineRun;
    await shutdownPromise;
    expect(shutdownDone).toBe(true);

    const rejected = await instance.app.request("http://localhost/api/v1/health");
    expect(rejected.status).toBe(503);
    await rejected.arrayBuffer();
  });

  test("startup prunes stale sync blobs, periodic timer prunes and is cleared on shutdown, shutdown prunes too", async () => {
    await withTempDir(async (dir) => {
      const dataDir = join(dir, "data");
      const dbPath = join(dir, "inkade.db");
      const staleAtStartup = plantStaleSyncBlob(dataDir, "ws_default", "a".repeat(64));
      const previousInterval = process.env.INKADE_SYNC_BLOB_PRUNE_INTERVAL_MS;
      process.env.INKADE_SYNC_BLOB_PRUNE_INTERVAL_MS = "35";
      let app: ReturnType<typeof createInkadeApp>;
      try {
        app = createInkadeApp({
          dbPath,
          dataDir,
          localAutoAuth: true,
          authSecret: STRONG_SECRET,
          enableBriefingScheduler: false,
          enableCalendarRefreshScheduler: false,
        });
      } finally {
        if (previousInterval === undefined) delete process.env.INKADE_SYNC_BLOB_PRUNE_INTERVAL_MS;
        else process.env.INKADE_SYNC_BLOB_PRUNE_INTERVAL_MS = previousInterval;
      }
      try {
        await app.ready;
        expect(existsSync(staleAtStartup)).toBe(false);

        const staleDuringRun = plantStaleSyncBlob(dataDir, "ws_default", "b".repeat(64));
        await waitForCondition(() => !existsSync(staleDuringRun), {
          timeoutMs: 2_000,
          label: "periodic sync blob prune",
        });

        const staleAtShutdown = plantStaleSyncBlob(dataDir, "ws_default", "c".repeat(64));
        await app.shutdown({ graceMs: 1_000 });
        expect(existsSync(staleAtShutdown)).toBe(false);

        const staleAfterShutdown = plantStaleSyncBlob(dataDir, "ws_default", "d".repeat(64));
        await Bun.sleep(120);
        expect(existsSync(staleAfterShutdown)).toBe(true);
      } finally {
        await app.shutdown({ graceMs: 100 }).catch(() => undefined);
      }
    });
  });

  test("startup drains pending blob unlinks and schedules repair for missing semantic chunks", async () => {
    await withTempDir(async (dir) => {
      const dataDir = join(dir, "data");
      const dbPath = join(dir, "inkade.db");
      const appOptions = {
        dbPath,
        dataDir,
        localAutoAuth: true,
        authSecret: STRONG_SECRET,
        enableBriefingScheduler: false,
        enableCalendarRefreshScheduler: false,
      };
      const app = createInkadeApp(appOptions);
      const owner = makeOwnerPrincipal();
      let reopened: ReturnType<typeof createInkadeApp> | null = null;
      try {
        await app.ready;
        const doc = await app.services.document.createDocument(owner, {
          spaceId: DEFAULT_SPACE_IDS.research,
          kind: "article",
          title: "Semantic repair target",
          contentMarkdown: "Recover semantic chunks after a crash in the indexing pipeline.",
          tags: [],
        });
        await waitForCondition(
          async () =>
            (await app.kernel.searchRag.listEntityChunks(owner.workspaceId, {
              entityType: "document",
              entityId: doc.id,
            })).length > 0,
          { timeoutMs: 5_000, label: "initial semantic chunks" },
        );

        const chunkRows = app.sqlite
          .query<{ id: string }, [string, string]>(
            "SELECT id FROM entity_chunks WHERE workspace_id = ? AND entity_id = ?",
          )
          .all(owner.workspaceId, doc.id);
        for (const row of chunkRows) {
          app.sqlite.query("DELETE FROM chunk_embeddings WHERE chunk_id = ?").run(row.id);
        }
        app.sqlite
          .query("DELETE FROM entity_chunks WHERE workspace_id = ? AND entity_id = ?")
          .run(owner.workspaceId, doc.id);

        const storageKey = `${owner.workspaceId}/sha256/ab/${"ab".repeat(32)}`;
        const physicalPath = join(dataDir, "attachments", storageKey);
        mkdirSync(dirname(physicalPath), { recursive: true });
        writeFileSync(physicalPath, "pending-unlink-bytes");
        await app.kernel.blob.recordPendingBlobUnlink(
          owner.workspaceId,
          storageKey,
          storageKey,
          new Date().toISOString(),
        );
        app.close();

        reopened = createInkadeApp(appOptions);
        await reopened.ready;
        expect(existsSync(physicalPath)).toBe(false);
        expect(await reopened.kernel.blob.listPendingBlobUnlinks(owner.workspaceId)).toEqual([]);

        await waitForCondition(
          async () =>
            (await reopened!.kernel.searchRag.listEntityChunks(owner.workspaceId, {
              entityType: "document",
              entityId: doc.id,
            })).length > 0,
          { timeoutMs: 5_000, label: "semantic chunk repair after restart" },
        );
        await waitForCondition(
          () => {
            const row = reopened!.sqlite
              .query<{ count: number }, []>("SELECT COUNT(*) AS count FROM chunk_embeddings")
              .get();
            return Number(row?.count ?? 0) > 0;
          },
          { timeoutMs: 5_000, label: "semantic chunk embeddings repaired" },
        );
      } finally {
        await reopened?.shutdown({ graceMs: 1_000 }).catch(() => undefined);
        await app.shutdown({ graceMs: 100 }).catch(() => undefined);
      }
    });
  });

  test("gracefulStopListeningServer stops accepting, drains work, and bounds a hung soft stop", async () => {
    const calls: Array<boolean | undefined> = [];
    let drainStarted = false;
    const server = {
      stop(closeActiveConnections?: boolean): Promise<void> | void {
        calls.push(closeActiveConnections);
        if (closeActiveConnections === false) {
          return new Promise<void>(() => {});
        }
        return Promise.resolve();
      },
    };
    const startedAt = Date.now();
    await gracefulStopListeningServer(server, {
      graceMs: 40,
      drain: async () => {
        drainStarted = true;
        await Bun.sleep(5);
      },
    });
    expect(calls[0]).toBe(false);
    expect(calls).toContain(true);
    expect(drainStarted).toBe(true);
    expect(Date.now() - startedAt).toBeLessThan(1_000);
  });
});
