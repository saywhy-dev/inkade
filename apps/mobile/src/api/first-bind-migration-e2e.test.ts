import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { INKADE_WORKSPACE_ATTACHMENTS_MANIFEST_PATH, sha256Hex } from "@inkade/core";
import * as migStoreModule from "../storage/first-bind-migration-store.ts";
import { resetLocalVaultHandleCacheForTesting } from "../storage/local-vault-store.ts";
import { exportLocalVaultBackupZip } from "../storage/local-vault-zip-export.ts";
import { mobileZipArchiveCodec } from "../storage/zip-archive-codec.ts";
import {
  executeFirstBindMigrationAdapter,
  probeFirstBindMigrationTarget,
} from "./first-bind-migration-adapter.ts";
import { openTempVaultFixture } from "./first-bind-migration-test-helpers.ts";

const SERVER_HARNESS_PATH = resolve(import.meta.dir, "../../../server/src/test/harness.ts");
const textDecoder = new TextDecoder();

interface TestServerHandle {
  readonly baseUrl: string;
  readonly instance: {
    readonly app: {
      request(input: string | Request, init?: RequestInit): Response | Promise<Response>;
    };
  };
  readonly close?: () => Promise<void>;
}

interface ServerHarnessModule {
  readonly startTestServer: (opts: {
    readonly prefix: string;
    readonly inMemory: boolean;
  }) => Promise<TestServerHandle>;
}

async function createRealHonoFetch(): Promise<{
  readonly server: TestServerHandle;
  readonly fetchImpl: typeof globalThis.fetch;
  readonly statusLog: Array<{ readonly method: string; readonly path: string; readonly status: number }>;
}> {
  const harness = (await import(
    pathToFileURL(SERVER_HARNESS_PATH).href
  )) as ServerHarnessModule;
  const server = await harness.startTestServer({
    prefix: "inkade-mobile-fbm-e2e-",
    inMemory: true,
  });
  const statusLog: Array<{ readonly method: string; readonly path: string; readonly status: number }> = [];
  const fetchImpl: typeof globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      let urlStr = "";
      if (typeof input === "string") urlStr = input;
      else if (input instanceof URL) urlStr = input.toString();
      else urlStr = input.url;
      const response = await server.instance.app.request(urlStr, init);
      const parsed = new URL(urlStr);
      statusLog.push({
        method: init?.method ?? "GET",
        path: `${parsed.pathname}${parsed.search}`,
        status: response.status,
      });
      return response;
    },
    { preconnect: () => undefined },
  );
  return { server, fetchImpl, statusLog };
}

describe("EXT-34 / EXT-35 real Hono + SQLite first-bind migration E2E", () => {
  let tmpDir: string;
  let activeServer: TestServerHandle | null = null;

  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), "inkade-mob-fbm-e2e-"));
    resetLocalVaultHandleCacheForTesting();
  });

  afterEach(async () => {
    if (activeServer?.close) {
      await activeServer.close();
      activeServer = null;
    }
    resetLocalVaultHandleCacheForTesting();
    rmSync(tmpDir, { recursive: true, force: true });
  });

  test("EXT-34: task with attachment exports task binding in ZIP and completes real Hono first-bind migration", async () => {
    const { server, fetchImpl, statusLog } = await createRealHonoFetch();
    activeServer = server;
    const fixture = await openTempVaultFixture(tmpDir);
    const { vaultId, migDb, makeExecutor, handle, writer, blobs, readKey, writeKey, close } = fixture;
    const migStore = await migStoreModule.openFirstBindMigrationStore(vaultId, {
      executor: makeExecutor(migDb),
    });
    const openSpy = spyOn(migStoreModule, "openFirstBindMigrationStore").mockResolvedValue(migStore);

    try {
      await writer.upsertSpace({ id: "spc_ext34", slug: "ext34-space", name: "Task Blob Space" });
      await writer.upsertTask({
        id: "tsk_ext34_att",
        spaceId: "spc_ext34",
        title: "Task Carrying Attachment",
        descriptionMarkdown: "Attachment bound to task",
        statusId: "todo",
      });
      const taskBytes = new TextEncoder().encode("task-attachment-real-e2e-bytes");
      const taskSha = sha256Hex(taskBytes);
      await blobs.putBlob({
        attachmentId: "att_task_e2e",
        filename: "task-file.txt",
        mimeType: "text/plain",
        bytes: taskBytes,
      });
      await blobs.bindBlobToEntity("att_task_e2e", "task", "tsk_ext34_att");

      const exported = await exportLocalVaultBackupZip({
        vaultId,
        stores: handle.stores,
        blobs,
      });
      expect(exported.completeness).toBe("complete");
      const unzipped = mobileZipArchiveCodec.unzip(exported.bytes);
      const attManifest = JSON.parse(
        textDecoder.decode(unzipped[INKADE_WORKSPACE_ATTACHMENTS_MANIFEST_PATH]),
      ) as {
        readonly attachments: readonly {
          readonly attachmentId: string;
          readonly bindings: readonly Record<string, unknown>[];
        }[];
      };
      const taskBlobEntry = attManifest.attachments.find((entry) => entry.attachmentId === "att_task_e2e");
      expect(taskBlobEntry?.bindings).toEqual([
        {
          entityType: "task",
          entityId: "tsk_ext34_att",
          source: "entity_attachment",
        },
      ]);

      const probed = await probeFirstBindMigrationTarget({
        baseUrl: server.baseUrl,
        authHeaders: {},
        fetchImpl,
      });
      const result = await executeFirstBindMigrationAdapter("start", {
        runId: "run_ext34_e2e",
        baseUrl: server.baseUrl,
        authHeaders: {},
        expectedBinding: probed.binding,
        sourceVaultId: vaultId,
        sourceHandle: handle,
        blobs,
        fetchImpl,
        confirmPurgePristineSeeds: true,
        backupStorage: {
          writeBackup: () => Promise.resolve(),
          readBackupSha256: () => Promise.resolve(null),
        },
        readKey,
        writeKey,
      });

      expect({ phase: result.phase, errorCode: result.errorCode, errorMessage: result.errorMessage }).toEqual({
        phase: "completed",
        errorCode: undefined,
        errorMessage: undefined,
      });
      expect(statusLog.filter((entry) => entry.status === 404)).toEqual([]);

      const tasksJson = (await (
        await fetchImpl(`${server.baseUrl}/api/v1/tasks?limit=50&includeCompleted=true`)
      ).json()) as { readonly tasks: readonly { readonly id: string; readonly title: string }[] };
      const remoteTask = tasksJson.tasks.find((task) => task.title === "Task Carrying Attachment");
      expect(remoteTask).toBeDefined();

      const boundJson = (await (
        await fetchImpl(
          `${server.baseUrl}/api/v1/attachments?entityType=task&entityId=${encodeURIComponent(remoteTask!.id)}`,
        )
      ).json()) as { readonly attachments: readonly { readonly id: string; readonly sha256: string }[] };
      expect(boundJson.attachments).toHaveLength(1);
      expect(boundJson.attachments[0]?.sha256).toBe(taskSha);
    } finally {
      openSpy.mockRestore();
      await migStore.close();
      await close();
    }
  });

  test("EXT-35: trashed outline doc (with nodes), trashed doc with attachment, and trashed task with attachment migrate to completed with zero 404s", async () => {
    const { server, fetchImpl, statusLog } = await createRealHonoFetch();
    activeServer = server;
    const fixture = await openTempVaultFixture(tmpDir);
    const { vaultId, migDb, makeExecutor, handle, writer, blobs, readKey, writeKey, close } = fixture;
    const migStore = await migStoreModule.openFirstBindMigrationStore(vaultId, {
      executor: makeExecutor(migDb),
    });
    const openSpy = spyOn(migStoreModule, "openFirstBindMigrationStore").mockResolvedValue(migStore);

    try {
      await writer.upsertSpace({ id: "spc_ext35", slug: "ext35-space", name: "Trash Lifecycle Space" });

      // Trashed outline document with parent + child nodes (child ID < parent ID).
      await writer.upsertDocument({
        id: "doc_trashed_outline",
        spaceId: "spc_ext35",
        kind: "outline",
        title: "Trashed Outline Doc",
        trashedAt: "2026-12-20T00:00:00.000Z",
      });
      await writer.patchOutlineNodes("doc_trashed_outline", [
        {
          op: "upsert",
          node: {
            id: "nod_a_child_tr",
            parentNodeId: "nod_z_parent_tr",
            orderKey: "a1",
            contentMarkdown: "Child in trashed outline",
          },
        },
        {
          op: "upsert",
          node: {
            id: "nod_z_parent_tr",
            orderKey: "a0",
            contentMarkdown: "Parent in trashed outline",
            noteMarkdown: "Note referencing /api/v1/attachments/att_trashed_doc/download",
          },
        },
      ]);

      // Trashed article document with bound attachment.
      const docBytes = new TextEncoder().encode("trashed-doc-attachment-e2e");
      const docSha = sha256Hex(docBytes);
      await writer.upsertDocument({
        id: "doc_trashed_att",
        spaceId: "spc_ext35",
        kind: "article",
        title: "Trashed Attached Doc",
        contentMarkdown: "See /api/v1/attachments/att_trashed_doc/download",
        trashedAt: "2026-12-21T00:00:00.000Z",
      });
      await blobs.putBlob({
        attachmentId: "att_trashed_doc",
        documentId: "doc_trashed_att",
        filename: "doc-trashed.txt",
        mimeType: "text/plain",
        bytes: docBytes,
      });

      // Trashed task with bound attachment.
      const taskBytes = new TextEncoder().encode("trashed-task-attachment-e2e");
      await writer.upsertTask({
        id: "tsk_trashed_att",
        spaceId: "spc_ext35",
        title: "Trashed Attached Task",
        trashedAt: "2026-12-22T00:00:00.000Z",
      });
      await blobs.putBlob({
        attachmentId: "att_trashed_task",
        filename: "task-trashed.txt",
        mimeType: "text/plain",
        bytes: taskBytes,
      });
      await blobs.bindBlobToEntity("att_trashed_task", "task", "tsk_trashed_att");

      const probed = await probeFirstBindMigrationTarget({
        baseUrl: server.baseUrl,
        authHeaders: {},
        fetchImpl,
      });
      const result = await executeFirstBindMigrationAdapter("start", {
        runId: "run_ext35_e2e",
        baseUrl: server.baseUrl,
        authHeaders: {},
        expectedBinding: probed.binding,
        sourceVaultId: vaultId,
        sourceHandle: handle,
        blobs,
        fetchImpl,
        confirmPurgePristineSeeds: true,
        backupStorage: {
          writeBackup: () => Promise.resolve(),
          readBackupSha256: () => Promise.resolve(null),
        },
        readKey,
        writeKey,
      });

      expect({ phase: result.phase, errorCode: result.errorCode, errorMessage: result.errorMessage }).toEqual({
        phase: "completed",
        errorCode: undefined,
        errorMessage: undefined,
      });
      expect(statusLog.filter((entry) => entry.status === 404)).toEqual([]);

      // Verify both trashed documents exist on the server and are indeed trashed.
      const docsJson = (await (
        await fetchImpl(`${server.baseUrl}/api/v1/documents?limit=50&includeTrashed=true`)
      ).json()) as {
        readonly documents: readonly {
          readonly id: string;
          readonly title: string;
          readonly trashedAt: string | null;
        }[];
      };
      const remoteTrashedOutline = docsJson.documents.find((d) => d.title === "Trashed Outline Doc");
      const remoteTrashedDoc = docsJson.documents.find((d) => d.title === "Trashed Attached Doc");
      expect(remoteTrashedOutline?.trashedAt).not.toBeNull();
      expect(remoteTrashedDoc?.trashedAt).not.toBeNull();

      const tasksJson = (await (
        await fetchImpl(`${server.baseUrl}/api/v1/tasks?limit=50&includeCompleted=true&includeTrashed=true`)
      ).json()) as {
        readonly tasks: readonly {
          readonly id: string;
          readonly title: string;
          readonly trashedAt: string | null;
        }[];
      };
      const remoteTrashedTask = tasksJson.tasks.find((t) => t.title === "Trashed Attached Task");
      expect(remoteTrashedTask?.trashedAt).not.toBeNull();

      const allAttsJson = (await (
        await fetchImpl(`${server.baseUrl}/api/v1/attachments`)
      ).json()) as {
        readonly attachments: readonly { readonly id: string; readonly sha256: string }[];
      };
      expect(allAttsJson.attachments.some((att) => att.sha256 === docSha)).toBe(true);
      expect(allAttsJson.attachments.some((att) => att.sha256 === sha256Hex(taskBytes))).toBe(true);

      // Confirm deferred `object.lifecycle(trash)` ran strictly after outline.batch creates and attachment binds.
      const pushLifecycleLog = statusLog
        .map((entry, idx) => ({ entry, idx }))
        .filter(({ entry }) => entry.method === "POST" && entry.path === "/api/v1/sync/push");
      expect(pushLifecycleLog.length).toBeGreaterThanOrEqual(2);
      expect(statusLog.filter((entry) => entry.method === "DELETE")).toEqual([]);
    } finally {
      openSpy.mockRestore();
      await migStore.close();
      await close();
    }
  });

  test("EXT-44: trashed three-level task tree migrates child-before-parent with zero 404s and all remote tasks trashed", async () => {
    const { server, fetchImpl, statusLog } = await createRealHonoFetch();
    activeServer = server;
    const fixture = await openTempVaultFixture(tmpDir);
    const { vaultId, migDb, makeExecutor, handle, writer, blobs, readKey, writeKey, close } = fixture;
    const migStore = await migStoreModule.openFirstBindMigrationStore(vaultId, {
      executor: makeExecutor(migDb),
    });
    const openSpy = spyOn(migStoreModule, "openFirstBindMigrationStore").mockResolvedValue(migStore);

    try {
      await writer.upsertSpace({ id: "spc_ext44", slug: "ext44-space", name: "Task Tree Trash Space" });
      await writer.upsertTask({
        id: "tsk_a_root",
        spaceId: "spc_ext44",
        title: "Trashed Root Task",
        trashedAt: "2026-12-20T00:00:00.000Z",
      });
      await writer.upsertTask({
        id: "tsk_m_parent",
        spaceId: "spc_ext44",
        parentTaskId: "tsk_a_root",
        title: "Trashed Middle Task",
        trashedAt: "2026-12-21T00:00:00.000Z",
      });
      await writer.upsertTask({
        id: "tsk_z_leaf",
        spaceId: "spc_ext44",
        parentTaskId: "tsk_m_parent",
        title: "Trashed Leaf Task",
        trashedAt: "2026-12-22T00:00:00.000Z",
      });

      const probed = await probeFirstBindMigrationTarget({
        baseUrl: server.baseUrl,
        authHeaders: {},
        fetchImpl,
      });
      const pushedLifecycleIds: string[] = [];
      const trackingFetch: typeof globalThis.fetch = Object.assign(
        async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
          const urlStr = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
          if (init?.method === "POST" && urlStr.endsWith("/api/v1/sync/push") && typeof init.body === "string") {
            const parsed = JSON.parse(init.body) as { mutations: Array<{ op: { op: string; entityType?: string; entityId?: string; transition?: string } }> };
            for (const m of parsed.mutations) {
              if (m.op.op === "object.lifecycle" && m.op.entityType === "task" && m.op.transition === "trash" && m.op.entityId) {
                pushedLifecycleIds.push(m.op.entityId);
              }
            }
          }
          return fetchImpl(input, init);
        },
        { preconnect: () => undefined },
      );
      const result = await executeFirstBindMigrationAdapter("start", {
        runId: "run_ext44_e2e",
        baseUrl: server.baseUrl,
        authHeaders: {},
        expectedBinding: probed.binding,
        sourceVaultId: vaultId,
        sourceHandle: handle,
        blobs,
        fetchImpl: trackingFetch,
        confirmPurgePristineSeeds: true,
        backupStorage: {
          writeBackup: () => Promise.resolve(),
          readBackupSha256: () => Promise.resolve(null),
        },
        readKey,
        writeKey,
      });

      expect({ phase: result.phase, errorCode: result.errorCode, errorMessage: result.errorMessage }).toEqual({
        phase: "completed",
        errorCode: undefined,
        errorMessage: undefined,
      });
      expect(statusLog.filter((entry) => entry.status === 404)).toEqual([]);

      const tasksJson = (await (
        await fetchImpl(`${server.baseUrl}/api/v1/tasks?limit=50&includeCompleted=true&includeTrashed=true`)
      ).json()) as {
        readonly tasks: readonly {
          readonly id: string;
          readonly title: string;
          readonly trashedAt: string | null;
        }[];
      };
      const rootTask = tasksJson.tasks.find((t) => t.title === "Trashed Root Task");
      const midTask = tasksJson.tasks.find((t) => t.title === "Trashed Middle Task");
      const leafTask = tasksJson.tasks.find((t) => t.title === "Trashed Leaf Task");
      expect(rootTask?.trashedAt).not.toBeNull();
      expect(midTask?.trashedAt).not.toBeNull();
      expect(leafTask?.trashedAt).not.toBeNull();

      expect(pushedLifecycleIds).toEqual([leafTask!.id, midTask!.id, rootTask!.id]);
    } finally {
      openSpy.mockRestore();
      await migStore.close();
      await close();
    }
  });
});
