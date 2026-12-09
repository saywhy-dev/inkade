import type { ClipperFetchLike, ExtractedArticle } from "@inkade/clipper-core/extractor";
import type { RenderedClipPlan } from "@inkade/clipper-core/templates";
import { normalizeBaseUrl, stripTagPrefix } from "@inkade/core";
import { createInkadeClient, type InkadeClient } from "@inkade/sdk";
import { AI_PROVIDER_REGISTRY } from "../shared/clipper-catalog.ts";
import type { ClipperAiProviderConfig } from "../shared/storage/types.ts";

const MAX_CONTEXT_CHARS = 14_000;

export interface ClipperAiServerConnection {
  readonly client?: Pick<InkadeClient, "ai"> | undefined;
  readonly serverUrl?: string | undefined;
  readonly token?: string | undefined;
  readonly fetchFn?: ClipperFetchLike | undefined;
}

const DEFAULT_DISABLED_AI_CONFIG: ClipperAiProviderConfig = {
  enabled: false,
  kind: "openai-compatible",
  baseUrl: "",
  model: "",
  apiKey: "",
};

export function isAiProviderReady(config: ClipperAiProviderConfig): boolean {
  return Boolean(config.enabled && config.apiKey.trim() && config.model.trim());
}

export function hasServerAiConnection(server?: ClipperAiServerConnection): boolean {
  return Boolean(
    server?.client || (server?.serverUrl?.trim() && server?.token?.trim()),
  );
}

export function isAiInterpreterReady(
  config: ClipperAiProviderConfig,
  server?: ClipperAiServerConnection,
): boolean {
  return hasServerAiConnection(server) || isAiProviderReady(config);
}

export async function testAiProviderConnection(
  config: ClipperAiProviderConfig,
  fetchFn?: ClipperFetchLike,
): Promise<{ readonly ok: true; readonly reply: string }> {
  const reply = await runAiPrompt(config, {
    prompt: "Reply with a short confirmation word: OK",
    article: {
      title: "Connection Check",
      url: "https://inkade.local/health",
      markdown: "Connectivity check.",
    },
    fetchFn,
  });
  return { ok: true, reply };
}

function defaultFetch(): ClipperFetchLike {
  return (input, init) => fetch(input, init);
}

function buildArticleContextText(article: Pick<ExtractedArticle, "title" | "url" | "markdown">): string {
  const truncated =
    article.markdown.length > MAX_CONTEXT_CHARS
      ? `${article.markdown.slice(0, MAX_CONTEXT_CHARS)}\n\n...(truncated)`
      : article.markdown;
  return `Title: ${article.title}\nURL: ${article.url}\n\n${truncated}`;
}

async function runServerAiPrompt(
  server: ClipperAiServerConnection,
  input: {
    readonly prompt: string;
    readonly article: Pick<ExtractedArticle, "title" | "url" | "markdown">;
    readonly systemPrompt?: string | undefined;
    readonly fetchFn?: ClipperFetchLike | undefined;
  },
): Promise<string> {
  const fetchImpl = server.fetchFn ?? input.fetchFn;
  const client =
    server.client ??
    createInkadeClient({
      baseUrl: server.serverUrl!.trim(),
      token: server.token!.trim(),
      ...(fetchImpl ? { fetch: fetchImpl } : {}),
    });
  const instructionParts = [input.systemPrompt?.trim(), input.prompt.trim()].filter(Boolean);
  const fullText = await client.ai.rewriteStream({
    action: "custom",
    prompt: instructionParts.join("\n\n").slice(0, 4000),
    docTitle: input.article.title.slice(0, 500),
    selectedText: buildArticleContextText(input.article),
  });
  const trimmed = fullText.trim();
  if (!trimmed) {
    throw new Error("Empty response from Inkade AI gateway");
  }
  return trimmed;
}

export async function runAiPrompt(
  config: ClipperAiProviderConfig,
  input: {
    readonly prompt: string;
    readonly article: Pick<ExtractedArticle, "title" | "url" | "markdown">;
    readonly systemPrompt?: string | undefined;
    readonly fetchFn?: ClipperFetchLike | undefined;
    readonly server?: ClipperAiServerConnection | undefined;
  },
): Promise<string> {
  if (hasServerAiConnection(input.server)) {
    try {
      return await runServerAiPrompt(input.server!, input);
    } catch (serverErr) {
      if (!isAiProviderReady(config)) {
        throw serverErr;
      }
    }
  }
  if (!config.apiKey.trim()) {
    throw new Error("Missing BYOK AI API key");
  }
  const fetchFn = input.fetchFn ?? defaultFetch();
  const baseUrl = normalizeBaseUrl(config.baseUrl);
  const systemText =
    input.systemPrompt?.trim() ||
    "You are a concise, accurate research assistant embedded in Inkade Web Clipper. Output clean Markdown.";
  const userText = `${buildArticleContextText(input.article)}\n\nTask:\n${input.prompt.trim()}`;

  const spec = AI_PROVIDER_REGISTRY[config.kind];
  const { endpoint, init } = spec.buildRequest({
    baseUrl,
    model: config.model.trim(),
    apiKey: config.apiKey.trim(),
    systemText,
    userText,
  });
  const res = await fetchFn(endpoint, init);
  if (!res.ok) {
    throw new Error(`${spec.displayName} API HTTP ${res.status}: ${await res.text()}`);
  }
  const text = spec.extractText(await res.json());
  if (!text) {
    throw new Error(`Empty response from ${spec.displayName} API`);
  }
  return text;
}

/**
 * Resolves any deferred `{{"..."}}` prompt placeholders produced by `renderClipTemplate`.
 * When BYOK AI is disabled or unconfigured, strips unresolved placeholders cleanly.
 */
export async function resolveTemplateAiPrompts(
  config: ClipperAiProviderConfig | undefined,
  article: Pick<ExtractedArticle, "title" | "url" | "markdown">,
  plan: RenderedClipPlan,
  fetchFn?: ClipperFetchLike,
  server?: ClipperAiServerConnection,
): Promise<RenderedClipPlan> {
  if (plan.pendingPrompts.length === 0) {
    return plan;
  }

  const effectiveConfig = config ?? DEFAULT_DISABLED_AI_CONFIG;
  let updatedContent = plan.contentMarkdown;
  if (!isAiInterpreterReady(effectiveConfig, server)) {
    for (const item of plan.pendingPrompts) {
      updatedContent = updatedContent.split(item.placeholder).join("");
    }
    return {
      ...plan,
      contentMarkdown: updatedContent.replace(/\n{3,}/g, "\n\n").trim(),
      pendingPrompts: [],
    };
  }

  for (const item of plan.pendingPrompts) {
    try {
      const answer = await runAiPrompt(effectiveConfig, {
        prompt: item.prompt,
        article,
        fetchFn,
        server,
      });
      updatedContent = updatedContent.split(item.placeholder).join(answer.trim());
    } catch {
      updatedContent = updatedContent.split(item.placeholder).join("");
    }
  }

  return {
    ...plan,
    contentMarkdown: updatedContent.replace(/\n{3,}/g, "\n\n").trim(),
    pendingPrompts: [],
  };
}

function parseJsonSummaryPayload(raw: string): { summary: string; tags: string[] } | null {
  const cleaned = raw
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start === -1 || end <= start) return null;
  try {
    const parsed = JSON.parse(cleaned.slice(start, end + 1)) as {
      readonly summary?: unknown;
      readonly tags?: unknown;
    };
    const summary = typeof parsed.summary === "string" ? parsed.summary.trim() : "";
    const tags = Array.isArray(parsed.tags)
      ? parsed.tags
          .filter((t): t is string => typeof t === "string")
          .map((t) => stripTagPrefix(t))
          .filter(Boolean)
          .slice(0, 6)
      : [];
    if (!summary && tags.length === 0) return null;
    return { summary, tags };
  } catch {
    // intentional-fallback: best-effort lookup failed; absence is a valid fallback
    return null;
  }
}

export async function generateAiSummaryAndTags(
  config: ClipperAiProviderConfig,
  article: Pick<ExtractedArticle, "title" | "url" | "markdown">,
  fetchFn?: ClipperFetchLike,
  server?: ClipperAiServerConnection,
): Promise<{ readonly summary: string; readonly tags: string[] }> {
  if (!isAiInterpreterReady(config, server)) {
    throw new Error("AI Interpreter is not enabled or configured");
  }

  const raw = await runAiPrompt(config, {
    prompt:
      'Summarize the article into 3 concise bullet points in the article language and suggest 3-5 lowercase topic tags without # prefix. Respond strictly in JSON: {"summary":"- ...\\n- ...\\n- ...","tags":["tag1","tag2"]}.',
    article,
    fetchFn,
    server,
  });

  const parsed = parseJsonSummaryPayload(raw);
  if (parsed) return parsed;
  return {
    summary: raw.trim(),
    tags: [],
  };
}
