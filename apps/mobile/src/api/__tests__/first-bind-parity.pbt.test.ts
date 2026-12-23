import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import * as fc from "fast-check";
import { CORE_ENTITY_TYPES } from "@inkade/core";
import {
  ENTITY_FIELD_MATRIX,
  PARITY_ENTITIES,
  type ParityDisposition,
  type ParityEntity,
} from "@inkade/core/parity";
import * as migStoreModule from "../../storage/first-bind-migration-store.ts";
import { resetLocalVaultHandleCacheForTesting } from "../../storage/local-vault-store.ts";
import {
  executeFirstBindMigrationAdapter,
  probeFirstBindMigrationTarget,
} from "../first-bind-migration-adapter.ts";
import { detectUnsupportedFirstBindFields } from "../first-bind-migration-helpers.ts";
import { rewriteBlobReferences } from "../first-bind-migration-payloads.ts";
import {
  insertStoredEntity,
  openTempVaultFixture,
  patchStoredEntityData,
  resolveRequestUrl,
  SAMPLE_WHOAMI,
} from "../first-bind-migration-test-helpers.ts";

const SERVER_HARNESS_PATH = resolve(import.meta.dir, "../../../../server/src/test/harness.ts");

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
  const harness = (await import(pathToFileURL(SERVER_HARNESS_PATH).href)) as ServerHarnessModule;
  const server = await harness.startTestServer({
    prefix: "inkade-fbm-parity-",
    inMemory: true,
  });
  const statusLog: Array<{ readonly method: string; readonly path: string; readonly status: number }> = [];
  const fetchImpl: typeof globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const urlStr = resolveRequestUrl(input);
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

function getFieldsByFirstBindDisposition(
  entity: ParityEntity,
  disposition: ParityDisposition,
): string[] {
  const matrix = ENTITY_FIELD_MATRIX[entity] as Readonly<
    Record<string, Readonly<Record<string, ParityDisposition>>>
  >;
  return Object.entries(matrix)
    .filter(([, entry]) => entry["firstBindRemoteCreate"] === disposition)
    .map(([field]) => field)
    .sort();
}

const NOW_SUPPORTED_OUTLINE_FIELDS = [
  "OutlineNode.collapsed",
  "OutlineNode.embeddedEntity",
  "OutlineNode.mirrorOfNodeId",
  "OutlineNode.rolledOverToDocId",
] as const;

const NON_DEFAULT_UNSUPPORTED_FIXTURES: Readonly<Record<string, Readonly<Record<string, unknown>>>> = {
  "OutlineNode.authorType": { authorType: "agent" },
  "OutlineNode.authorId": { authorId: "usr_agent_1" },
  "OutlineNode.sourceBindingId": { sourceBindingId: "bnd_1" },
  "Task.cancelRevertStatusId": { cancelRevertStatusId: "wst_prev" },
  "Task.delegatedBindingId": { delegatedBindingId: "bnd_del" },
  "Task.reporterId": { reporterId: "usr_rep" },
  "Task.spawnedNextTaskId": { spawnedNextTaskId: "tsk_next" },
};

const EMPTY_BACKUP_STORAGE = {
  writeBackup: () => Promise.resolve(),
  readBackupSha256: () => Promise.resolve(null),
};

describe("Oracle 2: firstBindRemoteCreate parity and fail-closed guards", () => {
  let tmpDir: string;
  let activeServer: TestServerHandle | null = null;

  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), "inkade-fbm-parity-"));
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

  test("PBT: prefix-overlapping blob IDs rewrite exactly outside fenced code blocks", () => {
    fc.assert(
      fc.property(
        fc.constantFrom("```", "~~~"),
        fc.integer({ min: 1, max: 9 }),
        fc.stringMatching(/^[a-z]{1,6}$/),
        (fence, digit, label) => {
          const shortId = `att_${digit}`;
          const longId = `att_${digit}0`;
          const longerId = `att_${digit}00`;
          const blobMap = new Map<string, string>([
            [shortId, `rem_s_${digit}`],
            [longId, `rem_m_${digit}`],
            [longerId, `rem_l_${digit}`],
          ]);
          const md = [
            `![${label}](/api/v1/attachments/${shortId}/download)`,
            `![${label}](/api/v1/attachments/${longId}/download)`,
            `![${label}](/api/v1/attachments/${longerId}/download)`,
            `${fence}md`,
            `![fake](/api/v1/attachments/${shortId}/download)`,
            `[fake](inkade-attachment://${longId})`,
            fence,
            `[real](inkade-attachment://${longerId})`,
          ].join("\n");

          const rewritten = rewriteBlobReferences(md, blobMap);
          expect(rewritten).toContain(`/api/v1/attachments/rem_s_${digit}/download`);
          expect(rewritten).toContain(`/api/v1/attachments/rem_m_${digit}/download`);
          expect(rewritten).toContain(`/api/v1/attachments/rem_l_${digit}/download`);
          expect(rewritten).toContain(`inkade-attachment://rem_l_${digit}`);
          expect(rewritten).toContain(`![fake](/api/v1/attachments/${shortId}/download)`);
          expect(rewritten).toContain(`[fake](inkade-attachment://${longId})`);
        },
      ),
      { numRuns: 15 },
    );
  });

  test("real Hono E2E migrates all 6 entities with roundtrip/remapped parity when unsupported fields hold defaults", async () => {
    const { server, fetchImpl, statusLog } = await createRealHonoFetch();
    activeServer = server;
    const fixture = await openTempVaultFixture(tmpDir);
    const { vaultId, migDb, makeExecutor, handle, writer, blobs, readKey, writeKey, close } = fixture;
    const migStore = await migStoreModule.openFirstBindMigrationStore(vaultId, {
      executor: makeExecutor(migDb),
    });
    const openSpy = spyOn(migStoreModule, "openFirstBindMigrationStore").mockResolvedValue(migStore);

    try {
      await writer.upsertSpace({
        id: "spc_p",
        slug: "parity-space",
        name: "Parity Space",
        icon: "folder",
        color: "amber",
        defaultKind: "article",
        sortOrder: 3,
      });
      await writer.upsertDocument({
        id: "doc_p",
        spaceId: "spc_p",
        kind: "article",
        title: "Parity Article",
        icon: "book",
        docStatus: "evergreen",
        slug: "parity-article",
        dailyDate: "2026-12-20",
        tags: ["alpha"],
        sourceUrl: "https://example.com/parity",
        sourceMeta: { via: "mobile_parity" },
        properties: { rank: 7 },
        pinned: true,
        contentMarkdown: "Body with ![img](/api/v1/attachments/att_1/download) and ![img10](/api/v1/attachments/att_10/download)\n\n```md\n![keep](/api/v1/attachments/att_1/download)\n```",
      });
      await writer.upsertDocument({
        id: "doc_p_out",
        spaceId: "spc_p",
        kind: "outline",
        title: "Parity Outline",
        slug: "parity-outline",
      });
      await writer.patchOutlineNodes("doc_p_out", [
        {
          op: "upsert",
          node: {
            id: "onode_p1",
            parentNodeId: null,
            orderKey: "a0",
            contentMarkdown: "Parent node",
            noteMarkdown: "Note text",
            checked: true,
            collapsed: true,
            authorType: "human",
            authorId: null,
            sourceBindingId: null,
            mirrorOfNodeId: null,
            rolledOverToDocId: "doc_p",
            embeddedEntity: { entityType: CORE_ENTITY_TYPES.byKey.Task, entityId: "tsk_p" },
          },
        },
        {
          op: "upsert",
          node: {
            id: "onode_a_mirror",
            parentNodeId: null,
            orderKey: "a1",
            contentMarkdown: "Mirror node",
            collapsed: false,
            mirrorOfNodeId: "onode_p1",
          },
        },
      ]);
      await writer.upsertProject({
        id: "prj_p",
        spaceId: "spc_p",
        name: "Parity Project",
        slug: "parity-project",
        keyPrefix: "PAR",
        summary: "Parity summary",
        icon: "rocket",
        color: "teal",
        status: "in_progress",
        leadId: "usr_lead_p",
        descriptionDocId: "doc_p",
        startDate: "2026-12-01",
        targetDate: "2026-12-31",
        properties: { tier: "gold" },
        tags: ["proj-alpha"],
        sortOrder: 4,
      });
      await writer.upsertTask({
        id: "tsk_p",
        spaceId: "spc_p",
        projectId: "prj_p",
        orderKey: "a0",
        title: "Parity Task",
        descriptionMarkdown: "Task body",
        statusId: "todo",
        priority: "p2",
        assigneeId: "usr_a_p",
        estimate: 5,
        scheduledDate: "2026-12-10",
        scheduledEndDate: "2026-12-12",
        scheduledSlot: "morning",
        scheduledStartMin: 540,
        durationMin: 60,
        dueDate: "2026-12-15",
        dueTimeMin: 900,
        timezone: "UTC",
        recurrenceRule: "weekly",
        recurrenceMode: "completion",
        sourceKind: "native",
        properties: { focus: true },
        tags: ["sync"],
      });
      await writer.upsertEntityLink({
        id: "lnk_p",
        srcType: CORE_ENTITY_TYPES.byKey.Document,
        srcId: "doc_p",
        srcSpaceId: "spc_p",
        dstType: CORE_ENTITY_TYPES.byKey.Task,
        dstId: "tsk_p",
        dstSpaceId: "spc_p",
        relationKind: "blocks",
        anchor: { anchorText: "parity", lineNumber: 1, quote: "Body" },
        reanchorStatus: "anchored",
      });
      await blobs.putBlob({
        attachmentId: "att_1",
        documentId: "doc_p",
        filename: "one.txt",
        mimeType: "text/plain",
        bytes: new TextEncoder().encode("blob-one"),
      });
      await blobs.putBlob({
        attachmentId: "att_10",
        documentId: "doc_p",
        filename: "ten.txt",
        mimeType: "text/plain",
        bytes: new TextEncoder().encode("blob-ten"),
      });

      const probed = await probeFirstBindMigrationTarget({
        baseUrl: server.baseUrl,
        authHeaders: {},
        fetchImpl,
      });
      const result = await executeFirstBindMigrationAdapter("start", {
        runId: "run_fbm_parity_ok",
        baseUrl: server.baseUrl,
        authHeaders: {},
        expectedBinding: probed.binding,
        sourceVaultId: vaultId,
        sourceHandle: handle,
        blobs,
        fetchImpl,
        confirmPurgePristineSeeds: true,
        backupStorage: EMPTY_BACKUP_STORAGE,
        readKey,
        writeKey,
      });

      expect({ phase: result.phase, errorCode: result.errorCode, errorMessage: result.errorMessage }).toEqual({
        phase: "completed",
        errorCode: undefined,
        errorMessage: undefined,
      });
      expect(statusLog.filter((entry) => entry.status === 404)).toEqual([]);

      const spacesJson = (await (await fetchImpl(`${server.baseUrl}/api/v1/spaces`)).json()) as {
        readonly spaces: readonly Record<string, unknown>[];
      };
      const remoteSpace = spacesJson.spaces.find((s) => s["slug"] === "parity-space");
      expect(remoteSpace).toBeDefined();
      for (const field of getFieldsByFirstBindDisposition("Space", "roundtrip")) {
        expect(remoteSpace?.[field], `Space.${field}`).toBeDefined();
      }
      expect(remoteSpace?.["icon"]).toBe("folder");
      expect(remoteSpace?.["sortOrder"]).toBe(3);

      const docsJson = (await (await fetchImpl(`${server.baseUrl}/api/v1/documents?limit=50`)).json()) as {
        readonly documents: readonly Record<string, unknown>[];
      };
      const remoteDocSummary = docsJson.documents.find((d) => d["title"] === "Parity Article");
      expect(remoteDocSummary).toBeDefined();
      const remoteDocWrap = (await (
        await fetchImpl(`${server.baseUrl}/api/v1/documents/${String(remoteDocSummary!["id"])}`)
      ).json()) as { readonly document: Record<string, unknown> };
      const remoteDoc = remoteDocWrap.document;
      for (const field of getFieldsByFirstBindDisposition("Document", "roundtrip")) {
        expect(remoteDoc[field], `Document.${field}`).toBeDefined();
      }
      expect(remoteDoc["sourceMeta"]).toMatchObject({ via: "mobile_parity" });
      expect(remoteDoc["properties"]).toEqual({ rank: 7 });
      expect(remoteDoc["contentMarkdown"]).toContain("```md\n![keep](/api/v1/attachments/att_1/download)\n```");
      expect(remoteDoc["contentMarkdown"]).not.toContain("![img](/api/v1/attachments/att_1/download)");
      expect(remoteDoc["contentMarkdown"]).not.toContain("![img10](/api/v1/attachments/att_10/download)");

      const remoteOutlineSummary = docsJson.documents.find((d) => d["title"] === "Parity Outline");
      const nodesJson = (await (
        await fetchImpl(`${server.baseUrl}/api/v1/documents/${String(remoteOutlineSummary!["id"])}/nodes`)
      ).json()) as { readonly nodes: readonly Record<string, unknown>[] };
      expect(nodesJson.nodes).toHaveLength(2);
      const sourceNode = nodesJson.nodes.find((n) => n["mirrorOfNodeId"] === null);
      const mirrorNode = nodesJson.nodes.find((n) => n["mirrorOfNodeId"] !== null);
      expect(sourceNode).toBeDefined();
      expect(mirrorNode).toBeDefined();
      expect(sourceNode?.["collapsed"]).toBe(true);
      expect(sourceNode?.["rolledOverToDocId"]).toBe(remoteDoc["id"]);
      expect(mirrorNode?.["mirrorOfNodeId"]).toBe(sourceNode?.["id"]);
      expect(mirrorNode?.["contentMarkdown"]).toBe(sourceNode?.["contentMarkdown"]);
      for (const field of getFieldsByFirstBindDisposition("OutlineNode", "roundtrip")) {
        expect(sourceNode?.[field], `OutlineNode.${field}`).toBeDefined();
      }

      const projectsJson = (await (await fetchImpl(`${server.baseUrl}/api/v1/projects`)).json()) as {
        readonly projects: readonly Record<string, unknown>[];
      };
      const remoteProject = projectsJson.projects.find((p) => p["name"] === "Parity Project");
      expect(remoteProject).toBeDefined();
      const projectTagsJson = (await (
        await fetchImpl(
          `${server.baseUrl}/api/v1/entity-tags?entityType=project&entityId=${encodeURIComponent(String(remoteProject!["id"]))}`,
        )
      ).json()) as { readonly tags: readonly { readonly tagKey: string }[] };
      expect(projectTagsJson.tags.map((t) => t.tagKey)).toEqual(["proj-alpha"]);
      for (const field of getFieldsByFirstBindDisposition("Project", "roundtrip")) {
        expect(remoteProject?.[field], `Project.${field}`).toBeDefined();
      }

      const tasksJson = (await (
        await fetchImpl(`${server.baseUrl}/api/v1/tasks?limit=50&includeCompleted=true`)
      ).json()) as { readonly tasks: readonly Record<string, unknown>[] };
      const remoteTask = tasksJson.tasks.find((t) => t["title"] === "Parity Task");
      expect(remoteTask).toBeDefined();
      expect(sourceNode?.["embeddedEntity"]).toEqual({
        entityType: CORE_ENTITY_TYPES.byKey.Task,
        entityId: remoteTask?.["id"],
      });
      for (const field of getFieldsByFirstBindDisposition("Task", "roundtrip")) {
        expect(remoteTask?.[field], `Task.${field}`).toBeDefined();
      }
      expect(remoteTask?.["scheduledEndDate"]).toBe("2026-12-12");

      const linksJson = (await (await fetchImpl(`${server.baseUrl}/api/v1/entity-links?limit=50`)).json()) as {
        readonly links: readonly Record<string, unknown>[];
      };
      const remoteLink = linksJson.links.find((l) => l["relationKind"] === "blocks");
      expect(remoteLink).toBeDefined();
      for (const field of getFieldsByFirstBindDisposition("EntityLink", "roundtrip")) {
        if (field === "dstUnresolvedKey") continue;
        expect(remoteLink?.[field], `EntityLink.${field}`).toBeDefined();
      }
    } finally {
      openSpy.mockRestore();
      await migStore.close();
      await close();
    }
  });

  test("bi-directional unsupported_block_migration: remaining 7 non-default blockers fail preflight while 4 promoted OutlineNode fields pass", async () => {
    const matrixBlockers: string[] = [];
    for (const entity of PARITY_ENTITIES.values) {
      for (const field of getFieldsByFirstBindDisposition(entity, "unsupported_block_migration")) {
        matrixBlockers.push(`${entity}.${field}`);
      }
    }
    const blockerKeys = Object.keys(NON_DEFAULT_UNSUPPORTED_FIXTURES).sort();
    expect(matrixBlockers.sort()).toEqual(
      [...blockerKeys, ...NOW_SUPPORTED_OUTLINE_FIELDS].sort(),
    );

    for (const blockerKey of blockerKeys) {
      const subDir = mkdtempSync(join(tmpdir(), "inkade-fbm-blk-"));
      const fixture = await openTempVaultFixture(subDir);
      const { vaultId, migDb, makeExecutor, handle, writer, blobs, readKey, writeKey, close } = fixture;
      const migStore = await migStoreModule.openFirstBindMigrationStore(vaultId, {
        executor: makeExecutor(migDb),
      });
      const openSpy = spyOn(migStoreModule, "openFirstBindMigrationStore").mockResolvedValue(migStore);
      const writeRequests: string[] = [];
      try {
        await writer.upsertSpace({ id: "spc_b", slug: "b", name: "B" });
        await writer.upsertDocument({ id: "doc_b", spaceId: "spc_b", kind: "outline", title: "O" });
        await writer.patchOutlineNodes("doc_b", [
          { op: "upsert", node: { id: "onode_b", orderKey: "a0", contentMarkdown: "line" } },
        ]);
        await writer.upsertTask({ id: "tsk_b", spaceId: "spc_b", title: "T" });

        const patch = NON_DEFAULT_UNSUPPORTED_FIXTURES[blockerKey]!;
        if (blockerKey.startsWith("OutlineNode.")) {
          await patchStoredEntityData(handle, "outline_node", "onode_b", { ...patch });
        } else {
          await patchStoredEntityData(handle, "task", "tsk_b", { ...patch });
        }

        const allEntities = await handle.stores.replicaStore.listAllEntities();
        expect(detectUnsupportedFirstBindFields(allEntities).length).toBeGreaterThan(0);

        const fetchImpl: typeof globalThis.fetch = Object.assign(
          (input: RequestInfo | URL, init?: RequestInit) => {
            const url = new URL(resolveRequestUrl(input));
            const method = init?.method ?? "GET";
            if (method !== "GET") writeRequests.push(`${method} ${url.pathname}`);
            if (url.pathname === "/api/v1/whoami") {
              return Promise.resolve(new Response(JSON.stringify(SAMPLE_WHOAMI), { status: 200 }));
            }
            if (url.pathname === "/api/v1/migration/target-preflight") {
              return Promise.resolve(
                new Response(
                  JSON.stringify({
                    workspaceId: "ws_mig_target",
                    state: "truly_empty",
                    pristineSeedDocuments: [],
                    userDocumentCount: 0,
                    userTaskCount: 0,
                    userProjectCount: 0,
                  }),
                  { status: 200 },
                ),
              );
            }
            return Promise.resolve(new Response("{}", { status: 200 }));
          },
          { preconnect: () => undefined },
        );

        const res = await executeFirstBindMigrationAdapter("start", {
          runId: `run_blk_${blockerKey.replaceAll(".", "_")}`,
          baseUrl: "https://inkade.example.com",
          authHeaders: {},
          expectedBinding: {
            targetOrigin: "https://inkade.example.com",
            serverInstanceId: "srv_mig_1",
            workspaceId: "ws_mig_target",
            principalKey: "token:tok_mig_1",
          },
          sourceVaultId: vaultId,
          sourceHandle: handle,
          blobs,
          fetchImpl,
          backupStorage: EMPTY_BACKUP_STORAGE,
          readKey,
          writeKey,
        });
        expect(res.errorCode, blockerKey).toBe("UNSUPPORTED_FIELD_MIGRATION");
        expect(res.phase, blockerKey).toBe("paused_retryable");
        expect(writeRequests, blockerKey).toEqual([]);
      } finally {
        openSpy.mockRestore();
        await migStore.close();
        await close();
        rmSync(subDir, { recursive: true, force: true });
      }
    }
  });

  test("fails closed on >500 entity links, HTTP 200 invalid JSON, and non-empty remote target", async () => {
    // 1) HTTP 200 invalid JSON
    const badJsonFetch: typeof globalThis.fetch = Object.assign(
      () => Promise.resolve(new Response("{not-json", { status: 200 })),
      { preconnect: () => undefined },
    );
    let badJsonErr: unknown = null;
    try {
      await probeFirstBindMigrationTarget({
        baseUrl: "https://inkade.example.com",
        authHeaders: {},
        fetchImpl: badJsonFetch,
      });
    } catch (err) {
      badJsonErr = err;
    }
    expect(badJsonErr).toMatchObject({ code: "INVALID_REMOTE_RESPONSE" });

    // 2) Non-empty remote target with user content
    const fixture = await openTempVaultFixture(tmpDir);
    const { vaultId, migDb, makeExecutor, handle, writer, blobs, readKey, writeKey, close } = fixture;
    const migStore = await migStoreModule.openFirstBindMigrationStore(vaultId, {
      executor: makeExecutor(migDb),
    });
    const openSpy = spyOn(migStoreModule, "openFirstBindMigrationStore").mockResolvedValue(migStore);
    try {
      await writer.upsertSpace({ id: "spc_d", slug: "d", name: "D" });
      await writer.upsertDocument({ id: "doc_d", spaceId: "spc_d", kind: "article", title: "D" });
      const dirtyFetch: typeof globalThis.fetch = Object.assign(
        (input: RequestInfo | URL) => {
          const url = new URL(resolveRequestUrl(input));
          if (url.pathname === "/api/v1/whoami") {
            return Promise.resolve(new Response(JSON.stringify(SAMPLE_WHOAMI), { status: 200 }));
          }
          if (url.pathname === "/api/v1/migration/target-preflight") {
            return Promise.resolve(
              new Response(
                JSON.stringify({
                  workspaceId: "ws_mig_target",
                  state: "has_user_content",
                  pristineSeedDocuments: [],
                  userDocumentCount: 1,
                  userTaskCount: 0,
                  userProjectCount: 0,
                }),
                { status: 200 },
              ),
            );
          }
          return Promise.resolve(new Response("{}", { status: 200 }));
        },
        { preconnect: () => undefined },
      );
      const dirtyRes = await executeFirstBindMigrationAdapter("start", {
        runId: "run_dirty_target",
        baseUrl: "https://inkade.example.com",
        authHeaders: {},
        expectedBinding: {
          targetOrigin: "https://inkade.example.com",
          serverInstanceId: "srv_mig_1",
          workspaceId: "ws_mig_target",
          principalKey: "token:tok_mig_1",
        },
        sourceVaultId: vaultId,
        sourceHandle: handle,
        blobs,
        fetchImpl: dirtyFetch,
        backupStorage: EMPTY_BACKUP_STORAGE,
        readKey,
        writeKey,
      });
      expect(dirtyRes.phase).toBe("blocked_non_empty");
      expect(dirtyRes.errorCode).toBe("TARGET_NON_EMPTY");

      // 3) >500 entity links from a single source fails closed on readback
      await insertStoredEntity(handle, {
        entityType: CORE_ENTITY_TYPES.byKey.EntityLink,
        entityId: "lnk_overflow_1",
        spaceId: "spc_d",
        data: {
          id: "lnk_overflow_1",
          srcType: CORE_ENTITY_TYPES.byKey.Document,
          srcId: "doc_d",
          srcSpaceId: "spc_d",
          dstType: CORE_ENTITY_TYPES.byKey.Document,
          dstId: "doc_d",
          dstSpaceId: "spc_d",
          relationKind: "relates_to",
        },
      });
      const fiveHundred = Array.from({ length: 500 }, (_, i) => ({ id: `lnk_rem_${i}` }));
      const overflowFetch: typeof globalThis.fetch = Object.assign(
        (input: RequestInfo | URL, init?: RequestInit) => {
          const url = new URL(resolveRequestUrl(input));
          const method = init?.method ?? "GET";
          if (url.pathname === "/api/v1/whoami") {
            return Promise.resolve(new Response(JSON.stringify(SAMPLE_WHOAMI), { status: 200 }));
          }
          if (url.pathname === "/api/v1/migration/target-preflight") {
            return Promise.resolve(
              new Response(
                JSON.stringify({
                  workspaceId: "ws_mig_target",
                  state: "truly_empty",
                  pristineSeedDocuments: [],
                  userDocumentCount: 0,
                  userTaskCount: 0,
                  userProjectCount: 0,
                }),
                { status: 200 },
              ),
            );
          }
          if (method === "POST" && url.pathname === "/api/v1/spaces") {
            return Promise.resolve(new Response(JSON.stringify({ space: { id: "spc_r" } }), { status: 201 }));
          }
          if (method === "POST" && url.pathname === "/api/v1/documents") {
            return Promise.resolve(new Response(JSON.stringify({ document: { id: "doc_r" } }), { status: 201 }));
          }
          if (method === "POST" && url.pathname === "/api/v1/entity-links") {
            return Promise.resolve(new Response(JSON.stringify({ link: { id: "lnk_r" } }), { status: 201 }));
          }
          if (method === "GET" && url.pathname === "/api/v1/spaces") {
            return Promise.resolve(new Response(JSON.stringify({ spaces: [{ id: "spc_r" }] }), { status: 200 }));
          }
          if (method === "GET" && url.pathname === "/api/v1/documents") {
            return Promise.resolve(new Response(JSON.stringify({ documents: [{ id: "doc_r" }], total: 1 }), { status: 200 }));
          }
          if (method === "GET" && url.pathname === "/api/v1/projects") {
            return Promise.resolve(new Response(JSON.stringify({ projects: [], total: 0 }), { status: 200 }));
          }
          if (method === "GET" && url.pathname === "/api/v1/tasks") {
            return Promise.resolve(new Response(JSON.stringify({ tasks: [], total: 0 }), { status: 200 }));
          }
          if (method === "GET" && url.pathname === "/api/v1/objects") {
            return Promise.resolve(new Response(JSON.stringify({ objects: [], nextCursor: null }), { status: 200 }));
          }
          if (method === "GET" && url.pathname === "/api/v1/attachments") {
            return Promise.resolve(new Response(JSON.stringify({ attachments: [] }), { status: 200 }));
          }
          if (method === "GET" && url.pathname === "/api/v1/entity-links") {
            return Promise.resolve(new Response(JSON.stringify({ links: fiveHundred }), { status: 200 }));
          }
          return Promise.resolve(new Response("{}", { status: 200 }));
        },
        { preconnect: () => undefined },
      );
      const overflowRes = await executeFirstBindMigrationAdapter("start", {
        runId: "run_link_overflow",
        baseUrl: "https://inkade.example.com",
        authHeaders: {},
        expectedBinding: {
          targetOrigin: "https://inkade.example.com",
          serverInstanceId: "srv_mig_1",
          workspaceId: "ws_mig_target",
          principalKey: "token:tok_mig_1",
        },
        sourceVaultId: vaultId,
        sourceHandle: handle,
        blobs,
        fetchImpl: overflowFetch,
        backupStorage: EMPTY_BACKUP_STORAGE,
        readKey,
        writeKey,
      });
      expect(overflowRes.phase).toBe("paused_retryable");
      expect(overflowRes.errorCode).toBe("LINK_READBACK_LIMIT_EXCEEDED");
    } finally {
      openSpy.mockRestore();
      await migStore.close();
      await close();
    }
  });
});
