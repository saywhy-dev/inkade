import { inferClipImageFilename } from "@inkade/clipper-core/extractor";
import { describe, expect, test } from "bun:test";
import { asDocumentId, asOutlineNodeId, asSpaceId } from "@inkade/core";
import { createInkadeClient, type FetchLike } from "@inkade/sdk";
import {
  DEFAULT_CLIPPER_SETTINGS,
  loadClipperSettings,
  saveClipperSettings,
} from "../shared/storage/settings.ts";
import { jsonResponse, makeSampleArticle } from "../test-helpers/fixtures.ts";
import { buildAntiHotlinkDnrRules } from "./dnr-rules.ts";
import { mirrorImagesAndPatchDocument } from "./image-mirror.ts";
import { syncClipPage } from "./clip-sync.ts";
import { appendClipToDaily } from "./connection.ts";
import {
  dispatchClipToAde,
  saveImageClipToInkade,
  syncHighlightToInkade,
  syncSelectionClipToInkade,
} from "./sync.ts";

describe("@inkade/clipper sync, mirroring & DNR rules", () => {
  test("builds anti-hotlink DNR rules covering major image CDNs", () => {
    const rules = buildAntiHotlinkDnrRules();
    expect(rules.length).toBeGreaterThanOrEqual(6);
    expect(rules.some((r) => r.condition.requestDomains?.includes("qpic.cn"))).toBe(true);
  });

  test("mirrorImagesAndPatchDocument handles 409 VERSION_CONFLICT without overwriting user edits", async () => {
    const apiFetch: FetchLike = (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith("/api/v1/attachments")) {
        return Promise.resolve(
          jsonResponse(
            {
              attachment: {
                id: "att_1",
                workspaceId: "ws_1",
                documentId: "doc_1",
                mimeType: "image/png",
                byteSize: 4,
                sha256: "abc",
                storageKey: "k",
                filename: "fig.png",
                createdAt: "2026-11-24T00:00:00.000Z",
              },
              downloadUrl: "/api/v1/attachments/att_1/download",
            },
            201,
          ),
        );
      }
      if (url.endsWith("/api/v1/documents/doc_1") && init?.method === "PATCH") {
        const bodyStr = typeof init.body === "string" ? init.body : "{}";
        const body = JSON.parse(bodyStr) as { expectedVersion?: number };
        expect(body.expectedVersion).toBe(1);
        return Promise.resolve(
          jsonResponse(
            { error: { code: "VERSION_CONFLICT", message: "Document edited concurrently" } },
            409,
          ),
        );
      }
      return Promise.reject(new Error(`Unexpected API call: ${url}`));
    };

    const imageFetch: FetchLike = () =>
      Promise.resolve(
        new Response(new Uint8Array([1, 2, 3, 4]), {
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
      documentId: asDocumentId("doc_1"),
      expectedVersion: 1,
      originalMarkdown: "![fig](https://cdn.example.com/fig.png)",
      imageUrls: ["https://cdn.example.com/fig.png"],
      fetchFn: imageFetch,
    });

    expect(res.mirroredImages).toBe(1);
    expect(res.conflictSkipped).toBe(true);
    expect(res.updatedMarkdown).toBe("![fig](https://cdn.example.com/fig.png)");
  });

  test("syncClipPage supports async mirror tracking, Daily append, lookup deduplication, image clip, selection clip, and ADE dispatch", async () => {
    const createdDoc = {
      id: "doc_clip123",
      workspaceId: "ws_1",
      spaceId: "spc_inbox",
      kind: "clip" as const,
      title: "Clipped Post",
      slug: "clipped-post",
      dailyDate: null,
      contentMarkdown: "Intro ![fig](https://cdn.example.com/fig.png)",
      contentText: "Intro",
      excerpt: "Intro",
      tags: ["research"],
      sourceUrl: "https://example.com/post",
      sourceMeta: {},
      properties: null,
      version: 1,
      pinned: false,
      unreadAgentUpdate: false,
      lastEditedByType: "human" as const,
      trashedAt: null,
      createdAt: "2026-11-24T00:00:00.000Z",
      updatedAt: "2026-11-24T00:00:00.000Z",
    };

    let dailyNodeCreated = false;
    let bindingCreated = false;
    let attachmentCounter = 0;
    const backgroundPromises: Promise<void>[] = [];
    const patchPayloads: Array<Record<string, unknown>> = [];
    const highlightPayloads: Array<Record<string, unknown>> = [];
    const createDocPayloads: Array<Record<string, unknown>> = [];

    const apiFetch: FetchLike = (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = init?.method ?? "GET";

      if (url.includes("/api/v1/clips/lookup") && method === "GET") {
        return Promise.resolve(
          jsonResponse({
            found: true,
            normalizedUrl: "https://example.com/post",
            document: createdDoc,
            highlights: [],
            threadBindings: [],
          }),
        );
      }
      if (url.endsWith("/api/v1/documents/daily/2026-11-24") && method === "GET") {
        return Promise.resolve(
          jsonResponse({
            document: { ...createdDoc, id: "doc_daily", kind: "outline" },
            nodes: [],
            created: false,
          }),
        );
      }
      if (url.endsWith("/api/v1/outline-nodes") && method === "POST") {
        dailyNodeCreated = true;
        return Promise.resolve(
          jsonResponse(
            {
              node: {
                id: "nod_1",
                documentId: "doc_daily",
                parentNodeId: null,
                orderKey: "a0",
                contentMarkdown: "[[Clipped Post]]",
                contentText: "Clipped Post",
                checked: null,
                collapsed: false,
                authorType: "human",
                authorId: null,
                sourceBindingId: null,
                createdAt: "2026-11-24T00:00:00.000Z",
                updatedAt: "2026-11-24T00:00:00.000Z",
                deletedAt: null,
              },
            },
            201,
          ),
        );
      }
      if (url.endsWith("/api/v1/documents") && method === "POST") {
        const bodyStr = typeof init?.body === "string" ? init.body : "{}";
        createDocPayloads.push(JSON.parse(bodyStr) as Record<string, unknown>);
        return Promise.resolve(jsonResponse({ document: createdDoc }, 201));
      }
      if (url.endsWith("/api/v1/attachments") && method === "POST") {
        attachmentCounter += 1;
        const attId = attachmentCounter === 1 ? "att_snap1" : "att_img1";
        return Promise.resolve(
          jsonResponse(
            {
              attachment: {
                id: attId,
                workspaceId: "ws_1",
                documentId: "doc_clip123",
                mimeType: attachmentCounter === 1 ? "text/html" : "image/png",
                byteSize: 4,
                sha256: "def",
                storageKey: attId,
                filename: attachmentCounter === 1 ? "snapshot.html" : "fig.png",
                createdAt: "2026-11-24T00:00:00.000Z",
              },
              downloadUrl: `/api/v1/attachments/${attId}/download`,
            },
            201,
          ),
        );
      }
      if (url.endsWith("/api/v1/documents/doc_clip123") && method === "PATCH") {
        const bodyStr = typeof init?.body === "string" ? init.body : "{}";
        patchPayloads.push(JSON.parse(bodyStr) as Record<string, unknown>);
        return Promise.resolve(jsonResponse({ document: { ...createdDoc, version: 2 } }));
      }
      if (url.endsWith("/api/v1/documents/doc_clip123/highlights") && method === "POST") {
        const bodyStr = typeof init?.body === "string" ? init.body : "{}";
        highlightPayloads.push(JSON.parse(bodyStr) as Record<string, unknown>);
        return Promise.resolve(
          jsonResponse(
            {
              highlight: {
                id: "hl_1",
                workspaceId: "ws_1",
                documentId: "doc_clip123",
                quote: "Important quote",
                prefixContext: "",
                suffixContext: "",
                color: "blue",
                noteMarkdown: "Investigate",
                bindingId: null,
                createdAt: "2026-11-24T00:00:00.000Z",
                updatedAt: "2026-11-24T00:00:00.000Z",
              },
            },
            201,
          ),
        );
      }
      if (url.endsWith("/api/v1/thread-bindings") && method === "POST") {
        bindingCreated = true;
        const bodyStr = typeof init?.body === "string" ? init.body : "{}";
        const body = JSON.parse(bodyStr) as { adeKind: string; status: string };
        expect(body.adeKind).toBe("bb");
        expect(body.status).toBe("queued");
        return Promise.resolve(
          jsonResponse(
            {
              binding: {
                id: "bnd_1",
                workspaceId: "ws_1",
                documentId: "doc_clip123",
                nodeId: "nod_1",
                selectionAnchor: { quote: "Important quote" },
                adeKind: "bb",
                externalWorkspaceId: null,
                externalThreadId: "thr_pending_123",
                deepLink: null,
                title: "Investigate",
                status: "queued",
                lastSummary: "Investigate",
                unreadResult: false,
                lastSyncedAt: "2026-11-24T00:00:00.000Z",
                createdAt: "2026-11-24T00:00:00.000Z",
              },
            },
            201,
          ),
        );
      }
      return Promise.reject(new Error(`Unexpected API call: ${method} ${url}`));
    };

    const imageFetch: FetchLike = () =>
      Promise.resolve(
        new Response(new Uint8Array([1, 2, 3, 4]), {
          status: 200,
          headers: { "content-type": "image/png" },
        }),
      );

    const client = createInkadeClient({
      baseUrl: "http://127.0.0.1:3456",
      token: "ink_test",
      fetch: apiFetch,
    });

    const asyncClip = await syncClipPage(client, {
      spaceId: asSpaceId("spc_inbox"),
      mirrorImages: true,
      asyncMirror: true,
      saveHtmlSnapshot: true,
      fetchFn: imageFetch,
      onBackgroundTasks: (p) => backgroundPromises.push(p),
      extracted: makeSampleArticle({
        url: "https://example.com/post",
        title: "Clipped Post",
        markdown: "Intro ![fig](https://cdn.example.com/fig.png)",
        excerpt: "Intro",
        htmlSnapshot: "<html><body>hi</body></html>",
        cleanHtml: "<p>hi</p>",
        imageUrls: ["https://cdn.example.com/fig.png"],
      }),
    });
    expect(asyncClip.mirrorPending).toBe(true);
    expect(backgroundPromises).toHaveLength(1);
    await Promise.all(backgroundPromises);
    expect(patchPayloads).toHaveLength(1);
    expect(patchPayloads[0]?.contentMarkdown).toContain("/api/v1/attachments/att_img1/download");
    expect(patchPayloads[0]?.sourceMeta).toMatchObject({
      snapshotAttachmentId: "att_snap1",
      mirroredImages: 1,
    });

    const dailyNode = await appendClipToDaily(client, {
      title: "Clipped Post",
      url: "https://example.com/post",
      date: "2026-11-24",
    });
    expect(dailyNode.id).toBe(asOutlineNodeId("nod_1"));
    expect(dailyNodeCreated).toBe(true);

    const hlRes = await syncHighlightToInkade(client, {
      url: "https://example.com/post",
      anchor: { quote: "Important quote" },
      color: "blue",
      noteMarkdown: "Investigate",
    });
    expect(hlRes.createdClip).toBe(false);
    expect(highlightPayloads[0]).toMatchObject({
      quote: "Important quote",
      color: "blue",
      noteMarkdown: "Investigate",
    });

    const imgRes = await saveImageClipToInkade(client, {
      imageUrl: "https://cdn.example.com/fig.png",
      pageUrl: "https://example.com/post",
      spaceId: asSpaceId("spc_inbox"),
      fetchFn: imageFetch,
    });
    expect(imgRes.uploaded).toBe(true);

    const createCountBeforeSel = createDocPayloads.length;
    const selDoc = await syncSelectionClipToInkade(client, {
      url: "https://example.com/post",
      title: "Selection Note",
      selectionMarkdown: "Highlighted insight",
      spaceId: asSpaceId("spc_inbox"),
    });
    expect(selDoc.id).toBe(asDocumentId("doc_clip123"));
    expect(createDocPayloads[createCountBeforeSel]).toMatchObject({
      title: "Selection Note",
      sourceUrl: "https://example.com/post",
      kind: "clip",
      sourceMeta: { extractor: "extension-selection" },
    });
    const selMarkdown = createDocPayloads[createCountBeforeSel]?.contentMarkdown;
    expect(typeof selMarkdown === "string" ? selMarkdown : "").toContain("Highlighted insight");
    expect(typeof selMarkdown === "string" ? selMarkdown : "").toContain(
      "https://example.com/post",
    );

    const dispatchRes = await dispatchClipToAde(client, {
      url: "https://example.com/post",
      spaceId: asSpaceId("spc_inbox"),
      adeKind: "bb",
      prompt: "Investigate",
      selectionAnchor: { quote: "Important quote" },
      appendToDaily: true,
    });
    expect(bindingCreated).toBe(true);
    expect(dispatchRes.binding.status).toBe("queued");

    expect(inferClipImageFilename("https://cdn.example.com/hero.webp", "image/webp", 0)).toBe(
      "hero.webp",
    );
  });

  test("clipper settings default to open host 'any' and sanitize surfaceTheme/accentPreset cleanly", async () => {
    expect(DEFAULT_CLIPPER_SETTINGS.defaultAdeKind).toBe("any");
    expect(DEFAULT_CLIPPER_SETTINGS.surfaceTheme).toBe("system");
    expect(DEFAULT_CLIPPER_SETTINGS.accentPreset).toBe("mono");

    const store = new Map<string, string>();
    const prevStorageDescriptor = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      writable: true,
      value: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => {
          store.set(k, v);
        },
        removeItem: (k: string) => {
          store.delete(k);
        },
      },
    });

    try {
      const saved = await saveClipperSettings({
        defaultAdeKind: "Claude-Code",
        surfaceTheme: "dark-dimmed",
        accentPreset: "indigo",
      });
      expect(saved.defaultAdeKind).toBe("claude-code");
      expect(saved.surfaceTheme).toBe("dark-dimmed");
      expect(saved.accentPreset).toBe("indigo");

      // Legacy or corrupted appearance values fall back safely while preserving valid host slugs
      store.set(
        "inkade:clipper:settings",
        JSON.stringify({
          defaultAdeKind: "cursor",
          surfaceTheme: "unknown-theme",
          accentPreset: "neon-pink",
        }),
      );
      const loaded = await loadClipperSettings();
      expect(loaded.defaultAdeKind).toBe("cursor");
      expect(loaded.surfaceTheme).toBe("system");
      expect(loaded.accentPreset).toBe("mono");
    } finally {
      if (prevStorageDescriptor) {
        Object.defineProperty(globalThis, "localStorage", prevStorageDescriptor);
      } else {
        Reflect.deleteProperty(globalThis, "localStorage");
      }
    }
  });
});
