import { BUILTIN_CLIPPER_TEMPLATES, renderClipTemplate } from "@inkade/clipper-core/templates";
import { describe, expect, test } from "bun:test";
import { parseHTML } from "linkedom";
import {
  asTemplateId,
  asWorkspaceId,
  clipperTemplateSchema,
  type DocumentTemplate,
} from "@inkade/core";
import { createInkadeClient, type FetchLike } from "@inkade/sdk";
import { jsonResponse, makeSampleArticle } from "../../test-helpers/fixtures.ts";
import { pullTemplatesFromInkade, pushTemplatesToInkade } from "./cloud-sync.ts";

describe("@inkade/clipper template cloud sync & lookup safety", () => {
  test("meta: lookups are injection-safe and selector: matches are capped", () => {
    const manyTags = Array.from({ length: 150 }, (_, i) => `<span class="tag">tag-${i}</span>`).join("");
    const { document } = parseHTML(`
      <html>
        <head>
          <meta name="description" content="Meta description wins" />
          <meta property="og:title" content="OG title" />
        </head>
        <body>${manyTags}</body>
      </html>
    `);

    const article = makeSampleArticle({
      url: "https://example.com/meta",
      title: "Meta Safety",
      markdown: "Body",
      excerpt: "Summary",
      htmlSnapshot: "",
      cleanHtml: "",
    });

    const metaTpl = clipperTemplateSchema.parse({
      id: "tpl_meta_safety",
      name: "Meta Safety",
      // A `]` in the key used to be interpolated into the selector, throwing on the invalid CSS.
      tagsTemplate: "{{meta:description}}, {{meta:og:title}}, {{meta:a]}}",
    });
    const metaPlan = renderClipTemplate(metaTpl, { doc: document, article });
    expect(metaPlan.tags).toEqual(["Meta description wins", "OG title"]);

    const selectorTpl = clipperTemplateSchema.parse({
      id: "tpl_selector_cap",
      name: "Selector Cap",
      properties: [{ key: "tags", valueTemplate: "{{selector:.tag}}", type: "list" }],
    });
    const selectorPlan = renderClipTemplate(selectorTpl, { doc: document, article });
    const tags = selectorPlan.properties.tags as string[];
    expect(tags).toHaveLength(100);
    expect(tags[0]).toBe("tag-0");
    expect(tags[99]).toBe("tag-99");
  });

  test("pushTemplatesToInkade and pullTemplatesFromInkade round-trip ClipperTemplates through /api/v1/templates", async () => {
    const cloudStore: DocumentTemplate[] = [];
    const tplFetch: FetchLike = (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = init?.method ?? "GET";

      if (url.includes("/api/v1/templates") && method === "GET") {
        return Promise.resolve(jsonResponse({ templates: cloudStore }));
      }
      if (url.endsWith("/api/v1/templates") && method === "POST") {
        const bodyStr = typeof init?.body === "string" ? init.body : "{}";
        const body = JSON.parse(bodyStr) as {
          name: string;
          kind: "clip";
          description: string;
          contentMarkdown: string;
          isDefaultDaily: boolean;
        };
        const created: DocumentTemplate = {
          id: asTemplateId(`tpl_srv_${cloudStore.length + 1}`),
          workspaceId: asWorkspaceId("ws_1"),
          name: body.name,
          kind: body.kind,
          description: body.description,
          contentMarkdown: body.contentMarkdown,
          isDefaultDaily: body.isDefaultDaily,
          createdAt: "2026-11-24T00:00:00.000Z",
          updatedAt: "2026-11-24T00:00:00.000Z",
        };
        cloudStore.push(created);
        return Promise.resolve(jsonResponse({ template: created }, 201));
      }
      if (url.includes("/api/v1/templates/") && method === "PATCH") {
        const id = url.split("/").pop()!;
        const bodyStr = typeof init?.body === "string" ? init.body : "{}";
        const patch = JSON.parse(bodyStr) as Partial<DocumentTemplate>;
        const idx = cloudStore.findIndex((t) => t.id === id);
        cloudStore[idx] = { ...cloudStore[idx]!, ...patch };
        return Promise.resolve(jsonResponse({ template: cloudStore[idx] }));
      }
      return Promise.reject(new Error(`Unexpected call: ${method} ${url}`));
    };

    const client = createInkadeClient({
      baseUrl: "http://127.0.0.1:3456",
      token: "ink_test",
      fetch: tplFetch,
    });

    const pushed = await pushTemplatesToInkade(client, [BUILTIN_CLIPPER_TEMPLATES[2]!]);
    expect(pushed).toBe(1);
    expect(cloudStore).toHaveLength(1);

    // Push again updates existing record instead of duplicating
    const pushedAgain = await pushTemplatesToInkade(client, [BUILTIN_CLIPPER_TEMPLATES[2]!]);
    expect(pushedAgain).toBe(1);
    expect(cloudStore).toHaveLength(1);

    const pulled = await pullTemplatesFromInkade(client, []);
    expect(pulled).toHaveLength(1);
    expect(pulled[0]?.id).toBe("tpl_github_repo");
  });
});
