import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { clipperTemplateSchema } from "@inkade/core";
import { renderClipTemplate } from "@inkade/clipper-core/templates";
import { createTimeoutError, isTimeoutError, type FetchLike, type InkadeClient } from "@inkade/sdk";
import { jsonResponse, makeSampleArticle } from "../test-helpers/fixtures.ts";
import { installWebExtMock, type InstalledWebExtMock } from "../test-helpers/mock-webext.ts";
import {
  generateAiSummaryAndTags,
  isAiInterpreterReady,
  isAiProviderReady,
  resolveTemplateAiPrompts,
  runAiPrompt,
} from "./interpreter.ts";

const SAMPLE_ARTICLE = makeSampleArticle({
  title: "Designing Local-First Knowledge Tools",
  markdown:
    "# Designing Local-First Knowledge Tools\n\nCRDTs enable offline-first sync with predictable merges.",
  excerpt: "CRDTs enable offline-first sync",
  htmlSnapshot: "<article><h1>Designing Local-First Knowledge Tools</h1></article>",
  cleanHtml: "<article><h1>Designing Local-First Knowledge Tools</h1></article>",
  meta: {
    domain: "example.com",
    author: "Inkade Lab",
  },
});

function readFetchUrl(input: RequestInfo | URL): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.toString();
  return input.url;
}

function readFetchBody(init?: RequestInit): string {
  return typeof init?.body === "string" ? init.body : "{}";
}

describe("@inkade/clipper AI interpreter", () => {
  let webExt: InstalledWebExtMock;

  beforeEach(() => {
    webExt = installWebExtMock();
  });

  afterEach(() => {
    webExt.restore();
  });

  test("runAiPrompt supports OpenAI-compatible, Anthropic, and Gemini BYOK endpoints", async () => {
    const seen: Array<{ url: string; headers: Record<string, string>; body: unknown }> = [];

    const openaiFetch: FetchLike = (input, init) => {
      seen.push({
        url: readFetchUrl(input),
        headers: (init?.headers ?? {}) as Record<string, string>,
        body: JSON.parse(readFetchBody(init)),
      });
      return Promise.resolve(
        jsonResponse({ choices: [{ message: { content: "- Point A\n- Point B" } }] }),
      );
    };
    const openaiOut = await runAiPrompt(
      {
        enabled: true,
        kind: "openai-compatible",
        baseUrl: "https://api.example.ai/v1/",
        model: "gpt-4o-mini",
        apiKey: "sk-test-openai",
      },
      { prompt: "Summarize", article: SAMPLE_ARTICLE, fetchFn: openaiFetch },
    );
    expect(openaiOut).toBe("- Point A\n- Point B");
    expect(seen[0]?.url).toBe("https://api.example.ai/v1/chat/completions");
    expect(seen[0]?.headers.authorization).toBe("Bearer sk-test-openai");

    const anthropicFetch: FetchLike = (input, init) => {
      seen.push({
        url: readFetchUrl(input),
        headers: (init?.headers ?? {}) as Record<string, string>,
        body: JSON.parse(readFetchBody(init)),
      });
      return Promise.resolve(jsonResponse({ content: [{ type: "text", text: "Claude summary" }] }));
    };
    const claudeOut = await runAiPrompt(
      {
        enabled: true,
        kind: "anthropic",
        baseUrl: "https://api.anthropic.com",
        model: "claude-3-5-sonnet",
        apiKey: "ak-test",
      },
      { prompt: "Key points", article: SAMPLE_ARTICLE, fetchFn: anthropicFetch },
    );
    expect(claudeOut).toBe("Claude summary");
    expect(seen[1]?.url).toBe("https://api.anthropic.com/v1/messages");
    expect(seen[1]?.headers["x-api-key"]).toBe("ak-test");

    const geminiFetch: FetchLike = (input, init) => {
      seen.push({
        url: readFetchUrl(input),
        headers: (init?.headers ?? {}) as Record<string, string>,
        body: JSON.parse(readFetchBody(init)),
      });
      return Promise.resolve(
        jsonResponse({ candidates: [{ content: { parts: [{ text: "Gemini insights" }] } }] }),
      );
    };
    const geminiOut = await runAiPrompt(
      {
        enabled: true,
        kind: "gemini",
        baseUrl: "https://generativelanguage.googleapis.com/v1beta",
        model: "gemini-2.0-flash",
        apiKey: "gm-key",
      },
      { prompt: "Insights", article: SAMPLE_ARTICLE, fetchFn: geminiFetch },
    );
    expect(geminiOut).toBe("Gemini insights");
    expect(seen[2]?.url).toBe(
      "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=gm-key",
    );
  });

  test("resolveTemplateAiPrompts replaces prompt placeholders and generateAiSummaryAndTags parses JSON", async () => {
    const tpl = clipperTemplateSchema.parse({
      id: "tpl_ai",
      name: "AI Note",
      triggers: [],
      titleTemplate: "{{title}}",
      tagsTemplate: "clip",
      contentTemplate: `## Summary\n{{"Summarize in 2 bullets"}}\n\n{{content}}`,
    });
    const plan = renderClipTemplate(tpl, { article: SAMPLE_ARTICLE });
    expect(plan.pendingPrompts).toHaveLength(1);

    const stripped = await resolveTemplateAiPrompts(
      { enabled: false, kind: "openai-compatible", baseUrl: "", model: "gpt-4o-mini", apiKey: "" },
      SAMPLE_ARTICLE,
      plan,
    );
    expect(stripped.pendingPrompts).toHaveLength(0);
    expect(stripped.contentMarkdown).not.toContain("<!--inkade-ai-prompt");

    const resolved = await resolveTemplateAiPrompts(
      {
        enabled: true,
        kind: "openai-compatible",
        baseUrl: "https://api.openai.com/v1",
        model: "gpt-4o-mini",
        apiKey: "sk-key",
      },
      SAMPLE_ARTICLE,
      plan,
      () =>
        Promise.resolve(
          jsonResponse({ choices: [{ message: { content: "- Insight 1\n- Insight 2" } }] }),
        ),
    );
    expect(resolved.contentMarkdown).toContain("- Insight 1\n- Insight 2");
    expect(resolved.contentMarkdown).not.toContain("<!--inkade-ai-prompt");

    expect(
      isAiProviderReady({
        enabled: true,
        kind: "openai-compatible",
        baseUrl: "https://api.openai.com/v1",
        model: "gpt-4o-mini",
        apiKey: "sk-key",
      }),
    ).toBe(true);

    const enriched = await generateAiSummaryAndTags(
      {
        enabled: true,
        kind: "openai-compatible",
        baseUrl: "https://api.openai.com/v1",
        model: "gpt-4o-mini",
        apiKey: "sk-key",
      },
      SAMPLE_ARTICLE,
      () =>
        Promise.resolve(
          jsonResponse({
            choices: [
              {
                message: {
                  content:
                    '```json\n{"summary":"- CRDT summary","tags":["#local-first","crdt"]}\n```',
                },
              },
            ],
          }),
        ),
    );
    expect(enriched.summary).toBe("- CRDT summary");
    expect(enriched.tags).toEqual(["local-first", "crdt"]);
  });

  test("delegates AI prompts and enrichment to Inkade server gateway when connected without BYOK key", async () => {
    const disabledConfig = {
      enabled: false,
      kind: "openai-compatible" as const,
      baseUrl: "",
      model: "",
      apiKey: "",
    };
    const rewriteCalls: Array<{
      readonly action?: string | undefined;
      readonly prompt?: string | undefined;
      readonly docTitle?: string | undefined;
    }> = [];
    const mockAiClient: Pick<InkadeClient, "ai"> = {
      ai: {
        getSettings: () => Promise.reject(new Error("unused")),
        updateSettings: () => Promise.reject(new Error("unused")),
        testEmbedding: () => Promise.reject(new Error("unused")),
        askStream: () => Promise.reject(new Error("unused")),
        rewriteStream: (input) => {
          rewriteCalls.push({
            action: input.action,
            prompt: input.prompt,
            docTitle: input.docTitle,
          });
          if (input.prompt?.includes("Summarize the article")) {
            return Promise.resolve(
              '{"summary":"- Server gateway summary","tags":["server-ai","crdt"]}',
            );
          }
          return Promise.resolve("- Server gateway answer");
        },
      },
    };

    expect(isAiProviderReady(disabledConfig)).toBe(false);
    expect(isAiInterpreterReady(disabledConfig, { client: mockAiClient })).toBe(true);

    const directOut = await runAiPrompt(disabledConfig, {
      prompt: "Extract thesis",
      article: SAMPLE_ARTICLE,
      server: { client: mockAiClient },
    });
    expect(directOut).toBe("- Server gateway answer");

    const tpl = clipperTemplateSchema.parse({
      id: "tpl_server_ai",
      name: "Server AI Note",
      triggers: [],
      titleTemplate: "{{title}}",
      tagsTemplate: "clip",
      contentTemplate: `## Summary\n{{"Write a one-sentence takeaway"}}\n\n{{content}}`,
    });
    const plan = renderClipTemplate(tpl, { article: SAMPLE_ARTICLE });
    const resolved = await resolveTemplateAiPrompts(
      disabledConfig,
      SAMPLE_ARTICLE,
      plan,
      undefined,
      { client: mockAiClient },
    );
    expect(resolved.pendingPrompts).toHaveLength(0);
    expect(resolved.contentMarkdown).toContain("- Server gateway answer");

    const enriched = await generateAiSummaryAndTags(
      disabledConfig,
      SAMPLE_ARTICLE,
      undefined,
      { client: mockAiClient },
    );
    expect(enriched.summary).toBe("- Server gateway summary");
    expect(enriched.tags).toEqual(["server-ai", "crdt"]);

    expect(rewriteCalls).toHaveLength(3);
    expect(rewriteCalls[0]).toMatchObject({
      action: "custom",
      docTitle: SAMPLE_ARTICLE.title,
    });
    expect(rewriteCalls[0]?.prompt).toContain("Extract thesis");
    expect(rewriteCalls[1]).toMatchObject({
      action: "custom",
      docTitle: SAMPLE_ARTICLE.title,
    });
    expect(rewriteCalls[1]?.prompt).toContain("Write a one-sentence takeaway");
    expect(rewriteCalls[2]).toMatchObject({
      action: "custom",
      docTitle: SAMPLE_ARTICLE.title,
    });
    expect(rewriteCalls[2]?.prompt).toContain("Summarize the article");
  });

  test("runAiPrompt does not fall back to BYOK on server timeout and enforces deadline on BYOK body reads", async () => {
    const readyByok = {
      enabled: true,
      kind: "openai-compatible" as const,
      baseUrl: "https://api.example.ai/v1",
      model: "gpt-4o-mini",
      apiKey: "sk-test-byok",
    };
    let byokCalls = 0;
    const timeoutAiClient: Pick<InkadeClient, "ai"> = {
      ai: {
        getSettings: () => Promise.reject(new Error("unused")),
        updateSettings: () => Promise.reject(new Error("unused")),
        testEmbedding: () => Promise.reject(new Error("unused")),
        askStream: () => Promise.reject(new Error("unused")),
        rewriteStream: () => Promise.reject(createTimeoutError("server gateway timed out")),
      },
    };

    let serverTimeoutErr: unknown;
    try {
      await runAiPrompt(readyByok, {
        prompt: "Summarize",
        article: SAMPLE_ARTICLE,
        server: { client: timeoutAiClient },
        fetchFn: () => {
          byokCalls += 1;
          return Promise.resolve(
            jsonResponse({ choices: [{ message: { content: "should not run" } }] }),
          );
        },
        timeoutMs: 200,
      });
    } catch (err) {
      serverTimeoutErr = err;
    }
    expect(isTimeoutError(serverTimeoutErr)).toBe(true);
    expect(byokCalls).toBe(0);

    // Hanging res.json() body on 200 OK must time out within budget.
    const hangingJsonStart = Date.now();
    let hangingJsonErr: unknown;
    try {
      await runAiPrompt(readyByok, {
        prompt: "Summarize",
        article: SAMPLE_ARTICLE,
        timeoutMs: 80,
        fetchFn: () =>
          Promise.resolve({
            ok: true,
            status: 200,
            json: () => new Promise<never>(() => {}),
            text: () => Promise.resolve(""),
            body: null,
          } as unknown as Response),
      });
    } catch (err) {
      hangingJsonErr = err;
    }
    expect(isTimeoutError(hangingJsonErr)).toBe(true);
    expect(Date.now() - hangingJsonStart).toBeLessThan(500);

    // Hanging res.text() body on non-2xx must time out within budget.
    const hangingTextStart = Date.now();
    let hangingTextErr: unknown;
    try {
      await runAiPrompt(readyByok, {
        prompt: "Summarize",
        article: SAMPLE_ARTICLE,
        timeoutMs: 80,
        fetchFn: () =>
          Promise.resolve({
            ok: false,
            status: 502,
            json: () => Promise.resolve({}),
            text: () => new Promise<never>(() => {}),
            body: null,
          } as unknown as Response),
      });
    } catch (err) {
      hangingTextErr = err;
    }
    expect(isTimeoutError(hangingTextErr)).toBe(true);
    expect(Date.now() - hangingTextStart).toBeLessThan(500);
  });

  test("supports passwordless local Ollama OpenAI-compatible endpoints without Authorization header", async () => {
    const ollamaConfig = {
      enabled: true,
      kind: "openai-compatible" as const,
      baseUrl: "http://localhost:11434/v1",
      model: "llama3.2",
      apiKey: "",
    };
    expect(isAiProviderReady(ollamaConfig)).toBe(true);
    expect(
      isAiProviderReady({
        ...ollamaConfig,
        baseUrl: "https://api.openai.com/v1",
      }),
    ).toBe(false);

    let capturedHeaders: Record<string, string> = {};
    const out = await runAiPrompt(ollamaConfig, {
      prompt: "Summarize",
      article: SAMPLE_ARTICLE,
      fetchFn: (_input, init) => {
        capturedHeaders = (init?.headers ?? {}) as Record<string, string>;
        return Promise.resolve(jsonResponse({ choices: [{ message: { content: "OK" } }] }));
      },
    });
    expect(out).toBe("OK");
    expect(capturedHeaders.authorization).toBeUndefined();
  });
});
