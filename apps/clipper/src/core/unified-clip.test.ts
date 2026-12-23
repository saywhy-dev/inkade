import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  asDocumentId,
  asSpaceId,
  clipperTemplateSchema,
  ID_PREFIXES,
  isClientDeterministicId,
  SYNC_WIRE_PROTOCOL_VERSION,
  type SyncPushRequest,
} from "@inkade/core";
import { createInkadeClient, type FetchLike } from "@inkade/sdk";
import { AI_PROVIDER_REGISTRY } from "../shared/clipper-catalog.ts";
import { jsonResponse, makeSampleArticle } from "../test-helpers/fixtures.ts";
import { installWebExtMock, type InstalledWebExtMock } from "../test-helpers/mock-webext.ts";
import { testAiProviderConnection } from "./interpreter.ts";
import { probeLocalInkadeServers } from "./local-probe.ts";
import { executeUnifiedClip } from "./unified-clip.ts";

const SAMPLE_ARTICLE = makeSampleArticle({
  url: "https://github.com/inkade/inkade",
  title: "Inkade Knowledge Engine",
  markdown: "# Inkade\n\nBody text",
  excerpt: "Body text",
  htmlSnapshot: "<article><h1>Inkade</h1></article>",
  cleanHtml: "<article><h1>Inkade</h1></article>",
  meta: {
    domain: "github.com",
  },
});

describe("@inkade/clipper unified clip pipeline & discovery helpers", () => {
  let webExt: InstalledWebExtMock;

  beforeEach(() => {
    webExt = installWebExtMock();
  });

  afterEach(() => {
    webExt.restore();
  });

  test("executeUnifiedClip handles dedupe + tag preservation, metadata-only update, and daily-only templates via sync/push", async () => {
    const existingDoc = {
      id: "doc_existing",
      workspaceId: "ws_1",
      spaceId: "spc_inbox",
      kind: "clip" as const,
      title: "Inkade Knowledge Engine",
      slug: "inkade",
      dailyDate: null,
      contentMarkdown: "Custom edited notes in Inkade",
      contentText: "Custom edited notes in Inkade",
      excerpt: "Custom",
      tags: ["existing-tag"],
      sourceUrl: SAMPLE_ARTICLE.url,
      sourceMeta: {},
      properties: null,
      version: 2,
      pinned: false,
      unreadAgentUpdate: false,
      lastEditedByType: "human" as const,
      trashedAt: null,
      createdAt: "2026-11-24T00:00:00.000Z",
      updatedAt: "2026-11-24T00:00:00.000Z",
    };

    const patches: Array<Record<string, unknown>> = [];
    const createdDailyNodes: Array<{ readonly nodeId: string; readonly contentMarkdown: string; readonly partitionKey: string }> = [];

    const apiFetch: FetchLike = (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = init?.method ?? "GET";
      if (url.includes("/api/v1/clips/lookup") && method === "GET") {
        return Promise.resolve(
          jsonResponse({
            found: true,
            normalizedUrl: SAMPLE_ARTICLE.url,
            document: existingDoc,
            comments: [],
            threadBindings: [],
          }),
        );
      }
      if (url.endsWith("/api/v1/documents/doc_existing") && method === "PATCH") {
        const bodyStr = typeof init?.body === "string" ? init.body : "{}";
        const body = JSON.parse(bodyStr) as Record<string, unknown>;
        patches.push(body);
        return Promise.resolve(jsonResponse({ document: { ...existingDoc, ...body, version: 3 } }));
      }
      if (url.endsWith("/api/v1/sync/push") && method === "POST") {
        const bodyStr = typeof init?.body === "string" ? init.body : "{}";
        const req = JSON.parse(bodyStr) as SyncPushRequest;
        const results = req.mutations.map((mut) => {
          if (mut.op.op === "daily.append") {
            createdDailyNodes.push({
              nodeId: mut.op.nodeId,
              contentMarkdown: mut.op.input.contentMarkdown,
              partitionKey: mut.partitionKey,
            });
          }
          return {
            mutationId: mut.mutationId,
            status: "applied" as const,
            canonicalEntityId: "doc_daily",
            newVersion: 1,
            entity: { ...existingDoc, id: "doc_daily", kind: "outline" },
          };
        });
        return Promise.resolve(
          jsonResponse({
            protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
            entityTypeManifestHash: "hash_v3",
            syncEpoch: "ep_1",
            serverCurrentSeq: 2,
            results,
          }),
        );
      }
      return Promise.reject(new Error(`Unexpected API request: ${method} ${url}`));
    };

    const client = createInkadeClient({
      baseUrl: "http://127.0.0.1:3456",
      token: "ink_test",
      fetch: apiFetch,
    });

    const githubTpl = clipperTemplateSchema.parse({
      id: "tpl_gh",
      name: "GitHub",
      triggers: [{ type: "glob", pattern: "https://github.com/*/*" }],
      behavior: "create",
      titleTemplate: "{{title}}",
      tagsTemplate: "github",
      contentTemplate: "{{content}}",
      mirrorImages: false,
      saveHtmlSnapshot: false,
    });

    // 1. Metadata-only update skips overwriting contentMarkdown while merging existing tags
    const metaUpdate = await executeUnifiedClip(client, {
      extracted: SAMPLE_ARTICLE,
      dedupeByUrl: true,
      preserveExistingTags: true,
      updateMetadataOnly: true,
      templates: [githubTpl],
      tags: ["user-tag"],
      title: "Updated Metadata Title",
      spaceId: asSpaceId("spc_research"),
    });
    expect(metaUpdate.updatedExisting).toBe(true);
    expect(patches[0]?.title).toBe("Updated Metadata Title");
    expect(patches[0]?.spaceId).toBe("spc_research");
    expect(patches[0]?.contentMarkdown).toBeUndefined();
    expect(patches[0]?.tags).toEqual(["existing-tag", "user-tag", "github"]);

    // 2. Daily-only template pushes daily.append with deterministic nod_<ulid> via /api/v1/sync/push
    const dailyTpl = clipperTemplateSchema.parse({
      id: "tpl_daily",
      name: "Daily Only",
      triggers: [],
      behavior: "daily-only",
      titleTemplate: "{{title}}",
      contentTemplate: "{{content}}",
      dailyLineTemplate: "- Starred [{{title}}]({{url}})",
    });

    const dailyRes = await executeUnifiedClip(client, {
      extracted: SAMPLE_ARTICLE,
      templates: [dailyTpl],
      templateIdOverride: "tpl_daily",
    });
    expect(dailyRes.dailyOnly).toBe(true);
    expect(createdDailyNodes).toHaveLength(1);
    expect(isClientDeterministicId(ID_PREFIXES.outlineNode, createdDailyNodes[0]?.nodeId)).toBe(true);
    expect(createdDailyNodes[0]?.contentMarkdown).toBe(
      "- Starred [Inkade Knowledge Engine](https://github.com/inkade/inkade)",
    );
    expect(createdDailyNodes[0]?.partitionKey).toMatch(/^daily:\d{4}-\d{2}-\d{2}$/);
  });

  test("probeLocalInkadeServers and testAiProviderConnection resolve reachable endpoints", async () => {
    const probed = await probeLocalInkadeServers(
      (input: RequestInfo | URL) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        if (url.startsWith("http://127.0.0.1:3456/api/v1/health")) {
          return Promise.resolve(jsonResponse({ ok: true, service: "inkade-server", dialect: "sqlite" }));
        }
        return Promise.reject(new TypeError("ECONNREFUSED"));
      },
      ["http://127.0.0.1:4100", "http://127.0.0.1:3456"],
    );
    expect(probed?.serverUrl).toBe("http://127.0.0.1:3456");

    expect(AI_PROVIDER_REGISTRY.anthropic.defaultBaseUrl).toBe("https://api.anthropic.com");
    const aiCheck = await testAiProviderConnection(
      {
        enabled: true,
        kind: "openai-compatible",
        baseUrl: AI_PROVIDER_REGISTRY["openai-compatible"].defaultBaseUrl,
        model: AI_PROVIDER_REGISTRY["openai-compatible"].defaultModel,
        apiKey: "sk-test",
      },
      () => Promise.resolve(jsonResponse({ choices: [{ message: { content: "OK" } }] })),
    );
    expect(aiCheck.ok).toBe(true);
  });

  test("persists personalNote as an entity comment on both update-meta and server-ingest paths", async () => {
    const createdComments: Array<Record<string, unknown>> = [];
    const client = {
      documents: {
        get: (id: string) =>
          Promise.resolve({
            id,
            title: "Existing Doc",
            tags: [],
            contentMarkdown: "Original body",
            version: 2,
          }),
        update: (id: string, input: Record<string, unknown>) =>
          Promise.resolve({
            id,
            title: input.title ?? "Existing Doc",
            tags: input.tags ?? [],
            version: 2,
          }),
      },
      clips: {
        ingestUrl: (input: Record<string, unknown>) =>
          Promise.resolve({
            document: {
              id: "doc_ingested_note_1",
              title: input.title ?? "Ingested Doc",
              tags: input.tags ?? [],
              version: 1,
            },
            mirroredImages: 0,
          }),
      },
      comments: {
        create: (input: Record<string, unknown>) => {
          createdComments.push(input);
          return Promise.resolve({ id: `cmt_${createdComments.length}` });
        },
      },
    } as unknown as Parameters<typeof executeUnifiedClip>[0];

    await executeUnifiedClip(client, {
      extracted: SAMPLE_ARTICLE,
      existingDocumentId: asDocumentId("doc_existing_meta_1"),
      updateMetadataOnly: true,
      personalNote: "Follow up on section 3",
      tags: ["reading"],
    });
    await executeUnifiedClip(client, {
      extracted: SAMPLE_ARTICLE,
      mode: "server-ingest",
      personalNote: "Verify source benchmarks",
      tags: ["bench"],
    });

    expect(createdComments).toEqual([
      {
        targetType: "document",
        targetId: "doc_existing_meta_1",
        anchorKind: "entity",
        bodyMarkdown: "Follow up on section 3",
      },
      {
        targetType: "document",
        targetId: "doc_ingested_note_1",
        anchorKind: "entity",
        bodyMarkdown: "Verify source benchmarks",
      },
    ]);
  });

  test("server-ingest updateMetadataOnly updates existing doc without re-ingesting and retries after note failure without duplicating", async () => {
    let ingestCalls = 0;
    let updateCalls = 0;
    let commentAttempts = 0;
    const client = {
      documents: {
        update: (id: string, input: Record<string, unknown>) => {
          updateCalls += 1;
          return Promise.resolve({
            id,
            title: input.title ?? "Existing",
            tags: input.tags ?? [],
            version: 3,
          });
        },
        get: (id: string) =>
          Promise.resolve({
            id,
            title: "Ingested Once",
            tags: [],
            version: 1,
          }),
      },
      clips: {
        ingestUrl: () => {
          ingestCalls += 1;
          return Promise.resolve({
            document: {
              id: asDocumentId("doc_ingested_once_1"),
              title: "Ingested Once",
              tags: [],
              version: 1,
            },
            mirroredImages: 0,
          });
        },
      },
      comments: {
        create: () => {
          commentAttempts += 1;
          if (commentAttempts === 2) {
            return Promise.reject(new TypeError("Failed to fetch"));
          }
          return Promise.resolve({ id: `cmt_${commentAttempts}` });
        },
      },
    } as unknown as Parameters<typeof executeUnifiedClip>[0];

    // 1. server-ingest + updateMetadataOnly updates existing doc, never calls ingestUrl
    await executeUnifiedClip(client, {
      extracted: SAMPLE_ARTICLE,
      existingDocumentId: asDocumentId("doc_existing_srv_1"),
      updateMetadataOnly: true,
      mode: "server-ingest",
      personalNote: "Meta update note",
    });
    expect(updateCalls).toBe(1);
    expect(ingestCalls).toBe(0);

    // 2. server-ingest creates doc, note write fails -> offline queue captures ingestedDocumentId -> retry does not re-ingest
    const { withOfflineFallback } = await import("./offline-fallback.ts");
    const {
      retryOfflineQueueItem,
    } = await import("./offline-queue.ts");
    const { loadOfflineQueueItems } = await import("../shared/storage/offline-queue.ts");
    const { saveClipperSettingsForTests } = await import("../test-helpers/seed-connection.ts");
    await saveClipperSettingsForTests({ serverUrl: "http://127.0.0.1:3456", token: "ink_test" });

    const payload = {
      extracted: SAMPLE_ARTICLE,
      mode: "server-ingest" as const,
      personalNote: "Retryable note after ingest",
      tags: [],
    };
    let queued = false;
    await withOfflineFallback(
      async () => {
        await executeUnifiedClip(client, payload);
      },
      { kind: "clip-page", label: SAMPLE_ARTICLE.title, payload },
      () => {
        queued = true;
      },
      "queued",
    );
    expect(queued).toBe(true);
    expect(ingestCalls).toBe(1);

    const items = await loadOfflineQueueItems();
    expect(items).toHaveLength(1);
    const retryRes = await retryOfflineQueueItem(client, items[0]!.id, {
      confirmOutbound: {
        confirmedAt: "2026-12-22T12:00:00.000Z",
        recipient: "Inkade server URL fetcher",
        scopeSummary: "Retry personal note",
      },
    });
    expect(retryRes.synced).toBe(true);
    expect(ingestCalls).toBe(1);
    expect(commentAttempts).toBe(3);
  });
});
