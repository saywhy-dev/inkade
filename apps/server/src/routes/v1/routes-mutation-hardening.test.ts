import { describe, expect, test } from "bun:test";
import { Hono } from "hono";
import {
  asAttachmentId,
  asDocumentId,
  asLinkId,
  asProjectId,
  asSpaceId,
  asWorkspaceId,
  IMPORT_ARCHIVE_MAX_COMPRESSED_BYTES,
  InkadeError,
  isInkadeError,
  TOKEN_PERMISSIONS,
} from "@inkade/core";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
import { createExecutionContext } from "../../application/execution-context.ts";
import { MAX_ATTACHMENT_BYTES } from "../../services/blob/blob-limits.ts";
import type { ResolvedBlobHandle } from "../../services/blob/object-store.ts";
import type { InkadeServices } from "../../services/index.ts";
import {
  createTestApp,
  makeOwnerPrincipal,
  registerAutoCleanup,
} from "../../test/harness.ts";
import type { InkadeAppEnv, Principal } from "../../types.ts";
import { registerAdminRoutes } from "./admin.ts";
import { buildAttachmentStreamResponse, registerAttachmentRoutes } from "./attachments.ts";
import { registerEntityLinkRoutes } from "./entity-links.ts";
import { registerProjectRoutes } from "./projects.ts";
import { registerTaskRoutes } from "./tasks.ts";

registerAutoCleanup();

function makeErrorHandlingApp(principal: Principal): Hono<InkadeAppEnv> {
  const app = new Hono<InkadeAppEnv>();
  app.onError((err, c) => {
    if (isInkadeError(err)) {
      return c.json({ error: { code: err.code, message: err.message } }, err.httpStatus as 400);
    }
    return c.json({ error: { code: "INTERNAL_ERROR", message: err.message } }, 500);
  });
  app.use("*", async (c, next) => {
    c.set("principal", principal);
    c.set("execCtx", createExecutionContext({ transport: "rest" }));
    await next();
  });
  return app;
}

function makeFakePrincipal(scope: Partial<Principal["scope"]>): Principal {
  const owner = makeOwnerPrincipal();
  return {
    ...owner,
    kind: "token",
    tokenId: "tok_routes_hardening",
    scope: {
      permission: TOKEN_PERMISSIONS.byKey.Admin,
      spaceIds: "*",
      denyHardDelete: false,
      ...scope,
    },
  } as unknown as Principal;
}

function makeMockBlobHandle(
  bytes: Uint8Array,
  filename: string,
  mimeType: string,
  chunks?: readonly Uint8Array[],
): { readonly handle: ResolvedBlobHandle; readonly getMagicReadCalls: () => number } {
  let streamIndex = 0;
  let magicReadCalls = 0;
  const streamChunks = chunks ?? [bytes];
  const makeStream = (isMagicStream: boolean) => {
    let idx = 0;
    return new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          if (isMagicStream) magicReadCalls += 1;
          const next = streamChunks[idx++];
          if (next === undefined) {
            controller.close();
            return;
          }
          controller.enqueue(next);
        },
      },
      { highWaterMark: 0 },
    );
  };
  const handle = {
    attachment: {
      id: asAttachmentId("att_hardening"),
      filename,
      mimeType,
      byteSize: bytes.byteLength,
    },
    storageKey: "hardening/blob",
    head: { size: bytes.byteLength },
    store: {
      openReadStream: (_key: string, range?: { start: number; end: number }) =>
        Promise.resolve({
          stream: makeStream(streamIndex++ === 0),
          start: range?.start ?? 0,
          end: range?.end ?? bytes.byteLength - 1,
          totalBytes: bytes.byteLength,
        }),
    },
  } as unknown as ResolvedBlobHandle;
  return { handle, getMagicReadCalls: () => magicReadCalls };
}

describe("admin.ts mutation hardening", () => {
  test("memory diagnostics enforces unrestricted admin, denyHardDelete===false, and 503 when unconfigured", async () => {
    const owner = makeOwnerPrincipal();
    const diagPayload = {
      capturedAt: "2026-12-26T00:00:00.000Z",
      uptimeSec: 12,
      memory: { rss: 1, heapTotal: 1, heapUsed: 1, external: 1, arrayBuffers: 1 },
      sqlite: { dbCount: 0, statements: 0, pageSizeBytes: 4096, pageCount: 0, freelistCount: 0, cacheSizePages: 0 },
      realtime: { subscriberCount: 0, activeConnections: 0 },
      compute: { activeWorkers: 0, queuedJobs: 0 },
    };
    const fakeServices = {
      commandPipeline: { run: () => Promise.resolve({}) },
      token: {},
      scopeRule: {},
      audit: {},
      auditRollback: {},
    } as unknown as InkadeServices;

    // 1. Restricted principal with denyHardDelete: false -> 403
    const restrictedApp = makeErrorHandlingApp(
      makeFakePrincipal({ permission: TOKEN_PERMISSIONS.byKey.Write, denyHardDelete: false }),
    );
    registerAdminRoutes(restrictedApp, fakeServices, () => diagPayload as never);
    expect((await restrictedApp.request("/admin/memory-diagnostics")).status).toBe(403);

    // 2. Unrestricted admin with denyHardDelete: true -> 403
    const denyHardDeleteApp = makeErrorHandlingApp(
      makeFakePrincipal({ permission: TOKEN_PERMISSIONS.byKey.Admin, spaceIds: "*", denyHardDelete: true }),
    );
    registerAdminRoutes(denyHardDeleteApp, fakeServices, () => diagPayload as never);
    expect((await denyHardDeleteApp.request("/admin/memory-diagnostics")).status).toBe(403);

    // 3. Unrestricted admin with denyHardDelete: false and NO diagnostics callback -> 503
    const unconfiguredApp = makeErrorHandlingApp(owner);
    registerAdminRoutes(unconfiguredApp, fakeServices);
    const unconfiguredRes = await unconfiguredApp.request("/admin/memory-diagnostics");
    expect(unconfiguredRes.status).toBe(503);
    expect(await unconfiguredRes.json()).toMatchObject({
      error: { code: "SERVICE_UNAVAILABLE" },
    });

    // 4. Unrestricted admin with denyHardDelete: false and diagnostics callback -> 200
    const configuredApp = makeErrorHandlingApp(owner);
    registerAdminRoutes(configuredApp, fakeServices, () => diagPayload as never);
    const okRes = await configuredApp.request("/admin/memory-diagnostics");
    expect(okRes.status).toBe(200);
    expect(await okRes.json()).toMatchObject({ uptimeSec: 12 });
  });
});

describe("attachments.ts mutation hardening", () => {
  test("buildAttachmentStreamResponse kills extension, ASCII magic, GIF89a, AVIF, prefix read loop, and mismatch mutants", async () => {
    const pngMagic = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
    const jpegMagic = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0]);
    const gif89 = new TextEncoder().encode("GIF89a\x01\x00\x01\x00");
    const avifMagic = new Uint8Array([0, 0, 0, 0x1c, 0x66, 0x74, 0x79, 0x70, 0x61, 0x76, 0x69, 0x66]);
    const shortPdf = new TextEncoder().encode("%P");

    // L111: valid PNG magic with forbidden .html extension MUST force attachment
    const forcedHtml = await buildAttachmentStreamResponse(
      undefined,
      makeMockBlobHandle(pngMagic, "evil.html", "image/png").handle,
    );
    expect(forcedHtml.headers.get("content-disposition")).toStartWith("attachment");

    // L128: PDF body shorter than "%PDF-" MUST force attachment
    const shortPdfRes = await buildAttachmentStreamResponse(
      undefined,
      makeMockBlobHandle(shortPdf, "short.pdf", "application/pdf").handle,
    );
    expect(shortPdfRes.headers.get("content-disposition")).toStartWith("attachment");

    // L143: GIF89a MUST be served inline
    const gif89Res = await buildAttachmentStreamResponse(
      undefined,
      makeMockBlobHandle(gif89, "anim.gif", "image/gif").handle,
    );
    expect(gif89Res.headers.get("content-disposition")).toStartWith("inline");

    // L150: AVIF ("ftyp" + "avif") MUST be served inline
    const avifRes = await buildAttachmentStreamResponse(
      undefined,
      makeMockBlobHandle(avifMagic, "pic.avif", "image/avif").handle,
    );
    expect(avifRes.headers.get("content-disposition")).toStartWith("inline");

    // L278: non-forced extension (.png) mismatching image/jpeg MUST force attachment
    const mismatchRes = await buildAttachmentStreamResponse(
      undefined,
      makeMockBlobHandle(jpegMagic, "fake.png", "image/jpeg").handle,
    );
    expect(mismatchRes.headers.get("content-disposition")).toStartWith("attachment");

    // L173: exact 64-byte chunk exits prefix read loop without a 2nd reader.read()
    const exact64 = new Uint8Array(64);
    exact64.set(pngMagic);
    const tail = new Uint8Array(16);
    const mock64 = makeMockBlobHandle(
      new Uint8Array(80),
      "exact64.png",
      "image/png",
      [exact64, tail],
    );
    const res64 = await buildAttachmentStreamResponse(undefined, mock64.handle);
    expect(res64.headers.get("content-disposition")).toStartWith("inline");
    expect(mock64.getMagicReadCalls()).toBe(1);
  });

  test("idempotent replay without bindTarget skips listEntityAttachments and oversize multipart reports actual bytes", async () => {
    const owner = makeOwnerPrincipal();
    let listEntityAttachmentsCalled = false;
    const fakeAttachment = {
      id: asAttachmentId("att_replay_1"),
      workspaceId: asWorkspaceId(owner.workspaceId),
      spaceId: asSpaceId(DEFAULT_SPACE_IDS.research),
      filename: "file.txt",
      mimeType: "text/plain",
      byteSize: 4,
      sha256: "deadbeef",
      status: "ready",
      extractedText: null,
      createdAt: "2026-12-26T00:00:00.000Z",
      updatedAt: "2026-12-26T00:00:00.000Z",
      deletedAt: null,
    };
    const fakeServices = {
      commandPipeline: { run: () => Promise.resolve({}) },
      idempotency: {
        run: () =>
          Promise.resolve({
            replayed: true,
            replayResponse: {
              resourceId: fakeAttachment.id,
              downloadUrl: "/api/v1/attachments/att_replay_1/download",
              binding: null,
            },
          }),
      },
      attachment: {
        getAttachment: () => Promise.resolve(fakeAttachment),
        listEntityAttachments: () => {
          listEntityAttachmentsCalled = true;
          return Promise.resolve([]);
        },
      },
    } as unknown as InkadeServices;

    const app = makeErrorHandlingApp(owner);
    registerAttachmentRoutes(app, fakeServices);

    // L570: `!replayBinding && uploadBindTarget` (null binding, no bindTarget -> must NOT call listEntityAttachments)
    const replayRes = await app.request("/attachments", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "idempotency-key": "idem-att-no-bind",
      },
      body: JSON.stringify({
        filename: "file.txt",
        mimeType: "text/plain",
        contentBase64: Buffer.from("test").toString("base64"),
      }),
    });
    expect(replayRes.status).toBe(200);
    expect(listEntityAttachmentsCalled).toBe(false);

    // L729: multipart exceedMessage with real oversize file includes actual byte count
    const oversizeForm = new FormData();
    oversizeForm.set(
      "file",
      new File([new Uint8Array(MAX_ATTACHMENT_BYTES + 123)], "huge.bin", {
        type: "application/octet-stream",
      }),
    );
    const oversizeMultipart = await app.request("/attachments", {
      method: "POST",
      body: oversizeForm,
    });
    expect(oversizeMultipart.status).toBe(400);
    const oversizeMpJson = (await oversizeMultipart.json()) as { error: { message: string } };
    expect(oversizeMpJson.error.message).toMatch(
      new RegExp(`Attachment size \\d+ exceeds max limit of ${MAX_ATTACHMENT_BYTES} bytes`),
    );

    // L711: octet-stream exceedMessage with known Content-Length includes actual byte count
    const oversizeOctet = await app.request("/attachments", {
      method: "POST",
      headers: {
        "content-type": "application/octet-stream",
        "content-length": String(MAX_ATTACHMENT_BYTES + 456),
      },
      body: new Uint8Array([1, 2, 3]),
    });
    expect(oversizeOctet.status).toBe(400);
    const oversizeOctetJson = (await oversizeOctet.json()) as { error: { message: string } };
    expect(oversizeOctetJson.error.message).toContain(String(MAX_ATTACHMENT_BYTES + 456));
  });
});

describe("import-hub.ts mutation hardening", () => {
  test("octet-stream forwards conflictPolicy header and oversize error reports actualBytes", async () => {
    const { instance } = await createTestApp({
      prefix: "inkade-import-hub-hardening-",
      inMemory: true,
      seedMode: "structure_only",
    });

    const oversizeRes = await instance.app.request("/api/v1/import/preview", {
      method: "POST",
      headers: {
        "content-type": "application/octet-stream",
        "content-length": String(IMPORT_ARCHIVE_MAX_COMPRESSED_BYTES + 42),
        "x-inkade-format": "obsidian",
      },
      body: new Uint8Array([1]),
    });
    expect(oversizeRes.status).toBe(400);
    const oversizeJson = (await oversizeRes.json()) as { error: { message: string } };
    expect(oversizeJson.error.message).toContain(
      `Import file size (${IMPORT_ARCHIVE_MAX_COMPRESSED_BYTES + 42} bytes)`,
    );

    const { zipSync } = await import("fflate");
    const zipBytes = zipSync({
      "note.md": new TextEncoder().encode("---\ntitle: Policy Note\nkind: article\n---\n\nbody\n"),
    });
    const policyRes = await instance.app.request("/api/v1/import/preview", {
      method: "POST",
      headers: {
        "content-type": "application/octet-stream",
        "x-inkade-format": "obsidian",
        "x-inkade-conflict-policy": "skip",
      },
      body: zipBytes,
    });
    expect(policyRes.status).toBe(200);
    expect(((await policyRes.json()) as { conflictPolicy: string }).conflictPolicy).toBe("skip");
  });
});

describe("entity-links.ts mutation hardening", () => {
  test("covers readLinkReplayKeys, idempotency replay fallbacks, and list includeUnresolved default", async () => {
    const owner = makeOwnerPrincipal();
    const fakeLink = {
      id: asLinkId("lnk_1"),
      workspaceId: asWorkspaceId(owner.workspaceId),
      srcType: "document",
      srcId: "doc_src",
      dstType: "document",
      dstId: "doc_dst",
      relation: "references",
      rawTarget: null,
      version: 1,
      createdAt: "2026-12-26T00:00:00.000Z",
      updatedAt: "2026-12-26T00:00:00.000Z",
      deletedAt: null,
    };

    const captured: {
      command?:
        | {
            idempotency: (ctx: { principal: Principal; input: unknown }) =>
              | {
                  key: string;
                  scope: string;
                  requestHash?: string;
                  resourceId: (o: unknown) => string;
                  serializeResponse: (o: unknown) => unknown;
                  replay: (r: { resourceId: string | null; response: unknown }) => Promise<unknown>;
                }
              | undefined;
            commit: (ctx: { principal: Principal; input: { input: unknown }; execCtx: unknown }) => Promise<unknown>;
          }
        | undefined;
      listArgs?: Record<string, unknown>;
      replayListCalls: Array<Record<string, unknown>>;
    } = { replayListCalls: [] };

    const fakeServices = {
      commandPipeline: {
        run: (
          cmd: typeof captured.command,
          principal: Principal,
          input: unknown,
          execCtx: unknown,
        ) => {
          captured.command = cmd;
          const idem = cmd!.idempotency({ principal, input });
          if (idem) {
            expect(idem.scope).toBe("create_entity_link");
            expect(idem.requestHash).toBeDefined();
          }
          return cmd!.commit({ principal, input: input as { input: unknown }, execCtx });
        },
      },
      entityLink: {
        listLinks: (_p: Principal, query: Record<string, unknown>) => {
          captured.listArgs = query;
          captured.replayListCalls.push(query);
          return Promise.resolve([fakeLink]);
        },
        createLink: () => Promise.resolve(fakeLink),
        updateLink: () => Promise.resolve(fakeLink),
        deleteLink: () => Promise.resolve({ id: fakeLink.id, deleted: true }),
      },
    } as unknown as InkadeServices;

    const app = makeErrorHandlingApp(owner);
    registerEntityLinkRoutes(app, fakeServices);

    // GET without includeUnresolved defaults to true
    expect((await app.request("/entity-links")).status).toBe(200);
    expect(captured.listArgs?.includeUnresolved).toBe(true);

    // GET with explicit includeUnresolved=false preserves false
    expect((await app.request("/entity-links?includeUnresolved=false")).status).toBe(200);
    expect(captured.listArgs?.includeUnresolved).toBe(false);

    // L161: POST without Idempotency-Key passes undefined idempotencyKey and requestHash
    const capturedRunInputs: Array<{ idempotencyKey?: unknown; requestHash?: unknown }> = [];
    const origRun = fakeServices.commandPipeline.run.bind(fakeServices.commandPipeline);
    (fakeServices.commandPipeline as { run: typeof origRun }).run = (cmd, p, input, ctx) => {
      capturedRunInputs.push(input as { idempotencyKey?: unknown; requestHash?: unknown });
      return origRun(cmd, p, input, ctx);
    };
    const noKeyRes = await app.request("/entity-links", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        srcType: "document",
        srcId: "doc_fallback",
        dstType: "document",
        dstId: "doc_dst",
        relation: "references",
      }),
    });
    expect(noKeyRes.status).toBe(201);
    expect(capturedRunInputs[0]?.idempotencyKey).toBeUndefined();
    expect(capturedRunInputs[0]?.requestHash).toBeUndefined();
    expect(
      captured.command!.idempotency({
        principal: owner,
        input: { input: { srcType: "document", srcId: "doc_fallback" }, idempotencyKey: null },
      }),
    ).toBeUndefined();

    // POST with Idempotency-Key -> capture idem spec and test every readLinkReplayKeys branch
    const withKeyRes = await app.request("/entity-links", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "lnk-idem-1" },
      body: JSON.stringify({
        srcType: "document",
        srcId: "doc_fallback",
        dstType: "document",
        dstId: "doc_dst",
        relation: "references",
      }),
    });
    expect(withKeyRes.status).toBe(201);

    const idemSpec = captured.command!.idempotency({
      principal: owner,
      input: {
        input: { srcType: "document", srcId: "doc_fallback" },
        idempotencyKey: "lnk-idem-1",
        requestHash: "hash1",
      },
    })!;
    expect(idemSpec.resourceId({ link: fakeLink, replayed: false })).toBe(fakeLink.id);
    expect(idemSpec.serializeResponse({ link: fakeLink, replayed: false })).toEqual({
      resourceId: fakeLink.id,
      version: fakeLink.version,
      srcType: fakeLink.srcType,
      srcId: fakeLink.srcId,
    });

    // resourceId: null -> returns null
    expect(await idemSpec.replay({ resourceId: null, response: {} })).toBeNull();

    // Valid response keys override input srcType/srcId
    captured.replayListCalls.length = 0;
    const validReplay = await idemSpec.replay({
      resourceId: fakeLink.id,
      response: { srcType: "task", srcId: "tsk_custom" },
    });
    expect(validReplay).toMatchObject({ link: fakeLink, replayed: true });
    expect(captured.replayListCalls[0]).toMatchObject({ srcType: "task", srcId: "tsk_custom" });

    // Non-object / null / bad srcType / non-string srcId / empty srcId all fall back to input keys
    const invalidResponses: unknown[] = [
      null,
      "not-an-object",
      { srcType: "bad type with spaces!!!", srcId: "tsk_x" },
      { srcType: "task", srcId: 123 },
      { srcType: "task", srcId: "" },
    ];
    for (const bad of invalidResponses) {
      captured.replayListCalls.length = 0;
      const res = await idemSpec.replay({ resourceId: fakeLink.id, response: bad });
      expect(res).toMatchObject({ link: fakeLink, replayed: true });
      expect(captured.replayListCalls[0]).toMatchObject({
        srcType: "document",
        srcId: "doc_fallback",
      });
    }

    // Missing target link ID returns null
    expect(
      await idemSpec.replay({ resourceId: asLinkId("lnk_missing"), response: null }),
    ).toBeNull();
  });
});

describe("projects.ts mutation hardening", () => {
  test("covers idempotency create/replay/conflict, deleted replay, and null resourceId", async () => {
    const { instance } = await createTestApp({
      prefix: "inkade-projects-hardening-",
      inMemory: true,
      seedMode: "structure_only",
    });
    const post = (body: object, key?: string) =>
      instance.app.request("/api/v1/projects", {
        method: "POST",
        headers: { "content-type": "application/json", ...(key ? { "idempotency-key": key } : {}) },
        body: JSON.stringify(body),
      });

    const payload = { spaceId: DEFAULT_SPACE_IDS.research, name: "Idem Project" };
    // Without idempotency key -> always 201
    expect((await post(payload)).status).toBe(201);
    expect((await post(payload)).status).toBe(201);

    // With idempotency key -> 201 then 200 replay (no taskStats) then 409 mismatch
    const key = "project-create-idem-1";
    const created = await post(payload, key);
    expect(created.status).toBe(201);
    const { project } = (await created.json()) as { project: { id: string } };
    const replayed = await post(payload, key);
    expect(replayed.status).toBe(200);
    const replayedBody = (await replayed.json()) as { project: Record<string, unknown> };
    expect(replayedBody.project.id).toBe(project.id);
    expect("taskStats" in replayedBody.project).toBe(false);

    expect((await post({ ...payload, name: "Different Name" }, key)).status).toBe(409);

    // Delete project then replay same key -> existing === null path returns 409
    expect(
      (await instance.app.request(`/api/v1/projects/${project.id}`, { method: "DELETE" })).status,
    ).toBe(200);
    expect((await post(payload, key)).status).toBe(409);

    // Direct unit check for resourceId === null in replay callback (L75)
    const owner = makeOwnerPrincipal();
    let capturedIdem:
      | {
          replay: (r: { resourceId: string | null }) => Promise<unknown>;
        }
      | undefined;
    const fakeApp = makeErrorHandlingApp(owner);
    registerProjectRoutes(fakeApp, {
      commandPipeline: {
        run: (
          cmd: { idempotency: (a: unknown) => typeof capturedIdem },
          principal: Principal,
          input: unknown,
        ) => {
          capturedIdem = cmd.idempotency({ principal, input });
          return Promise.resolve({
            project: {
              id: asProjectId("prj_1"),
              workspaceId: asWorkspaceId(owner.workspaceId),
              spaceId: asSpaceId(DEFAULT_SPACE_IDS.research),
              name: "Fake",
              status: "active",
              keyPrefix: null,
              descriptionDocId: null,
              guidanceDocId: null,
              summary: null,
              targetDate: null,
              version: 1,
              createdAt: "2026-12-26T00:00:00.000Z",
              updatedAt: "2026-12-26T00:00:00.000Z",
              archivedAt: null,
              deletedAt: null,
            },
            replayed: false,
          });
        },
      },
      project: { getProject: () => Promise.resolve(null) },
      guidance: {},
    } as unknown as InkadeServices);
    const fakeRes = await fakeApp.request("/projects", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "k-null-12345" },
      body: JSON.stringify(payload),
    });
    if (fakeRes.status !== 201) {
      throw new Error(`Unexpected fakeRes ${fakeRes.status}: ${await fakeRes.text()}`);
    }
    expect(fakeRes.status).toBe(201);
    expect(await capturedIdem!.replay({ resourceId: null })).toBeNull();
  });
});

describe("tasks.ts mutation hardening", () => {
  test("covers parseQuickSyntax=false, restricted principal prepare guard, scheduleSpanError, and stats includeCompleted defaults", async () => {
    const { instance } = await createTestApp({
      prefix: "inkade-tasks-hardening-",
      inMemory: true,
      seedMode: "structure_only",
    });

    // L170: parseQuickSyntax: false preserves literal quick syntax tokens
    const rawRes = await instance.app.request("/api/v1/tasks", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        spaceId: DEFAULT_SPACE_IDS.research,
        title: "Keep literal !high #alpha",
        parseQuickSyntax: false,
      }),
    });
    expect(rawRes.status).toBe(201);
    const { task: rawTask } = (await rawRes.json()) as {
      task: { title: string; priority: string; tags: readonly string[] };
    };
    expect(rawTask.title).toBe("Keep literal !high #alpha");
    expect(rawTask.priority).toBe("none");
    expect(rawTask.tags).toEqual([]);

    // L170: parseQuickSyntax omitted parses quick syntax tokens (#tag)
    const parsedRes = await instance.app.request("/api/v1/tasks", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        spaceId: DEFAULT_SPACE_IDS.research,
        title: "Parse me #alpha",
      }),
    });
    expect(parsedRes.status).toBe(201);
    const { task: parsedTask } = (await parsedRes.json()) as {
      task: { title: string; tags: readonly string[] };
    };
    expect(parsedTask.tags).toContain("alpha");

    // L170: `!canPrepareTaskCreate(principal)` skips prepare for read-only token and returns 403
    const readOnlyToken = await instance.services.token.createToken(makeOwnerPrincipal(), {
      name: "ReadOnly Task Probe",
      scope: {
        permission: TOKEN_PERMISSIONS.byKey.Read,
        spaceIds: "*",
        denyHardDelete: true,
      },
    });
    const forbiddenRes = await instance.app.request("/api/v1/tasks", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${readOnlyToken.rawToken}`,
      },
      body: JSON.stringify({
        spaceId: DEFAULT_SPACE_IDS.research,
        title: "Should reject 2026-12-20",
        scheduledEndDate: "2026-12-10",
      }),
    });
    expect(forbiddenRes.status).toBe(403);

    // L180: scheduleSpanError throws 400 VALIDATION_ERROR when scheduledEndDate < scheduledDate
    const spanErrRes = await instance.app.request("/api/v1/tasks", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        spaceId: DEFAULT_SPACE_IDS.research,
        title: "Bad span task",
        scheduledDate: "2026-12-20",
        scheduledEndDate: "2026-12-10",
      }),
    });
    expect(spanErrRes.status).toBe(400);

    // L347: GET /tasks/stats includeCompleted default depends on statusId and statusCategory
    const doneTaskRes = await instance.app.request("/api/v1/tasks", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ spaceId: DEFAULT_SPACE_IDS.research, title: "Done stat task" }),
    });
    const { task: doneTask } = (await doneTaskRes.json()) as {
      task: { id: string; statusId: string };
    };
    const completeRes = await instance.app.request(`/api/v1/tasks/${doneTask.id}/complete`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ completed: true }),
    });
    const { task: completedTask } = (await completeRes.json()) as {
      task: { statusId: string };
    };

    // Unfiltered stats include completed tasks
    const allStats = (await (
      await instance.app.request("/api/v1/tasks/stats")
    ).json()) as { stats: { total: number; completed: number } };
    expect(allStats.stats.completed).toBeGreaterThanOrEqual(1);

    // statusId filter with omitted includeCompleted defaults to false -> completed task excluded
    const byStatusId = (await (
      await instance.app.request(`/api/v1/tasks/stats?statusId=${completedTask.statusId}`)
    ).json()) as { stats: { total: number; completed: number } };
    expect(byStatusId.stats.total).toBe(0);

    // Direct unit check on createTaskRouteCommands.create prepare (L170) & commit (L180)
    const owner = makeOwnerPrincipal();
    const roPrincipal = makeFakePrincipal({
      permission: TOKEN_PERMISSIONS.byKey.Read,
      spaceIds: "*",
      denyHardDelete: true,
    });
    let capturedCreateCmd: {
      prepare: (ctx: { principal: Principal; input: { input: Record<string, unknown> } }) => Promise<{
        input: Record<string, unknown>;
        scheduleSpanError?: InkadeError;
      }>;
      commit: (ctx: {
        principal: Principal;
        prepared: { input: Record<string, unknown>; scheduleSpanError?: InkadeError };
        execCtx: unknown;
      }) => Promise<unknown>;
    } | undefined;
    const seenCreateTaskOptions: Array<{ scheduleSpanError?: InkadeError } | undefined> = [];
    const directTaskApp = makeErrorHandlingApp(owner);
    registerTaskRoutes(directTaskApp, {
      commandPipeline: {
        run: (cmd: typeof capturedCreateCmd) => {
          capturedCreateCmd = cmd;
          return Promise.resolve({
            task: {
              id: "tsk_direct_1",
              workspaceId: owner.workspaceId,
              spaceId: DEFAULT_SPACE_IDS.research,
              projectId: null,
              milestoneId: null,
              statusId: completedTask.statusId,
              statusCategory: "unstarted",
              parentTaskId: null,
              title: "Stub",
              descriptionMarkdown: "",
              priority: "none",
              dueDate: null,
              dueTimeMin: null,
              scheduledDate: null,
              scheduledEndDate: null,
              scheduledSlot: null,
              scheduledStartMin: null,
              durationMin: null,
              timezone: null,
              recurrenceRule: null,
              recurrenceMode: null,
              orderKey: "a0",
              assigneeId: null,
              tags: [],
              properties: null,
              sourceKind: "native",
              completedAt: null,
              canceledAt: null,
              version: 1,
              createdAt: "2026-12-26T00:00:00.000Z",
              updatedAt: "2026-12-26T00:00:00.000Z",
              deletedAt: null,
              spawnedNextTaskId: null,
            },
            replayed: false,
          });
        },
      },
      task: {
        createTask: (
          _p: Principal,
          _input: unknown,
          _ctx: unknown,
          options?: { scheduleSpanError?: InkadeError },
        ) => {
          seenCreateTaskOptions.push(options);
          return Promise.resolve({ id: "tsk_direct_1" });
        },
      },
      calendar: {},
    } as unknown as InkadeServices);
    expect(
      (
        await directTaskApp.request("/tasks", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ spaceId: DEFAULT_SPACE_IDS.research, title: "Capture cmd" }),
        })
      ).status,
    ).toBe(201);

    // L170: parseQuickSyntax=false skips quick-syntax parsing
    const prepSkipExplicit = await capturedCreateCmd!.prepare({
      principal: owner,
      input: {
        input: {
          spaceId: DEFAULT_SPACE_IDS.research,
          title: "Keep #alpha",
          parseQuickSyntax: false,
        },
      },
    });
    expect(prepSkipExplicit.input.title).toBe("Keep #alpha");
    expect(prepSkipExplicit.input.tags).toBeUndefined();

    // L170: owner + omitted parseQuickSyntax RUNS quick-syntax parsing
    const prepRuns = await capturedCreateCmd!.prepare({
      principal: owner,
      input: { input: { spaceId: DEFAULT_SPACE_IDS.research, title: "Run #alpha" } },
    });
    expect(prepRuns.input.tags).toContain("alpha");
    expect(prepRuns.input.parseQuickSyntax).toBe(false);

    // L170: read-only principal skips quick-syntax parsing
    const prepSkipRo = await capturedCreateCmd!.prepare({
      principal: roPrincipal,
      input: { input: { spaceId: DEFAULT_SPACE_IDS.research, title: "Blocked #alpha" } },
    });
    expect(prepSkipRo.input.title).toBe("Blocked #alpha");
    expect(prepSkipRo.input.tags).toBeUndefined();

    // L180: commit forwards scheduleSpanError only when defined
    const spanErr = new InkadeError("VALIDATION_ERROR", "bad span");
    await capturedCreateCmd!.commit({
      principal: owner,
      prepared: { input: { title: "Bad" }, scheduleSpanError: spanErr },
      execCtx: createExecutionContext({ transport: "rest" }),
    });
    await capturedCreateCmd!.commit({
      principal: owner,
      prepared: { input: { title: "Good" } },
      execCtx: createExecutionContext({ transport: "rest" }),
    });
    expect(seenCreateTaskOptions[0]?.scheduleSpanError).toBe(spanErr);
    expect(seenCreateTaskOptions[1]).toBeUndefined();

    // Spy on services.task.getTaskStats to verify L347 includeCompleted default directly
    const seenStatsQueries: Array<{ includeCompleted?: boolean }> = [];
    const statsApp = makeErrorHandlingApp(owner);
    registerTaskRoutes(statsApp, {
      commandPipeline: { run: () => Promise.resolve({}) },
      task: {
        getTaskStats: (_p: Principal, q: { includeCompleted?: boolean }) => {
          seenStatsQueries.push(q);
          return Promise.resolve({
            total: 0,
            completed: 0,
            open: 0,
            overdue: 0,
            dueToday: 0,
            scheduledToday: 0,
            inbox: 0,
            byPriority: { urgent: 0, high: 0, medium: 0, low: 0, none: 0 },
            byStatusCategory: { backlog: 0, unstarted: 0, started: 0, completed: 0, canceled: 0 },
            byStatusId: {},
          });
        },
      },
      calendar: {},
    } as unknown as InkadeServices);
    expect((await statsApp.request("/tasks/stats")).status).toBe(200);
    expect((await statsApp.request(`/tasks/stats?statusId=${completedTask.statusId}`)).status).toBe(200);
    expect((await statsApp.request("/tasks/stats?statusCategory=completed")).status).toBe(200);
    expect((await statsApp.request("/tasks/stats?statusCategory=completed&includeCompleted=true")).status).toBe(200);
    expect(seenStatsQueries.map((q) => q.includeCompleted)).toEqual([true, false, false, true]);

    void asDocumentId;
    void InkadeError;
  });
});
