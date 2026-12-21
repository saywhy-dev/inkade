import { describe, expect, test } from "bun:test";
import {
  asAttachmentId,
  asDocumentId,
  asSpaceId,
  ID_PREFIXES,
  isClientDeterministicId,
  SYNC_WIRE_PROTOCOL_VERSION,
  type SyncPushRequest,
} from "@inkade/core";
import { t } from "@inkade/i18n/clipper";
import { createInkadeClient, type FetchLike } from "@inkade/sdk";
import { jsonResponse, makeSampleArticle } from "../test-helpers/fixtures.ts";
import { syncClipPage } from "./clip-sync.ts";
import {
  buildSessionImageRefererRules,
  withTemporaryImageRefererRules,
} from "./dnr-rules.ts";
import {
  MAX_SINGLE_IMAGE_BYTES,
  MAX_TOTAL_MIRROR_BYTES,
  mirrorImagesAndPatchDocument,
} from "./image-mirror.ts";

function readFormField(form: FormData, key: string, fallback = ""): string {
  const value = form.get(key);
  return typeof value === "string" ? value : fallback;
}

function makeDocumentRecord(overrides: Record<string, unknown> = {}) {
  return {
    id: "doc_clip_sync_1",
    workspaceId: "ws_1",
    spaceId: "spc_inbox",
    kind: "clip" as const,
    title: "Synced Clip",
    slug: "synced-clip",
    dailyDate: null,
    contentMarkdown: "# Synced Clip\n\nBody",
    contentText: "Synced Clip Body",
    excerpt: "Body",
    tags: ["web"],
    sourceUrl: "https://example.com/post",
    sourceMeta: {},
    properties: null,
    version: 1,
    pinned: false,
    unreadAgentUpdate: false,
    lastEditedByType: "human" as const,
    trashedAt: null,
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
    ...overrides,
  };
}

describe("@inkade/clipper image-mirror & syncClipPage edge contracts", () => {
  test("mirrorImagesAndPatchDocument rejects non-image MIME, oversized single image (>15MB), and reports partial failure stats", async () => {
    const uploadedAttachments: Array<{
      readonly id: string;
      readonly sha256: string;
      readonly documentId: string;
      readonly filename: string;
    }> = [];
    const patchBodies: Array<Record<string, unknown>> = [];
    const pushRequests: SyncPushRequest[] = [];

    const apiFetch: FetchLike = (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith("/api/v1/sync/push") && init?.method === "POST") {
        const req = JSON.parse(typeof init.body === "string" ? init.body : "{}") as SyncPushRequest;
        pushRequests.push(req);
        const mut = req.mutations[0]!;
        const contentMarkdown =
          mut.op.op === "prose.patch" ? mut.op.contentMarkdown ?? "" : "";
        return Promise.resolve(
          jsonResponse({
            protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
            entityTypeManifestHash: "hash_v3",
            syncEpoch: "ep_1",
            serverCurrentSeq: 2,
            results: [
              {
                mutationId: mut.mutationId,
                status: "applied",
                canonicalEntityId: "doc_1",
                newVersion: 2,
                entity: makeDocumentRecord({ id: "doc_1", version: 2, contentMarkdown }),
              },
            ],
          }),
        );
      }
      if (url.endsWith("/api/v1/attachments") && init?.method === "POST") {
        const form = init.body as FormData;
        const file = form.get("file") as File | null;
        const attId = readFormField(form, "id");
        const sha256 = readFormField(form, "sha256");
        const documentId = readFormField(form, "documentId");
        const filename = file?.name ?? "unknown";
        uploadedAttachments.push({ id: attId, sha256, documentId, filename });
        return Promise.resolve(
          jsonResponse(
            {
              attachment: {
                id: attId,
                workspaceId: "ws_1",
                documentId,
                mimeType: "image/png",
                byteSize: 8,
                sha256,
                storageKey: "k",
                filename,
                createdAt: "2026-12-01T00:00:00.000Z",
              },
              downloadUrl: `/api/v1/attachments/${attId}/download`,
            },
            201,
          ),
        );
      }
      if (url.endsWith("/api/v1/documents/doc_1") && init?.method === "PATCH") {
        patchBodies.push(
          JSON.parse(typeof init.body === "string" ? init.body : "{}") as Record<string, unknown>,
        );
        return Promise.resolve(jsonResponse({ document: makeDocumentRecord({ id: "doc_1", version: 3 }) }));
      }
      return Promise.reject(new Error(`Unexpected API call: ${url}`));
    };

    const oversizedPayload = new Uint8Array(MAX_SINGLE_IMAGE_BYTES + 1);
    const imageFetch: FetchLike = (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith("/not-an-image.html")) {
        return Promise.resolve(
          new Response("<html>not an image</html>", {
            status: 200,
            headers: { "content-type": "text/html; charset=utf-8" },
          }),
        );
      }
      if (url.endsWith("/too-big.png")) {
        return Promise.resolve(
          new Response(oversizedPayload, {
            status: 200,
            headers: { "content-type": "image/png" },
          }),
        );
      }
      if (url.endsWith("/broken.png")) {
        return Promise.resolve(new Response("Not found", { status: 404 }));
      }
      return Promise.resolve(
        new Response(new Uint8Array([137, 80, 78, 71]), {
          status: 200,
          headers: { "content-type": "image/png" },
        }),
      );
    };

    const client = createInkadeClient({
      baseUrl: "http://127.0.0.1:3456",
      token: "ink_test",
      fetch: apiFetch,
    });

    const originalMarkdown = [
      "![good](https://cdn.example.com/good.png)",
      "![html](https://cdn.example.com/not-an-image.html)",
      "![big](https://cdn.example.com/too-big.png)",
      "![404](https://cdn.example.com/broken.png)",
    ].join("\n");

    const res = await mirrorImagesAndPatchDocument(client, {
      documentId: asDocumentId("doc_1"),
      expectedVersion: 1,
      originalMarkdown,
      imageUrls: [
        "https://cdn.example.com/good.png",
        "https://cdn.example.com/not-an-image.html",
        "https://cdn.example.com/too-big.png",
        "https://cdn.example.com/broken.png",
      ],
      fetchFn: imageFetch,
    });

    expect(res.mirroredImages).toBe(1);
    expect(res.failedImages).toBe(3);
    expect(res.totalBytes).toBe(4);
    expect(res.conflictSkipped).toBe(false);
    expect(uploadedAttachments).toHaveLength(1);
    const uploadedAtt = uploadedAttachments[0]!;
    expect(isClientDeterministicId(ID_PREFIXES.attachment, uploadedAtt.id)).toBe(true);
    expect(uploadedAtt.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(uploadedAtt.documentId).toBe("doc_1");
    expect(res.updatedMarkdown).toContain(`![good](/api/v1/attachments/${uploadedAtt.id}/download)`);
    expect(res.updatedMarkdown).toContain("https://cdn.example.com/not-an-image.html");
    expect(pushRequests).toHaveLength(1);
    const mutOp = pushRequests[0]!.mutations[0]!.op;
    expect(mutOp.op).toBe("prose.patch");
    if (mutOp.op === "prose.patch") {
      expect(mutOp.referencedAttachmentIds).toEqual([asAttachmentId(uploadedAtt.id)]);
    }
    expect(patchBodies).toHaveLength(0);
  });

  test("mirrorImagesAndPatchDocument enforces the 60MB total mirror cap", async () => {
    let uploadCount = 0;
    const apiFetch: FetchLike = (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith("/api/v1/sync/push") && init?.method === "POST") {
        const req = JSON.parse(typeof init.body === "string" ? init.body : "{}") as SyncPushRequest;
        const mut = req.mutations[0]!;
        return Promise.resolve(
          jsonResponse({
            protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
            entityTypeManifestHash: "hash_v3",
            syncEpoch: "ep_1",
            serverCurrentSeq: 2,
            results: [
              {
                mutationId: mut.mutationId,
                status: "applied",
                canonicalEntityId: "doc_cap",
                newVersion: 2,
                entity: makeDocumentRecord({
                  id: "doc_cap",
                  version: 2,
                  contentMarkdown:
                    mut.op.op === "prose.patch" ? mut.op.contentMarkdown ?? "" : "",
                }),
              },
            ],
          }),
        );
      }
      if (url.endsWith("/api/v1/attachments") && init?.method === "POST") {
        uploadCount += 1;
        const form = init.body as FormData;
        const attId = readFormField(form, "id", `att_cap_${uploadCount}`);
        return Promise.resolve(
          jsonResponse(
            {
              attachment: {
                id: attId,
                workspaceId: "ws_1",
                documentId: "doc_cap",
                mimeType: "image/png",
                byteSize: MAX_SINGLE_IMAGE_BYTES,
                sha256: readFormField(form, "sha256", "hash"),
                storageKey: "k",
                filename: `cap-${uploadCount}.png`,
                createdAt: "2026-12-01T00:00:00.000Z",
              },
              downloadUrl: `/api/v1/attachments/${attId}/download`,
            },
            201,
          ),
        );
      }
      if (url.endsWith("/api/v1/documents/doc_cap") && init?.method === "PATCH") {
        return Promise.resolve(jsonResponse({ document: makeDocumentRecord({ id: "doc_cap", version: 3 }) }));
      }
      return Promise.reject(new Error(`Unexpected API call: ${url}`));
    };

    // 4 images * 15MB = 60MB exact budget; the 5th image must be rejected by MAX_TOTAL_MIRROR_BYTES.
    const chunk15Mb = new Uint8Array(MAX_SINGLE_IMAGE_BYTES);
    const urls = [1, 2, 3, 4, 5].map((n) => `https://cdn.example.com/cap-${n}.png`);
    const imageFetch: FetchLike = () =>
      Promise.resolve(
        new Response(chunk15Mb, {
          status: 200,
          headers: { "content-type": "image/png" },
        }),
      );

    const client = createInkadeClient({
      baseUrl: "http://127.0.0.1:3456",
      token: "ink_test",
      fetch: apiFetch,
    });

    const res = await mirrorImagesAndPatchDocument(client, {
      documentId: asDocumentId("doc_cap"),
      expectedVersion: 1,
      originalMarkdown: urls.map((u) => `![](${u})`).join("\n"),
      imageUrls: urls,
      fetchFn: imageFetch,
    });

    expect(res.mirroredImages).toBe(4);
    expect(res.failedImages).toBe(1);
    expect(res.totalBytes).toBe(MAX_TOTAL_MIRROR_BYTES);
    expect(uploadCount).toBe(4);
  });

  test("mirrorImagesAndPatchDocument patches snapshotAttachmentId cleanly even when all images fail", async () => {
    const patchBodies: Array<Record<string, unknown>> = [];
    const apiFetch: FetchLike = (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith("/api/v1/documents/doc_snap") && init?.method === "PATCH") {
        patchBodies.push(
          JSON.parse(typeof init.body === "string" ? init.body : "{}") as Record<string, unknown>,
        );
        return Promise.resolve(jsonResponse({ document: makeDocumentRecord({ id: "doc_snap", version: 2 }) }));
      }
      return Promise.reject(new Error(`Unexpected API call: ${url}`));
    };

    const client = createInkadeClient({
      baseUrl: "http://127.0.0.1:3456",
      token: "ink_test",
      fetch: apiFetch,
    });

    const res = await mirrorImagesAndPatchDocument(client, {
      documentId: asDocumentId("doc_snap"),
      expectedVersion: 1,
      originalMarkdown: "![missing](https://cdn.example.com/404.png)",
      imageUrls: ["https://cdn.example.com/404.png"],
      baseSourceMeta: { domain: "example.com" },
      snapshotAttachmentId: asAttachmentId("att_snapshot_only"),
      fetchFn: () => Promise.resolve(new Response("nope", { status: 404 })),
    });

    expect(res.mirroredImages).toBe(0);
    expect(res.failedImages).toBe(1);
    expect(patchBodies).toHaveLength(1);
    expect(patchBodies[0]).toEqual({
      expectedVersion: 1,
      sourceMeta: {
        domain: "example.com",
        snapshotAttachmentId: "att_snapshot_only",
        mirroredImages: 0,
      },
    });
    expect("contentMarkdown" in (patchBodies[0] ?? {})).toBe(false);
  });

  test("syncClipPage covers server-ingest, updateMetadataOnly, and pure HTML snapshot upload (document-first -> attachment-second)", async () => {
    const calls: Array<{ method: string; url: string; body?: unknown }> = [];
    const uploadedAttachments: Array<{ readonly id: string; readonly sha256: string; readonly documentId: string }> = [];
    let pushedCreateRefs: readonly string[] | undefined;

    const apiFetch: FetchLike = (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = init?.method ?? "GET";
      const body =
        typeof init?.body === "string"
          ? (JSON.parse(init.body) as unknown)
          : init?.body instanceof FormData
            ? "FormData"
            : undefined;
      calls.push({ method, url, body });

      if (url.endsWith("/api/v1/clips/ingest-url") && method === "POST") {
        return Promise.resolve(
          jsonResponse({
            document: makeDocumentRecord({ id: "doc_server_ingest", title: "Ingested Title" }),
            mirroredImages: 2,
          }),
        );
      }
      if (url.endsWith("/api/v1/documents/doc_meta_only") && method === "PATCH") {
        return Promise.resolve(
          jsonResponse({
            document: makeDocumentRecord({
              id: "doc_meta_only",
              title: "Renamed Title",
              tags: ["curated"],
            }),
          }),
        );
      }
      if (url.endsWith("/api/v1/sync/push") && method === "POST") {
        const req = body as SyncPushRequest;
        const mut = req.mutations[0]!;
        if (mut.op.op === "object.upsert" && mut.op.entityType === "document") {
          pushedCreateRefs = mut.op.payload.referencedAttachmentIds;
          const doc = makeDocumentRecord({
            id: mut.op.entityId,
            version: 1,
            sourceMeta: mut.op.payload.sourceMeta ?? {},
          });
          return Promise.resolve(
            jsonResponse({
              protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
              entityTypeManifestHash: "hash_v3",
              syncEpoch: "ep_1",
              serverCurrentSeq: 1,
              results: [
                {
                  mutationId: mut.mutationId,
                  status: "applied",
                  canonicalEntityId: mut.op.entityId,
                  newVersion: 1,
                  entity: doc,
                },
              ],
            }),
          );
        }
      }
      if (url.endsWith("/api/v1/attachments") && method === "POST") {
        const form = init?.body as FormData;
        const attId = readFormField(form, "id");
        const sha256 = readFormField(form, "sha256");
        const docId = readFormField(form, "documentId");
        uploadedAttachments.push({ id: attId, sha256, documentId: docId });
        return Promise.resolve(
          jsonResponse(
            {
              attachment: {
                id: attId,
                workspaceId: "ws_1",
                documentId: docId,
                mimeType: "text/html; charset=utf-8",
                byteSize: 64,
                sha256,
                storageKey: "snap",
                filename: "snapshot.html",
                createdAt: "2026-12-01T00:00:00.000Z",
              },
              downloadUrl: `/api/v1/attachments/${attId}/download`,
            },
            201,
          ),
        );
      }
      return Promise.reject(new Error(`Unexpected API call: ${method} ${url}`));
    };

    const client = createInkadeClient({
      baseUrl: "http://127.0.0.1:3456",
      token: "ink_test",
      fetch: apiFetch,
    });
    const sample = makeSampleArticle({ imageUrls: [] });

    // 1. server-ingest mode
    const ingested = await syncClipPage(client, {
      extracted: sample,
      spaceId: asSpaceId("spc_inbox"),
      tags: ["server"],
      mode: "server-ingest",
      mirrorImages: true,
      saveHtmlSnapshot: true,
    });
    expect(ingested.mode).toBe("server-ingest");
    expect(ingested.document.id).toBe(asDocumentId("doc_server_ingest"));
    expect(ingested.mirroredImages).toBe(2);

    // 2. updateMetadataOnly mode: patches title/tags/properties without contentMarkdown or asset upload
    calls.length = 0;
    const metaOnly = await syncClipPage(client, {
      extracted: sample,
      existingDocumentId: asDocumentId("doc_meta_only"),
      updateMetadataOnly: true,
      title: "Renamed Title",
      tags: ["curated"],
      properties: { rating: 5 },
    });
    expect(metaOnly.document.id).toBe(asDocumentId("doc_meta_only"));
    expect(calls).toHaveLength(1);
    expect(calls[0]?.method).toBe("PATCH");
    expect(calls[0]?.body).toEqual({
      title: "Renamed Title",
      tags: ["curated"],
      properties: { rating: 5 },
      changeSummary: t("clipper.changeSummaryClipMetadataUpdated"),
    });

    // 3. pure HTML snapshot upload (document-first via sync/push with deterministic doc_ & att_ + sha256)
    calls.length = 0;
    const pureSnap = await syncClipPage(client, {
      extracted: sample,
      spaceId: asSpaceId("spc_inbox"),
      mode: "client-dom",
      mirrorImages: false,
      saveHtmlSnapshot: true,
    });
    expect(isClientDeterministicId(ID_PREFIXES.document, pureSnap.document.id)).toBe(true);
    expect(isClientDeterministicId(ID_PREFIXES.attachment, pureSnap.snapshotAttachmentId)).toBe(true);
    expect(pureSnap.mirroredImages).toBe(0);
    expect(calls.map((c) => `${c.method} ${new URL(c.url).pathname}`)).toEqual([
      "POST /api/v1/sync/push",
      "POST /api/v1/attachments",
    ]);
    expect(pushedCreateRefs).toEqual([pureSnap.snapshotAttachmentId!]);
    expect(uploadedAttachments[0]).toMatchObject({
      id: pureSnap.snapshotAttachmentId,
      documentId: pureSnap.document.id,
    });
    expect(uploadedAttachments[0]?.sha256).toMatch(/^[0-9a-f]{64}$/);
  });

  test("L4-01: buildSessionImageRefererRules & withTemporaryImageRefererRules inject and clean up dynamic Referer rules for non-builtin domains", async () => {
    const rules = buildSessionImageRefererRules(
      "https://blog.custom-site.example/post/42",
      [
        "https://blog.custom-site.example/hotlink.png",
        "https://assets.custom-site.example/img.webp",
        "https://mmbiz.qpic.cn/sz_mmbiz_png/already-covered/0",
        "ftp://ignored.example/x.png",
      ],
      42_501,
    );
    expect(rules).toHaveLength(2);
    expect(rules[0]?.id).toBe(42_501);
    expect(rules[0]?.action.requestHeaders[0]).toEqual({
      header: "Referer",
      operation: "set",
      value: "https://blog.custom-site.example/post/42",
    });
    // One rule per exact mirrored host (never one realm-wide domain set).
    expect(rules.map((rule) => rule.condition.requestDomains)).toEqual([
      ["blog.custom-site.example"],
      ["assets.custom-site.example"],
    ]);

    const dnrCalls: Array<{ readonly removeRuleIds?: readonly number[]; readonly addRules?: readonly unknown[] }> = [];
    const globalObj = globalThis as unknown as { chrome?: unknown };
    const prevChrome = globalObj.chrome;
    globalObj.chrome = {
      declarativeNetRequest: {
        updateDynamicRules: () => Promise.resolve(),
        updateSessionRules: (opts: { removeRuleIds?: readonly number[]; addRules?: readonly unknown[] }) => {
          dnrCalls.push(opts);
          return Promise.resolve();
        },
      },
    };
    try {
      const value = await withTemporaryImageRefererRules(
        "https://blog.custom-site.example/post/42",
        ["https://blog.custom-site.example/hotlink.png"],
        () => Promise.resolve("mirrored-ok"),
      );
      expect(value).toBe("mirrored-ok");
      expect(dnrCalls).toHaveLength(2);
      expect(dnrCalls[0]?.addRules).toHaveLength(1);
      expect(dnrCalls[1]?.addRules).toBeUndefined();
      expect(dnrCalls[1]?.removeRuleIds).toEqual(dnrCalls[0]?.removeRuleIds);
    } finally {
      globalObj.chrome = prevChrome;
    }
  });

  test("prepareClipImages blocks SSRF targets, private 302 redirects, redirect loops, oversized Content-Length, and oversized streaming bodies", async () => {
    const { prepareClipImages } = await import("./image-mirror.ts");

    // 1. Direct SSRF targets: zero fetch calls, zero mirrored images
    const ssrfUrls = [
      "http://169.254.169.254/meta.png",
      "http://127.0.0.1:9999/secret.png",
      "http://[::ffff:0:127.0.0.1]/v6.png",
      "ftp://example.com/non-http.png",
    ];
    const directCalls: string[] = [];
    const directRes = await prepareClipImages({
      originalMarkdown: ssrfUrls.map((u) => `![](${u})`).join("\n"),
      imageUrls: ssrfUrls,
      fetchFn: (input: RequestInfo | URL) => {
        directCalls.push(typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url);
        return Promise.resolve(new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { "content-type": "image/png" } }));
      },
    });
    expect(directRes.preparedImages).toHaveLength(0);
    expect(directRes.failedImages).toBe(ssrfUrls.length);
    expect(directCalls).toEqual([]);

    // 2. 302 redirect to loopback: manual redirect enforced, fetch called only for initial public host
    const redirectCalls: Array<{ url: string; redirect?: RequestRedirect | undefined; hasSignal: boolean }> = [];
    const redirectRes = await prepareClipImages({
      originalMarkdown: "![](https://cdn.example.com/redir.png)",
      imageUrls: ["https://cdn.example.com/redir.png"],
      fetchFn: (input: RequestInfo | URL, init?: RequestInit) => {
        redirectCalls.push({
          url: typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url,
          redirect: init?.redirect,
          hasSignal: init?.signal instanceof AbortSignal,
        });
        return Promise.resolve(new Response(null, { status: 302, headers: { location: "http://127.0.0.1/x.png" } }));
      },
    });
    expect(redirectRes.preparedImages).toHaveLength(0);
    expect(redirectRes.failedImages).toBe(1);
    expect(redirectCalls).toEqual([{ url: "https://cdn.example.com/redir.png", redirect: "manual", hasSignal: true }]);

    // 3. Redirect chain exceeding MAX_IMAGE_REDIRECTS (5) stops at 6 total fetches
    let hopCount = 0;
    const loopRes = await prepareClipImages({
      originalMarkdown: "![](https://cdn.example.com/hop-0.png)",
      imageUrls: ["https://cdn.example.com/hop-0.png"],
      fetchFn: () => {
        hopCount += 1;
        return Promise.resolve(new Response(null, { status: 302, headers: { location: `https://cdn.example.com/hop-${hopCount}.png` } }));
      },
    });
    expect(loopRes.preparedImages).toHaveLength(0);
    expect(loopRes.failedImages).toBe(1);
    expect(hopCount).toBe(6);

    // 4. Oversized Content-Length rejects before reading any stream bytes
    let headerPulls = 0;
    let headerCancelled = false;
    const headerStream = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          headerPulls += 1;
          controller.enqueue(new Uint8Array(1024));
        },
        cancel() {
          headerCancelled = true;
        },
      },
      { highWaterMark: 0 },
    );
    const headerRes = await prepareClipImages({
      originalMarkdown: "![](https://cdn.example.com/huge-header.png)",
      imageUrls: ["https://cdn.example.com/huge-header.png"],
      fetchFn: () =>
        Promise.resolve(
          new Response(headerStream, {
            status: 200,
            headers: {
              "content-type": "image/png",
              "content-length": String(MAX_SINGLE_IMAGE_BYTES + 1),
            },
          }),
        ),
    });
    expect(headerRes.preparedImages).toHaveLength(0);
    expect(headerRes.failedImages).toBe(1);
    expect(headerPulls).toBe(0);
    expect(headerCancelled).toBe(true);

    // 5. Streaming body without Content-Length cancels immediately past MAX_SINGLE_IMAGE_BYTES
    const chunkSize = 1024 * 1024;
    let chunksPulled = 0;
    let streamCancelled = false;
    const oversizedStream = new ReadableStream<Uint8Array>({
      pull(controller) {
        chunksPulled += 1;
        if (chunksPulled > 100) {
          controller.close();
          return;
        }
        controller.enqueue(new Uint8Array(chunkSize));
      },
      cancel() {
        streamCancelled = true;
      },
    });
    const streamRes = await prepareClipImages({
      originalMarkdown: "![](https://cdn.example.com/huge-stream.png)",
      imageUrls: ["https://cdn.example.com/huge-stream.png"],
      fetchFn: () =>
        Promise.resolve(
          new Response(oversizedStream, {
            status: 200,
            headers: { "content-type": "image/png" },
          }),
        ),
    });
    expect(streamRes.preparedImages).toHaveLength(0);
    expect(streamRes.failedImages).toBe(1);
    expect(streamCancelled).toBe(true);
    expect(chunksPulled).toBeLessThanOrEqual(17);

    // 6. Stalled streaming body cancels cleanly on fetch timeout without calling body.cancel() on a locked stream
    let stalledCancelled = false;
    let seenSignal: AbortSignal | undefined;
    const stalledStream = new ReadableStream<Uint8Array>({
      pull() {
        return new Promise<void>(() => {
          /* intentionally never resolves */
        });
      },
      cancel() {
        stalledCancelled = true;
      },
    });
    const origSetTimeout = globalThis.setTimeout;
    globalThis.setTimeout = ((handler: TimerHandler, ms?: number, ...args: unknown[]) =>
      origSetTimeout(handler, ms === 15_000 ? 20 : ms, ...(args as []))) as typeof setTimeout;
    const startedAt = Date.now();
    try {
      const timeoutRes = await prepareClipImages({
        originalMarkdown: "![](https://cdn.example.com/stalled.png)",
        imageUrls: ["https://cdn.example.com/stalled.png"],
        fetchFn: (_input: RequestInfo | URL, init?: RequestInit) => {
          seenSignal = init?.signal ?? undefined;
          return Promise.resolve(
            new Response(stalledStream, {
              status: 200,
              headers: { "content-type": "image/png" },
            }),
          );
        },
      });
      expect(timeoutRes.preparedImages).toHaveLength(0);
      expect(timeoutRes.failedImages).toBe(1);
    } finally {
      globalThis.setTimeout = origSetTimeout;
    }
    expect(seenSignal?.aborted).toBe(true);
    expect(stalledCancelled).toBe(true);
    expect(Date.now() - startedAt).toBeLessThan(1000);
    expect(stalledStream.locked).toBe(false);
  });
});
