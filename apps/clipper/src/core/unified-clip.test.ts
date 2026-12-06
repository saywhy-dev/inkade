import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { asSpaceId, clipperTemplateSchema } from "@inkade/core";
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

  test("executeUnifiedClip handles dedupe + tag preservation, metadata-only update, and daily-only templates", async () => {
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
    const createdDailyNodes: string[] = [];

    const apiFetch: FetchLike = (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = init?.method ?? "GET";
      if (url.includes("/api/v1/clips/lookup") && method === "GET") {
        return Promise.resolve(
          jsonResponse({
            found: true,
            normalizedUrl: SAMPLE_ARTICLE.url,
            document: existingDoc,
            highlights: [],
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
      if (url.includes("/api/v1/documents/daily/") && method === "GET") {
        return Promise.resolve(
          jsonResponse({
            document: { ...existingDoc, id: "doc_daily", kind: "outline" },
            nodes: [],
            created: false,
          }),
        );
      }
      if (url.endsWith("/api/v1/outline-nodes") && method === "POST") {
        const bodyStr = typeof init?.body === "string" ? init.body : "{}";
        const body = JSON.parse(bodyStr) as { contentMarkdown: string };
        createdDailyNodes.push(body.contentMarkdown);
        return Promise.resolve(
          jsonResponse(
            {
              node: {
                id: "nod_1",
                documentId: "doc_daily",
                parentNodeId: null,
                orderKey: "a0",
                contentMarkdown: body.contentMarkdown,
                contentText: body.contentMarkdown,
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

    // 2. Daily-only template posts directly to Daily outline without document PATCH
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
    expect(createdDailyNodes).toEqual(["- Starred [Inkade Knowledge Engine](https://github.com/inkade/inkade)"]);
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
