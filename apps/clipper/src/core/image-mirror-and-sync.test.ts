import { describe, expect, test } from "bun:test";
import { asAttachmentId, asDocumentId, asSpaceId } from "@inkade/core";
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
    const uploadedFilenames: string[] = [];
    const patchBodies: Array<Record<string, unknown>> = [];

    const apiFetch: FetchLike = (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith("/api/v1/attachments") && init?.method === "POST") {
        const form = init.body as FormData;
        const file = form.get("file") as File | null;
        uploadedFilenames.push(file?.name ?? "unknown");
        return Promise.resolve(
          jsonResponse(
            {
              attachment: {
                id: `att_${uploadedFilenames.length}`,
                workspaceId: "ws_1",
                documentId: "doc_1",
                mimeType: "image/png",
                byteSize: 8,
                sha256: "deadbeef",
                storageKey: "k",
                filename: file?.name ?? "img.png",
                createdAt: "2026-12-01T00:00:00.000Z",
              },
              downloadUrl: `/api/v1/attachments/att_${uploadedFilenames.length}/download`,
            },
            201,
          ),
        );
      }
      if (url.endsWith("/api/v1/documents/doc_1") && init?.method === "PATCH") {
        patchBodies.push(
          JSON.parse(typeof init.body === "string" ? init.body : "{}") as Record<string, unknown>,
        );
        return Promise.resolve(jsonResponse({ document: makeDocumentRecord({ id: "doc_1", version: 2 }) }));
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
    expect(uploadedFilenames).toHaveLength(1);
    expect(res.updatedMarkdown).toContain("![good](/api/v1/attachments/att_1/download)");
    expect(res.updatedMarkdown).toContain("https://cdn.example.com/not-an-image.html");
    expect(patchBodies).toHaveLength(1);
    expect(patchBodies[0]?.sourceMeta).toMatchObject({ mirroredImages: 1 });
  });

  test("mirrorImagesAndPatchDocument enforces the 60MB total mirror cap", async () => {
    let uploadCount = 0;
    const apiFetch: FetchLike = (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith("/api/v1/attachments") && init?.method === "POST") {
        uploadCount += 1;
        return Promise.resolve(
          jsonResponse(
            {
              attachment: {
                id: `att_cap_${uploadCount}`,
                workspaceId: "ws_1",
                documentId: "doc_cap",
                mimeType: "image/png",
                byteSize: MAX_SINGLE_IMAGE_BYTES,
                sha256: "hash",
                storageKey: "k",
                filename: `cap-${uploadCount}.png`,
                createdAt: "2026-12-01T00:00:00.000Z",
              },
              downloadUrl: `/api/v1/attachments/att_cap_${uploadCount}/download`,
            },
            201,
          ),
        );
      }
      if (url.endsWith("/api/v1/documents/doc_cap") && init?.method === "PATCH") {
        return Promise.resolve(jsonResponse({ document: makeDocumentRecord({ id: "doc_cap", version: 2 }) }));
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

  test("syncClipPage covers server-ingest, updateMetadataOnly, and pure HTML snapshot upload without images", async () => {
    const calls: Array<{ method: string; url: string; body?: unknown }> = [];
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
      if (url.endsWith("/api/v1/documents") && method === "POST") {
        return Promise.resolve(
          jsonResponse(
            {
              document: makeDocumentRecord({ id: "doc_pure_snap", version: 1 }),
            },
            201,
          ),
        );
      }
      if (url.endsWith("/api/v1/attachments") && method === "POST") {
        return Promise.resolve(
          jsonResponse(
            {
              attachment: {
                id: "att_pure_snap_1",
                workspaceId: "ws_1",
                documentId: "doc_pure_snap",
                mimeType: "text/html; charset=utf-8",
                byteSize: 64,
                sha256: "abc",
                storageKey: "snap",
                filename: "snapshot.html",
                createdAt: "2026-12-01T00:00:00.000Z",
              },
              downloadUrl: "/api/v1/attachments/att_pure_snap_1/download",
            },
            201,
          ),
        );
      }
      if (url.endsWith("/api/v1/documents/doc_pure_snap") && method === "PATCH") {
        return Promise.resolve(
          jsonResponse({
            document: makeDocumentRecord({ id: "doc_pure_snap", version: 2 }),
          }),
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
      changeSummary: "Updated web clip metadata from extension",
    });

    // 3. pure HTML snapshot upload (mirrorImages=false, saveHtmlSnapshot=true, no imageUrls)
    calls.length = 0;
    const pureSnap = await syncClipPage(client, {
      extracted: sample,
      spaceId: asSpaceId("spc_inbox"),
      mode: "client-dom",
      mirrorImages: false,
      saveHtmlSnapshot: true,
    });
    expect(pureSnap.snapshotAttachmentId).toBe(asAttachmentId("att_pure_snap_1"));
    expect(pureSnap.mirroredImages).toBe(0);
    expect(calls.map((c) => `${c.method} ${new URL(c.url).pathname}`)).toEqual([
      "POST /api/v1/documents",
      "POST /api/v1/attachments",
      "PATCH /api/v1/documents/doc_pure_snap",
    ]);
    expect((calls[2]?.body as { sourceMeta?: Record<string, unknown> })?.sourceMeta).toMatchObject({
      snapshotAttachmentId: "att_pure_snap_1",
      mirroredImages: 0,
    });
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
    expect(rules).toHaveLength(1);
    expect(rules[0]?.id).toBe(42_501);
    expect(rules[0]?.action.requestHeaders[0]).toEqual({
      header: "Referer",
      operation: "set",
      value: "https://blog.custom-site.example/post/42",
    });
    expect(rules[0]?.condition.requestDomains).toEqual([
      "blog.custom-site.example",
      "assets.custom-site.example",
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
});
