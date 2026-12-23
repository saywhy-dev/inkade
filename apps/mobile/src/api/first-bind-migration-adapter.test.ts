import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fromByteArray } from "base64-js";
import { asSpaceId, CORE_ENTITY_TYPES, isPlainRecord } from "@inkade/core";
import { openFirstBindMigrationStore } from "../storage/first-bind-migration-store.ts";
import { createLocalVaultId } from "../storage/local-vault-id.ts";
import {
  insertStoredEntity,
  openTempVaultFixture,
  patchStoredEntityData,
  resolveRequestUrl,
  SAMPLE_WHOAMI,
} from "./first-bind-migration-test-helpers.ts";
import { writeFirstBindMigrationCheckpoint } from "../storage/local-vault-registry.ts";
import {
  buildMigrationBindingTuple,
  detectLossyFirstBindFields,
  executeFirstBindMigrationAdapter,
  formatMigrationBlobIdempotencyKey,
  formatMigrationEntityIdempotencyKey,
  inspectPendingFirstBindMigration,
  isFirstBindMigrationResumablePhase,
  probeFirstBindMigrationTarget,
  type FirstBindPreflightDiagnostics,
} from "./first-bind-migration-adapter.ts";
import { rewriteBlobReferences } from "./first-bind-migration-payloads.ts";

describe("first-bind-migration-adapter", () => {
  test("formats deterministic Idempotency-Key headers and encodes binary payloads", () => {
    expect(formatMigrationEntityIdempotencyKey("run_1", "document", "doc_local_1")).toBe(
      "mig:run_1:document:doc_local_1",
    );
    expect(formatMigrationBlobIdempotencyKey("run_1", "abc123")).toBe("mig:run_1:blob:abc123");
    expect(fromByteArray(new TextEncoder().encode("inkade"))).toBe("aW5rYWRl");
  });

  test("probes /api/v1/whoami and /api/v1/migration/target-preflight to compute binding tuple", async () => {
    const calls: string[] = [];
    const fetchImpl: typeof globalThis.fetch = Object.assign(
      (input: RequestInfo | URL, init?: RequestInit) => {
        const url = resolveRequestUrl(input);
        calls.push(url);
        expect((init?.headers as Record<string, string>)["Authorization"]).toBe("Bearer tok_mig_1");
        if (url.endsWith("/api/v1/whoami")) {
          return Promise.resolve(new Response(JSON.stringify(SAMPLE_WHOAMI), { status: 200 }));
        }
        return Promise.resolve(
          new Response(
            JSON.stringify({
              workspaceId: "ws_mig_target",
              state: "pristine_seeded_only",
              pristineSeedDocuments: [
                { documentId: "doc_seed_1", seedKey: "welcome", seedVersion: 1, title: "Welcome" },
              ],
              userDocumentCount: 0,
              userTaskCount: 0,
              userProjectCount: 0,
            }),
            { status: 200 },
          ),
        );
      },
      { preconnect: () => undefined },
    );

    const probed = await probeFirstBindMigrationTarget({
      baseUrl: "https://inkade.example.com/",
      authHeaders: { Authorization: "Bearer tok_mig_1" },
      fetchImpl,
    });
    expect(calls).toEqual([
      "https://inkade.example.com/api/v1/whoami",
      "https://inkade.example.com/api/v1/migration/target-preflight",
    ]);
    expect(probed.canWrite).toBe(true);
    expect(probed.preflight.state).toBe("pristine_seeded_only");
    expect(probed.binding).toEqual(
      buildMigrationBindingTuple("https://inkade.example.com", SAMPLE_WHOAMI),
    );
  });

  test("identifies resumable migration checkpoints and ignores completed/aborted runs", () => {
    const kv = new Map<string, string>();
    const vaultId = createLocalVaultId();
    const readKey = (k: string) => kv.get(k) ?? null;
    const writeKey = (k: string, v: string) => {
      kv.set(k, v);
    };

    expect(isFirstBindMigrationResumablePhase("paused_retryable")).toBe(true);
    expect(isFirstBindMigrationResumablePhase("blocked_non_empty")).toBe(true);
    expect(isFirstBindMigrationResumablePhase("completed")).toBe(false);
    expect(isFirstBindMigrationResumablePhase("aborted")).toBe(false);

    writeFirstBindMigrationCheckpoint(
      {
        version: 1,
        runId: "run_resume_1",
        sourceVaultId: vaultId,
        phase: "paused_retryable",
        resumeFromPhase: "commit_entities",
        binding: buildMigrationBindingTuple("https://inkade.example.com", SAMPLE_WHOAMI),
        updatedAt: "2026-12-23T00:00:00.000Z",
      },
      writeKey,
      readKey,
    );
    expect(inspectPendingFirstBindMigration(vaultId, readKey)?.runId).toBe("run_resume_1");
    expect(inspectPendingFirstBindMigration(createLocalVaultId(), readKey)).toBeNull();
  });

  test("sends deterministic Idempotency-Key headers across blob upload and entity commits and purges confirmed pristine seeds", async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "inkade-s43b-adapter-"));
    const fixture = await openTempVaultFixture(tmpDir);
    const {
      vaultId,
      migDb,
      makeExecutor,
      readKey,
      writeKey,
      handle,
      writer,
      blobs,
      close,
    } = fixture;
    await writer.upsertSpace({ id: "spc_loc_1", slug: "notes", name: "Notes" });
    await writer.upsertDocument({ id: "doc_loc_1", spaceId: "spc_loc_1", kind: "outline", title: "Hello", contentMarkdown: "Body" });
    await writer.patchOutlineNodes("doc_loc_1", [
      { op: "upsert", node: { id: "nod_loc_1", orderKey: "a0", contentMarkdown: "First node" } },
    ]);
    await writer.upsertProject({ id: "prj_loc_1", spaceId: "spc_loc_1", title: "Proj" });
    await writer.upsertTask({ id: "tsk_loc_1", spaceId: "spc_loc_1", title: "Task", projectId: "prj_loc_1" });
    await writer.upsertEntityLink({
      id: "lnk_loc_1",
      srcType: CORE_ENTITY_TYPES.byKey.Document,
      srcId: "doc_loc_1",
      srcSpaceId: "spc_loc_1",
      dstType: CORE_ENTITY_TYPES.byKey.Task,
      dstId: "tsk_loc_1",
      dstSpaceId: "spc_loc_1",
      relationKind: "relates_to",
    });
    const blobRec = await blobs.putBlob({
      attachmentId: "att_loc_1",
      documentId: "doc_loc_1",
      filename: "note.txt",
      mimeType: "text/plain",
      bytes: new TextEncoder().encode("hello blob"),
    });

    const idempHeaders = new Map<string, string>();
    const postedBodies = new Map<string, Record<string, unknown>>();
    let purgedIds: string[] = [];
    let readbackOutlineNodesCalled = false;
    const fetchImpl: typeof globalThis.fetch = Object.assign(
      (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(resolveRequestUrl(input));
        const method = init?.method ?? "GET";
        const keyHeader = (init?.headers as Record<string, string>)?.["Idempotency-Key"];
        if (keyHeader) idempHeaders.set(`${method} ${url.pathname}`, keyHeader);
        const bodyText = typeof init?.body === "string" ? init.body : null;
        if (method === "POST" && bodyText) {
          postedBodies.set(url.pathname, JSON.parse(bodyText) as Record<string, unknown>);
        }
        if (method === "GET" && url.pathname === "/api/v1/whoami") {
          return Promise.resolve(new Response(JSON.stringify(SAMPLE_WHOAMI), { status: 200 }));
        }
        if (method === "GET" && url.pathname === "/api/v1/migration/target-preflight") {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                workspaceId: "ws_mig_target",
                state: "pristine_seeded_only",
                pristineSeedDocuments: [
                  { documentId: "doc_seed_1", seedKey: "welcome", seedVersion: 1, title: "Welcome" },
                ],
                userDocumentCount: 0,
                userTaskCount: 0,
                userProjectCount: 0,
              }),
              { status: 200 },
            ),
          );
        }
        if (method === "POST" && url.pathname === "/api/v1/migration/pristine-seeds/purge") {
          const parsed = JSON.parse(bodyText ?? "{}") as { documentIds: string[] };
          purgedIds = parsed.documentIds;
          return Promise.resolve(new Response(JSON.stringify({ purgedDocumentIds: purgedIds }), { status: 200 }));
        }
        if (method === "POST" && url.pathname === "/api/v1/attachments") {
          return Promise.resolve(new Response(JSON.stringify({ attachment: { id: "att_remote_1" } }), { status: 201 }));
        }
        if (method === "POST" && url.pathname === "/api/v1/spaces") {
          return Promise.resolve(new Response(JSON.stringify({ space: { id: "spc_remote_1" } }), { status: 201 }));
        }
        if (method === "POST" && url.pathname === "/api/v1/documents") {
          return Promise.resolve(new Response(JSON.stringify({ document: { id: "doc_remote_1" } }), { status: 201 }));
        }
        if (method === "POST" && url.pathname === "/api/v1/outline-nodes") {
          return Promise.resolve(new Response(JSON.stringify({ node: { id: "nod_remote_1" } }), { status: 201 }));
        }
        if (method === "POST" && url.pathname === "/api/v1/projects") {
          return Promise.resolve(new Response(JSON.stringify({ project: { id: "prj_remote_1" } }), { status: 201 }));
        }
        if (method === "POST" && url.pathname === "/api/v1/tasks") {
          return Promise.resolve(new Response(JSON.stringify({ task: { id: "tsk_remote_1" } }), { status: 201 }));
        }
        if (method === "POST" && url.pathname === "/api/v1/entity-links") {
          return Promise.resolve(new Response(JSON.stringify({ link: { id: "lnk_remote_1" } }), { status: 201 }));
        }
        if (method === "GET" && url.pathname === "/api/v1/documents/doc_remote_1/nodes") {
          readbackOutlineNodesCalled = true;
          return Promise.resolve(new Response(JSON.stringify({ nodes: [{ id: "nod_remote_1" }] }), { status: 200 }));
        }
        if (method === "GET" && url.pathname === "/api/v1/workflow-states") {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                states: [
                  { id: "wst_todo", name: "Todo", category: "unstarted" },
                  { id: "wst_done", name: "Done", category: "completed" },
                ],
              }),
              { status: 200 },
            ),
          );
        }
        if (method === "POST" && url.pathname === "/api/v1/attachments/att_remote_1/bind") {
          return Promise.resolve(
            new Response(JSON.stringify({ binding: { id: "eb_1" } }), { status: 200 }),
          );
        }
        if (method === "GET" && url.pathname === "/api/v1/objects") {
          return Promise.resolve(
            new Response(JSON.stringify({ objects: [], nextCursor: null }), { status: 200 }),
          );
        }
        if (method === "GET") {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                total: 1,
                spaces: [{ id: "spc_remote_1" }],
                projects: [{ id: "prj_remote_1" }],
                links: [{ id: "lnk_remote_1" }],
                attachments: [{ id: "att_remote_1" }],
              }),
              { status: 200 },
            ),
          );
        }
        return Promise.resolve(new Response("{}", { status: 200 }));
      },
      { preconnect: () => undefined },
    );

    const migStore = await openFirstBindMigrationStore(vaultId, { executor: makeExecutor(migDb) });
    const mockOpen = await import("bun:test");
    const spy = mockOpen.spyOn(
      await import("../storage/first-bind-migration-store.ts"),
      "openFirstBindMigrationStore",
    ).mockResolvedValueOnce(migStore);

    try {
      let switched = false;
      const res = await executeFirstBindMigrationAdapter("start", {
        runId: "run_adapter_1",
        baseUrl: "https://inkade.example.com",
        authHeaders: { Authorization: "Bearer tok_mig_1" },
        expectedBinding: buildMigrationBindingTuple("https://inkade.example.com", SAMPLE_WHOAMI),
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
      expect({ phase: res.phase, errorCode: res.errorCode, errorMessage: res.errorMessage }).toEqual({
        phase: "completed",
        errorCode: undefined,
        errorMessage: undefined,
      });
      expect(switched).toBe(true);
      expect(readbackOutlineNodesCalled).toBe(true);
      expect(purgedIds).toEqual(["doc_seed_1"]);
      expect(postedBodies.get("/api/v1/attachments")?.["contentBase64"]).toBe(
        fromByteArray(new TextEncoder().encode("hello blob")),
      );
      expect(postedBodies.get("/api/v1/attachments/att_remote_1/bind")).toEqual({
        entityType: "document",
        entityId: "doc_remote_1",
        role: "inline",
      });
      expect(postedBodies.get("/api/v1/spaces")).not.toHaveProperty("icon");
      expect(postedBodies.get("/api/v1/spaces")).not.toHaveProperty("color");
      expect(postedBodies.get("/api/v1/spaces")).not.toHaveProperty("defaultKind");
      expect(postedBodies.get("/api/v1/projects")?.["name"]).toBe("Proj");
      expect(postedBodies.get("/api/v1/projects")).not.toHaveProperty("title");
      expect(postedBodies.get("/api/v1/tasks")?.["parseQuickSyntax"]).toBe(false);
      expect(postedBodies.get("/api/v1/tasks")?.["statusId"]).toBe("wst_todo");
      expect(postedBodies.get("/api/v1/entity-links")?.["relationKind"]).toBe("relates_to");
      expect(idempHeaders.get("POST /api/v1/attachments")).toBe(`mig:run_adapter_1:blob:${blobRec.sha256}`);
      expect(idempHeaders.get("POST /api/v1/spaces")).toBe("mig:run_adapter_1:space:spc_loc_1");
      expect(idempHeaders.get("POST /api/v1/documents")).toBe("mig:run_adapter_1:document:doc_loc_1");
      expect(idempHeaders.get("POST /api/v1/outline-nodes")).toBe("mig:run_adapter_1:outline_node:nod_loc_1");
      expect(idempHeaders.get("POST /api/v1/projects")).toBe("mig:run_adapter_1:project:prj_loc_1");
      expect(idempHeaders.get("POST /api/v1/tasks")).toBe("mig:run_adapter_1:task:tsk_loc_1");
      expect(idempHeaders.get("POST /api/v1/entity-links")).toBe("mig:run_adapter_1:entity_link:lnk_loc_1");
    } finally {
      spy.mockRestore();
      await close();
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test("rewrites attachment URLs once in length-descending order outside fenced code blocks", () => {
    const markdown = [
      "![one](/api/v1/attachments/att_1/download)",
      "![ten](/api/v1/attachments/att_10/download)",
      "```md",
      "![fenced one](/api/v1/attachments/att_1/download)",
      "![fenced ten](/api/v1/attachments/att_10/download)",
      "```",
      "~~~",
      "[tilde](/api/v1/attachments/att_1/download)",
      "~~~",
      "[proto](inkade-attachment://att_1 \"title\")",
    ].join("\n");
    const rewritten = rewriteBlobReferences(
      markdown,
      new Map([
        ["att_1", "att_remote_1"],
        ["att_10", "att_remote_10"],
      ]),
    );
    expect(rewritten).toContain("![one](/api/v1/attachments/att_remote_1/download)");
    expect(rewritten).toContain("![ten](/api/v1/attachments/att_remote_10/download)");
    expect(rewritten).toContain("```md\n![fenced one](/api/v1/attachments/att_1/download)\n![fenced ten](/api/v1/attachments/att_10/download)\n```");
    expect(rewritten).toContain("~~~\n[tilde](/api/v1/attachments/att_1/download)\n~~~");
    expect(rewritten).toContain('[proto](inkade-attachment://att_remote_1 "title")');
  });

  test("detects lossy first-bind fields across entities without silently dropping them", () => {
    const entities: Parameters<typeof detectLossyFirstBindFields>[0] = [
      {
        key: "document:doc_lossy",
        entityType: "document",
        entityId: "doc_lossy",
        spaceId: asSpaceId("spc_1"),
        scopeRootType: "document",
        scopeRootId: "doc_lossy",
        syncSeq: 1,
        version: 1,
        updatedAt: "2026-01-01T00:00:00.000Z",
        data: {
          aliases: ["old-name"],
          visibility: "system_hidden",
          trashedAt: "2025-01-01T00:00:00.000Z",
        },
      },
      {
        key: "project:prj_lossy",
        entityType: "project",
        entityId: "prj_lossy",
        spaceId: asSpaceId("spc_1"),
        scopeRootType: "project",
        scopeRootId: "prj_lossy",
        syncSeq: 2,
        version: 1,
        updatedAt: "2026-01-01T00:00:00.000Z",
        data: { tags: ["legacy"], archivedAt: "2025-02-01T00:00:00.000Z" },
      },
      {
        key: "task:tsk_lossy",
        entityType: "task",
        entityId: "tsk_lossy",
        spaceId: asSpaceId("spc_1"),
        scopeRootType: "task",
        scopeRootId: "tsk_lossy",
        syncSeq: 3,
        version: 1,
        updatedAt: "2026-01-01T00:00:00.000Z",
        data: {
          canceledAt: "2025-03-01T00:00:00.000Z",
          completedAt: "2025-03-02T00:00:00.000Z",
        },
      },
    ];
    const keys = detectLossyFirstBindFields(entities).map(
      (item) => `${item.entityType}:${item.entityId}:${item.field}`,
    );
    expect(keys).toEqual([
      "document:doc_lossy:aliases",
      "document:doc_lossy:trashedAt",
      "document:doc_lossy:visibility",
      "project:prj_lossy:archivedAt",
      "task:tsk_lossy:canceledAt",
      "task:tsk_lossy:completedAt",
    ]);
  });

  test("preserves full C2 fields, post-create lifecycle actions, guidance patch, and archived readback counts", async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "inkade-c2-full-"));
    const fixture = await openTempVaultFixture(tmpDir);
    const { vaultId, migDb, makeExecutor, handle, writer, blobs, readKey, writeKey, close } = fixture;
    const readJsonRecord = (raw: string | null): Record<string, unknown> => {
      if (!raw) return {};
      const parsed: unknown = JSON.parse(raw);
      return isPlainRecord(parsed) ? parsed : {};
    };
    try {
      await writer.upsertSpace({
        id: "spc_loc_full",
        slug: "space-full",
        name: "Space Full",
        icon: "folder",
        color: "amber",
        defaultKind: "article",
        sortOrder: 2,
      });
      await patchStoredEntityData(handle, "space", "spc_loc_full", {
        archivedAt: "2025-01-02T00:00:00.000Z",
        guidanceDocId: "doc_loc_full",
      });
      const markdown = [
        "![one](/api/v1/attachments/att_1/download)",
        "![ten](/api/v1/attachments/att_10/download)",
        "```md",
        "![fenced one](/api/v1/attachments/att_1/download)",
        "![fenced ten](/api/v1/attachments/att_10/download)",
        "```",
        "[proto](inkade-attachment://att_1)",
      ].join("\n");
      await writer.upsertDocument({
        id: "doc_loc_full",
        spaceId: "spc_loc_full",
        kind: "article",
        title: "Doc Full",
        slug: "valid-slug",
        contentMarkdown: markdown,
        tags: ["t1"],
        aliases: ["legacy-alias"],
        docStatus: "evergreen",
        sourceUrl: "https://example.com/source",
        icon: "book",
        pinned: true,
        visibility: "system_hidden",
        properties: { foo: "bar" },
        trashedAt: "2025-01-03T00:00:00.000Z",
      });
      await patchStoredEntityData(handle, "document", "doc_loc_full", {
        sourceMeta: { via: "share" },
      });
      await writer.upsertDocument({
        id: "doc_loc_bad_slug",
        spaceId: "spc_loc_full",
        kind: "article",
        title: "Bad Slug",
        slug: "中文标题",
        contentMarkdown: "plain",
      });
      await writer.upsertProject({
        id: "prj_loc_full",
        spaceId: "spc_loc_full",
        title: "Proj Full",
        summary: "Summary",
        statusId: "active",
        tags: ["legacy-project-tag"],
      });
      await patchStoredEntityData(handle, "project", "prj_loc_full", {
        name: "Proj Full",
        status: "in_progress",
        slug: "proj-full",
        keyPrefix: "prjf",
        icon: "folder",
        color: "red",
        startDate: "2026-01-01",
        targetDate: "2026-02-01",
        sortOrder: 2,
        properties: { p: 1 },
        leadId: "usr_lead",
        descriptionDocId: "doc_loc_full",
        guidanceDocId: "doc_loc_bad_slug",
        archivedAt: "2025-02-02T00:00:00.000Z",
      });
      await insertStoredEntity(handle, {
        entityType: "project_milestone",
        entityId: "mls_loc_1",
        spaceId: "spc_loc_full",
        data: {
          id: "mls_loc_1",
          projectId: "prj_loc_full",
          name: "Milestone 1",
          spaceId: "spc_loc_full",
        },
      });
      await writer.upsertTask({
        id: "tsk_loc_full",
        spaceId: "spc_loc_full",
        title: "Task Full",
        projectId: "prj_loc_full",
      });
      await patchStoredEntityData(handle, "task", "tsk_loc_full", {
        title: "Task Full",
        statusId: "wst_custom",
        priority: "p1",
        orderKey: "a0",
        projectId: "prj_loc_full",
        dueDate: "2026-01-05",
        dueTimeMin: 600,
        scheduledDate: "2026-01-04",
        scheduledEndDate: "2026-01-06",
        scheduledSlot: "morning",
        scheduledStartMin: 540,
        durationMin: 45,
        timezone: "Asia/Shanghai",
        properties: { mode: "deep" },
        recurrenceRule: "daily",
        recurrenceMode: "completion",
        estimate: 3,
        assigneeId: "usr_assignee",
        milestoneId: "mls_loc_1",
        sourceKind: "markdown_mirror",
        completedAt: "2025-03-03T00:00:00.000Z",
        canceledAt: "2025-03-04T00:00:00.000Z",
        trashedAt: "2025-03-05T00:00:00.000Z",
      });
      await writer.upsertEntityLink({
        id: "lnk_loc_full",
        srcType: CORE_ENTITY_TYPES.byKey.Document,
        srcId: "doc_loc_full",
        srcSpaceId: "spc_loc_full",
        dstType: CORE_ENTITY_TYPES.byKey.Task,
        dstId: "tsk_loc_full",
        dstSpaceId: "spc_loc_full",
        relationKind: "blocks",
      });
      await patchStoredEntityData(handle, "entity_link", "lnk_loc_full", {
        anchor: {
          anchorText: "quote",
          contextSnippet: "ctx",
          lineNumber: 4,
          blockKey: "blk1",
          nodeId: "nod_x",
          quote: "q",
        },
        reanchorStatus: "orphaned",
      });
      await blobs.putBlob({
        attachmentId: "att_1",
        documentId: "doc_loc_full",
        filename: "one.txt",
        mimeType: "text/plain",
        bytes: new TextEncoder().encode("one"),
      });
      await blobs.putBlob({
        attachmentId: "att_10",
        documentId: "doc_loc_full",
        filename: "ten.txt",
        mimeType: "text/plain",
        bytes: new TextEncoder().encode("ten"),
      });

      const requests: Array<{
        readonly method: string;
        readonly pathname: string;
        readonly search: string;
        readonly body: Record<string, unknown> | null;
      }> = [];
      const fetchImpl: typeof globalThis.fetch = Object.assign(
        (input: RequestInfo | URL, init?: RequestInit) => {
          const url = new URL(resolveRequestUrl(input));
          const method = init?.method ?? "GET";
          const rawBody = typeof init?.body === "string" ? init.body : null;
          const body = rawBody ? readJsonRecord(rawBody) : null;
          requests.push({ method, pathname: url.pathname, search: url.search, body });
          if (method === "GET" && url.pathname === "/api/v1/whoami") {
            return Promise.resolve(new Response(JSON.stringify(SAMPLE_WHOAMI), { status: 200 }));
          }
          if (method === "GET" && url.pathname === "/api/v1/migration/target-preflight") {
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
          if (method === "GET" && url.pathname === "/api/v1/workflow-states") {
            return Promise.resolve(
              new Response(
                JSON.stringify({
                  states: [
                    { id: "wst_todo", name: "Todo", category: "unstarted" },
                    { id: "wst_done", name: "Done", category: "completed" },
                    { id: "wst_cancel", name: "Canceled", category: "canceled" },
                  ],
                }),
                { status: 200 },
              ),
            );
          }
          if (method === "POST" && url.pathname === "/api/v1/attachments") {
            const attachmentId = body?.["filename"] === "one.txt" ? "att_remote_1" : "att_remote_10";
            return Promise.resolve(
              new Response(JSON.stringify({ attachment: { id: attachmentId } }), { status: 201 }),
            );
          }
          if (method === "POST" && url.pathname.startsWith("/api/v1/attachments/") && url.pathname.endsWith("/bind")) {
            return Promise.resolve(new Response(JSON.stringify({ binding: { id: "eb_1" } }), { status: 200 }));
          }
          if (method === "POST" && url.pathname === "/api/v1/spaces") {
            return Promise.resolve(new Response(JSON.stringify({ space: { id: "spc_remote_full" } }), { status: 201 }));
          }
          if (method === "POST" && url.pathname === "/api/v1/spaces/spc_remote_full/archive") {
            return Promise.resolve(new Response(JSON.stringify({ space: { id: "spc_remote_full" } }), { status: 200 }));
          }
          if (method === "PATCH" && url.pathname === "/api/v1/spaces/spc_remote_full") {
            return Promise.resolve(new Response(JSON.stringify({ space: { id: "spc_remote_full" } }), { status: 200 }));
          }
          if (method === "POST" && url.pathname === "/api/v1/documents") {
            const documentId = body?.["title"] === "Bad Slug" ? "doc_remote_bad" : "doc_remote_full";
            return Promise.resolve(
              new Response(JSON.stringify({ document: { id: documentId } }), { status: 201 }),
            );
          }
          if (method === "DELETE" && url.pathname.startsWith("/api/v1/documents/")) {
            return Promise.resolve(new Response(JSON.stringify({ deleted: true }), { status: 200 }));
          }
          if (method === "POST" && url.pathname === "/api/v1/projects") {
            return Promise.resolve(new Response(JSON.stringify({ project: { id: "prj_remote_full" } }), { status: 201 }));
          }
          if (method === "PATCH" && url.pathname === "/api/v1/projects/prj_remote_full") {
            return Promise.resolve(new Response(JSON.stringify({ project: { id: "prj_remote_full" } }), { status: 200 }));
          }
          if (method === "POST" && url.pathname === "/api/v1/objects") {
            return Promise.resolve(new Response(JSON.stringify({ object: { id: "mls_remote_1" } }), { status: 201 }));
          }
          if (method === "POST" && url.pathname === "/api/v1/tasks") {
            return Promise.resolve(
              new Response(JSON.stringify({ task: { id: "tsk_remote_full", completedAt: null } }), {
                status: 201,
              }),
            );
          }
          if (method === "POST" && url.pathname === "/api/v1/tasks/tsk_remote_full/complete") {
            return Promise.resolve(
              new Response(JSON.stringify({ task: { id: "tsk_remote_full", completedAt: "2026-01-01" } }), {
                status: 200,
              }),
            );
          }
          if (method === "PATCH" && url.pathname === "/api/v1/tasks/tsk_remote_full") {
            return Promise.resolve(new Response(JSON.stringify({ task: { id: "tsk_remote_full" } }), { status: 200 }));
          }
          if (method === "POST" && url.pathname === "/api/v1/entity-links") {
            return Promise.resolve(new Response(JSON.stringify({ link: { id: "lnk_remote_full" } }), { status: 201 }));
          }
          if (method === "PATCH" && url.pathname === "/api/v1/entity-links/lnk_remote_full") {
            return Promise.resolve(new Response(JSON.stringify({ link: { id: "lnk_remote_full" } }), { status: 200 }));
          }
          if (method === "GET" && url.pathname === "/api/v1/spaces") {
            return Promise.resolve(new Response(JSON.stringify({ spaces: [{ id: "spc_remote_full" }] }), { status: 200 }));
          }
          if (method === "GET" && url.pathname === "/api/v1/documents") {
            return Promise.resolve(
              new Response(
                JSON.stringify({
                  documents: [{ id: "doc_remote_full" }, { id: "doc_remote_bad" }],
                  total: 2,
                }),
                { status: 200 },
              ),
            );
          }
          if (method === "GET" && url.pathname === "/api/v1/projects") {
            return Promise.resolve(
              new Response(JSON.stringify({ projects: [{ id: "prj_remote_full" }], total: 1 }), { status: 200 }),
            );
          }
          if (method === "GET" && url.pathname === "/api/v1/tasks") {
            return Promise.resolve(
              new Response(JSON.stringify({ tasks: [{ id: "tsk_remote_full" }], total: 1 }), { status: 200 }),
            );
          }
          if (method === "GET" && url.pathname === "/api/v1/entity-links") {
            return Promise.resolve(
              new Response(JSON.stringify({ links: [{ id: "lnk_remote_full" }], total: 1 }), { status: 200 }),
            );
          }
          if (method === "GET" && url.pathname === "/api/v1/objects") {
            return Promise.resolve(
              new Response(JSON.stringify({ objects: [], nextCursor: null }), { status: 200 }),
            );
          }
          if (method === "GET" && url.pathname === "/api/v1/attachments") {
            return Promise.resolve(
              new Response(
                JSON.stringify({
                  attachments: [{ id: "att_remote_1" }, { id: "att_remote_10" }],
                }),
                { status: 200 },
              ),
            );
          }
          return Promise.resolve(new Response("{}", { status: 200 }));
        },
        { preconnect: () => undefined },
      );

      const migStore = await openFirstBindMigrationStore(vaultId, {
        executor: makeExecutor(migDb),
      });
      const bunTest = await import("bun:test");
      const spy = bunTest
        .spyOn(await import("../storage/first-bind-migration-store.ts"), "openFirstBindMigrationStore")
        .mockResolvedValueOnce(migStore);
      const diagnostics: FirstBindPreflightDiagnostics[] = [];
      try {
        const res = await executeFirstBindMigrationAdapter("start", {
          runId: "run_c2_full",
          baseUrl: "https://inkade.example.com",
          authHeaders: { Authorization: "Bearer tok_mig_1" },
          expectedBinding: buildMigrationBindingTuple("https://inkade.example.com", SAMPLE_WHOAMI),
          sourceVaultId: vaultId,
          sourceHandle: handle,
          blobs,
          fetchImpl,
          backupStorage: {
            writeBackup: () => Promise.resolve(),
            readBackupSha256: () => Promise.resolve(null),
          },
          readKey,
          writeKey,
          onPreflightDiagnostics: (item) => diagnostics.push(item),
        });
        expect({ phase: res.phase, errorCode: res.errorCode }).toEqual({
          phase: "completed",
          errorCode: undefined,
        });

        const lossyKeys = diagnostics[0]?.lossyFields.map(
          (item) => `${item.entityType}:${item.entityId}:${item.field}`,
        ) ?? [];
        expect(lossyKeys).toContain("space:spc_loc_full:archivedAt");
        expect(lossyKeys).toContain("document:doc_loc_full:aliases");
        expect(lossyKeys).toContain("document:doc_loc_full:visibility");
        expect(lossyKeys).toContain("document:doc_loc_full:trashedAt");
        expect(lossyKeys).not.toContain("project:prj_loc_full:tags");
        expect(lossyKeys).toContain("project:prj_loc_full:archivedAt");
        expect(lossyKeys).toContain("task:tsk_loc_full:completedAt");
        expect(lossyKeys).toContain("task:tsk_loc_full:canceledAt");
        expect(lossyKeys).toContain("task:tsk_loc_full:trashedAt");

        const findRequests = (method: string, pathname: string) =>
          requests.filter((req) => req.method === method && req.pathname === pathname);
        const spaceCreate = findRequests("POST", "/api/v1/spaces")[0];
        expect(spaceCreate?.body).toMatchObject({
          name: "Space Full",
          slug: "space-full",
          parentId: null,
          icon: "folder",
          color: "amber",
          defaultKind: "article",
          sortOrder: 2,
        });
        expect(spaceCreate?.body).not.toHaveProperty("guidanceDocId");
        expect(findRequests("POST", "/api/v1/spaces/spc_remote_full/archive")).toHaveLength(1);
        const guidancePatch = findRequests("PATCH", "/api/v1/spaces/spc_remote_full");
        expect(guidancePatch).toHaveLength(1);
        expect(guidancePatch[0]?.body).toEqual({ guidanceDocId: "doc_remote_full" });
        const guidanceIndex = requests.findIndex(
          (req) => req.method === "PATCH" && req.pathname === "/api/v1/spaces/spc_remote_full",
        );
        const lastDocumentCreateIndex = requests.reduce(
          (acc, req, index) =>
            req.method === "POST" && req.pathname === "/api/v1/documents" ? index : acc,
          -1,
        );
        expect(guidanceIndex).toBeGreaterThan(lastDocumentCreateIndex);

        const docCreates = findRequests("POST", "/api/v1/documents");
        expect(docCreates).toHaveLength(2);
        const fullDocCreate = docCreates.find((req) => req.body?.["title"] === "Doc Full");
        expect(fullDocCreate?.body).toMatchObject({
          spaceId: "spc_remote_full",
          kind: "article",
          title: "Doc Full",
          docStatus: "evergreen",
          icon: "book",
          slug: "valid-slug",
          properties: { foo: "bar" },
          sourceMeta: { via: "share" },
          tags: ["t1"],
          pinned: true,
          sourceUrl: "https://example.com/source",
          contentMarkdown: [
            "![one](/api/v1/attachments/att_remote_1/download)",
            "![ten](/api/v1/attachments/att_remote_10/download)",
            "```md",
            "![fenced one](/api/v1/attachments/att_1/download)",
            "![fenced ten](/api/v1/attachments/att_10/download)",
            "```",
            "[proto](inkade-attachment://att_remote_1)",
          ].join("\n"),
        });
        const badSlugCreate = docCreates.find((req) => req.body?.["title"] === "Bad Slug");
        expect(badSlugCreate?.body).not.toHaveProperty("slug");
        expect(findRequests("DELETE", "/api/v1/documents/doc_remote_full")).toHaveLength(1);
        expect(findRequests("DELETE", "/api/v1/documents/doc_remote_bad")).toHaveLength(0);

        const projectCreate = findRequests("POST", "/api/v1/projects")[0];
        expect(projectCreate?.body).toMatchObject({
          spaceId: "spc_remote_full",
          name: "Proj Full",
          summary: "Summary",
          status: "in_progress",
          slug: "proj-full",
          keyPrefix: "PRJF",
          icon: "folder",
          color: "red",
          startDate: "2026-01-01",
          targetDate: "2026-02-01",
          sortOrder: 2,
          properties: { p: 1 },
          leadId: "usr_lead",
          descriptionDocId: "doc_remote_full",
        });
        expect(projectCreate?.body).not.toHaveProperty("guidanceDocId");
        expect(findRequests("PUT", "/api/v1/entity-tags/replace")[0]?.body).toEqual({
          targetType: "project",
          targetId: "prj_remote_full",
          tags: ["legacy-project-tag"],
        });
        const attestFullIdx = requests.findIndex(
          (req) => req.method === "POST" && req.pathname === "/api/v1/documents/doc_remote_full/attest",
        );
        const attestBadIdx = requests.findIndex(
          (req) => req.method === "POST" && req.pathname === "/api/v1/documents/doc_remote_bad/attest",
        );
        const prjGuidanceIdx = requests.findIndex(
          (req) => req.method === "PATCH" && req.pathname === "/api/v1/projects/prj_remote_full" && req.body?.["guidanceDocId"] === "doc_remote_bad",
        );
        const prjArchiveIdx = requests.findIndex(
          (req) => req.method === "PATCH" && req.pathname === "/api/v1/projects/prj_remote_full" && req.body?.["archived"] === true,
        );
        expect(attestFullIdx).toBeGreaterThan(-1);
        expect(guidanceIndex).toBeGreaterThan(attestFullIdx);
        expect(attestBadIdx).toBeGreaterThan(-1);
        expect(prjGuidanceIdx).toBeGreaterThan(attestBadIdx);
        expect(prjArchiveIdx).toBeGreaterThan(prjGuidanceIdx);

        const taskCreate = findRequests("POST", "/api/v1/tasks")[0];
        expect(taskCreate?.body).toMatchObject({
          spaceId: "spc_remote_full",
          title: "Task Full",
          statusId: "wst_done",
          priority: "p1",
          orderKey: "a0",
          projectId: "prj_remote_full",
          parentTaskId: null,
          dueDate: "2026-01-05",
          dueTimeMin: 600,
          scheduledDate: "2026-01-04",
          scheduledEndDate: "2026-01-06",
          scheduledSlot: "morning",
          scheduledStartMin: 540,
          durationMin: 45,
          timezone: "Asia/Shanghai",
          properties: { mode: "deep" },
          recurrenceRule: "daily",
          recurrenceMode: "completion",
          estimate: 3,
          assigneeId: "usr_assignee",
          milestoneId: "mls_remote_1",
          sourceKind: "markdown_mirror",
          parseQuickSyntax: false,
        });
        expect(findRequests("POST", "/api/v1/tasks/tsk_remote_full/complete")[0]?.body).toEqual({
          completed: true,
        });
        const taskPatches = findRequests("PATCH", "/api/v1/tasks/tsk_remote_full").map(
          (req) => req.body,
        );
        expect(taskPatches).toEqual([{ canceled: true }, { trashed: true }]);

        const linkCreate = findRequests("POST", "/api/v1/entity-links")[0];
        expect(linkCreate?.body).toMatchObject({
          srcType: "document",
          srcId: "doc_remote_full",
          dstType: "task",
          dstId: "tsk_remote_full",
          relationKind: "blocks",
          anchor: {
            anchorText: "quote",
            contextSnippet: "ctx",
            lineNumber: 4,
            blockKey: "blk1",
            nodeId: "nod_x",
            quote: "q",
          },
        });
        expect(findRequests("PATCH", "/api/v1/entity-links/lnk_remote_full")[0]?.body).toEqual({
          reanchorStatus: "orphaned",
        });

        const hasGet = (pathname: string, search: string) =>
          requests.some(
            (req) => req.method === "GET" && req.pathname === pathname && req.search === search,
          );
        expect(hasGet("/api/v1/spaces", "?includeArchived=true")).toBe(true);
        expect(hasGet("/api/v1/projects", "?includeArchived=true")).toBe(true);
        expect(hasGet("/api/v1/documents", "?limit=1&includeTrashed=true")).toBe(true);
        expect(
          hasGet("/api/v1/tasks", "?limit=1&includeCompleted=true&includeTrashed=true"),
        ).toBe(true);
        expect(hasGet("/api/v1/objects", "?limit=1&includeTrashed=true")).toBe(true);
      } finally {
        spy.mockRestore();
      }
    } finally {
      await close();
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test("rejects invalid 200 JSON, malformed whoami/preflight, and malformed workflow states", async () => {
    const captureError = async (promise: Promise<unknown>): Promise<unknown> => {
      try {
        await promise;
        return null;
      } catch (err) {
        return err;
      }
    };
    const invalidJsonFetch: typeof globalThis.fetch = Object.assign(
      () => Promise.resolve(new Response("<html>not json</html>", { status: 200 })),
      { preconnect: () => undefined },
    );
    expect(
      await captureError(
        probeFirstBindMigrationTarget({
          baseUrl: "https://inkade.example.com",
          authHeaders: {},
          fetchImpl: invalidJsonFetch,
        }),
      ),
    ).toMatchObject({ status: 502, code: "INVALID_REMOTE_RESPONSE" });

    const malformedWhoamiFetch: typeof globalThis.fetch = Object.assign(
      () => Promise.resolve(new Response(JSON.stringify({ workspaceId: "ws_1" }), { status: 200 })),
      { preconnect: () => undefined },
    );
    expect(
      await captureError(
        probeFirstBindMigrationTarget({
          baseUrl: "https://inkade.example.com",
          authHeaders: {},
          fetchImpl: malformedWhoamiFetch,
        }),
      ),
    ).toMatchObject({ status: 502, code: "INVALID_REMOTE_RESPONSE" });

    const malformedPreflightFetch: typeof globalThis.fetch = Object.assign(
      (input: RequestInfo | URL) => {
        const url = new URL(resolveRequestUrl(input));
        if (url.pathname === "/api/v1/whoami") {
          return Promise.resolve(new Response(JSON.stringify(SAMPLE_WHOAMI), { status: 200 }));
        }
        return Promise.resolve(
          new Response(JSON.stringify({ workspaceId: "ws_mig_target", state: "bogus" }), {
            status: 200,
          }),
        );
      },
      { preconnect: () => undefined },
    );
    expect(
      await captureError(
        probeFirstBindMigrationTarget({
          baseUrl: "https://inkade.example.com",
          authHeaders: {},
          fetchImpl: malformedPreflightFetch,
        }),
      ),
    ).toMatchObject({ status: 502, code: "INVALID_REMOTE_RESPONSE" });

    const tmpDir = mkdtempSync(join(tmpdir(), "inkade-wf-malformed-"));
    const fixture = await openTempVaultFixture(tmpDir);
    const { vaultId, migDb, makeExecutor, handle, writer, blobs, readKey, writeKey, close } = fixture;
    try {
      await writer.upsertSpace({ id: "spc_wf", slug: "wf", name: "WF" });
      await writer.upsertTask({ id: "tsk_wf", spaceId: "spc_wf", title: "Need states" });
      const fetchImpl: typeof globalThis.fetch = Object.assign(
        (input: RequestInfo | URL, init?: RequestInit) => {
          const url = new URL(resolveRequestUrl(input));
          const method = init?.method ?? "GET";
          if (method === "GET" && url.pathname === "/api/v1/whoami") {
            return Promise.resolve(new Response(JSON.stringify(SAMPLE_WHOAMI), { status: 200 }));
          }
          if (method === "GET" && url.pathname === "/api/v1/migration/target-preflight") {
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
            return Promise.resolve(
              new Response(JSON.stringify({ space: { id: "spc_rwf" } }), { status: 201 }),
            );
          }
          if (method === "GET" && url.pathname === "/api/v1/workflow-states") {
            return Promise.resolve(
              new Response(JSON.stringify({ states: [{ id: "wst_bad" }] }), { status: 200 }),
            );
          }
          return Promise.resolve(new Response("{}", { status: 200 }));
        },
        { preconnect: () => undefined },
      );
      const migStore = await openFirstBindMigrationStore(vaultId, {
        executor: makeExecutor(migDb),
      });
      const bunTest = await import("bun:test");
      const spy = bunTest
        .spyOn(await import("../storage/first-bind-migration-store.ts"), "openFirstBindMigrationStore")
        .mockResolvedValueOnce(migStore);
      try {
        const res = await executeFirstBindMigrationAdapter("start", {
          runId: "run_wf_bad",
          baseUrl: "https://inkade.example.com",
          authHeaders: { Authorization: "Bearer tok_mig_1" },
          expectedBinding: buildMigrationBindingTuple("https://inkade.example.com", SAMPLE_WHOAMI),
          sourceVaultId: vaultId,
          sourceHandle: handle,
          blobs,
          fetchImpl,
          backupStorage: {
            writeBackup: () => Promise.resolve(),
            readBackupSha256: () => Promise.resolve(null),
          },
          readKey,
          writeKey,
        });
        expect(res.phase).toBe("paused_retryable");
        expect(res.errorCode).toBe("INVALID_REMOTE_RESPONSE");
      } finally {
        spy.mockRestore();
      }
    } finally {
      await close();
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test("counts custom:* objects via cursor pagination, caps blob readback concurrency <= 6, preserves archived project semantics, and flags 500-link cap", async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "inkade-h6-readback-"));
    const fixture = await openTempVaultFixture(tmpDir);
    const { vaultId, migDb, makeExecutor, handle, writer, blobs, readKey, writeKey, close } = fixture;
    try {
      await writer.upsertSpace({ id: "spc_h6", slug: "h6", name: "H6" });
      await insertStoredEntity(handle, {
        entityType: CORE_ENTITY_TYPES.byKey.Project,
        entityId: "prj_arch",
        spaceId: "spc_h6",
        data: { id: "prj_arch", spaceId: "spc_h6", name: "Archived", statusId: "archived" },
      });
      await insertStoredEntity(handle, {
        entityType: "custom:book",
        entityId: "obj_1",
        spaceId: "spc_h6",
        data: { title: "Book 1" },
      });
      await insertStoredEntity(handle, {
        entityType: "custom:book",
        entityId: "obj_2",
        spaceId: "spc_h6",
        data: { title: "Book 2" },
      });
      for (let i = 0; i < 10; i += 1) {
        const docId = `doc_b_${i}`;
        await writer.upsertDocument({ id: docId, spaceId: "spc_h6", kind: "article", title: `Doc ${i}` });
        await blobs.putBlob({
          attachmentId: `att_b_${i}`,
          documentId: docId,
          filename: `b-${i}.txt`,
          mimeType: "text/plain",
          bytes: new TextEncoder().encode(`payload-${i}`),
        });
      }
      await writer.upsertEntityLink({
        id: "lnk_h6",
        srcType: CORE_ENTITY_TYPES.byKey.Document,
        srcId: "doc_b_0",
        srcSpaceId: "spc_h6",
        dstType: CORE_ENTITY_TYPES.byKey.Document,
        dstId: "doc_b_1",
        dstSpaceId: "spc_h6",
        relationKind: "relates_to",
      });

      let inFlightBlobChecks = 0;
      let maxInFlightBlobChecks = 0;
      let archivedProjectBody: Record<string, unknown> | null = null;
      let projectArchivePatchCount = 0;
      let linkLimitMode = false;
      const docToBlobRemote = new Map<string, string>();
      const blobPostOrder: string[] = [];

      const fetchImpl: typeof globalThis.fetch = Object.assign(
        async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = new URL(resolveRequestUrl(input));
          const method = init?.method ?? "GET";
          const body =
            typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : null;
          if (method === "GET" && url.pathname === "/api/v1/whoami") {
            return new Response(JSON.stringify(SAMPLE_WHOAMI), { status: 200 });
          }
          if (method === "GET" && url.pathname === "/api/v1/migration/target-preflight") {
            return new Response(
              JSON.stringify({
                workspaceId: "ws_mig_target",
                state: "truly_empty",
                pristineSeedDocuments: [],
                userDocumentCount: 0,
                userTaskCount: 0,
                userProjectCount: 0,
              }),
              { status: 200 },
            );
          }
          if (method === "POST" && url.pathname === "/api/v1/attachments") {
            const filename = typeof body?.["filename"] === "string" ? body["filename"] : "";
            const idx = filename.replace(/[^0-9]/g, "");
            const remoteId = `att_r_${idx}`;
            blobPostOrder.push(remoteId);
            return new Response(JSON.stringify({ attachment: { id: remoteId } }), { status: 201 });
          }
          if (method === "POST" && url.pathname.endsWith("/bind")) {
            const remoteBlobId = url.pathname.split("/")[4] ?? "";
            const remoteDocId = typeof body?.["entityId"] === "string" ? body["entityId"] : "";
            docToBlobRemote.set(remoteDocId, remoteBlobId);
            return new Response(JSON.stringify({ binding: { id: `eb_${remoteBlobId}` } }), {
              status: 200,
            });
          }
          if (method === "POST" && url.pathname === "/api/v1/spaces") {
            return new Response(JSON.stringify({ space: { id: "spc_r_h6" } }), { status: 201 });
          }
          if (method === "POST" && url.pathname === "/api/v1/documents") {
            const title = typeof body?.["title"] === "string" ? body["title"] : "";
            const idx = title.replace(/[^0-9]/g, "");
            return new Response(JSON.stringify({ document: { id: `doc_r_${idx}` } }), {
              status: 201,
            });
          }
          if (method === "POST" && url.pathname === "/api/v1/projects") {
            archivedProjectBody = body;
            return new Response(JSON.stringify({ project: { id: "prj_r_arch" } }), { status: 201 });
          }
          if (method === "PATCH" && url.pathname === "/api/v1/projects/prj_r_arch") {
            projectArchivePatchCount += 1;
            return new Response(JSON.stringify({ project: { id: "prj_r_arch" } }), { status: 200 });
          }
          if (method === "POST" && url.pathname === "/api/v1/objects") {
            const title = typeof body?.["title"] === "string" ? body["title"] : "";
            const idx = title.replace(/[^0-9]/g, "");
            return new Response(JSON.stringify({ object: { id: `obj_r_${idx}` } }), { status: 201 });
          }
          if (method === "POST" && url.pathname === "/api/v1/entity-links") {
            return new Response(JSON.stringify({ link: { id: "lnk_r_h6" } }), { status: 201 });
          }
          if (method === "GET" && url.pathname === "/api/v1/spaces") {
            return new Response(JSON.stringify({ spaces: [{ id: "spc_r_h6" }] }), { status: 200 });
          }
          if (method === "GET" && url.pathname === "/api/v1/documents") {
            return new Response(JSON.stringify({ documents: [], total: 10 }), { status: 200 });
          }
          if (method === "GET" && url.pathname === "/api/v1/projects") {
            return new Response(JSON.stringify({ projects: [{ id: "prj_r_arch" }] }), { status: 200 });
          }
          if (method === "GET" && url.pathname === "/api/v1/tasks") {
            return new Response(JSON.stringify({ tasks: [], total: 0 }), { status: 200 });
          }
          if (method === "GET" && url.pathname === "/api/v1/objects") {
            if (url.searchParams.get("limit") === "1") {
              return new Response(
                JSON.stringify({ objects: [{ id: "obj_r_1" }], nextCursor: "cur_1" }),
                { status: 200 },
              );
            }
            if (url.searchParams.get("cursor") === "cur_2") {
              return new Response(
                JSON.stringify({ objects: [{ id: "obj_r_2" }], nextCursor: null }),
                { status: 200 },
              );
            }
            return new Response(
              JSON.stringify({ objects: [{ id: "obj_r_1" }], nextCursor: "cur_2" }),
              { status: 200 },
            );
          }
          if (method === "GET" && url.pathname === "/api/v1/entity-links") {
            if (linkLimitMode) {
              const fiveHundred = Array.from({ length: 500 }, (_, i) => ({ id: `lnk_${i}` }));
              return new Response(JSON.stringify({ links: fiveHundred }), { status: 200 });
            }
            return new Response(JSON.stringify({ links: [{ id: "lnk_r_h6" }] }), { status: 200 });
          }
          if (method === "GET" && url.pathname === "/api/v1/attachments") {
            const entityId = url.searchParams.get("entityId");
            if (!entityId) {
              return new Response(
                JSON.stringify({
                  attachments: blobPostOrder.map((id) => ({ id })),
                }),
                { status: 200 },
              );
            }
            inFlightBlobChecks += 1;
            maxInFlightBlobChecks = Math.max(maxInFlightBlobChecks, inFlightBlobChecks);
            await new Promise((resolve) => setTimeout(resolve, 10));
            inFlightBlobChecks -= 1;
            const mappedBlob = docToBlobRemote.get(entityId);
            return new Response(
              JSON.stringify({ attachments: mappedBlob ? [{ id: mappedBlob }] : [] }),
              { status: 200 },
            );
          }
          return new Response("{}", { status: 200 });
        },
        { preconnect: () => undefined },
      );

      const migStore = await openFirstBindMigrationStore(vaultId, {
        executor: makeExecutor(migDb),
      });
      const bunTest = await import("bun:test");
      const spy = bunTest
        .spyOn(await import("../storage/first-bind-migration-store.ts"), "openFirstBindMigrationStore")
        .mockResolvedValue(migStore);
      try {
        // First run hits 500-link cap and pauses explicitly.
        linkLimitMode = true;
        const capped = await executeFirstBindMigrationAdapter("start", {
          runId: "run_h6_cap",
          baseUrl: "https://inkade.example.com",
          authHeaders: { Authorization: "Bearer tok_mig_1" },
          expectedBinding: buildMigrationBindingTuple("https://inkade.example.com", SAMPLE_WHOAMI),
          sourceVaultId: vaultId,
          sourceHandle: handle,
          blobs,
          fetchImpl,
          backupStorage: {
            writeBackup: () => Promise.resolve(),
            readBackupSha256: () => Promise.resolve(null),
          },
          readKey,
          writeKey,
        });
        expect(capped.phase).toBe("paused_retryable");
        expect(capped.errorCode).toBe("LINK_READBACK_LIMIT_EXCEEDED");

        // Second run completes with paginated custom:* count & bounded blob concurrency.
        await new Promise((resolve) => setTimeout(resolve, 25));
        inFlightBlobChecks = 0;
        maxInFlightBlobChecks = 0;
        linkLimitMode = false;
        const resumed = await executeFirstBindMigrationAdapter("resume", {
          runId: "run_h6_cap",
          baseUrl: "https://inkade.example.com",
          authHeaders: { Authorization: "Bearer tok_mig_1" },
          expectedBinding: buildMigrationBindingTuple("https://inkade.example.com", SAMPLE_WHOAMI),
          sourceVaultId: vaultId,
          sourceHandle: handle,
          blobs,
          fetchImpl,
          backupStorage: {
            writeBackup: () => Promise.resolve(),
            readBackupSha256: () => Promise.resolve(null),
          },
          readKey,
          writeKey,
        });
        expect(resumed.phase).toBe("completed");
        expect(maxInFlightBlobChecks).toBeGreaterThan(1);
        expect(maxInFlightBlobChecks).toBeLessThanOrEqual(6);
        expect(archivedProjectBody).not.toHaveProperty("status");
        expect(projectArchivePatchCount).toBe(1);
      } finally {
        spy.mockRestore();
      }
    } finally {
      await close();
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test("EXT-39: buildOutlineNodeCommit rewrites attachment references in noteMarkdown outside fences", async () => {
    const { resolveCommitRequest } = await import("./first-bind-migration-payloads.ts");
    const spec = resolveCommitRequest({
      entityType: CORE_ENTITY_TYPES.byKey.OutlineNode,
      entity: {
        key: "outline_node:nod_note_1",
        entityType: CORE_ENTITY_TYPES.byKey.OutlineNode,
        entityId: "nod_note_1",
        spaceId: asSpaceId("spc_loc"),
        scopeRootType: CORE_ENTITY_TYPES.byKey.Document,
        scopeRootId: "doc_loc",
        syncSeq: 1,
        version: 1,
        updatedAt: "2026-12-23T00:00:00.000Z",
        data: {
          id: "nod_note_1",
          documentId: "doc_loc",
          orderKey: "a0",
          contentMarkdown: "Main [img](/api/v1/attachments/att_local_1/download)",
          noteMarkdown: [
            "Note [file](/api/v1/attachments/att_local_1/download)",
            "Proto [p](inkade-attachment://att_local_10)",
            "```md",
            "![fenced](/api/v1/attachments/att_local_1/download)",
            "```",
          ].join("\n"),
        },
      },
      blobIdMap: new Map([
        ["att_local_1", "att_remote_1"],
        ["att_local_10", "att_remote_10"],
      ]),
      entityIdMap: new Map([
        ["space:spc_loc", "spc_rem"],
        ["document:doc_loc", "doc_rem"],
      ]),
      workflowStates: [],
    });
    expect(spec.body["contentMarkdown"]).toBe("Main [img](/api/v1/attachments/att_remote_1/download)");
    expect(spec.body["noteMarkdown"]).toBe(
      [
        "Note [file](/api/v1/attachments/att_remote_1/download)",
        "Proto [p](inkade-attachment://att_remote_10)",
        "```md",
        "![fenced](/api/v1/attachments/att_local_1/download)",
        "```",
      ].join("\n"),
    );
  });

  test("EXT-34/EXT-35: binds task blobs as entityType 'task', defers trash/archive past child writes and guidance patches, and skips already-completed deferred actions on resume", async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "inkade-ext34-35-"));
    const fixture = await openTempVaultFixture(tmpDir);
    const { vaultId, migDb, makeExecutor, handle, writer, blobs, readKey, writeKey, close } = fixture;
    try {
      await writer.upsertSpace({ id: "spc_loc", slug: "spc", name: "Space" });
      await patchStoredEntityData(handle, "space", "spc_loc", {
        archivedAt: "2026-12-20T00:00:00.000Z",
        guidanceDocId: "doc_active",
      });
      await writer.upsertDocument({
        id: "doc_active",
        spaceId: "spc_loc",
        kind: "article",
        title: "Active Guidance",
      });
      await writer.upsertDocument({
        id: "doc_trashed_out",
        spaceId: "spc_loc",
        kind: "outline",
        title: "Trashed Outline",
        trashedAt: "2026-12-21T00:00:00.000Z",
      });
      await writer.patchOutlineNodes("doc_trashed_out", [
        { op: "upsert", node: { id: "nod_tr_1", orderKey: "a0", contentMarkdown: "Child of trashed doc" } },
      ]);
      await writer.upsertTask({
        id: "tsk_with_att",
        spaceId: "spc_loc",
        title: "Task With Blob",
      });
      await blobs.putBlob({
        attachmentId: "att_task_blob",
        filename: "task.txt",
        mimeType: "text/plain",
        bytes: new TextEncoder().encode("task bytes"),
      });
      await blobs.bindBlobToEntity("att_task_blob", "task", "tsk_with_att");

      const events: string[] = [];
      let failArchiveOnce = true;
      const fetchImpl: typeof globalThis.fetch = Object.assign(
        (input: RequestInfo | URL, init?: RequestInit) => {
          const url = new URL(resolveRequestUrl(input));
          const method = init?.method ?? "GET";
          const bodyText = typeof init?.body === "string" ? init.body : null;
          events.push(`${method} ${url.pathname}${url.search}`);
          if (method === "GET" && url.pathname === "/api/v1/whoami") {
            return Promise.resolve(new Response(JSON.stringify(SAMPLE_WHOAMI), { status: 200 }));
          }
          if (method === "GET" && url.pathname === "/api/v1/migration/target-preflight") {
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
          if (method === "GET" && url.pathname === "/api/v1/workflow-states") {
            return Promise.resolve(
              new Response(
                JSON.stringify({ states: [{ id: "wst_todo", name: "Todo", category: "unstarted" }] }),
                { status: 200 },
              ),
            );
          }
          if (method === "POST" && url.pathname === "/api/v1/attachments") {
            return Promise.resolve(new Response(JSON.stringify({ attachment: { id: "att_rem_tsk" } }), { status: 201 }));
          }
          if (method === "POST" && url.pathname === "/api/v1/attachments/att_rem_tsk/bind") {
            expect(JSON.parse(bodyText ?? "{}")).toEqual({
              entityType: "task",
              entityId: "tsk_rem_1",
              role: "inline",
            });
            return Promise.resolve(new Response(JSON.stringify({ binding: { id: "eb_tsk" } }), { status: 200 }));
          }
          if (method === "POST" && url.pathname === "/api/v1/spaces") {
            return Promise.resolve(new Response(JSON.stringify({ space: { id: "spc_rem_1" } }), { status: 201 }));
          }
          if (method === "PATCH" && url.pathname === "/api/v1/spaces/spc_rem_1") {
            return Promise.resolve(new Response(JSON.stringify({ space: { id: "spc_rem_1" } }), { status: 200 }));
          }
          if (method === "POST" && url.pathname === "/api/v1/spaces/spc_rem_1/archive") {
            if (failArchiveOnce) {
              failArchiveOnce = false;
              return Promise.resolve(new Response(JSON.stringify({ error: { code: "INTERNAL", message: "retry" } }), { status: 500 }));
            }
            return Promise.resolve(new Response(JSON.stringify({ space: { id: "spc_rem_1" } }), { status: 200 }));
          }
          if (method === "POST" && url.pathname === "/api/v1/documents") {
            const parsed = JSON.parse(bodyText ?? "{}") as { title?: string };
            const id = parsed.title === "Trashed Outline" ? "doc_rem_tr_out" : "doc_rem_active";
            return Promise.resolve(new Response(JSON.stringify({ document: { id } }), { status: 201 }));
          }
          if (method === "POST" && url.pathname === "/api/v1/outline-nodes") {
            return Promise.resolve(new Response(JSON.stringify({ node: { id: "nod_rem_tr_1" } }), { status: 201 }));
          }
          if (method === "GET" && url.pathname === "/api/v1/documents/doc_rem_tr_out/nodes") {
            return Promise.resolve(new Response(JSON.stringify({ nodes: [{ id: "nod_rem_tr_1" }] }), { status: 200 }));
          }
          if (method === "DELETE" && url.pathname === "/api/v1/documents/doc_rem_tr_out") {
            return Promise.resolve(new Response(JSON.stringify({ deleted: true }), { status: 200 }));
          }
          if (method === "POST" && url.pathname === "/api/v1/tasks") {
            return Promise.resolve(new Response(JSON.stringify({ task: { id: "tsk_rem_1" } }), { status: 201 }));
          }
          if (method === "GET" && url.pathname === "/api/v1/attachments") {
            return Promise.resolve(new Response(JSON.stringify({ attachments: [{ id: "att_rem_tsk" }] }), { status: 200 }));
          }
          if (method === "GET" && url.pathname === "/api/v1/spaces") {
            return Promise.resolve(new Response(JSON.stringify({ spaces: [{ id: "spc_rem_1" }] }), { status: 200 }));
          }
          if (method === "GET" && url.pathname === "/api/v1/documents") {
            return Promise.resolve(new Response(JSON.stringify({ documents: [{ id: "doc_rem_active" }, { id: "doc_rem_tr_out" }], total: 2 }), { status: 200 }));
          }
          if (method === "GET" && url.pathname === "/api/v1/projects") {
            return Promise.resolve(new Response(JSON.stringify({ projects: [], total: 0 }), { status: 200 }));
          }
          if (method === "GET" && url.pathname === "/api/v1/tasks") {
            return Promise.resolve(new Response(JSON.stringify({ tasks: [{ id: "tsk_rem_1" }], total: 1 }), { status: 200 }));
          }
          if (method === "GET" && url.pathname === "/api/v1/entity-links") {
            return Promise.resolve(new Response(JSON.stringify({ links: [], total: 0 }), { status: 200 }));
          }
          if (method === "GET" && url.pathname === "/api/v1/objects") {
            return Promise.resolve(new Response(JSON.stringify({ objects: [], nextCursor: null }), { status: 200 }));
          }
          return Promise.resolve(new Response("{}", { status: 200 }));
        },
        { preconnect: () => undefined },
      );

      const migStore = await openFirstBindMigrationStore(vaultId, { executor: makeExecutor(migDb) });
      const bunTest = await import("bun:test");
      const spy = bunTest
        .spyOn(await import("../storage/first-bind-migration-store.ts"), "openFirstBindMigrationStore")
        .mockResolvedValue(migStore);
      try {
        const opts = {
          runId: "run_ext34_35_resume",
          baseUrl: "https://inkade.example.com",
          authHeaders: { Authorization: "Bearer tok_mig_1" },
          expectedBinding: buildMigrationBindingTuple("https://inkade.example.com", SAMPLE_WHOAMI),
          sourceVaultId: vaultId,
          sourceHandle: handle,
          blobs,
          fetchImpl,
          backupStorage: { writeBackup: () => Promise.resolve(), readBackupSha256: () => Promise.resolve(null) },
          readKey,
          writeKey,
        };
        const first = await executeFirstBindMigrationAdapter("start", opts);
        expect(first.phase).toBe("paused_retryable");
        const nodeIdx = events.indexOf("POST /api/v1/outline-nodes");
        const bindIdx = events.indexOf("POST /api/v1/attachments/att_rem_tsk/bind");
        const guidanceIdx = events.indexOf("PATCH /api/v1/spaces/spc_rem_1");
        const trashIdx = events.indexOf("DELETE /api/v1/documents/doc_rem_tr_out");
        expect(trashIdx).toBeGreaterThan(nodeIdx);
        expect(trashIdx).toBeGreaterThan(bindIdx);
        expect(trashIdx).toBeGreaterThan(guidanceIdx);

        const resumed = await executeFirstBindMigrationAdapter("resume", opts);
        expect(resumed.phase).toBe("completed");
        // DELETE and guidance PATCH ran only once across crash/resume.
        expect(events.filter((e) => e === "DELETE /api/v1/documents/doc_rem_tr_out")).toHaveLength(1);
        expect(events.filter((e) => e === "PATCH /api/v1/spaces/spc_rem_1")).toHaveLength(1);
        expect(events).toContain("GET /api/v1/attachments?entityType=task&entityId=tsk_rem_1");
      } finally {
        spy.mockRestore();
      }
    } finally {
      await close();
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test("EXT-44: collectDeferredLifecycleActions orders trash_task strictly child before parent", async () => {
    const { collectDeferredLifecycleActions } = await import("./first-bind-migration-payloads.ts");
    const makeTask = (id: string, parentTaskId: string | null) => ({
      key: `task:${id}`,
      entityType: CORE_ENTITY_TYPES.byKey.Task,
      entityId: id,
      spaceId: asSpaceId("spc_ext44"),
      scopeRootType: CORE_ENTITY_TYPES.byKey.Task,
      scopeRootId: id,
      syncSeq: 1,
      version: 1,
      updatedAt: "2026-12-23T00:00:00.000Z",
      data: {
        id,
        spaceId: "spc_ext44",
        title: id,
        parentTaskId,
        trashedAt: "2026-12-22T00:00:00.000Z",
      },
    });
    const entityIdMap = new Map([
      ["task:tsk_a_root", "rem_root"],
      ["task:tsk_m_parent", "rem_parent"],
      ["task:tsk_z_child", "rem_child"],
    ]);
    const actions = collectDeferredLifecycleActions(
      [
        makeTask("tsk_a_root", null),
        makeTask("tsk_m_parent", "tsk_a_root"),
        makeTask("tsk_z_child", "tsk_m_parent"),
      ],
      entityIdMap,
    );
    expect(actions.map((a) => `${a.kind}:${a.localId}`)).toEqual([
      "trash_task:tsk_z_child",
      "trash_task:tsk_m_parent",
      "trash_task:tsk_a_root",
    ]);
  });
});
