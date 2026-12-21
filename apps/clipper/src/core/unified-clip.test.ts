import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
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
});
