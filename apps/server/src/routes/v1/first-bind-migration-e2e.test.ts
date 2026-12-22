import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { CORE_ENTITY_TYPES, sha256Hex } from "@inkade/core";
import { registerAutoCleanup, startTestServer } from "../../test/harness.ts";

registerAutoCleanup();

const MOBILE_SRC_DIR = resolve(import.meta.dir, "../../../../mobile/src");

function loadMobileModule<T>(relPath: string): Promise<T> {
  return import(pathToFileURL(join(MOBILE_SRC_DIR, relPath)).href) as Promise<T>;
}

interface RealMigrationAdapterModule {
  readonly probeFirstBindMigrationTarget: (opts: {
    readonly baseUrl: string;
    readonly authHeaders: Readonly<Record<string, string>>;
    readonly fetchImpl?: typeof globalThis.fetch | undefined;
  }) => Promise<{ readonly binding: unknown }>;
  readonly executeFirstBindMigrationAdapter: (
    mode: "start" | "resume",
    opts: Record<string, unknown>,
  ) => Promise<{ readonly phase: string; readonly errorCode?: string; readonly errorMessage?: string }>;
}

interface RealLocalVaultBlobStore {
  putBlob(input: {
    readonly attachmentId: string;
    readonly documentId: string | null;
    readonly filename: string;
    readonly mimeType: string;
    readonly bytes: Uint8Array;
  }): Promise<unknown>;
}

interface RealLocalVaultHandle {
  readonly stores: {
    readonly replicaStore: {
      getEntity(entityType: string, entityId: string): Promise<{ readonly data: unknown } | null>;
    };
  };
  close(): Promise<void>;
}

interface RealLocalVaultWriter {
  upsertSpace(input: Record<string, unknown>): Promise<void>;
  upsertDocument(input: Record<string, unknown>): Promise<void>;
  patchOutlineNodes(docId: string, ops: readonly Record<string, unknown>[]): Promise<void>;
  upsertProject(input: Record<string, unknown>): Promise<void>;
  upsertTask(input: Record<string, unknown>): Promise<void>;
  upsertEntityLink(input: Record<string, unknown>): Promise<void>;
}

interface RealLocalVaultStoreModule {
  readonly LocalVaultWriter: new (opts: { readonly handle: RealLocalVaultHandle }) => RealLocalVaultWriter;
  readonly openLocalVaultStore: (
    vaultId: string,
    opts: { readonly executor: unknown },
  ) => Promise<RealLocalVaultHandle>;
  readonly resetLocalVaultHandleCacheForTesting: () => void;
}

interface RealLocalVaultBlobsModule {
  readonly LocalVaultBlobStore: new (opts: {
    readonly handle: RealLocalVaultHandle;
    readonly fs: Record<string, unknown>;
  }) => RealLocalVaultBlobStore;
}

interface RealMigStoreModule {
  readonly openFirstBindMigrationStore: (
    vaultId: string,
    opts: { readonly executor: unknown },
  ) => Promise<{ close(): Promise<void> }>;
}

interface RealVaultIdModule {
  readonly createLocalVaultId: () => string;
}

interface RealRegistryModule {
  readonly registerLocalVault: (
    vaultId: string,
    opts: {
      readonly readKey: (k: string) => string | null;
      readonly writeKey: (k: string, v: string) => void;
    },
  ) => void;
}

type SqlBindings = Parameters<ReturnType<InstanceType<typeof Database>["prepare"]>["run"]>;

function makeSqliteExecutor(db: InstanceType<typeof Database>) {
  return {
    exec: (sql: string) => {
      db.exec(sql);
      return Promise.resolve();
    },
    run: (sql: string, params: readonly unknown[] = []) => {
      const res = db.prepare(sql).run(...(params as SqlBindings));
      return Promise.resolve({ changes: res.changes, lastInsertRowid: Number(res.lastInsertRowid) });
    },
    get: <T>(sql: string, params: readonly unknown[] = []) =>
      Promise.resolve((db.prepare(sql).get(...(params as SqlBindings)) as T | undefined) ?? null),
    all: <T>(sql: string, params: readonly unknown[] = []) =>
      Promise.resolve(db.prepare(sql).all(...(params as SqlBindings)) as T[]),
  };
}

function createMemoryFs(): Record<string, unknown> {
  const files = new Map<string, Uint8Array>();
  return {
    ensureDir: () => Promise.resolve(),
    writeBytes: (rel: string, bytes: Uint8Array) => {
      files.set(rel, bytes.slice());
      return Promise.resolve();
    },
    readBytes: (rel: string) => {
      const hit = files.get(rel);
      return Promise.resolve(hit ? hit.slice() : null);
    },
    getSize: (rel: string) => {
      const hit = files.get(rel);
      return Promise.resolve(hit ? hit.byteLength : null);
    },
    exists: (rel: string) => Promise.resolve(files.has(rel)),
    rename: (from: string, to: string) => {
      const hit = files.get(from);
      if (!hit) return Promise.reject(new Error(`ENOENT: ${from}`));
      files.set(to, hit);
      files.delete(from);
      return Promise.resolve();
    },
    deleteFile: (rel: string) => {
      files.delete(rel);
      return Promise.resolve();
    },
    listFiles: () => Promise.resolve([]),
  };
}

describe("S4.3-fix-core real Hono + SQLite first-bind migration E2E", () => {
  let tmpDir: string;
  let resetCache: (() => void) | null = null;

  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), "inkade-fbm-e2e-"));
    resetCache?.();
  });

  afterEach(() => {
    resetCache?.();
    rmSync(tmpDir, { recursive: true, force: true });
  });

  test("migrates nested spaces, parent-child outline nodes, plain + attached docs, projects, open/done tasks (#literal), and links with zero HTTP mocks", async () => {
    const [
      adapterMod,
      blobsMod,
      migStoreModule,
      vaultIdMod,
      registryMod,
      storeMod,
    ] = await Promise.all([
      loadMobileModule<RealMigrationAdapterModule>("api/first-bind-migration-adapter.ts"),
      loadMobileModule<RealLocalVaultBlobsModule>("storage/local-vault-blobs.ts"),
      loadMobileModule<RealMigStoreModule>("storage/first-bind-migration-store.ts"),
      loadMobileModule<RealVaultIdModule>("storage/local-vault-id.ts"),
      loadMobileModule<RealRegistryModule>("storage/local-vault-registry.ts"),
      loadMobileModule<RealLocalVaultStoreModule>("storage/local-vault-store.ts"),
    ]);
    resetCache = storeMod.resetLocalVaultHandleCacheForTesting;
    resetCache();

    const server = await startTestServer({
      prefix: "inkade-fbm-e2e-srv-",
      inMemory: true,
    });
    const fetchImpl: typeof globalThis.fetch = Object.assign(
      (input: RequestInfo | URL, init?: RequestInit) => {
        const url =
          typeof input === "string"
            ? input
            : input instanceof URL
              ? input.toString()
              : input.url;
        return Promise.resolve(server.instance.app.request(url, init));
      },
      { preconnect: () => undefined },
    );

    const vaultId = vaultIdMod.createLocalVaultId();
    const vaultDb = new Database(join(tmpDir, "vault.db"));
    const migDb = new Database(join(tmpDir, "mig.db"));
    const kv = new Map<string, string>();
    const readKey = (k: string) => kv.get(k) ?? null;
    const writeKey = (k: string, v: string) => {
      kv.set(k, v);
    };
    registryMod.registerLocalVault(vaultId, { readKey, writeKey });

    const handle = await storeMod.openLocalVaultStore(vaultId, {
      executor: makeSqliteExecutor(vaultDb),
    });
    const writer = new storeMod.LocalVaultWriter({ handle });
    const blobs = new blobsMod.LocalVaultBlobStore({ handle, fs: createMemoryFs() });
    const migStore = await migStoreModule.openFirstBindMigrationStore(vaultId, {
      executor: makeSqliteExecutor(migDb),
    });
    const openSpy = spyOn(migStoreModule, "openFirstBindMigrationStore").mockResolvedValue(
      migStore,
    );

    try {
      // Nested spaces where child ID < parent ID lexicographically.
      await writer.upsertSpace({ id: "spc_z_parent", slug: "z-parent", name: "Parent Space" });
      await writer.upsertSpace({
        id: "spc_a_child",
        parentId: "spc_z_parent",
        slug: "a-child",
        name: "Child Space",
      });

      // Plain unattached document.
      await writer.upsertDocument({
        id: "doc_plain",
        spaceId: "spc_a_child",
        kind: "article",
        title: "Plain Guide",
        contentMarkdown: "Zero attachments here.",
        tags: ["plain"],
      });

      // Document with attachment.
      const attBytes = new TextEncoder().encode("real-e2e-attachment-payload");
      const attSha = sha256Hex(attBytes);
      await writer.upsertDocument({
        id: "doc_with_att",
        spaceId: "spc_z_parent",
        kind: "article",
        title: "Attached Guide",
        contentMarkdown: "See attachment: /api/v1/attachments/att_local_1/download",
      });
      await blobs.putBlob({
        attachmentId: "att_local_1",
        documentId: "doc_with_att",
        filename: "diagram.txt",
        mimeType: "text/plain",
        bytes: attBytes,
      });

      // Outline document with child ID < parent ID.
      await writer.upsertDocument({
        id: "doc_outline",
        spaceId: "spc_z_parent",
        kind: "outline",
        title: "Architecture Outline",
      });
      await writer.patchOutlineNodes("doc_outline", [
        {
          op: "upsert",
          node: {
            id: "nod_a_child",
            parentNodeId: "nod_z_parent",
            orderKey: "a1",
            contentMarkdown: "Child outline node",
          },
        },
        {
          op: "upsert",
          node: {
            id: "nod_z_parent",
            orderKey: "a0",
            contentMarkdown: "Parent outline node",
          },
        },
      ]);

      // Project with legacy local title + statusId alias.
      await writer.upsertProject({
        id: "prj_1",
        spaceId: "spc_a_child",
        title: "Stage 4B Launch",
        summary: "End-to-end real HTTP migration",
        statusId: "active",
      });

      // Open task containing #literal-tag to verify parseQuickSyntax: false.
      await writer.upsertTask({
        id: "tsk_z_open",
        spaceId: "spc_a_child",
        projectId: "prj_1",
        title: "Keep #literal-tag in title",
        descriptionMarkdown: "Do not strip #inline syntax",
        statusId: "todo",
        tags: ["keep"],
      });

      // Completed child task whose ID < parent ID (write parentTaskId directly to replica row since LocalVaultTaskInput omits parentTaskId).
      await writer.upsertTask({
        id: "tsk_a_done",
        spaceId: "spc_a_child",
        projectId: "prj_1",
        title: "Completed Subtask",
        statusId: "done",
        completedAt: "2026-12-22T12:00:00.000Z",
      });
      const doneRow = await handle.stores.replicaStore.getEntity("task", "tsk_a_done");
      expect(doneRow).not.toBeNull();
      vaultDb
        .prepare(
          "UPDATE local_replica_entities SET data_json = ? WHERE entity_type = 'task' AND entity_id = 'tsk_a_done'",
        )
        .run(
          JSON.stringify({ ...(doneRow!.data as Record<string, unknown>), parentTaskId: "tsk_z_open" }),
        );

      // Cross-entity links (plain doc -> project, open task -> child outline node).
      await writer.upsertEntityLink({
        id: "lnk_doc_prj",
        srcType: CORE_ENTITY_TYPES.byKey.Document,
        srcId: "doc_plain",
        srcSpaceId: "spc_a_child",
        dstType: CORE_ENTITY_TYPES.byKey.Project,
        dstId: "prj_1",
        dstSpaceId: "spc_a_child",
        relationKind: "relates_to",
      });
      await writer.upsertEntityLink({
        id: "lnk_tsk_nod",
        srcType: CORE_ENTITY_TYPES.byKey.Task,
        srcId: "tsk_z_open",
        srcSpaceId: "spc_a_child",
        dstType: CORE_ENTITY_TYPES.byKey.OutlineNode,
        dstId: "nod_a_child",
        dstSpaceId: "spc_z_parent",
        relationKind: "relates_to",
      });

      const probed = await adapterMod.probeFirstBindMigrationTarget({
        baseUrl: server.baseUrl,
        authHeaders: {},
        fetchImpl,
      });

      let switched = false;
      const result = await adapterMod.executeFirstBindMigrationAdapter("start", {
        runId: "run_real_e2e_1",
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
        onAtomicSwitch: () => {
          switched = true;
          return Promise.resolve();
        },
      });

      expect(result.phase).toBe("completed");
      expect(switched).toBe(true);

      // 1. Nested spaces readback.
      const spacesJson = (await (
        await fetchImpl(`${server.baseUrl}/api/v1/spaces`)
      ).json()) as { spaces: Array<{ id: string; slug: string; parentId: string | null }> };
      const parentSpace = spacesJson.spaces.find((s) => s.slug === "z-parent");
      const childSpace = spacesJson.spaces.find((s) => s.slug === "a-child");
      expect(parentSpace).toBeDefined();
      expect(childSpace).toBeDefined();
      expect(childSpace?.parentId).toBe(parentSpace!.id);

      // 2. Documents + attachment binding + orphan GC safety.
      const docsJson = (await (
        await fetchImpl(`${server.baseUrl}/api/v1/documents?limit=50`)
      ).json()) as { documents: Array<{ id: string; title: string; spaceId: string }> };
      const plainDoc = docsJson.documents.find((d) => d.title === "Plain Guide");
      const attachedDoc = docsJson.documents.find((d) => d.title === "Attached Guide");
      const outlineDoc = docsJson.documents.find((d) => d.title === "Architecture Outline");
      expect(plainDoc?.spaceId).toBe(childSpace!.id);
      expect(attachedDoc?.spaceId).toBe(parentSpace!.id);
      expect(outlineDoc).toBeDefined();

      const boundAttsJson = (await (
        await fetchImpl(
          `${server.baseUrl}/api/v1/attachments?entityType=document&entityId=${attachedDoc!.id}`,
        )
      ).json()) as { attachments: Array<{ id: string; sha256: string }> };
      expect(boundAttsJson.attachments).toHaveLength(1);
      expect(boundAttsJson.attachments[0]?.sha256).toBe(attSha);

      const attachedDocFull = (await (
        await fetchImpl(`${server.baseUrl}/api/v1/documents/${attachedDoc!.id}`)
      ).json()) as { document: { contentMarkdown: string } };
      expect(attachedDocFull.document.contentMarkdown).toContain(boundAttsJson.attachments[0]!.id);
      expect(attachedDocFull.document.contentMarkdown).not.toContain("att_local_1");

      const cleanupJson = (await (
        await fetchImpl(`${server.baseUrl}/api/v1/attachments/cleanup-orphans`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({}),
        })
      ).json()) as { deletedIds?: string[]; deletedCount?: number };
      expect(cleanupJson.deletedIds ?? []).not.toContain(boundAttsJson.attachments[0]!.id);

      // 3. Outline nodes hierarchy preserved.
      const nodesJson = (await (
        await fetchImpl(`${server.baseUrl}/api/v1/documents/${outlineDoc!.id}/nodes`)
      ).json()) as {
        nodes: Array<{ id: string; parentNodeId: string | null; contentMarkdown: string }>;
      };
      const parentNode = nodesJson.nodes.find((n) => n.contentMarkdown === "Parent outline node");
      const childNode = nodesJson.nodes.find((n) => n.contentMarkdown === "Child outline node");
      expect(parentNode?.parentNodeId).toBeNull();
      expect(childNode?.parentNodeId).toBe(parentNode!.id);

      // 4. Project mapped title -> name and preserved status + summary.
      const projectsJson = (await (
        await fetchImpl(`${server.baseUrl}/api/v1/projects`)
      ).json()) as {
        projects: Array<{ id: string; name: string; status: string; summary: string; spaceId: string }>;
      };
      const project = projectsJson.projects.find((p) => p.name === "Stage 4B Launch");
      expect(project?.spaceId).toBe(childSpace!.id);
      expect(project?.status).toBe("in_progress");
      expect(project?.summary).toBe("End-to-end real HTTP migration");

      // 5. Tasks: parseQuickSyntax: false + parentTaskId + completedAt fidelity.
      const tasksJson = (await (
        await fetchImpl(`${server.baseUrl}/api/v1/tasks?limit=50&includeCompleted=true`)
      ).json()) as {
        tasks: Array<{
          id: string;
          title: string;
          projectId: string | null;
          parentTaskId: string | null;
          completedAt: string | null;
        }>;
      };
      const openTask = tasksJson.tasks.find((t) => t.title === "Keep #literal-tag in title");
      const doneTask = tasksJson.tasks.find((t) => t.title === "Completed Subtask");
      expect(openTask).toBeDefined();
      expect(openTask?.projectId).toBe(project!.id);
      expect(openTask?.completedAt).toBeNull();
      expect(doneTask).toBeDefined();
      expect(doneTask?.parentTaskId).toBe(openTask!.id);
      expect(doneTask?.completedAt).not.toBeNull();

      // 6. Cross-entity links readback.
      const linksJson = (await (
        await fetchImpl(`${server.baseUrl}/api/v1/entity-links?limit=100`)
      ).json()) as {
        links: Array<{ srcType: string; srcId: string; dstType: string; dstId: string | null }>;
      };
      expect(
        linksJson.links.some(
          (l) =>
            l.srcType === "document" &&
            l.srcId === plainDoc!.id &&
            l.dstType === "project" &&
            l.dstId === project!.id,
        ),
      ).toBe(true);
      expect(
        linksJson.links.some(
          (l) =>
            l.srcType === "task" &&
            l.srcId === openTask!.id &&
            l.dstType === "outline_node" &&
            l.dstId === childNode!.id,
        ),
      ).toBe(true);
    } finally {
      openSpy.mockRestore();
      await migStore.close();
      await handle.close();
      vaultDb.close();
      migDb.close();
    }
  });
});
