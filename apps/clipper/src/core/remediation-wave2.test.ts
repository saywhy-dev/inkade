import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  asAttachmentId,
  asDocumentId,
  asSpaceId,
  sha256Hex,
  SYNC_WIRE_PROTOCOL_VERSION,
  type DocumentRecord,
  type SyncMutationOp,
  type SyncPushRequest,
  type SyncPushResponse,
} from "@inkade/core";
import { InkadeApiError, createInkadeClient, type FetchLike, type InkadeClient } from "@inkade/sdk";
import { initInkadeI18n } from "@inkade/i18n";
import { jsonResponse, makeSampleArticle } from "../test-helpers/fixtures.ts";
import { saveClipperSettingsForTests } from "../test-helpers/seed-connection.ts";
import { installWebExtMock, type InstalledWebExtMock } from "../test-helpers/mock-webext.ts";
import { loadOfflineQueueItems } from "../shared/storage/offline-queue.ts";
import { syncClipPage } from "./clip-sync.ts";
import { withOfflineFallback } from "./offline-fallback.ts";
import {
  enqueueOfflineAction,
  flushOfflineQueue,
  getOfflineQueueItemSyncMeta,
  retryOfflineQueueItem,
} from "./offline-queue.ts";
import { mirrorImagesAndPatchDocument } from "./image-mirror.ts";
import { executeUnifiedClip } from "./unified-clip.ts";

function makeDoc(id: string, contentMarkdown = "Body", version = 1): DocumentRecord {
  return {
    id: asDocumentId(id),
    workspaceId: "ws_1" as DocumentRecord["workspaceId"],
    spaceId: asSpaceId("spc_inbox"),
    kind: "clip",
    title: "Doc",
    slug: id,
    dailyDate: null,
    contentMarkdown,
    contentText: contentMarkdown,
    excerpt: contentMarkdown.slice(0, 40),
    tags: [],
    sourceUrl: "https://example.com/post",
    sourceMeta: {},
    properties: null,
    version,
    pinned: false,
    unreadAgentUpdate: false,
    lastEditedByType: "human",
    trashedAt: null,
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
    visibility: "user",
    trustTier: "owner_authored",
    ownerAttestedAt: null,
    ownerAttestedBy: null,
    ownerAttestedHash: null,
    triage: null,
    icon: null,
    docStatus: null,
    trashGeneration: null,
  };
}

function makeSyncResponse(
  req: SyncPushRequest,
  buildResult: (mut: SyncPushRequest["mutations"][number]) => SyncPushResponse["results"][number],
): SyncPushResponse {
  return {
    protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
    entityTypeManifestHash: "hash_v3",
    syncEpoch: "ep_1",
    serverCurrentSeq: 1,
    workspaceSchemaVersion: 4,
    results: req.mutations.map(buildResult),
  };
}

function mutationDocId(op: SyncMutationOp, fallback = "doc_unknown"): string {
  if (op.op === "prose.patch") return op.documentId;
  if (op.op === "object.upsert" && op.entityType === "document") return op.entityId;
  return fallback;
}

describe("Wave 2 Clipper core remediation", () => {
  let webExt: InstalledWebExtMock;

  beforeEach(async () => {
    initInkadeI18n("zh-CN");
    webExt = installWebExtMock();
    await saveClipperSettingsForTests({
      serverUrl: "https://api.inkade.test",
      token: "ink_test",
    });
  });

  afterEach(() => {
    webExt.restore();
    initInkadeI18n("zh-CN");
  });

  test("client-dom create/update-body, update-meta, server-ingest retry, and offline replay persist personalNote exactly once", async () => {
    const article = makeSampleArticle({ imageUrls: [], htmlSnapshot: "" });

    // 1. client-dom create + update-body
    const commentTargets: Array<{ targetId: string; body: string }> = [];
    const pushOps: string[] = [];
    let createdDocId = "";
    const createClient = {
      sync: {
        push: (req: SyncPushRequest) => {
          const mut = req.mutations[0]!;
          pushOps.push(mut.op.op);
          const docId = mutationDocId(mut.op, createdDocId);
          if (mut.op.op === "object.upsert") createdDocId = docId;
          const version = mut.op.op === "prose.patch" ? 3 : 1;
          return Promise.resolve(
            makeSyncResponse(req, (m) => ({
              mutationId: m.mutationId,
              status: "applied",
              canonicalEntityId: docId,
              newVersion: version,
              entity: makeDoc(docId, "Body", version),
            })),
          );
        },
      },
      comments: {
        create: (input: { targetId: string; bodyMarkdown: string }) => {
          commentTargets.push({ targetId: input.targetId, body: input.bodyMarkdown });
          return Promise.resolve({ id: `cmt_${commentTargets.length}` });
        },
      },
    } as unknown as InkadeClient;

    const created = await syncClipPage(createClient, {
      extracted: article,
      spaceId: asSpaceId("spc_inbox"),
      personalNote: "  My private note  ",
      mirrorImages: false,
      saveHtmlSnapshot: false,
      tags: [],
    });
    expect(commentTargets).toEqual([{ targetId: created.document.id, body: "My private note" }]);
    expect(pushOps).toEqual(["object.upsert"]);

    await syncClipPage(createClient, {
      extracted: article,
      existingDocumentId: created.document.id,
      baseVersion: 1,
      baseContentSha256: sha256Hex("Body"),
      markdownOverride: "Updated body",
      personalNote: "Updated note",
      mirrorImages: false,
      saveHtmlSnapshot: false,
      tags: [],
    });
    expect(commentTargets).toHaveLength(2);
    expect(commentTargets[1]).toEqual({ targetId: created.document.id, body: "Updated note" });
    expect(pushOps).toEqual(["object.upsert", "prose.patch"]);

    // 2. update-meta passes expectedVersion and skips duplicate comment when syncMeta records same note
    const updateBodies: Array<{ id: string; input: Record<string, unknown> }> = [];
    const metaComments: string[] = [];
    const metaClient = {
      documents: {
        update: (id: string, input: Record<string, unknown>) => {
          updateBodies.push({ id, input });
          return Promise.resolve(makeDoc(id, "Old body", 6));
        },
      },
      comments: {
        create: (input: { bodyMarkdown: string }) => {
          metaComments.push(input.bodyMarkdown);
          return Promise.resolve({ id: "cmt_meta" });
        },
      },
    } as unknown as InkadeClient;
    await syncClipPage(metaClient, {
      extracted: article,
      existingDocumentId: asDocumentId("doc_meta_1"),
      updateMetadataOnly: true,
      baseVersion: 4,
      personalNote: "Same meta note",
      tags: ["t"],
    });
    expect(updateBodies[0]?.input.expectedVersion).toBe(4);
    expect(metaComments).toEqual(["Same meta note"]);

    await syncClipPage(metaClient, {
      extracted: article,
      existingDocumentId: asDocumentId("doc_meta_1"),
      updateMetadataOnly: true,
      baseVersion: 5,
      personalNote: "Same meta note",
      notePersisted: true,
      noteFingerprint: sha256Hex("Same meta note"),
      tags: ["t"],
    });
    expect(updateBodies[1]?.input.expectedVersion).toBe(5);
    expect(metaComments).toEqual(["Same meta note"]);

    // 3. server-ingest retry after note persisted: daily failure then retry skips duplicate comment
    let ingestCalls = 0;
    let dailyCalls = 0;
    const serverComments: string[] = [];
    const serverClient = {
      clips: {
        ingestUrl: () => {
          ingestCalls += 1;
          return Promise.resolve({
            document: makeDoc("doc_ing_1", "Ingested", 1),
            mirroredImages: 0,
          });
        },
      },
      documents: {
        getDaily: () => {
          dailyCalls += 1;
          if (dailyCalls === 1) return Promise.reject(new TypeError("Failed to fetch"));
          return Promise.resolve({ document: { id: "doc_daily" } });
        },
        get: (id: string) => Promise.resolve(makeDoc(id, "Ingested", 1)),
      },
      outlineNodes: {
        create: () => Promise.resolve({ id: "nod_daily" }),
      },
      comments: {
        create: (input: { bodyMarkdown: string }) => {
          serverComments.push(input.bodyMarkdown);
          return Promise.resolve({ id: "cmt_server" });
        },
      },
    } as unknown as InkadeClient;

    const serverPayload = {
      extracted: article,
      spaceId: asSpaceId("spc_inbox"),
      mode: "server-ingest" as const,
      personalNote: "Retryable server note",
      appendToDaily: true,
      mirrorImages: false,
      saveHtmlSnapshot: false,
    };
    let queued = false;
    await withOfflineFallback(
      () => syncClipPage(serverClient, serverPayload),
      { kind: "clip-page", label: "Server retry", payload: serverPayload },
      () => {
        queued = true;
      },
      "queued",
    );
    expect(queued).toBe(true);
    expect(ingestCalls).toBe(1);
    expect(serverComments).toEqual(["Retryable server note"]);
    const serverItems = await loadOfflineQueueItems();
    expect(serverItems).toHaveLength(1);
    const serverMeta = await getOfflineQueueItemSyncMeta(serverItems[0]!);
    expect(serverMeta.notePersisted).toBe(true);
    expect(serverMeta.noteFingerprint).toBe(sha256Hex("Retryable server note"));
    const serverRetry = await retryOfflineQueueItem(serverClient, serverItems[0]!.id, {
      confirmOutbound: {
        confirmedAt: "2026-12-23T00:00:00.000Z",
        recipient: "Inkade server URL fetcher",
        scopeSummary: "retry server ingest",
      },
    });
    expect(serverRetry.synced).toBe(true);
    expect(ingestCalls).toBe(1);
    expect(serverComments).toEqual(["Retryable server note"]);

    // 4. offline replay via sync-push persists personalNote and retries without duplicating success
    const replayComments: string[] = [];
    let noteAttempts = 0;
    const replayClient = {
      sync: {
        push: (req: SyncPushRequest) => {
          const mut = req.mutations[0]!;
          const docId = mutationDocId(mut.op, "doc_replay");
          return Promise.resolve(
            makeSyncResponse(req, (m) => ({
              mutationId: m.mutationId,
              status: "applied",
              canonicalEntityId: docId,
              newVersion: 1,
              entity: makeDoc(docId, "Replay", 1),
            })),
          );
        },
      },
      comments: {
        create: (input: { bodyMarkdown: string }) => {
          noteAttempts += 1;
          if (noteAttempts === 1) return Promise.reject(new TypeError("Failed to fetch"));
          replayComments.push(input.bodyMarkdown);
          return Promise.resolve({ id: "cmt_replay" });
        },
      },
    } as unknown as InkadeClient;
    await enqueueOfflineAction({
      kind: "clip-page",
      label: "Replay note",
      payload: {
        ...serverPayload,
        mode: "client-dom",
        appendToDaily: false,
        personalNote: "Offline replay note",
      },
    });
    const firstFlush = await flushOfflineQueue(replayClient, { respectBackoff: false });
    expect(firstFlush.synced).toBe(0);
    expect(firstFlush.remaining).toBe(1);
    const remainingReplay = (await loadOfflineQueueItems()).filter(
      (i) => i.label === "Replay note",
    );
    expect(remainingReplay).toHaveLength(1);
    expect(remainingReplay[0]?.status).toBe("retry_wait");
    const secondFlush = await flushOfflineQueue(replayClient, { respectBackoff: false });
    expect(secondFlush.synced).toBe(1);
    expect(secondFlush.remaining).toBe(0);
    expect(replayComments).toEqual(["Offline replay note"]);
    expect(noteAttempts).toBe(2);
  });

  test("EXT-14/L4-P2-5: lookup/get errors propagate and existing updates always pass baseVersion/content hash", async () => {
    const article = makeSampleArticle({ imageUrls: [], htmlSnapshot: "" });

    // Dedupe lookup failures (auth/5xx) must never fall through to creating a duplicate clip.
    let pushCalls = 0;
    const failingLookup = {
      clips: {
        lookup: () => Promise.reject(new InkadeApiError(403, "FORBIDDEN", "denied")),
      },
      sync: {
        push: () => {
          pushCalls += 1;
          return Promise.reject(new Error("should not push"));
        },
      },
    } as unknown as InkadeClient;
    const lookupErr = await executeUnifiedClip(failingLookup, {
      extracted: article,
      dedupeByUrl: true,
      mirrorImages: false,
      saveHtmlSnapshot: false,
    }).catch((err: unknown) => err);
    expect(lookupErr).toBeInstanceOf(InkadeApiError);
    expect((lookupErr as InkadeApiError).status).toBe(403);
    expect(pushCalls).toBe(0);

    // Existing document read failure propagates instead of silently dropping old tags.
    const readFailClient = {
      documents: {
        get: () => Promise.reject(new InkadeApiError(503, "UNAVAILABLE", "down")),
      },
    } as unknown as InkadeClient;
    const getErr = await executeUnifiedClip(readFailClient, {
      extracted: article,
      existingDocumentId: asDocumentId("doc_fail_read"),
      preserveExistingTags: true,
      mirrorImages: false,
      saveHtmlSnapshot: false,
    }).catch((err: unknown) => err);
    expect(getErr).toBeInstanceOf(InkadeApiError);
    expect((getErr as InkadeApiError).status).toBe(503);

    // Without preserveExistingTags, version and content hash are still read and forwarded.
    const existing = makeDoc("doc_versioned", "old body", 7);
    const reads: string[] = [];
    const ops: SyncMutationOp[] = [];
    const updateBodies: Array<Record<string, unknown>> = [];
    const versionedClient = {
      documents: {
        get: (id: string) => {
          reads.push(id);
          return Promise.resolve(existing);
        },
        update: (id: string, input: Record<string, unknown>) => {
          updateBodies.push(input);
          return Promise.resolve({ ...existing, id: asDocumentId(id), version: 8 });
        },
      },
      comments: { create: () => Promise.resolve({ id: "c" }) },
      sync: {
        push: (req: SyncPushRequest) => {
          const mut = req.mutations[0]!;
          ops.push(mut.op);
          return Promise.resolve(
            makeSyncResponse(req, (m) => ({
              mutationId: m.mutationId,
              status: "applied",
              canonicalEntityId: existing.id,
              newVersion: 8,
              entity: { ...existing, version: 8 },
            })),
          );
        },
      },
    } as unknown as InkadeClient;
    await executeUnifiedClip(versionedClient, {
      extracted: article,
      existingDocumentId: existing.id,
      title: "Updated",
      mirrorImages: false,
      saveHtmlSnapshot: false,
    });
    expect(reads).toEqual([existing.id]);
    const patchOp = ops[0];
    expect(patchOp?.op).toBe("prose.patch");
    if (patchOp?.op === "prose.patch") {
      expect(patchOp.baseVersion).toBe(7);
      expect(patchOp.baseContentSha256).toBe(sha256Hex("old body"));
    }

    await executeUnifiedClip(versionedClient, {
      extracted: article,
      existingDocumentId: existing.id,
      updateMetadataOnly: true,
      title: "Meta",
      mirrorImages: false,
      saveHtmlSnapshot: false,
    });
    expect(updateBodies[0]?.expectedVersion).toBe(7);
  });

  test("EXT-15: failed non-async image uploads fall back to original URLs and count only uploaded images", async () => {
    const goodUrl = "https://cdn.example.com/good.png";
    const badUrl = "https://cdn.example.com/bad.png";
    const goodAttId = asAttachmentId("att_wave2_good_image_000000001");
    const badAttId = asAttachmentId("att_wave2_bad_image_0000000002");
    const article = makeSampleArticle({
      title: "Image Mirror Fallback",
      markdown: `![good](${goodUrl})\n![bad](${badUrl})`,
      imageUrls: [goodUrl, badUrl],
      htmlSnapshot: "",
    });
    const ops: SyncMutationOp[] = [];
    const updateBodies: Array<Record<string, unknown>> = [];
    let lastMarkdown = article.markdown;
    let title = article.title;
    const apiFetch: FetchLike = (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = init?.method ?? "GET";
      if (url.endsWith("/api/v1/sync/push") && method === "POST") {
        const req = JSON.parse(typeof init?.body === "string" ? init.body : "{}") as SyncPushRequest;
        const mut = req.mutations[0]!;
        const op = mut.op;
        ops.push(op);
        if (op.op === "object.upsert" && op.entityType === "document") {
          const docId = op.entityId;
          lastMarkdown = op.payload.contentMarkdown ?? lastMarkdown;
          title = op.payload.title || title;
          return Promise.resolve(
            jsonResponse(
              makeSyncResponse(req, (m) => ({
                mutationId: m.mutationId,
                status: "applied",
                canonicalEntityId: docId,
                newVersion: 1,
                entity: { ...makeDoc(docId, lastMarkdown, 1), title },
              })),
            ),
          );
        }
        if (op.op === "prose.patch") {
          const docId = op.documentId;
          lastMarkdown = op.contentMarkdown ?? lastMarkdown;
          return Promise.resolve(
            jsonResponse(
              makeSyncResponse(req, (m) => ({
                mutationId: m.mutationId,
                status: "applied",
                canonicalEntityId: docId,
                newVersion: 2,
                entity: { ...makeDoc(docId, lastMarkdown, 2), title },
              })),
            ),
          );
        }
        return Promise.reject(new Error(`Unexpected mutation ${op.op}`));
      }
      if (url.endsWith("/api/v1/attachments") && method === "POST") {
        const form = init?.body as FormData;
        const id = form.get("id") as string;
        if (id === badAttId) {
          return Promise.resolve(
            jsonResponse({ error: { code: "INTERNAL_ERROR", message: "upload failed" } }, 500),
          );
        }
        return Promise.resolve(
          jsonResponse(
            {
              attachment: {
                id,
                workspaceId: "ws_1",
                documentId: "doc_img_fallback",
                mimeType: "image/png",
                byteSize: 4,
                sha256: form.get("sha256") as string,
                storageKey: id,
                filename: "good.png",
                createdAt: "2026-12-01T00:00:00.000Z",
              },
              downloadUrl: `/api/v1/attachments/${id}/download`,
            },
            201,
          ),
        );
      }
      if (url.endsWith("/api/v1/documents/doc_img_fallback") && method === "PATCH") {
        const body = JSON.parse(typeof init?.body === "string" ? init.body : "{}") as Record<
          string,
          unknown
        >;
        updateBodies.push(body);
        return Promise.resolve(
          jsonResponse({ document: { ...makeDoc("doc_img_fallback", lastMarkdown, 3), title } }),
        );
      }
      return Promise.reject(new Error(`Unexpected request: ${method} ${url}`));
    };
    const client = createInkadeClient({
      baseUrl: "http://127.0.0.1:3456",
      token: "ink_test",
      fetch: apiFetch,
    });
    const res = await syncClipPage(client, {
      extracted: article,
      spaceId: asSpaceId("spc_inbox"),
      entityId: asDocumentId("doc_img_fallback"),
      preallocatedImageIds: new Map([
        [goodUrl, goodAttId],
        [badUrl, badAttId],
      ]),
      fetchFn: () =>
        Promise.resolve(
          new Response(new Uint8Array([137, 80, 78, 71]), {
            status: 200,
            headers: { "content-type": "image/png" },
          }),
        ),
      mirrorImages: true,
      saveHtmlSnapshot: false,
      tags: [],
    });
    expect(res.mirroredImages).toBe(1);
    expect(res.document.contentMarkdown).toContain(`/api/v1/attachments/${goodAttId}/download`);
    expect(res.document.contentMarkdown).toContain(badUrl);
    expect(res.document.contentMarkdown).not.toContain(badAttId);
    expect(ops.map((op) => op.op)).toEqual(["object.upsert", "prose.patch"]);
    const rollbackOp = ops[1];
    if (rollbackOp?.op === "prose.patch") {
      expect(rollbackOp.contentMarkdown).toContain(badUrl);
      expect(rollbackOp.contentMarkdown).not.toContain(badAttId);
    }
    expect(updateBodies.length).toBeGreaterThanOrEqual(1);
    const sourceMeta = updateBodies.at(-1)?.sourceMeta as Record<string, unknown> | undefined;
    expect(sourceMeta?.mirroredImages).toBe(1);
  });

  test("EXT-15: mirrorImagesAndPatchDocument rolls back failed uploads and does not count them", async () => {
    const goodUrl = "https://cdn.example.com/async-good.png";
    const badUrl = "https://cdn.example.com/async-bad.png";
    const goodAttId = asAttachmentId("att_wave2_async_good_00000001");
    const badAttId = asAttachmentId("att_wave2_async_bad_000000002");
    const ops: SyncMutationOp[] = [];
    let lastMarkdown = `![good](${goodUrl})\n![bad](${badUrl})`;
    const apiFetch: FetchLike = (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = init?.method ?? "GET";
      if (url.endsWith("/api/v1/sync/push") && method === "POST") {
        const req = JSON.parse(typeof init?.body === "string" ? init.body : "{}") as SyncPushRequest;
        const mut = req.mutations[0]!;
        const op = mut.op;
        ops.push(op);
        if (op.op === "prose.patch") lastMarkdown = op.contentMarkdown ?? lastMarkdown;
        return Promise.resolve(
          jsonResponse(
            makeSyncResponse(req, (m) => ({
              mutationId: m.mutationId,
              status: "applied",
              canonicalEntityId: "doc_async_1",
              newVersion: ops.length + 1,
              entity: makeDoc("doc_async_1", lastMarkdown, ops.length + 1),
            })),
          ),
        );
      }
      if (url.endsWith("/api/v1/documents/doc_async_1") && method === "PATCH") {
        return Promise.resolve(
          jsonResponse({ document: makeDoc("doc_async_1", lastMarkdown, ops.length + 2) }),
        );
      }
      if (url.endsWith("/api/v1/attachments") && method === "POST") {
        const form = init?.body as FormData;
        const id = form.get("id") as string;
        if (id === badAttId) {
          return Promise.resolve(
            jsonResponse({ error: { code: "INTERNAL_ERROR", message: "upload failed" } }, 500),
          );
        }
        return Promise.resolve(
          jsonResponse(
            {
              attachment: {
                id,
                workspaceId: "ws_1",
                documentId: "doc_async_1",
                mimeType: "image/png",
                byteSize: 4,
                sha256: form.get("sha256") as string,
                storageKey: id,
                filename: "async-good.png",
                createdAt: "2026-12-01T00:00:00.000Z",
              },
              downloadUrl: `/api/v1/attachments/${id}/download`,
            },
            201,
          ),
        );
      }
      return Promise.reject(new Error(`Unexpected request: ${method} ${url}`));
    };
    const client = createInkadeClient({
      baseUrl: "http://127.0.0.1:3456",
      token: "ink_test",
      fetch: apiFetch,
    });
    const res = await mirrorImagesAndPatchDocument(client, {
      documentId: asDocumentId("doc_async_1"),
      expectedVersion: 1,
      originalMarkdown: lastMarkdown,
      imageUrls: [goodUrl, badUrl],
      preallocatedAttachmentIds: new Map([
        [goodUrl, goodAttId],
        [badUrl, badAttId],
      ]),
      fetchFn: () =>
        Promise.resolve(
          new Response(new Uint8Array([137, 80, 78, 71]), {
            status: 200,
            headers: { "content-type": "image/png" },
          }),
        ),
    });
    expect(res.mirroredImages).toBe(1);
    expect(res.failedImages).toBe(1);
    expect(res.updatedMarkdown).toContain(`/api/v1/attachments/${goodAttId}/download`);
    expect(res.updatedMarkdown).toContain(badUrl);
    expect(res.updatedMarkdown).not.toContain(badAttId);
    expect(ops.length).toBeGreaterThanOrEqual(2);
    const lastOp = ops.at(-1);
    if (lastOp?.op === "prose.patch") {
      expect(lastOp.contentMarkdown).toContain(badUrl);
    }
  });
});
