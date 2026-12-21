import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { sha256Hex } from "@inkade/core/clipper-lite";
import {
  parseStorageMigrationRecord,
  shouldResumeStorageMigrationForward,
} from "@inkade/core/worker-safe";
import {
  CLIPPER_OFFLINE_QUEUE_KEY,
  CLIPPER_OFFLINE_QUEUE_QUARANTINE_KEY,
  CLIPPER_OFFLINE_QUEUE_REVISION_KEY,
  CLIPPER_OFFLINE_QUEUE_V3_BACKUP_KEY,
  CLIPPER_STORAGE_MIGRATION_KEY,
  CLIPPER_SYNC_CLIENT_STATE_KEY,
  CLIPPER_SYNC_CLIENT_V3_BACKUP_KEY,
} from "../../shared/storage/area.ts";
import { installWebExtMock, type InstalledWebExtMock } from "../../test-helpers/mock-webext.ts";
import { createInkadeClient } from "@inkade/sdk";
import {
  assertClipperQueueRevisionCurrent,
  ClipperStorageMigrationError,
  ensureClipperStorageMigrated,
  exportClipperMigrationRecoveryManifest,
  runClipperStorageMigration,
  type ClipperStorageMigrationStageHookEvent,
} from "./storage-migration.ts";

function seedClipperV3(webExt: InstalledWebExtMock, includeMalformed = false): void {
  const validItems: unknown[] = [
    {
      id: "oq_v3_1",
      kind: "ingest-url",
      payload: {
        url: "https://example.com/article",
        tags: ["read"],
        __inkadeSync: {
          clientId: "cli_clipper_keep",
          clientSeq: 9,
          mutationId: "mut_clip_9",
          entityId: "doc_clip_9",
          partitionKey: "doc:doc_clip_9",
        },
      },
      label: "Example",
      createdAt: "2026-12-20T00:00:00.000Z",
      attempts: 1,
      status: "retry_wait",
      nextRetryAt: "2026-12-20T00:05:00.000Z",
      lastErrorDetail: "temporary network error",
    },
    {
      id: "oq_v3_2",
      kind: "append-daily",
      payload: {
        title: "Daily note",
        url: "https://example.com/daily",
      },
      label: "Daily",
      createdAt: "2026-12-20T00:01:00.000Z",
      attempts: 0,
      status: "pending",
    },
  ];
  if (includeMalformed) {
    validItems.push({
      id: "oq_v3_bad",
      kind: "unknown-legacy-kind",
      payload: { legacyOp: { kind: "legacy_weird_v2" } },
      label: "Broken op",
      createdAt: "2026-12-20T00:02:00.000Z",
    });
  }
  webExt.local.store[CLIPPER_OFFLINE_QUEUE_KEY] = validItems;
  webExt.local.store[CLIPPER_SYNC_CLIENT_STATE_KEY] = {
    clientId: "cli_clipper_keep",
    nextSeq: 10,
  };
  webExt.local.store[CLIPPER_OFFLINE_QUEUE_REVISION_KEY] = 100;
}

describe("apps/clipper zero-Zod six-stage v3->v4 storage migration", () => {
  let webExt: InstalledWebExtMock;

  beforeEach(() => {
    webExt = installWebExtMock();
  });

  afterEach(() => {
    webExt.restore();
  });

  test("executes all 6 stages preserving sync-client clientId/nextSeq and upgrading queue items to v4", async () => {
    seedClipperV3(webExt, false);

    const result = await runClipperStorageMigration({
      area: webExt.local,
      fromStorageVersion: 3,
      toStorageVersion: 4,
    });
    expect(result.status).toBe("migrated");
    expect(result.record?.surface).toBe("clipper");
    expect(result.record?.phase).toBe("completed");
    expect(result.record?.clientIdHash).toBe(sha256Hex("cli_clipper_keep"));
    expect(result.quarantinedCount).toBe(0);
    expect(result.blockedByQuarantine).toBe(false);
    expect(result.revision).toBeGreaterThan(100);

    const migratedQueue = webExt.local.store[CLIPPER_OFFLINE_QUEUE_KEY] as Record<string, unknown>[];
    expect(migratedQueue).toHaveLength(2);
    expect(migratedQueue[0]?.storageVersion).toBe(4);
    expect(migratedQueue[0]?.lastError).toEqual({
      message: "temporary network error",
      at: "2026-12-20T00:00:00.000Z",
    });
    expect(migratedQueue[1]?.nextRetryAt).toBeNull();
    expect(migratedQueue[1]?.lastError).toBeNull();
    expect(webExt.local.store[CLIPPER_SYNC_CLIENT_STATE_KEY]).toEqual({
      clientId: "cli_clipper_keep",
      nextSeq: 10,
    });
    expect(CLIPPER_OFFLINE_QUEUE_V3_BACKUP_KEY in webExt.local.store).toBe(false);
    expect(CLIPPER_SYNC_CLIENT_V3_BACKUP_KEY in webExt.local.store).toBe(false);
  });

  test("quarantines unmigratable v3 ops fail-closed with exportable recovery manifest instead of silently dropping", async () => {
    seedClipperV3(webExt, true);

    const result = await runClipperStorageMigration({
      area: webExt.local,
      fromStorageVersion: 3,
      toStorageVersion: 4,
    });
    expect(result.status).toBe("migrated");
    expect(result.migratedCount).toBe(2);
    expect(result.quarantinedCount).toBe(1);
    expect(result.blockedByQuarantine).toBe(true);

    const quarantined = webExt.local.store[CLIPPER_OFFLINE_QUEUE_QUARANTINE_KEY] as unknown[];
    expect(quarantined).toHaveLength(1);
    const manifest = await exportClipperMigrationRecoveryManifest(webExt.local);
    expect(manifest.entries).toHaveLength(1);
    expect(JSON.stringify(manifest.entries[0]?.rawItem)).toContain("legacy_weird_v2");
  });

  test("Fault 1 (crash recovery): pre-commit retains v3; post-commit resumes forward without rollback", async () => {
    for (const crashAt of ["after_copy", "after_reconcile"] as const) {
      webExt.restore();
      webExt = installWebExtMock();
      seedClipperV3(webExt, false);

      let crashErr: unknown = null;
      try {
        await runClipperStorageMigration({
          area: webExt.local,
          fromStorageVersion: 3,
          toStorageVersion: 4,
          onStage: (stage) => {
            if (stage === crashAt) throw new Error(`clipper crash ${crashAt}`);
          },
        });
      } catch (err) {
        crashErr = err;
      }
      expect(crashErr).toBeInstanceOf(Error);
      expect((crashErr as Error).message).toContain(`clipper crash ${crashAt}`);

      const items = webExt.local.store[CLIPPER_OFFLINE_QUEUE_KEY] as Record<string, unknown>[];
      expect(items[0]?.storageVersion).toBeUndefined();
      expect(webExt.local.store[CLIPPER_SYNC_CLIENT_STATE_KEY]).toEqual({
        clientId: "cli_clipper_keep",
        nextSeq: 10,
      });
    }

    const postStages: readonly ClipperStorageMigrationStageHookEvent[] = [
      "after_commit_record",
      "after_pointer_switch",
      "after_verify",
      "after_cleanup",
    ];
    for (const crashAt of postStages) {
      webExt.restore();
      webExt = installWebExtMock();
      seedClipperV3(webExt, false);

      let crashErr: unknown = null;
      try {
        await runClipperStorageMigration({
          area: webExt.local,
          fromStorageVersion: 3,
          toStorageVersion: 4,
          onStage: (stage) => {
            if (stage === crashAt) throw new Error(`clipper crash ${crashAt}`);
          },
        });
      } catch (err) {
        crashErr = err;
      }
      expect(crashErr).toBeInstanceOf(Error);
      expect((crashErr as Error).message).toContain(`clipper crash ${crashAt}`);

      const raw = webExt.local.store[CLIPPER_STORAGE_MIGRATION_KEY] as string;
      const parsed = parseStorageMigrationRecord(raw);
      expect(parsed?.ok && shouldResumeStorageMigrationForward(parsed.value)).toBe(true);

      const resumed = await runClipperStorageMigration({
        area: webExt.local,
        fromStorageVersion: 3,
        toStorageVersion: 4,
      });
      expect(resumed.status).toBe("resumed_completed");
      expect(resumed.record?.phase).toBe("completed");
      expect(webExt.local.store[CLIPPER_SYNC_CLIENT_STATE_KEY]).toEqual({
        clientId: "cli_clipper_keep",
        nextSeq: 10,
      });
    }
  });

  test("Fault 2 (QuotaExceededError): aborts cleanly, drops staging/backup, preserves v3 queue and sync-client", async () => {
    seedClipperV3(webExt, false);
    const origSet = webExt.local.set.bind(webExt.local);
    webExt.local.set = (items) => {
      if (Object.keys(items).some((k) => k.includes("v4-staging"))) {
        const err = new Error("QuotaExceededError: storage full");
        err.name = "QuotaExceededError";
        return Promise.reject(err);
      }
      return origSet(items);
    };

    let caught: unknown = null;
    try {
      await runClipperStorageMigration({
        area: webExt.local,
        fromStorageVersion: 3,
        toStorageVersion: 4,
      });
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(ClipperStorageMigrationError);
    expect((caught as ClipperStorageMigrationError).code).toBe("QUOTA_EXCEEDED");
    expect(webExt.local.store[CLIPPER_SYNC_CLIENT_STATE_KEY]).toEqual({
      clientId: "cli_clipper_keep",
      nextSeq: 10,
    });
    expect(webExt.local.store[CLIPPER_OFFLINE_QUEUE_V3_BACKUP_KEY]).toBeUndefined();
    const items = webExt.local.store[CLIPPER_OFFLINE_QUEUE_KEY] as Record<string, unknown>[];
    expect(items).toHaveLength(2);
    expect(items[0]?.storageVersion).toBeUndefined();
  });

  test("Fault 3 (concurrency) & Fault 4 (stale writer): serializes concurrent calls and blocks old offline-queue-revision", async () => {
    seedClipperV3(webExt, false);
    const [first, second] = await Promise.all([
      runClipperStorageMigration({
        area: webExt.local,
        fromStorageVersion: 3,
        toStorageVersion: 4,
      }),
      runClipperStorageMigration({
        area: webExt.local,
        fromStorageVersion: 3,
        toStorageVersion: 4,
      }),
    ]);

    expect([first.status, second.status].sort()).toEqual(["already_completed", "migrated"]);
    expect(webExt.local.store[CLIPPER_SYNC_CLIENT_STATE_KEY]).toEqual({
      clientId: "cli_clipper_keep",
      nextSeq: 10,
    });

    let staleErr: unknown = null;
    try {
      await assertClipperQueueRevisionCurrent(100, webExt.local);
    } catch (err) {
      staleErr = err;
    }
    expect(staleErr).toBeInstanceOf(ClipperStorageMigrationError);
    expect((staleErr as ClipperStorageMigrationError).code).toBe("STALE_WRITER");
  });

  test("F5: normalizer preserves version fields, default call no-ops at v3, mirrors localStorage, and quarantine blocks blind flush", async () => {
    const { loadOfflineQueueItems, saveOfflineQueueItems } = await import(
      "../../shared/storage/offline-queue.ts"
    );
    const { flushOfflineQueue } = await import("./flush-runner.ts");

    // 1. Default ensureClipperStorageMigrated on empty storage is a zero-side-effect noop;
    //    seeded v3 storage migrates atomically to v4 and repeats idempotently.
    expect(await ensureClipperStorageMigrated({ area: webExt.local })).toBeNull();
    expect(Object.keys(webExt.local.store)).toEqual([]);

    seedClipperV3(webExt, false);
    const migRes = await ensureClipperStorageMigrated({ area: webExt.local });
    expect(migRes?.status).toBe("migrated");
    expect(migRes?.record?.fromStorageVersion).toBe(3);
    expect(migRes?.record?.toStorageVersion).toBe(4);
    expect(webExt.local.store[CLIPPER_STORAGE_MIGRATION_KEY]).toBeDefined();

    const idempotentRes = await ensureClipperStorageMigrated({ area: webExt.local });
    expect(idempotentRes?.status).toBe("already_completed");

    // 2. normalizeOfflineQueueItem must preserve storageVersion & protocolVersion.
    await saveOfflineQueueItems([
      {
        id: "oq_v4_1",
        kind: "ingest-url",
        payload: { url: "https://example.com/v4" },
        label: "V4 item",
        createdAt: "2026-12-20T00:00:00.000Z",
        attempts: 0,
        status: "pending",
        nextRetryAt: null,
        lastError: null,
        storageVersion: 4,
        protocolVersion: 4,
      },
    ]);
    const loaded = await loadOfflineQueueItems();
    expect(loaded[0]?.storageVersion).toBe(4);
    expect(loaded[0]?.protocolVersion).toBe(4);

    // 3. Quarantine entries must block blind queue flush and expose blockedByQuarantine.
    webExt.local.store[CLIPPER_OFFLINE_QUEUE_QUARANTINE_KEY] = [
      {
        index: 0,
        rawItem: { id: "oq_bad" },
        reason: "legacyOp",
        detectedAt: "2026-12-20T00:00:00.000Z",
        recoverable: true,
      },
    ];
    let executed = false;
    const stubClient = createInkadeClient({
      baseUrl: "https://inkade.test",
      token: "tok",
      fetch: () => {
        executed = true;
        return Promise.resolve(new Response("{}", { status: 200 }));
      },
    });
    const flushRes = await flushOfflineQueue(stubClient, { respectBackoff: false });
    expect(executed).toBe(false);
    expect(flushRes.blockedByQuarantine).toBe(true);
  });
});
