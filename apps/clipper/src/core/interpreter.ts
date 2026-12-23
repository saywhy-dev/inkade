import type { ClipperFetchLike, ExtractedArticle } from "@inkade/clipper-core/extractor";
import type { RenderedClipPlan } from "@inkade/clipper-core/templates";
import { ignoreExpectedError, isPlainRecord, normalizeBaseUrl, stripTagPrefix, AI_REWRITE_ACTIONS } from "@inkade/core/pure";
import {
  composeSignalWithDeadline,
  createAbortError,
  createInkadeClient,
  createTimeoutError,
  isTimeoutError,
  type ComposedDeadlineSignal,
  type InkadeClient,
} from "@inkade/sdk";
import {
  AI_PROVIDER_REGISTRY,
  isLocalOpenAiCompatibleEndpoint,
} from "../shared/clipper-catalog.ts";
import type { ClipperAiProviderConfig } from "../shared/storage/types.ts";

const MAX_CONTEXT_CHARS = 14_000;
const DEFAULT_INTERPRETER_REQUEST_TIMEOUT_MS = 30_000;
const DEFAULT_TEMPLATE_PROMPTS_TIMEOUT_MS = 60_000;

export interface AiInterpreterRequestOptions {
  readonly signal?: AbortSignal | undefined;
  readonly timeoutMs?: number | undefined;
}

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
  return Boolean(
    config.enabled &&
      config.model.trim() &&
      (config.apiKey.trim() || isLocalOpenAiCompatibleEndpoint(config.kind, config.baseUrl)),
  );
}

function hasServerAiConnection(server?: ClipperAiServerConnection): boolean {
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
  options?: AiInterpreterRequestOptions,
): Promise<{ readonly ok: true; readonly reply: string }> {
  const reply = await runAiPrompt(config, {
    prompt: "Reply with a short confirmation word: OK",
    article: {
      title: "Connection Check",
      url: "https://inkade.local/health",
      markdown: "Connectivity check.",
    },
    fetchFn,
    signal: options?.signal,
    timeoutMs: options?.timeoutMs,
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
    readonly signal?: AbortSignal | undefined;
    readonly timeoutMs?: number | undefined;
  },
): Promise<string> {
  const timeoutMs = input.timeoutMs ?? DEFAULT_INTERPRETER_REQUEST_TIMEOUT_MS;
  const composed = composeSignalWithDeadline(input.signal, timeoutMs, {
    message: `AI gateway request timed out after ${timeoutMs}ms`,
  });
  try {
    const fetchImpl = server.fetchFn ?? input.fetchFn;
    const client =
      server.client ??
      createInkadeClient({
        baseUrl: server.serverUrl!.trim(),
        token: server.token!.trim(),
        requestTimeoutMs: timeoutMs,
        ...(fetchImpl ? { fetch: fetchImpl } : {}),
      });
    const instructionParts = [input.systemPrompt?.trim(), input.prompt.trim()].filter(Boolean);
    const fullText = await client.ai.rewriteStream(
      {
        action: AI_REWRITE_ACTIONS.byKey.Custom,
        prompt: instructionParts.join("\n\n").slice(0, 4000),
        docTitle: input.article.title.slice(0, 500),
        selectedText: buildArticleContextText(input.article),
      },
      { signal: composed.signal },
    );
    const trimmed = fullText.trim();
    if (!trimmed) {
      throw new Error("Empty response from Inkade AI gateway");
    }
    return trimmed;
  } finally {
    composed.cleanup();
  }
}

function raceWithInterpreterDeadline<T>(
  operation: Promise<T>,
  composed: ComposedDeadlineSignal,
  fallbackMessage: string,
  onAbort?: () => void,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const detach = (): void => {
      composed.signal.removeEventListener("abort", onAbortListener);
    };
    const resolveReason = (): Error => {
      if (composed.didTimeout()) {
        return composed.getTimeoutError() ?? createTimeoutError(fallbackMessage);
      }
      const reason: unknown = composed.signal.reason;
      return reason instanceof Error ? reason : createAbortError("AI request aborted");
    };
    const onAbortListener = (): void => {
      if (settled) return;
      settled = true;
      detach();
      onAbort?.();
      reject(resolveReason());
    };
    if (composed.signal.aborted) {
      void operation.then(undefined, () => undefined);
      onAbortListener();
      return;
    }
    composed.signal.addEventListener("abort", onAbortListener, { once: true });
    operation.then(
      (value) => {
        if (settled) return;
        settled = true;
        detach();
        resolve(value);
      },
      (err: unknown) => {
        if (settled) return;
        settled = true;
        detach();
        if (composed.didTimeout() && !isTimeoutError(err)) {
          reject(composed.getTimeoutError() ?? createTimeoutError(fallbackMessage));
          return;
        }
        reject(err instanceof Error ? err : new Error(String(err)));
      },
    );
  });
}

function cancelResponseBodyQuietly(response: Response): void {
  void response.body?.cancel().then(undefined, () => undefined);
}

export async function runAiPrompt(
  config: ClipperAiProviderConfig,
  input: {
    readonly prompt: string;
    readonly article: Pick<ExtractedArticle, "title" | "url" | "markdown">;
    readonly systemPrompt?: string | undefined;
    readonly fetchFn?: ClipperFetchLike | undefined;
    readonly server?: ClipperAiServerConnection | undefined;
    readonly signal?: AbortSignal | undefined;
    readonly timeoutMs?: number | undefined;
  },
): Promise<string> {
  const timeoutMs = input.timeoutMs ?? DEFAULT_INTERPRETER_REQUEST_TIMEOUT_MS;
  const deadlineAt = Date.now() + timeoutMs;
  const remainingMs = (): number => Math.max(0, deadlineAt - Date.now());

  if (hasServerAiConnection(input.server)) {
    try {
      return await runServerAiPrompt(input.server!, { ...input, timeoutMs: remainingMs() });
    } catch (serverErr) {
      if (
        input.signal?.aborted ||
        isTimeoutError(serverErr) ||
        remainingMs() <= 0 ||
        !isAiProviderReady(config)
      ) {
        throw serverErr;
      }
    }
  }
  if (!config.apiKey.trim() && !isLocalOpenAiCompatibleEndpoint(config.kind, config.baseUrl)) {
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
  const byokTimeoutMs = remainingMs();
  const timeoutMessage = `${spec.displayName} API request timed out after ${timeoutMs}ms`;
  if (byokTimeoutMs <= 0) {
    throw createTimeoutError(timeoutMessage);
  }
  const composed = composeSignalWithDeadline(input.signal, byokTimeoutMs, {
    message: timeoutMessage,
  });
  try {
    const res = await raceWithInterpreterDeadline(
      fetchFn(endpoint, { ...init, signal: composed.signal }),
      composed,
      timeoutMessage,
    );
    if (!res.ok) {
      const errorText = await raceWithInterpreterDeadline(
        res.text(),
        composed,
        timeoutMessage,
        () => cancelResponseBodyQuietly(res),
      );
      throw new Error(`${spec.displayName} API HTTP ${res.status}: ${errorText}`);
    }
    const bodyJson: unknown = await raceWithInterpreterDeadline(
      res.json(),
      composed,
      timeoutMessage,
      () => cancelResponseBodyQuietly(res),
    );
    const text = spec.extractText(bodyJson);
    if (!text) {
      throw new Error(`Empty response from ${spec.displayName} API`);
    }
    return text;
  } finally {
    composed.cleanup();
  }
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
  options?: AiInterpreterRequestOptions,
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

  const totalTimeoutMs = options?.timeoutMs ?? DEFAULT_TEMPLATE_PROMPTS_TIMEOUT_MS;
  const deadlineAt = Date.now() + totalTimeoutMs;
  const composed = composeSignalWithDeadline(options?.signal, totalTimeoutMs, {
    message: `Template AI prompt resolution timed out after ${totalTimeoutMs}ms`,
  });
  try {
    for (const item of plan.pendingPrompts) {
      const remainingMs = Math.max(0, deadlineAt - Date.now());
      if (composed.signal.aborted || remainingMs <= 0) {
        updatedContent = updatedContent.split(item.placeholder).join("");
        continue;
      }
      try {
        const answer = await runAiPrompt(effectiveConfig, {
          prompt: item.prompt,
          article,
          fetchFn,
          server,
          signal: composed.signal,
          timeoutMs: Math.min(DEFAULT_INTERPRETER_REQUEST_TIMEOUT_MS, remainingMs),
        });
        updatedContent = updatedContent.split(item.placeholder).join(answer.trim());
      } catch {
        updatedContent = updatedContent.split(item.placeholder).join("");
      }
    }
  } finally {
    composed.cleanup();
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
    const parsed: unknown = JSON.parse(cleaned.slice(start, end + 1));
    if (!isPlainRecord(parsed)) return null;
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
  } catch (err) {
    ignoreExpectedError(err, "parse_invalid");
    return null;
  }
}

export async function generateAiSummaryAndTags(
  config: ClipperAiProviderConfig,
  article: Pick<ExtractedArticle, "title" | "url" | "markdown">,
  fetchFn?: ClipperFetchLike,
  server?: ClipperAiServerConnection,
  options?: AiInterpreterRequestOptions,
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
    signal: options?.signal,
    timeoutMs: options?.timeoutMs,
  });

  const parsed = parseJsonSummaryPayload(raw);
  if (parsed) return parsed;
  return {
    summary: raw.trim(),
    tags: [],
  };
}
