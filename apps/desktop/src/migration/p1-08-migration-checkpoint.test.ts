/* eslint-disable boundaries/dependencies -- P1-08 dual-real-service integration test must drive both the server app and the desktop migration engine. */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ID_PREFIXES,
  SYNC_ENTITY_TYPES,
  SYNC_MAX_PROTOCOL_VERSION,
  SYNC_MIN_PROTOCOL_VERSION,
  asAttachmentId,
  asDocumentId,
  asEntityAttachmentId,
  asEntityPropertySchemaId,
  asObjectId,
  asSpaceId,
  asTaskId,
  createClientDeterministicId,
  syncMutationOpSchema,
  type CustomEntityType,
  type OpenEntityType,
  type SyncEntityType,
  type SyncMutationEnvelope,
  type SyncMutationOp,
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

const BUILTIN_SYNC_TYPE_SET: ReadonlySet<string> = new Set(SYNC_ENTITY_TYPES.values);

function isBuiltInSyncType(entityType: OpenEntityType): entityType is SyncEntityType {
  return BUILTIN_SYNC_TYPE_SET.has(entityType);
}

function toMigrationClient(
  client: InkadeClient,
  options: {
    readonly failPushAfter?: number;
    readonly failOnTaskPushAfter?: number;
    readonly onPush?: (ops: readonly SyncMutationOp[]) => void;
  } = {},
): MigrationClientLike {
  let pushes = 0;
  let taskPushes = 0;
  return {
    sync: {
      pull: (input) => client.sync.pull(input),
      push: (input) => {
        pushes += 1;
        options.onPush?.(input.mutations.map((m) => m.op));
        if (
          input.mutations.some(
            (mutation) =>
              mutation.op.op === "object.upsert" && mutation.op.entityType === "task",
          )
        ) {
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
      getOversizeEntity: (entityType, entityId) => {
        if (!isBuiltInSyncType(entityType)) {
          return Promise.reject(
            new Error(`Unsupported oversize entityType in SDK wrapper: ${entityType}`),
          );
        }
        return client.sync.getOversizeEntity(entityType, entityId);
      },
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
  const docId = asDocumentId(createClientDeterministicId(ID_PREFIXES.document));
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
          op: "object.upsert",
          entityType: "document",
          entityId: docId,
          payload: {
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
          op: "object.upsert",
          entityType: "task",
          entityId: asTaskId(taskId),
          payload: { spaceId: RESEARCH_SPACE, title: `P1-08 task ${i}` },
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

  test("object_type + entity_property_schema + custom:* + object_blob (blobId) 双真服务全量迁移零漂移且零 V2 op.kind", async () => {
    const source = startApp();
    const target = startApp();
    await Promise.all([source.app.ready, target.app.ready]);

    const customType: CustomEntityType = "custom:brief_card";
    const uploaded = await source.client.attachments.upload({
      filename: "cover.png",
      mimeType: "image/png",
      data: new Uint8Array([1, 2, 3, 4]),
    });
    const coverBlobId = asAttachmentId(uploaded.attachment.id);
    const parentObjId = asObjectId(createClientDeterministicId(ID_PREFIXES.object));
    const childObjId = asObjectId(createClientDeterministicId(ID_PREFIXES.object));
    const blobBindId = asEntityAttachmentId(createClientDeterministicId(ID_PREFIXES.entityAttachment));
    const schemaId = asEntityPropertySchemaId(createClientDeterministicId(ID_PREFIXES.entityPropertySchema));
    const cid = "p1_08_open_seed";

    const pushStep1 = await source.client.sync.push({
      clientId: cid,
      protocolVersion: SYNC_MAX_PROTOCOL_VERSION,
      mutations: [
        {
          mutationId: "mut_seed_oty",
          clientId: cid,
          clientSeq: 1,
          partitionKey: `object_type:${customType}`,
          createdAt: "2026-12-15T00:00:00.000Z",
          op: {
            op: "object.upsert",
            entityType: "object_type",
            entityId: customType,
            payload: {
              name: "Brief Card",
              pluralName: "Brief Cards",
              icon: "clipboard",
              description: "Open object brief card",
              capabilities: ["cvrRoot", "spaceScoped", "scope", "attachments", "customProperties"],
              defaultLayout: "cards",
              allowAgentWrite: false,
            },
          },
        },
        {
          mutationId: "mut_seed_eps",
          clientId: cid,
          clientSeq: 2,
          partitionKey: `eps:${schemaId}`,
          createdAt: "2026-12-15T00:00:00.000Z",
          op: {
            op: "relation.mutate",
            relation: "entity_property_schema",
            action: "upsert",
            entityId: schemaId,
            entityType: customType,
            scopeType: "space",
            scopeId: RESEARCH_SPACE,
            fields: [{ key: "priority", label: "Priority", type: "text" }],
          },
        },
        {
          mutationId: "mut_seed_obj_parent",
          clientId: cid,
          clientSeq: 3,
          partitionKey: `obj:${parentObjId}`,
          createdAt: "2026-12-15T00:00:00.000Z",
          op: {
            op: "object.upsert",
            entityType: customType,
            entityId: parentObjId,
            payload: {
              spaceId: RESEARCH_SPACE,
              title: "Root Brief",
              summary: "",
              data: { stage: "seed" },
            },
          },
        },
        {
          mutationId: "mut_seed_obj_child",
          clientId: cid,
          clientSeq: 4,
          partitionKey: `obj:${childObjId}`,
          createdAt: "2026-12-15T00:00:00.000Z",
          op: {
            op: "object.upsert",
            entityType: customType,
            entityId: childObjId,
            payload: {
              spaceId: RESEARCH_SPACE,
              parentId: parentObjId,
              title: "Child Brief",
              summary: "Attached brief",
              coverBlobId,
              data: { priority: "high" },
            },
          },
        },
        {
          mutationId: "mut_seed_blob",
          clientId: cid,
          clientSeq: 5,
          partitionKey: `${customType}:${childObjId}`,
          createdAt: "2026-12-15T00:00:00.000Z",
          op: {
            op: "relation.mutate",
            relation: "object_blob",
            action: "bind",
            entityId: blobBindId,
            blobId: coverBlobId,
            targetType: customType,
            targetId: childObjId,
            role: "cover",
            source: "explicit",
          },
        },
      ],
    });
    expect(pushStep1.results.every((r) => r.status === "applied")).toBe(true);

    const pushedOps: SyncMutationOp[] = [];
    const result = await migrateLocalToRemote({
      mode: "merge_existing",
      localClient: toMigrationClient(source.client),
      remoteClient: toMigrationClient(target.client, {
        onPush: (ops) => pushedOps.push(...ops),
      }),
    });

    const typeIdx = pushedOps.findIndex(
      (op) => op.op === "object.upsert" && op.entityType === "object_type" && op.entityId === customType,
    );
    const customIdx = pushedOps.findIndex(
      (op) => op.op === "object.upsert" && op.entityType === customType,
    );
    expect(typeIdx).toBeGreaterThanOrEqual(0);
    expect(customIdx).toBeGreaterThan(typeIdx);

    for (const op of pushedOps) {
      expect("kind" in op).toBe(false);
      expect(syncMutationOpSchema.safeParse(op).success).toBe(true);
    }

    expect(result.migratedEntitiesByType.objectTypes).toBeGreaterThanOrEqual(1);
    expect(result.migratedEntitiesByType.customObjects).toBe(2);
    expect(result.migratedEntitiesByType.objectBlobs).toBeGreaterThanOrEqual(1);
    expect(result.reconciliation.verified).toBe(true);
    expect(result.reconciliation.byEntityType.object_type.matched).toBe(true);
    expect(result.reconciliation.byEntityType.object_blob.matched).toBe(true);
    expect(result.reconciliation.byEntityType[customType]?.matched).toBe(true);
    expect(result.reconciliation.byEntityType[customType]?.targetVerified).toBe(2);

    const counts = await pullEntityCount(toMigrationClient(target.client));
    expect(counts["object_type"]).toBeGreaterThanOrEqual(1);
    expect(counts[customType]).toBe(2);
    expect(counts["object_blob"]).toBeGreaterThanOrEqual(1);
  });

  test("attaches checkpointPersistError and warns when saving failure checkpoint fails", async () => {
    const source = startApp();
    const target = startApp();
    await Promise.all([source.app.ready, target.app.ready]);
    await seedSource(source.client, 2);

    const checkpointSaveError = new Error("disk full while saving checkpoint");
    const warnings: unknown[][] = [];
    const origWarn = console.warn;
    console.warn = (...args: unknown[]) => {
      warnings.push(args);
    };

    let failCheckpointSave = false;
    let caught: LocalToRemoteMigrationError | null = null;
    try {
      await migrateLocalToRemote({
        mode: "merge_existing",
        localClient: toMigrationClient(source.client),
        remoteClient: toMigrationClient(target.client, {
          failPushAfter: 0,
          onPush: () => {
            failCheckpointSave = true;
          },
        }),
        checkpointStore: {
          load: () => Promise.resolve(null),
          save: () =>
            failCheckpointSave ? Promise.reject(checkpointSaveError) : Promise.resolve(),
        },
        checkpointKey: "p1-08-checkpoint-write-fail",
      });
    } catch (error) {
      if (error instanceof LocalToRemoteMigrationError) caught = error;
    } finally {
      console.warn = origWarn;
    }

    expect(caught).not.toBeNull();
    expect(caught!.checkpointPersistError).toBe(checkpointSaveError);
    expect(caught!.cause).toBeInstanceOf(Error);
    expect((caught!.cause as Error).message).toContain("injected migration push failure");
    expect(
      warnings.some((entry) => String(entry[0]).includes("failed persisting failure checkpoint")),
    ).toBe(true);
  });
});
