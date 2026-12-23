import { inferClipImageFilename } from "@inkade/clipper-core/extractor";
import { describe, expect, test } from "bun:test";
import {
  asDocumentId,
  asSpaceId,
  ID_PREFIXES,
  isClientDeterministicId,
  SYNC_WIRE_PROTOCOL_VERSION,
  type SyncPushRequest,
} from "@inkade/core";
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

function readFormField(form: FormData, key: string, fallback = ""): string {
  const value = form.get(key);
  return typeof value === "string" ? value : fallback;
}

describe("@inkade/clipper sync, mirroring & DNR rules", () => {
  test("builds anti-hotlink DNR rules covering major image CDNs", () => {
    const rules = buildAntiHotlinkDnrRules();
    expect(rules.length).toBeGreaterThanOrEqual(6);
    expect(rules.some((r) => r.condition.requestDomains?.includes("qpic.cn"))).toBe(true);
  });

  test("mirrorImagesAndPatchDocument handles 409 VERSION_CONFLICT without overwriting user edits or uploading orphan blobs", async () => {
    let attachmentUploads = 0;
    const apiFetch: FetchLike = (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith("/api/v1/attachments")) {
        attachmentUploads += 1;
        return Promise.resolve(jsonResponse({ error: { code: "UNEXPECTED" } }, 500));
      }
      if (url.endsWith("/api/v1/sync/push") && init?.method === "POST") {
        const body = JSON.parse(typeof init.body === "string" ? init.body : "{}") as SyncPushRequest;
        const mut = body.mutations[0]!;
        expect(mut.op.op).toBe("prose.patch");
        if (mut.op.op === "prose.patch") {
          expect(mut.op.baseVersion).toBe(1);
        }
        return Promise.resolve(
          jsonResponse({
            protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
            entityTypeManifestHash: "hash_v3",
            syncEpoch: "ep_1",
            serverCurrentSeq: 2,
            results: [
              {
                mutationId: mut.mutationId,
                status: "conflict",
                conflict: {
                  reason: "overlapping_changes",
                  baseVersion: 1,
                  serverVersion: 2,
                  ancestorMarkdown: "![fig](https://cdn.example.com/fig.png)",
                  serverMarkdown: "User edited",
                  localMarkdown: "![fig](/api/v1/attachments/att_x/download)",
                },
              },
            ],
          }),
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

    expect(res.mirroredImages).toBe(0);
    expect(res.conflictSkipped).toBe(true);
    expect(res.updatedMarkdown).toBe("![fig](https://cdn.example.com/fig.png)");
    expect(attachmentUploads).toBe(0);
  });

  test("syncClipPage supports async mirror tracking, Daily append, lookup deduplication, image clip, selection clip, and ADE dispatch", async () => {
    const baseClipDoc = {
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
    let latestClipDoc = baseClipDoc;
    const backgroundPromises: Promise<void>[] = [];
    const syncPushOps: SyncPushRequest[] = [];
    const patchPayloads: Array<Record<string, unknown>> = [];
    const highlightPayloads: Array<Record<string, unknown>> = [];
    const createDocPayloads: Array<Record<string, unknown>> = [];
    const uploadedAttachments: Array<{ readonly id: string; readonly sha256: string; readonly documentId: string; readonly filename: string }> = [];

    const apiFetch: FetchLike = (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = init?.method ?? "GET";

      if (url.includes("/api/v1/clips/lookup") && method === "GET") {
        return Promise.resolve(
          jsonResponse({
            found: true,
            normalizedUrl: "https://example.com/post",
            document: latestClipDoc,
            comments: [],
            threadBindings: [],
          }),
        );
      }
      if (url.endsWith("/api/v1/sync/push") && method === "POST") {
        const bodyStr = typeof init?.body === "string" ? init.body : "{}";
        const req = JSON.parse(bodyStr) as SyncPushRequest;
        syncPushOps.push(req);
        const results = req.mutations.map((m) => {
          if (m.op.op === "object.upsert" && m.op.entityType === "document") {
            latestClipDoc = {
              ...baseClipDoc,
              id: m.op.entityId,
              title: m.op.payload.title ?? baseClipDoc.title,
              contentMarkdown: m.op.payload.contentMarkdown ?? "",
              sourceMeta: m.op.payload.sourceMeta ?? {},
              version: 1,
            };
            return {
              mutationId: m.mutationId,
              status: "applied" as const,
              canonicalEntityId: m.op.entityId,
              newVersion: 1,
              syncSeq: 10,
              entity: latestClipDoc,
            };
          }
          if (m.op.op === "prose.patch") {
            latestClipDoc = {
              ...latestClipDoc,
              id: m.op.documentId,
              contentMarkdown: m.op.contentMarkdown ?? latestClipDoc.contentMarkdown,
              version: m.op.baseVersion + 1,
            };
            patchPayloads.push({
              contentMarkdown: m.op.contentMarkdown,
              referencedAttachmentIds: m.op.referencedAttachmentIds,
            });
            return {
              mutationId: m.mutationId,
              status: "applied" as const,
              canonicalEntityId: m.op.documentId,
              newVersion: latestClipDoc.version,
              syncSeq: 11,
              entity: latestClipDoc,
            };
          }
          if (m.op.op === "daily.append") {
            dailyNodeCreated = true;
            return {
              mutationId: m.mutationId,
              status: "applied" as const,
              canonicalEntityId: "doc_daily",
              newVersion: 1,
              syncSeq: 12,
              entity: { ...baseClipDoc, id: "doc_daily", kind: "outline" },
            };
          }
          return {
            mutationId: m.mutationId,
            status: "applied" as const,
            canonicalEntityId: "doc_unknown",
          };
        });
        return Promise.resolve(
          jsonResponse({
            protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
            entityTypeManifestHash: "hash_v3",
            syncEpoch: "ep_1",
            serverCurrentSeq: 12,
            results,
          }),
        );
      }
      if (url.endsWith("/api/v1/documents") && method === "POST") {
        const bodyStr = typeof init?.body === "string" ? init.body : "{}";
        createDocPayloads.push(JSON.parse(bodyStr) as Record<string, unknown>);
        return Promise.resolve(jsonResponse({ document: baseClipDoc }, 201));
      }
      if (url.endsWith("/api/v1/attachments") && method === "POST") {
        const form = init?.body as FormData;
        const attId = readFormField(form, "id", `att_${uploadedAttachments.length + 1}`);
        const sha256 = readFormField(form, "sha256");
        const docId = readFormField(form, "documentId");
        const filename = readFormField(form, "filename", "file");
        uploadedAttachments.push({ id: attId, sha256, documentId: docId, filename });
        return Promise.resolve(
          jsonResponse(
            {
              attachment: {
                id: attId,
                workspaceId: "ws_1",
                documentId: docId,
                mimeType: filename.endsWith(".html") ? "text/html" : "image/png",
                byteSize: 4,
                sha256,
                storageKey: attId,
                filename,
                createdAt: "2026-11-24T00:00:00.000Z",
              },
              downloadUrl: `/api/v1/attachments/${attId}/download`,
            },
            201,
          ),
        );
      }
      if (url.includes("/api/v1/documents/") && method === "PATCH") {
        const bodyStr = typeof init?.body === "string" ? init.body : "{}";
        patchPayloads.push(JSON.parse(bodyStr) as Record<string, unknown>);
        return Promise.resolve(jsonResponse({ document: { ...latestClipDoc, version: latestClipDoc.version + 1 } }));
      }
      if (url.includes("/comments") && method === "POST") {
        const bodyStr = typeof init?.body === "string" ? init.body : "{}";
        highlightPayloads.push(JSON.parse(bodyStr) as Record<string, unknown>);
        return Promise.resolve(
          jsonResponse(
            {
              comment: {
                id: "cmt_1",
                workspaceId: "ws_1",
                spaceId: "spc_inbox",
                targetType: "document",
                targetId: latestClipDoc.id,
                parentId: null,
                anchorKind: "text_quote",
                anchor: {
                  quote: "Important quote",
                  prefixContext: "",
                  suffixContext: "",
                },
                color: "sky",
                bodyMarkdown: "Investigate",
                status: "open",
                trustTier: "owner_authored",
                authorType: "human",
                authorId: null,
                authorName: "",
                bindingId: null,
                wakeEventId: null,
                sentToAgentAt: null,
                resolvedAt: null,
                resolvedByType: null,
                version: 1,
                createdAt: "2026-11-24T00:00:00.000Z",
                updatedAt: "2026-11-24T00:00:00.000Z",
                deletedAt: null,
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
                spaceId: "spc_inbox",
                target: { entityType: "document", entityId: latestClipDoc.id },
                anchor: { nodeId: "nod_1", quote: "Important quote" },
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
    expect(isClientDeterministicId(ID_PREFIXES.document, asyncClip.document.id)).toBe(true);
    expect(asyncClip.mirrorPending).toBe(true);
    expect(backgroundPromises).toHaveLength(1);
    await Promise.all(backgroundPromises);
    expect(uploadedAttachments).toHaveLength(2);
    for (const att of uploadedAttachments) {
      expect(isClientDeterministicId(ID_PREFIXES.attachment, att.id)).toBe(true);
      expect(att.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(att.documentId).toBe(asyncClip.document.id);
    }
    const imgAtt = uploadedAttachments.find((a) => a.filename === "fig.png")!;
    expect(patchPayloads.some((p) =>
      typeof p.contentMarkdown === "string" &&
      p.contentMarkdown.includes(`/api/v1/attachments/${imgAtt.id}/download`),
    )).toBe(true);
    expect(patchPayloads.some((p) =>
      typeof p.sourceMeta === "object" &&
      p.sourceMeta !== null &&
      (p.sourceMeta as { mirroredImages?: number }).mirroredImages === 1,
    )).toBe(true);

    const dailyNode = await appendClipToDaily(client, {
      title: "Clipped Post",
      url: "https://example.com/post",
      date: "2026-11-24",
    });
    expect(isClientDeterministicId(ID_PREFIXES.outlineNode, dailyNode.id)).toBe(true);
    expect(dailyNodeCreated).toBe(true);

    const hlRes = await syncHighlightToInkade(client, {
      url: "https://example.com/post",
      anchor: { quote: "Important quote" },
      color: "sky",
      bodyMarkdown: "Investigate",
    });
    expect(hlRes.createdClip).toBe(false);
    expect(highlightPayloads[0]).toMatchObject({
      targetType: "document",
      anchorKind: "text_quote",
      anchor: { quote: "Important quote" },
      color: "sky",
      bodyMarkdown: "Investigate",
    });

    const imgRes = await saveImageClipToInkade(client, {
      imageUrl: "https://cdn.example.com/fig.png",
      pageUrl: "https://example.com/post",
      spaceId: asSpaceId("spc_inbox"),
      fetchFn: imageFetch,
    });
    expect(imgRes.uploaded).toBe(true);
    expect(isClientDeterministicId(ID_PREFIXES.document, imgRes.document.id)).toBe(true);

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
        uiSkinId: "linear",
        iconPackPreference: "lucide",
      });
      expect(saved.defaultAdeKind).toBe("claude-code");
      expect(saved.surfaceTheme).toBe("dark-dimmed");
      expect(saved.accentPreset).toBe("indigo");
      expect(saved.uiSkinId).toBe("linear");
      expect(saved.iconPackPreference).toBe("lucide");

      // Legacy or corrupted appearance values fall back safely while preserving valid host slugs
      store.set(
        "inkade:clipper:settings",
        JSON.stringify({
          defaultAdeKind: "cursor",
          surfaceTheme: "unknown-theme",
          accentPreset: "neon-pink",
          uiSkinId: "unknown-skin",
          iconPackPreference: "unknown-pack",
        }),
      );
      const loaded = await loadClipperSettings();
      expect(loaded.defaultAdeKind).toBe("cursor");
      expect(loaded.surfaceTheme).toBe("system");
      expect(loaded.accentPreset).toBe("mono");
      expect(loaded.uiSkinId).toBe("inkade");
      expect(loaded.iconPackPreference).toBe("auto");
    } finally {
      if (prevStorageDescriptor) {
        Object.defineProperty(globalThis, "localStorage", prevStorageDescriptor);
      } else {
        Reflect.deleteProperty(globalThis, "localStorage");
      }
    }
  });
});
