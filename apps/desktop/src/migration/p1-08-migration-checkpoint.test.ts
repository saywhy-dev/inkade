/* eslint-disable boundaries/dependencies -- P1-08 dual-real-service integration test must drive both the server app and the desktop migration engine. */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ID_PREFIXES,
  SYNC_MAX_PROTOCOL_VERSION,
  SYNC_MIN_PROTOCOL_VERSION,
  asSpaceId,
  asTaskId,
  createClientDeterministicId,
  type SyncMutationEnvelope,
} from "@inkade/core";
import {
  createInkadeClient,
  type InkadeClient,
} from "../../../../packages/sdk/src/client.ts";
import { createInkadeApp, type InkadeAppInstance } from "../../../server/src/app.ts";
import { InMemoryMigrationCheckpointStore } from "./checkpoint.ts";
import { migrateLocalToRemote } from "../migration-engine.ts";
import {
  LocalToRemoteMigrationError,
  type MigrationClientLike,
  type MigrationProgressPhase,
} from "./types.ts";

const RESEARCH_SPACE = asSpaceId("spc_research");
const TEMP_DIRS: string[] = [];
const APPS: InkadeAppInstance[] = [];

afterEach(() => {
  while (APPS.length > 0) APPS.pop()?.close();
  while (TEMP_DIRS.length > 0) rmSync(TEMP_DIRS.pop()!, { recursive: true, force: true });
});

function startApp(): { app: InkadeAppInstance; client: InkadeClient } {
  const dir = mkdtempSync(join(tmpdir(), "inkade-p1-08-mig-"));
  TEMP_DIRS.push(dir);
  const app = createInkadeApp({
    dbPath: join(dir, "inkade.db"),
    dataDir: dir,
    localAutoAuth: true,
  });
  APPS.push(app);
  const client = createInkadeClient({
    baseUrl: "http://inkade.test",
    fetch: (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
      const req = input instanceof Request ? input : new Request(input, init);
      return Promise.resolve(app.fetch(req));
    },
  });
  return { app, client };
}

function toMigrationClient(
  client: InkadeClient,
  options: {
    readonly failPushAfter?: number;
    readonly failOnTaskPushAfter?: number;
  } = {},
): MigrationClientLike {
  let pushes = 0;
  let taskPushes = 0;
  return {
    sync: {
      pull: (input) => client.sync.pull(input),
      push: (input) => {
        pushes += 1;
        if (input.mutations.some((mutation) => mutation.op.kind.startsWith("task."))) {
          taskPushes += 1;
        }
        if (
          (options.failPushAfter !== undefined && pushes > options.failPushAfter) ||
          (options.failOnTaskPushAfter !== undefined && taskPushes > options.failOnTaskPushAfter)
        ) {
          return Promise.reject(new Error("injected migration push failure"));
        }
        return client.sync.push(input);
      },
      uploadBlobChunk: (sha256, chunkIndex, totalChunks, bytes) =>
        client.sync.uploadBlobChunk(sha256, chunkIndex, totalChunks, bytes),
      getOversizeEntity: (entityType, entityId) =>
        client.sync.getOversizeEntity(entityType, entityId),
    },
    attachments: {
      download: (id) => client.attachments.download(id),
      upload: (input) => client.attachments.upload(input),
    },
    auth: {
      whoami: () => client.auth.whoami(),
    },
  };
}

async function pullEntityCount(client: MigrationClientLike): Promise<Record<string, number>> {
  let cursor: string | undefined;
  const counts: Record<string, number> = {};
  for (;;) {
    const response = await client.sync.pull({
      clientId: "p1_08_verifier",
      minProtocolVersion: SYNC_MIN_PROTOCOL_VERSION,
      maxProtocolVersion: SYNC_MAX_PROTOCOL_VERSION,
      mode: "bootstrap_full",
      lastSyncSeq: 0,
      ...(cursor ? { cursor } : {}),
    });
    for (const entry of response.entries) {
      if (entry.op !== "put") continue;
      counts[entry.entityType] = (counts[entry.entityType] ?? 0) + 1;
    }
    if (!response.hasMore) break;
    if (!response.nextCursor || response.nextCursor === cursor) break;
    cursor = response.nextCursor;
  }
  return counts;
}

async function seedSource(client: InkadeClient, taskCount: number): Promise<void> {
  const cid = "p1_08_seed";
  const docId = createClientDeterministicId(ID_PREFIXES.document);
  const docRes = await client.sync.push({
    clientId: cid,
    protocolVersion: SYNC_MAX_PROTOCOL_VERSION,
    mutations: [
      {
        mutationId: "mut_p1_08_doc",
        clientId: cid,
        clientSeq: 1,
        partitionKey: `doc:${docId}`,
        createdAt: "2026-12-15T00:00:00.000Z",
        op: {
          kind: "document.create",
          entityId: docId,
          input: {
            spaceId: RESEARCH_SPACE,
            kind: "article",
            title: "Triage 036",
            contentMarkdown: "Body of triage-036",
            tags: ["triage", "p1-08"],
          },
        },
      },
    ],
  });
  expect(docRes.results[0]?.status).toBe("applied");

  for (let offset = 0; offset < taskCount; offset += 40) {
    const batch: SyncMutationEnvelope[] = [];
    for (let i = offset; i < Math.min(offset + 40, taskCount); i += 1) {
      const taskId = createClientDeterministicId(ID_PREFIXES.task);
      batch.push({
        mutationId: `mut_p1_08_task_${i}`,
        clientId: cid,
        clientSeq: i + 2,
        partitionKey: `task:${taskId}`,
        createdAt: "2026-12-15T00:00:00.000Z",
        op: {
          kind: "task.create",
          entityId: asTaskId(taskId),
          input: { spaceId: RESEARCH_SPACE, title: `P1-08 task ${i}` },
        },
      });
    }
    const res = await client.sync.push({
      clientId: cid,
      protocolVersion: SYNC_MAX_PROTOCOL_VERSION,
      mutations: batch,
    });
    expect(res.results.every((entry) => entry.status === "applied")).toBe(true);
  }
}

describe("P1-08 resumable migration with durable checkpoints (two real services)", () => {
  test("带标签文档 + 207 条任务完整迁移：严格对账 100% PASS，目标独立 entity_tag 索引齐全", async () => {
    const source = startApp();
    const target = startApp();
    await Promise.all([source.app.ready, target.app.ready]);
    await seedSource(source.client, 207);

    const result = await migrateLocalToRemote({
      mode: "merge_existing",
      localClient: toMigrationClient(source.client),
      remoteClient: toMigrationClient(target.client),
    });

    expect(result.reconciliation.verified).toBe(true);
    const counts = await pullEntityCount(toMigrationClient(target.client));
    expect(counts.entity_tag).toBeGreaterThanOrEqual(2);
    expect(counts.task).toBeGreaterThanOrEqual(207);
  });

  test("中途失败持久化检查点并汇报精确已写范围；从同一检查点续跑零重复且严格对账 PASS", async () => {
    const source = startApp();
    const target = startApp();
    await Promise.all([source.app.ready, target.app.ready]);
    await seedSource(source.client, 207);

    const store = new InMemoryMigrationCheckpointStore();
    const checkpointKey = "p1-08-resume-run";

    let caught: LocalToRemoteMigrationError | null = null;
    try {
      await migrateLocalToRemote({
        mode: "merge_existing",
        localClient: toMigrationClient(source.client),
        remoteClient: toMigrationClient(target.client, { failOnTaskPushAfter: 1 }),
        checkpointStore: store,
        checkpointKey,
      });
    } catch (error) {
      if (error instanceof LocalToRemoteMigrationError) caught = error;
    }

    expect(caught).not.toBeNull();
    const failed = caught!;
    expect(failed.failedPhase).toBe("pushing_entities" as MigrationProgressPhase);
    expect(failed.writtenRanges.length).toBeGreaterThan(0);
    expect(
      failed.writtenRanges.every(
        (range) => range.count > 0 && range.count === range.ids.length && Boolean(range.firstId && range.lastId),
      ),
    ).toBe(true);
    expect(
      failed.writtenRanges.some(
        (range) =>
          range.entityType === "task" ||
          range.entityType === "space" ||
          range.entityType === "workflow_state",
      ),
    ).toBe(true);
    expect(await store.load(checkpointKey)).not.toBeNull();

    const beforeResume = await pullEntityCount(toMigrationClient(target.client));
    expect(beforeResume.task).toBeGreaterThan(0);
    expect(beforeResume.task).toBeLessThan(207);

    const resumed = await migrateLocalToRemote({
      mode: "merge_existing",
      localClient: toMigrationClient(source.client),
      remoteClient: toMigrationClient(target.client),
      checkpointStore: store,
      checkpointKey,
    });

    expect(resumed.reconciliation.verified).toBe(true);
    const afterResume = await pullEntityCount(toMigrationClient(target.client));
    // Already-applied entities are idempotently skipped: totals match the source exactly.
    expect(afterResume.task).toBe(207);
    expect(afterResume.entity_tag).toBeGreaterThanOrEqual(2);
    // Every id reported as written before the failure is still present, exactly once.
    const failedTaskRange = failed.writtenRanges.find((range) => range.entityType === "task");
    expect(failedTaskRange).toBeDefined();
    const afterIds = new Set<string>();
    const pull = await toMigrationClient(target.client).sync.pull({
      clientId: "p1_08_verify_ids",
      minProtocolVersion: SYNC_MIN_PROTOCOL_VERSION,
      maxProtocolVersion: SYNC_MAX_PROTOCOL_VERSION,
      mode: "bootstrap_full",
      lastSyncSeq: 0,
    });
    for (const entry of pull.entries) {
      if (entry.entityType === "task" && entry.op === "put") afterIds.add(entry.entityId);
    }
    for (const id of failedTaskRange!.ids) expect(afterIds.has(id)).toBe(true);
  });
});
