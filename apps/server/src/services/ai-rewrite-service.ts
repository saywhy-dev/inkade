import {
  AI_PROVIDER_DEFAULTS,
  AI_PROVIDER_PRESETS,
  AI_REWRITE_ACTIONS,
  EMBEDDING_PROVIDER_DEFAULTS,
  EMBEDDING_PROVIDER_PRESETS,
  InkadeError,
  SUPPORTED_LOCALES,
  type AiProviderPreset,
  type AiRewriteAction,
  type AiRewriteStreamEvent,
  type AiRewriteStreamInput,
  type AiSettingsRecord,
  type UpdateAiSettingsInput,
} from "@inkade/core";
import type { InkadeDbKernel } from "@inkade/db";
import type { ExecutionContext } from "../application/execution-context.ts";
import { createAiSseTerminalTracker, streamAiModelText } from "../lib/ai-stream.ts";
import type { Principal } from "../types.ts";
import {
  createChatLanguageModel,
  isPrivateAiEndpointExplicitlyAllowed,
  validateAiEndpointUrl,
} from "./ai-provider-factory.ts";
import type { AuditService } from "./audit-service.ts";
import {
  applySafeFetchTransport,
  createPinnedFetchForTransport,
  createSafeFetchTransport,
  type SafeFetchTestTransport,
  type SafeFetchTransport,
} from "../lib/ssrf-fetch.ts";
import { SlidingWindowRateLimiter } from "../lib/rate-limiter.ts";
import {
  assertAdminPrincipal,
  assertNonEmptyWritePrincipal,
  getAllWorkspaceSpaces,
  loadAuthorizedActiveDocument,
  resolvePrincipalActorKey,
} from "./scope-guard.ts";

const DEFAULT_AI_REWRITE_RATE_LIMIT_MAX_PER_MIN = 30;
const DEFAULT_AI_REWRITE_RATE_LIMIT_WINDOW_MS = 60_000;
const MAX_REWRITE_CONTEXT_CHARS = 1200;
const READ_ONLY_LOOKUP_PROMPT_PREFIX = "[INKADE_LOOKUP_READ_ONLY]";

export interface AiRewritePreparedContext {
  readonly provider: AiProviderPreset;
  readonly baseUrl: string;
  readonly endpointUrl: string;
  readonly apiKey: string;
  readonly model: string;
  readonly temperature: number;
  readonly systemPrompt: string;
  readonly userPrompt: string;
}

export interface AiRewriteTestTransport extends SafeFetchTestTransport {
  readonly rateLimitMaxRequests?: number | undefined;
  readonly rateLimitWindowMs?: number | undefined;
  readonly now?: (() => number) | undefined;
}

const ACTION_INSTRUCTIONS: Record<AiRewriteAction, string> = {
  polish:
    "Polish and refine the selected text for clarity, grammar, flow, and tone while preserving the original meaning and Markdown structure.",
  concise:
    "Rewrite the selected text to be noticeably more concise and direct while keeping every key fact and Markdown structure intact.",
  expand:
    "Expand and elaborate on the selected text with clearer reasoning, useful supporting detail, and clean Markdown formatting.",
  translate:
    "Translate the selected text accurately and naturally. If the input is primarily Chinese, translate it to fluent English; otherwise translate it to natural Simplified Chinese, preserving Markdown formatting.",
  summarize:
    "Summarize the key points of the selected text crisply using clean Markdown (bullet points or a brief paragraph as appropriate).",
  custom:
    "Follow the user's instruction precisely to rewrite or transform the selected text while maintaining valid Markdown formatting.",
};

function buildRewritePrompts(input: AiRewriteStreamInput): {
  readonly systemPrompt: string;
  readonly userPrompt: string;
} {
  const rawPrompt = typeof input.prompt === "string" ? input.prompt.trim() : "";
  const resolvedAction =
    input.action === undefined ? AI_REWRITE_ACTIONS.byKey.Polish : input.action;
  const isReadOnlyLookup =
    resolvedAction === AI_REWRITE_ACTIONS.byKey.Custom &&
    rawPrompt.startsWith(READ_ONLY_LOOKUP_PROMPT_PREFIX);
  const effectivePrompt = isReadOnlyLookup
    ? rawPrompt.slice(READ_ONLY_LOOKUP_PROMPT_PREFIX.length).trim()
    : rawPrompt;

  const systemLines = isReadOnlyLookup
    ? [
        "You are a read-only inline lookup and glossary assistant inside Inkade.",
        "Explain the selected word, term, or short phrase concisely with: meaning/definition, brief context or background, and 1-2 short examples if helpful.",
        "Strictly read-only explanation: do NOT rewrite the document or pretend to edit it.",
      ]
    : [
        "You are an embedded writing and editing assistant inside Inkade.",
        "Return ONLY the rewritten Markdown text without preambles, wrappers, or meta commentary.",
        ACTION_INSTRUCTIONS[resolvedAction],
      ];
  if (input.targetLanguage === SUPPORTED_LOCALES.byKey.ZhCn) {
    systemLines.push("Output language: Simplified Chinese (zh-CN).");
  } else if (input.targetLanguage === SUPPORTED_LOCALES.byKey.EnUs) {
    systemLines.push("Output language: English (en-US).");
  }

  const userParts: string[] = [];
  if (input.docTitle?.trim()) {
    userParts.push(`Document title: ${input.docTitle.trim()}`);
  }
  if (effectivePrompt) {
    userParts.push(`Instruction: ${effectivePrompt}`);
  }
  const rawContext = input.contextMarkdown?.trim();
  if (rawContext && rawContext !== input.selectedText.trim()) {
    const excerpt = rawContext.slice(0, MAX_REWRITE_CONTEXT_CHARS);
    userParts.push(`Surrounding document context (for reference only):\n${excerpt}`);
  }
  userParts.push(
    isReadOnlyLookup
      ? `Selected term or phrase to explain (read-only):\n${input.selectedText}`
      : `Selected text to transform:\n${input.selectedText}`,
  );

  return {
    systemPrompt: systemLines.join("\n"),
    userPrompt: userParts.join("\n\n"),
  };
}

export class AiRewriteService {
  private readonly kernel: InkadeDbKernel;
  private readonly audit?: AuditService | undefined;
  private readonly transport: SafeFetchTransport;
  private readonly rewriteRateLimiter: SlidingWindowRateLimiter;

  constructor(
    kernel: InkadeDbKernel,
    audit?: AuditService,
    transport?: AiRewriteTestTransport,
  ) {
    this.kernel = kernel;
    this.audit = audit;
    this.transport = createSafeFetchTransport(transport);
    this.rewriteRateLimiter = new SlidingWindowRateLimiter({
      maxRequests: transport?.rateLimitMaxRequests ?? DEFAULT_AI_REWRITE_RATE_LIMIT_MAX_PER_MIN,
      windowMs: transport?.rateLimitWindowMs ?? DEFAULT_AI_REWRITE_RATE_LIMIT_WINDOW_MS,
      now: transport?.now,
      message: "AI rewrite rate limit exceeded. Please wait before retrying.",
    });
  }

  setRateLimitForTest(options: {
    readonly maxRequests?: number | undefined;
    readonly windowMs?: number | undefined;
    readonly now?: (() => number) | undefined;
  }): void {
    this.rewriteRateLimiter.configure(options);
  }

  setTestTransport(transport: AiRewriteTestTransport): void {
    applySafeFetchTransport(this.transport, transport);
  }

  private async validateBaseUrl(
    rawUrl: string,
    allowPrivateLoopback = false,
  ): Promise<string> {
    return validateAiEndpointUrl(rawUrl, {
      allowPrivateLoopback,
      resolveDns: this.transport.resolveDns,
      allowLocalForTest: this.transport.allowLocalForTest,
    });
  }

  async getSettings(principal: Principal): Promise<AiSettingsRecord> {
    const allSpaces = await getAllWorkspaceSpaces(
      this.kernel,
      principal.workspaceId,
    );
    assertAdminPrincipal(principal, allSpaces);
    return this.kernel.workspaceAuth.getAiSettings(principal.workspaceId);
  }

  async updateSettings(
    principal: Principal,
    input: UpdateAiSettingsInput,
    ctx?: ExecutionContext,
  ): Promise<AiSettingsRecord> {
    await this.prepareUpdateSettings(principal, input);
    return this.commitUpdateSettings(principal, input, ctx);
  }

  /**
   * Lock-free half of `PUT /ai/settings`: admin scope check plus DNS/SSRF validation of every
   * candidate base URL. It runs in `defineCommand.prepare`, so the pipeline never holds
   * `BEGIN IMMEDIATE` across the resolver lookups.
   */
  async prepareUpdateSettings(
    principal: Principal,
    input: UpdateAiSettingsInput,
  ): Promise<void> {
    const allSpaces = await getAllWorkspaceSpaces(
      this.kernel,
      principal.workspaceId,
    );
    assertAdminPrincipal(principal, allSpaces);

    const existing = await this.kernel.workspaceAuth.getAiSettingsSecret(principal.workspaceId);
    const nextProvider = input.provider ?? existing.provider;
    const providerChanged = input.provider !== undefined && input.provider !== existing.provider;
    const defaults = AI_PROVIDER_DEFAULTS[nextProvider];
    const nextEnabled = input.enabled ?? existing.enabled;
    const candidateBaseUrl =
      input.baseUrl !== undefined
        ? input.baseUrl.trim()
        : providerChanged && defaults.baseUrl
          ? defaults.baseUrl
          : existing.baseUrl;

    if (nextEnabled || input.baseUrl !== undefined || providerChanged) {
      await this.validateBaseUrl(candidateBaseUrl, nextProvider === AI_PROVIDER_PRESETS.byKey.Ollama);
    }

    const nextEmbProvider = input.embeddingProvider ?? existing.embeddingProvider;
    const embChanged =
      input.embeddingProvider !== undefined &&
      input.embeddingProvider !== existing.embeddingProvider;
    const embDefaults = EMBEDDING_PROVIDER_DEFAULTS[nextEmbProvider];
    const candidateEmbBaseUrl =
      input.embeddingBaseUrl !== undefined
        ? input.embeddingBaseUrl.trim()
        : embChanged
          ? embDefaults.baseUrl
          : existing.embeddingBaseUrl;

    if (nextEmbProvider !== EMBEDDING_PROVIDER_PRESETS.byKey.Local && candidateEmbBaseUrl.length > 0) {
      await this.validateBaseUrl(candidateEmbBaseUrl, nextEmbProvider === EMBEDDING_PROVIDER_PRESETS.byKey.Ollama);
    }
  }

  /** Short transactional half of `PUT /ai/settings`: one settings upsert plus its audit row. */
  async commitUpdateSettings(
    principal: Principal,
    input: UpdateAiSettingsInput,
    ctx?: ExecutionContext,
  ): Promise<AiSettingsRecord> {
    const allSpaces = await getAllWorkspaceSpaces(
      this.kernel,
      principal.workspaceId,
    );
    assertAdminPrincipal(principal, allSpaces);

    const updated = await this.kernel.workspaceAuth.upsertAiSettings(principal.workspaceId, input);
    await this.audit?.recordCapturedEvent(
      principal,
      {
        action: "ai.settings.update",
        resource: `ai_settings:${principal.workspaceId}`,
        spaceId: null,
        documentId: null,
        decision: "allowed",
        summary: `provider=${updated.provider}, model=${updated.model}, emb=${updated.embeddingProvider}:${updated.embeddingModel}, enabled=${updated.enabled}`,
        beforeRevisionId: null,
        afterRevisionId: null,
        diffPreview: null,
        reversible: false,
        irreversibleReason: null,
      },
      ctx,
    );
    return updated;
  }

  async prepareRewrite(
    principal: Principal,
    input: AiRewriteStreamInput,
  ): Promise<AiRewritePreparedContext> {
    assertNonEmptyWritePrincipal(principal, "execute AI rewrite");

    if (input.documentId) {
      await loadAuthorizedActiveDocument(
        this.kernel,
        principal,
        input.documentId,
        "read",
      );
    }

    const actorRateKey = `${principal.workspaceId}::${resolvePrincipalActorKey(principal)}`;
    this.rewriteRateLimiter.consume(actorRateKey);

    const settings = await this.kernel.workspaceAuth.getAiSettingsSecret(principal.workspaceId);
    if (!settings.enabled) {
      throw new InkadeError(
        "VALIDATION_ERROR",
        "AI rewrite gateway is disabled in workspace intelligence settings",
      );
    }
    if (settings.provider !== AI_PROVIDER_PRESETS.byKey.Ollama && !settings.apiKey.trim()) {
      throw new InkadeError(
        "VALIDATION_ERROR",
        "AI gateway API key is not configured in workspace intelligence settings",
      );
    }
    if (!settings.model.trim()) {
      throw new InkadeError("VALIDATION_ERROR", "AI gateway model is not configured");
    }

    const base = await this.validateBaseUrl(settings.baseUrl, settings.provider === AI_PROVIDER_PRESETS.byKey.Ollama);
    const endpointUrl =
      settings.provider === AI_PROVIDER_PRESETS.byKey.Anthropic
        ? base.endsWith("/messages")
          ? base
          : `${base}/messages`
        : base.endsWith("/chat/completions")
          ? base
          : `${base}/chat/completions`;
    const prompts = buildRewritePrompts(input);

    return {
      provider: settings.provider,
      baseUrl: base,
      endpointUrl,
      apiKey: settings.apiKey,
      model: settings.model.trim(),
      temperature: settings.temperature,
      systemPrompt: prompts.systemPrompt,
      userPrompt: prompts.userPrompt,
    };
  }

  async *streamPreparedRewrite(
    prepared: AiRewritePreparedContext,
    signal?: AbortSignal,
  ): AsyncGenerator<AiRewriteStreamEvent, void, void> {
    const sseTerminalTracker = createAiSseTerminalTracker();
    const model = createChatLanguageModel({
      provider: prepared.provider,
      baseUrl: prepared.baseUrl,
      model: prepared.model,
      apiKey: prepared.apiKey,
      fetchFn: sseTerminalTracker.wrapFetch(
        createPinnedFetchForTransport(this.transport, {
          allowPrivateLoopback: isPrivateAiEndpointExplicitlyAllowed(prepared.baseUrl),
          rejectRedirects: true,
        }),
      ),
    });

    for await (const event of streamAiModelText({
      model,
      system: prepared.systemPrompt,
      prompt: prepared.userPrompt,
      temperature: prepared.temperature,
      signal,
      sseTerminalTracker,
      knownSecrets: [prepared.apiKey],
    })) {
      if (event.type === "aborted") {
        return;
      }
      yield event;
    }
  }
}
