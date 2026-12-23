import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import {
  asAttachmentId,
  asDocumentId,
  asSpaceId,
  sha256Hex,
  SYNC_WIRE_PROTOCOL_VERSION,
  type DocumentRecord,
  type OutlineNode,
  type SyncPushRequest,
} from "@inkade/core";
import { createInkadeClient, type FetchLike } from "@inkade/sdk";
import { jsonResponse, makeSampleArticle } from "../test-helpers/fixtures.ts";
import { installWebExtMock, type InstalledWebExtMock } from "../test-helpers/mock-webext.ts";
import { saveClipperSettingsForTests } from "../test-helpers/seed-connection.ts";
import { syncClipPage } from "./clip-sync.ts";
import { consumeAttemptedSyncMeta } from "./sync-protocol.ts";

function makeDoc(id: string, overrides?: Partial<DocumentRecord>): DocumentRecord {
  return {
    id: asDocumentId(id),
    workspaceId: "ws_1" as DocumentRecord["workspaceId"],
    spaceId: asSpaceId("spc_1"),
    kind: "clip",
    title: "Clip Title",
    slug: "clip-title",
    dailyDate: null,
    contentMarkdown: "Body ![img](https://cdn.example.com/a.png)",
    contentText: "Body",
    excerpt: "Body",
    tags: [],
    sourceUrl: "https://example.com/article",
    sourceMeta: {},
    properties: null,
    version: 2,
    pinned: false,
    unreadAgentUpdate: false,
    lastEditedByType: "human",
    trashedAt: null,
    createdAt: "2026-12-23T00:00:00.000Z",
    updatedAt: "2026-12-23T00:00:00.000Z",
    ...overrides,
  } as DocumentRecord;
}

describe("clip-sync branch coverage", () => {
  let webExt: InstalledWebExtMock;

  beforeEach(async () => {
    webExt = installWebExtMock();
    await saveClipperSettingsForTests({
      serverUrl: "http://127.0.0.1:3456",
      token: "ink_test",
    });
  });

  afterEach(() => {
    webExt.restore();
  });

  test("metadata-only update sends optional fields, skips duplicate personal note, appends daily, and records retry meta on error", async () => {
    const updateBodies: Record<string, unknown>[] = [];
    const commentCalls: Record<string, unknown>[] = [];
    let failComment = false;
    const client = {
      documents: {
        update: (id: string, body: Record<string, unknown>) => {
          updateBodies.push({ id, ...body });
          const title = typeof body["title"] === "string" ? body["title"] : "Clip Title";
          return Promise.resolve(makeDoc(id, { title, version: 5 }));
        },
      },
      comments: {
        create: (body: Record<string, unknown>) => {
          if (failComment) return Promise.reject(new Error("comment failed"));
          commentCalls.push(body);
          return Promise.resolve({ comment: { id: "cmt_1" } });
        },
      },
      sync: {
        push: () => {
          return Promise.resolve({
            protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
            entityTypeManifestHash: "h",
            syncEpoch: "ep",
            serverCurrentSeq: 1,
            results: [{ mutationId: "mut_1", status: "applied", canonicalEntityId: "doc_daily" }],
          });
        },
      },
    } as unknown as ReturnType<typeof createInkadeClient>;

    const note = "My clip note";
    const noteFingerprint = sha256Hex(note);

    // Already persisted matching note -> skipped
    const skippedRes = await syncClipPage(client, {
      extracted: makeSampleArticle({ title: "Orig" }),
      existingDocumentId: asDocumentId("doc_meta_1"),
      updateMetadataOnly: true,
      spaceId: asSpaceId("spc_meta"),
      title: "New Meta Title",
      tags: ["reading"],
      properties: { rating: 5 },
      baseVersion: 4,
      personalNote: note,
      notePersisted: true,
      noteFingerprint,
      appendToDaily: true,
    });
    expect(skippedRes.document.title).toBe("New Meta Title");
    expect(commentCalls).toHaveLength(0);
    expect(updateBodies[0]).toMatchObject({
      id: "doc_meta_1",
      spaceId: "spc_meta",
      title: "New Meta Title",
      tags: ["reading"],
      properties: { rating: 5 },
      expectedVersion: 4,
    });

    // Different fingerprint -> posts comment; failing comment step records retry meta with baseVersion
    failComment = true;
    const err = await syncClipPage(client, {
      extracted: makeSampleArticle({ title: "Orig" }),
      existingDocumentId: asDocumentId("doc_meta_1"),
      updateMetadataOnly: true,
      personalNote: note,
      notePersisted: true,
      noteFingerprint: "stale_fp",
      baseVersion: 4,
      appendToDaily: true,
    }).catch((caught: unknown) => caught);
    expect(err).toBeInstanceOf(Error);
    expect(consumeAttemptedSyncMeta(err)).toMatchObject({
      documentId: "doc_meta_1",
      baseVersion: 4,
    });

      // Different fingerprint succeeds and posts comment when comment endpoint is healthy
    failComment = false;
    await syncClipPage(client, {
      extracted: makeSampleArticle({ title: "Orig" }),
      existingDocumentId: asDocumentId("doc_meta_1"),
      updateMetadataOnly: true,
      personalNote: note,
      notePersisted: true,
      noteFingerprint: "stale_fp",
      baseVersion: 4,
      appendToDaily: false,
    });
    expect(commentCalls).toHaveLength(1);

    // Without baseVersion, failure retry meta omits baseVersion
    failComment = true;
    const noBaseVerErr = await syncClipPage(client, {
      extracted: makeSampleArticle({ title: "Orig" }),
      existingDocumentId: asDocumentId("doc_meta_2"),
      updateMetadataOnly: true,
      personalNote: note,
      appendToDaily: false,
    }).catch((caught: unknown) => caught);
    expect(consumeAttemptedSyncMeta(noBaseVerErr)).not.toHaveProperty("baseVersion");
  });

  test("existingDocumentId updates via documents.update when baseVersion is absent, and records attempted meta when space lookup fails on create", async () => {
    const updated: Record<string, unknown>[] = [];
    const client = {
      documents: {
        update: (id: string, body: Record<string, unknown>) => {
          updated.push({ id, ...body });
          return Promise.resolve(makeDoc(id));
        },
      },
      spaces: {
        list: () => Promise.reject(new Error("spaces offline")),
      },
      attachments: {
        upload: () => Promise.reject(new Error("snapshot boom")),
      },
    } as unknown as ReturnType<typeof createInkadeClient>;

    const warnSpy = spyOn(console, "warn").mockImplementation(() => {});
    try {
      const updateRes = await syncClipPage(client, {
        extracted: makeSampleArticle({ htmlSnapshot: "<p>snap</p>", imageUrls: [] }),
        existingDocumentId: asDocumentId("doc_exist_1"),
        spaceId: asSpaceId("spc_exist"),
        properties: { flag: true },
        saveHtmlSnapshot: true,
        mirrorImages: false,
      });
      expect(updateRes.snapshotAttachmentId).toBeUndefined();
      expect(updated[0]).toMatchObject({
        id: "doc_exist_1",
        spaceId: "spc_exist",
        properties: { flag: true },
      });
      expect(warnSpy).toHaveBeenCalled();

      // Create without spaceId fails resolveTargetSpaceId and attaches all retry identifiers
      const createErr = await syncClipPage(client, {
        extracted: makeSampleArticle({ htmlSnapshot: "", imageUrls: [] }),
        entityId: asDocumentId("doc_retry_1"),
        mutationId: "mut_retry_1",
        clientId: "cli_retry_1",
        clientSeq: 9,
        snapshotAttachmentId: asAttachmentId("att_retry_snap"),
        dailyNodeId: "nod_retry_1" as OutlineNode["id"],
        dailyMutationId: "mut_daily_retry_1",
        mirrorImages: false,
        saveHtmlSnapshot: false,
      }).catch((caught: unknown) => caught);
      expect(consumeAttemptedSyncMeta(createErr)).toMatchObject({
        entityId: "doc_retry_1",
        documentId: "doc_retry_1",
        mutationId: "mut_retry_1",
        clientId: "cli_retry_1",
        clientSeq: 9,
        snapshotAttachmentId: "att_retry_snap",
        dailyNodeMutationId: "mut_daily_retry_1",
      });
    } finally {
      warnSpy.mockRestore();
    }
  });

  test("server-ingest handles resume with ingestedDocumentId, note dedup, daily append, and records meta on failures", async () => {
    let ingestCalls = 0;
    let failComment = false;
    const commentCalls: number[] = [];
    const client = {
      clips: {
        ingestUrl: () => {
          ingestCalls += 1;
          return Promise.resolve({
            document: makeDoc("doc_ing_new", { title: "Ingested Title" }),
            mirroredImages: 2,
          });
        },
      },
      documents: {
        get: (id: string) => Promise.resolve(makeDoc(id, { title: "Resumed Title" })),
      },
      comments: {
        create: () => {
          if (failComment) return Promise.reject(new Error("comment failed"));
          commentCalls.push(1);
          return Promise.resolve({ comment: { id: "cmt_ing" } });
        },
      },
      sync: {
        push: () =>
          Promise.resolve({
            protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
            entityTypeManifestHash: "h",
            syncEpoch: "ep",
            serverCurrentSeq: 1,
            results: [{ mutationId: "m_d", status: "applied", canonicalEntityId: "doc_daily" }],
          }),
      },
    } as unknown as ReturnType<typeof createInkadeClient>;

    const note = "Ingest note";
    const fp = sha256Hex(note);
    const fresh = await syncClipPage(client, {
      extracted: makeSampleArticle({ title: "Fresh" }),
      mode: "server-ingest",
      personalNote: note,
      appendToDaily: true,
    });
    expect(ingestCalls).toBe(1);
    expect(fresh.mode).toBe("server-ingest");
    expect(fresh.mirroredImages).toBe(2);
    expect(fresh.dailyNode).toBeDefined();
    expect(commentCalls).toHaveLength(1);

    // Resume skips ingestUrl and skips already persisted comment
    const resumed = await syncClipPage(client, {
      extracted: makeSampleArticle({ title: "Resumed" }),
      mode: "server-ingest",
      ingestedDocumentId: asDocumentId("doc_ing_new"),
      personalNote: note,
      notePersisted: true,
      noteFingerprint: fp,
      appendToDaily: true,
    });
    expect(ingestCalls).toBe(1);
    expect(resumed.document.title).toBe("Resumed Title");
    expect(resumed.dailyNode).toBeDefined();
    expect(commentCalls).toHaveLength(1);

    // Fresh failure after ingest records ingestedDocumentId
    failComment = true;
    const freshErr = await syncClipPage(client, {
      extracted: makeSampleArticle({ title: "Fresh Fail" }),
      mode: "server-ingest",
      personalNote: note,
    }).catch((caught: unknown) => caught);
    expect(consumeAttemptedSyncMeta(freshErr)).toMatchObject({
      ingestedDocumentId: "doc_ing_new",
    });

    // Resume failure records ingestedDocumentId too
    const resumeErr = await syncClipPage(client, {
      extracted: makeSampleArticle({ title: "Resume Fail" }),
      mode: "server-ingest",
      ingestedDocumentId: asDocumentId("doc_ing_resume_err"),
      personalNote: note,
    }).catch((caught: unknown) => caught);
    expect(consumeAttemptedSyncMeta(resumeErr)).toMatchObject({
      ingestedDocumentId: "doc_ing_resume_err",
    });
  });

  test("asyncMirror runs background snapshot/image mirroring, sets mirrorPending accurately, and catches background errors", async () => {
    const warnSpy = spyOn(console, "warn").mockImplementation(() => {});
    try {
      const pushedOps: string[] = [];
      let uploadedCount = 0;
      const bgTasks: Promise<void>[] = [];
      const pngBytes = new Uint8Array([137, 80, 78, 71]);
      const imageFetch: FetchLike = () =>
        Promise.resolve(
          new Response(pngBytes, { status: 200, headers: { "content-type": "image/png" } }),
        );
      let failBgUpload = false;
      const customFetch: FetchLike = (input, init) => {
        const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url);
        if (url.pathname === "/api/v1/sync/push") {
          const req = JSON.parse(typeof init?.body === "string" ? init.body : "{}") as SyncPushRequest;
          pushedOps.push(...req.mutations.map((m) => m.op.op));
          const m = req.mutations[0]!;
          const id = m.op.op === "object.upsert" ? m.op.entityId : "doc_bg_1";
          return Promise.resolve(
            jsonResponse({
              protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
              entityTypeManifestHash: "h",
              syncEpoch: "ep",
              serverCurrentSeq: 1,
              results: [
                {
                  mutationId: m.mutationId,
                  status: "applied",
                  canonicalEntityId: id,
                  newVersion: 2,
                  entity: makeDoc(id, { contentMarkdown: "Hero ![pic](https://cdn.example.com/pic.png)" }),
                },
              ],
            }),
          );
        }
        if (url.pathname === "/api/v1/attachments") {
          if (failBgUpload) return Promise.resolve(jsonResponse({ error: { code: "ERR", message: "boom" } }, 500));
          uploadedCount += 1;
          return Promise.resolve(
            jsonResponse({ attachment: { id: `att_bg_${uploadedCount}` }, downloadUrl: "/x" }, 201),
          );
        }
        if (url.pathname.startsWith("/api/v1/documents/")) {
          return Promise.resolve(jsonResponse({ document: makeDoc("doc_bg_1", { version: 3 }) }));
        }
        return Promise.resolve(jsonResponse({}));
      };
      const client = createInkadeClient({
        baseUrl: "http://127.0.0.1:3456",
        token: "ink_test",
        fetch: customFetch,
      });

      const withImgs = await syncClipPage(client, {
        extracted: makeSampleArticle({
          markdown: "Hero ![pic](https://cdn.example.com/pic.png)",
          htmlSnapshot: "<p>snap</p>",
          imageUrls: ["https://cdn.example.com/pic.png"],
        }),
        spaceId: asSpaceId("spc_1"),
        asyncMirror: true,
        mirrorImages: true,
        saveHtmlSnapshot: true,
        fetchFn: imageFetch,
        onBackgroundTasks: (p) => bgTasks.push(p),
      });
      expect(withImgs.mirrorPending).toBe(true);
      expect(withImgs.snapshotAttachmentId).toBeDefined();
      await Promise.all(bgTasks);
      expect(pushedOps).toContain("prose.patch");

      // mirrorImages=true with zero images -> mirrorPending=false
      bgTasks.length = 0;
      const noImgs = await syncClipPage(client, {
        extracted: makeSampleArticle({
          markdown: "Plain",
          htmlSnapshot: "<p>snap</p>",
          imageUrls: [],
        }),
        spaceId: asSpaceId("spc_1"),
        asyncMirror: true,
        mirrorImages: true,
        saveHtmlSnapshot: true,
        onBackgroundTasks: (p) => bgTasks.push(p),
      });
      expect(noImgs.mirrorPending).toBe(false);
      await Promise.all(bgTasks);

      // Background task with mirrorImages=false and non-empty imageUrls sets mirrorPending=false and skips prose.patch
      bgTasks.length = 0;
      const beforeOps = pushedOps.length;
      const noMirror = await syncClipPage(client, {
        extracted: makeSampleArticle({
          markdown: "Hero ![pic](https://cdn.example.com/pic.png)",
          htmlSnapshot: "<p>snap</p>",
          imageUrls: ["https://cdn.example.com/pic.png"],
        }),
        spaceId: asSpaceId("spc_1"),
        asyncMirror: true,
        mirrorImages: false,
        saveHtmlSnapshot: true,
        fetchFn: imageFetch,
        onBackgroundTasks: (p) => bgTasks.push(p),
      });
      expect(noMirror.mirrorPending).toBe(false);
      await Promise.all(bgTasks);
      expect(pushedOps.slice(beforeOps)).not.toContain("prose.patch");

      // Sync create (asyncMirror=false) passes mirroredImages in sourceMeta and properties when set;
      // asyncMirror=true omits mirroredImages in initial sourceMeta and skips sync prepareClipImages.
      const capturedUpsertPayloads: Record<string, unknown>[] = [];
      const captureFetch: FetchLike = (input, init) => {
        const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url);
        if (url.pathname === "/api/v1/sync/push") {
          const req = JSON.parse(typeof init?.body === "string" ? init.body : "{}") as SyncPushRequest;
          const m = req.mutations[0]!;
          if (m.op.op === "object.upsert") capturedUpsertPayloads.push(m.op.payload as Record<string, unknown>);
          return Promise.resolve(
            jsonResponse({
              protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
              entityTypeManifestHash: "h",
              syncEpoch: "ep",
              serverCurrentSeq: 1,
              results: [{ mutationId: m.mutationId, status: "applied", canonicalEntityId: "doc_cap", newVersion: 1, entity: makeDoc("doc_cap") }],
            }),
          );
        }
        if (url.pathname === "/api/v1/attachments") {
          return Promise.resolve(jsonResponse({ attachment: { id: "att_cap" }, downloadUrl: "/x" }, 201));
        }
        return Promise.resolve(jsonResponse({}));
      };
      const captureClient = createInkadeClient({
        baseUrl: "http://127.0.0.1:3456",
        token: "ink_test",
        fetch: captureFetch,
      });
      // asyncMirror=true WITHOUT onBackgroundTasks falls back to sync mirroring
      let imgFetchCalls = 0;
      const countingImgFetch: FetchLike = () => {
        imgFetchCalls += 1;
        return Promise.resolve(new Response(pngBytes, { status: 200, headers: { "content-type": "image/png" } }));
      };
      const syncFallback = await syncClipPage(captureClient, {
        extracted: makeSampleArticle({
          markdown: "Img ![p](https://cdn.example.com/s.png)",
          htmlSnapshot: "",
          imageUrls: ["https://cdn.example.com/s.png"],
        }),
        spaceId: asSpaceId("spc_1"),
        asyncMirror: true,
        mirrorImages: true,
        saveHtmlSnapshot: false,
        properties: { score: 9 },
        fetchFn: countingImgFetch,
      });
      expect(syncFallback.mirrorPending).toBe(false);
      expect(syncFallback.mirroredImages).toBe(1);
      expect(imgFetchCalls).toBe(1);
      expect(capturedUpsertPayloads[0]?.["properties"]).toEqual({ score: 9 });
      expect(capturedUpsertPayloads[0]?.["sourceMeta"]).toMatchObject({ mirroredImages: 1 });

      // asyncMirror=true WITH onBackgroundTasks keeps original URL and omits mirroredImages in initial payload
      imgFetchCalls = 0;
      bgTasks.length = 0;
      await syncClipPage(captureClient, {
        extracted: makeSampleArticle({
          markdown: "Img ![p](https://cdn.example.com/async.png)",
          htmlSnapshot: "",
          imageUrls: ["https://cdn.example.com/async.png"],
        }),
        spaceId: asSpaceId("spc_1"),
        asyncMirror: true,
        mirrorImages: true,
        saveHtmlSnapshot: false,
        fetchFn: countingImgFetch,
        onBackgroundTasks: (p) => bgTasks.push(p),
      });
      expect(capturedUpsertPayloads[1]).not.toHaveProperty("properties");
      expect(capturedUpsertPayloads[1]?.["sourceMeta"]).not.toHaveProperty("mirroredImages");
      expect(String(capturedUpsertPayloads[1]?.["contentMarkdown"])).toContain("https://cdn.example.com/async.png");
      expect(bgTasks).toHaveLength(1);
      await Promise.all(bgTasks);
      expect(imgFetchCalls).toBe(1);

      // mirrorImages=true with empty imageUrls never triggers image fetches or document patches
      const docPatchCountBefore = pushedOps.length;
      imgFetchCalls = 0;
      bgTasks.length = 0;
      await syncClipPage(client, {
        extracted: makeSampleArticle({
          markdown: "No images",
          htmlSnapshot: "",
          imageUrls: [],
        }),
        spaceId: asSpaceId("spc_1"),
        asyncMirror: true,
        mirrorImages: true,
        saveHtmlSnapshot: false,
        fetchFn: countingImgFetch,
        onBackgroundTasks: (p) => bgTasks.push(p),
      });
      await Promise.all(bgTasks);
      expect(pushedOps.slice(docPatchCountBefore).filter((op) => op === "prose.patch")).toEqual([]);
      expect(imgFetchCalls).toBe(0);

      // Background failure is caught and warned
      bgTasks.length = 0;
      failBgUpload = true;
      await syncClipPage(client, {
        extracted: makeSampleArticle({
          markdown: "Hero ![pic](https://cdn.example.com/pic.png)",
          htmlSnapshot: "<p>snap</p>",
          imageUrls: ["https://cdn.example.com/pic.png"],
        }),
        spaceId: asSpaceId("spc_1"),
        asyncMirror: true,
        mirrorImages: true,
        saveHtmlSnapshot: true,
        fetchFn: () => Promise.reject(new Error("bg fetch boom")),
        onBackgroundTasks: (p) => bgTasks.push(p),
      });
      await Promise.all(bgTasks);
      expect(warnSpy).toHaveBeenCalled();
    } finally {
      warnSpy.mockRestore();
    }
  });

  test("rolls back failed mirrored image uploads via prose.patch and documents.update fallback", async () => {
    const pngBytes = new Uint8Array([137, 80, 78, 71]);
    const imageFetch: FetchLike = () =>
      Promise.resolve(
        new Response(pngBytes, { status: 200, headers: { "content-type": "image/png" } }),
      );
    const updateCalls: Record<string, unknown>[] = [];
    const pushOps: string[] = [];
    const preImgId = asAttachmentId("att_fail_img_1");
    const preSnapId = asAttachmentId("att_ok_snap_1");

    // 1. With sync.push support: prose.patch restores original URL and documents.update refreshes sourceMeta
    const pushFetch: FetchLike = (input, init) => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url);
      if (url.pathname === "/api/v1/sync/push") {
        const req = JSON.parse(typeof init?.body === "string" ? init.body : "{}") as SyncPushRequest;
        const m = req.mutations[0]!;
        pushOps.push(m.op.op);
        let content = "";
        if (m.op.op === "object.upsert" && "contentMarkdown" in m.op.payload) {
          content = String(m.op.payload.contentMarkdown ?? "");
        } else if (m.op.op === "prose.patch") {
          content = String(m.op.contentMarkdown ?? "");
        }
        return Promise.resolve(
          jsonResponse({
            protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
            entityTypeManifestHash: "h",
            syncEpoch: "ep",
            serverCurrentSeq: 1,
            results: [
              {
                mutationId: m.mutationId,
                status: "applied",
                canonicalEntityId: "doc_rb_1",
                newVersion: pushOps.length,
                entity: makeDoc("doc_rb_1", { version: pushOps.length, contentMarkdown: content }),
              },
            ],
          }),
        );
      }
      if (url.pathname === "/api/v1/attachments") {
        const form = init?.body as FormData;
        if (form.get("id") === preImgId) {
          return Promise.resolve(jsonResponse({ error: { code: "ERR", message: "img failed" } }, 500));
        }
        return Promise.resolve(jsonResponse({ attachment: { id: preSnapId }, downloadUrl: "/x" }, 201));
      }
      if (url.pathname.startsWith("/api/v1/documents/")) {
        const body = JSON.parse(typeof init?.body === "string" ? init.body : "{}") as Record<string, unknown>;
        updateCalls.push(body);
        return Promise.resolve(jsonResponse({ document: makeDoc("doc_rb_1", { version: 3 }) }));
      }
      return Promise.resolve(jsonResponse({}));
    };
    const clientWithPush = createInkadeClient({
      baseUrl: "http://127.0.0.1:3456",
      token: "ink_test",
      fetch: pushFetch,
    });

    const rbPushRes = await syncClipPage(clientWithPush, {
      extracted: makeSampleArticle({
        markdown: "Pic ![img](https://cdn.example.com/rb.png)",
        htmlSnapshot: "<p>snap</p>",
        imageUrls: ["https://cdn.example.com/rb.png"],
      }),
      spaceId: asSpaceId("spc_1"),
      mirrorImages: true,
      saveHtmlSnapshot: true,
      snapshotAttachmentId: preSnapId,
      preallocatedImageIds: new Map([["https://cdn.example.com/rb.png", preImgId]]),
      fetchFn: imageFetch,
    });
    expect(rbPushRes.mirroredImages).toBe(0);
    expect(rbPushRes.snapshotAttachmentId).toBe(preSnapId);
    expect(pushOps).toEqual(["object.upsert", "prose.patch"]);
    expect(updateCalls[0]?.["sourceMeta"]).toMatchObject({
      mirroredImages: 0,
      snapshotAttachmentId: preSnapId,
    });

    // 2. Without baseVersion on doc (existingDocumentId with no baseVersion -> documents.update) and no sync.push
    const fallbackUpdates: Record<string, unknown>[] = [];
    const clientNoPush = {
      documents: {
        update: (id: string, body: Record<string, unknown>) => {
          fallbackUpdates.push({ id, ...body });
          return Promise.resolve(
            makeDoc(id, {
              version: undefined as unknown as number,
              contentMarkdown:
                fallbackUpdates.length === 1
                  ? `Pic ![img](/api/v1/attachments/${preImgId}/download)`
                  : "Pic ![img](https://cdn.example.com/rb.png)",
            }),
          );
        },
      },
      attachments: {
        upload: () => Promise.reject(new Error("upload failed")),
      },
    } as unknown as ReturnType<typeof createInkadeClient>;

    await syncClipPage(clientNoPush, {
      extracted: makeSampleArticle({
        markdown: "Pic ![img](https://cdn.example.com/rb.png)",
        htmlSnapshot: "",
        imageUrls: ["https://cdn.example.com/rb.png"],
      }),
      existingDocumentId: asDocumentId("doc_rb_2"),
      mirrorImages: true,
      saveHtmlSnapshot: false,
      preallocatedImageIds: new Map([["https://cdn.example.com/rb.png", preImgId]]),
      fetchFn: imageFetch,
    });
    expect(fallbackUpdates).toHaveLength(2);
    expect(String(fallbackUpdates[1]?.["contentMarkdown"])).toContain("https://cdn.example.com/rb.png");
    expect(fallbackUpdates[1]?.["sourceMeta"]).toMatchObject({ mirroredImages: 0 });
    expect(fallbackUpdates[1]).not.toHaveProperty("expectedVersion");

    // 3. No-change rollback (doc.contentMarkdown already matches original URL) omits contentMarkdown update
    const unchangedUpdates: Record<string, unknown>[] = [];
    const clientNoChange = {
      documents: {
        update: (id: string, body: Record<string, unknown>) => {
          unchangedUpdates.push({ id, ...body });
          return Promise.resolve(
            makeDoc(id, {
              version: 4,
              contentMarkdown: "Plain unchanged body",
            }),
          );
        },
      },
      attachments: {
        upload: () => Promise.reject(new Error("upload failed")),
      },
    } as unknown as ReturnType<typeof createInkadeClient>;
    await syncClipPage(clientNoChange, {
      extracted: makeSampleArticle({
        markdown: "Pic ![img](https://cdn.example.com/rb.png)",
        htmlSnapshot: "",
        imageUrls: ["https://cdn.example.com/rb.png"],
      }),
      existingDocumentId: asDocumentId("doc_rb_3"),
      mirrorImages: true,
      saveHtmlSnapshot: false,
      preallocatedImageIds: new Map([["https://cdn.example.com/rb.png", preImgId]]),
      fetchFn: imageFetch,
    });
    expect(unchangedUpdates).toHaveLength(2);
    expect(unchangedUpdates[1]).not.toHaveProperty("contentMarkdown");
    expect(unchangedUpdates[1]?.["expectedVersion"]).toBe(4);

    // 4. Disabled saveHtmlSnapshot with non-empty htmlSnapshot never uploads snapshot
    let snapUploads = 0;
    const upsertPayloads: Record<string, unknown>[] = [];
    const noSnapFetch: FetchLike = (input, init) => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url);
      if (url.pathname === "/api/v1/attachments") {
        snapUploads += 1;
        return Promise.resolve(jsonResponse({}, 201));
      }
      if (url.pathname === "/api/v1/sync/push") {
        const req = JSON.parse(typeof init?.body === "string" ? init.body : "{}") as SyncPushRequest;
        const m = req.mutations[0]!;
        if (m.op.op === "object.upsert") upsertPayloads.push(m.op.payload as Record<string, unknown>);
        return Promise.resolve(
          jsonResponse({
            protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
            entityTypeManifestHash: "h",
            syncEpoch: "ep",
            serverCurrentSeq: 1,
            results: [{ mutationId: m.mutationId, status: "applied", canonicalEntityId: "doc_nosnap", newVersion: 1, entity: makeDoc("doc_nosnap") }],
          }),
        );
      }
      return Promise.resolve(jsonResponse({}));
    };
    const clientNoSnap = createInkadeClient({
      baseUrl: "http://127.0.0.1:3456",
      token: "ink_test",
      fetch: noSnapFetch,
    });
    await syncClipPage(clientNoSnap, {
      extracted: makeSampleArticle({
        markdown: "Clean text",
        htmlSnapshot: "<p>Must skip upload</p>",
        imageUrls: [],
      }),
      spaceId: asSpaceId("spc_1"),
      mirrorImages: false,
      saveHtmlSnapshot: false,
    });
    expect(snapUploads).toBe(0);
    expect(upsertPayloads[0]).not.toHaveProperty("referencedAttachmentIds");
  });
});
