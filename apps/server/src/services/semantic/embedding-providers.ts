import {
  buildEmbeddingModelKey,
  DEFAULT_LOCAL_EMBEDDING_DIMENSIONS,
  EMBEDDING_PROVIDER_DEFAULTS,
  EMBEDDING_PROVIDER_PRESETS,
  InkadeError,
  type EmbeddingProviderPreset,
  type TestEmbeddingInput,
  type TestEmbeddingResult,
  type WorkspaceId,
} from "@inkade/core";
import type { EmbeddingModel } from "ai";
import { loadAiModule } from "../../lib/ai-runtime.ts";
import { computeLocalTextEmbedding } from "../../lib/rag.ts";
import { createPinnedFetchForTransport } from "../../lib/ssrf-fetch.ts";
import { redactErrorForLogging, redactSensitiveSecrets } from "../../lib/redact-secrets.ts";
import type { ServerLogger } from "../../logger.ts";
import {
  createAiSdkEmbeddingModel,
  createDefaultAiFetch,
  isPrivateAiEndpointExplicitlyAllowed,
  validateAiEndpointUrl,
} from "../ai-provider-factory.ts";
import type {
  AiSettingsReader,
  EmbeddingFetchFn,
  EmbeddingProvider,
  SemanticRuntimeTransport,
} from "./types.ts";

/** Provider budget for a single embedding round-trip (remote providers can stall). */
const DEFAULT_EMBEDDING_REQUEST_TIMEOUT_MS = 30_000;

function resolveEmbeddingRequestTimeoutMs(
  env: Readonly<Record<string, string | undefined>> = process.env,
): number {
  const parsed = Number((env.INKADE_EMBEDDING_REQUEST_TIMEOUT_MS ?? "").trim());
  if (!Number.isFinite(parsed) || parsed <= 0) return DEFAULT_EMBEDDING_REQUEST_TIMEOUT_MS;
  return Math.floor(parsed);
}

/** Connectivity probes fail fast so the settings dialog never hangs. */
const EMBEDDING_CONNECTIVITY_TIMEOUT_MS = 20_000;

export class LocalEmbeddingProvider implements EmbeddingProvider {
  readonly providerName = "local" as const;
  readonly model = "local-ngram-128";

  embed(text: string): Promise<readonly number[]> {
    return Promise.resolve(computeLocalTextEmbedding(text, DEFAULT_LOCAL_EMBEDDING_DIMENSIONS));
  }

  async embedMany(texts: readonly string[]): Promise<readonly (readonly number[])[]> {
    const out: number[][] = [];
    const YIELD_BATCH_SIZE = 16;
    for (let i = 0; i < texts.length; i += 1) {
      out.push(computeLocalTextEmbedding(texts[i] ?? "", DEFAULT_LOCAL_EMBEDDING_DIMENSIONS));
      if ((i + 1) % YIELD_BATCH_SIZE === 0 && i + 1 < texts.length) {
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
      }
    }
    return out;
  }
}

type RemoteEmbeddingProviderPreset = Exclude<EmbeddingProviderPreset, "local">;

class VercelAiSdkEmbeddingProvider implements EmbeddingProvider {
  readonly providerName: RemoteEmbeddingProviderPreset;
  readonly model: string;
  readonly knownSecrets: readonly string[];
  private readonly sdkModel: EmbeddingModel;

  constructor(options: {
    readonly providerName: RemoteEmbeddingProviderPreset;
    readonly model: string;
    readonly sdkModel: EmbeddingModel;
    readonly knownSecrets?: readonly string[] | undefined;
  }) {
    this.providerName = options.providerName;
    this.model = options.model;
    this.sdkModel = options.sdkModel;
    this.knownSecrets = options.knownSecrets ?? [];
  }

  async embed(text: string): Promise<readonly number[]> {
    const { embed: aiEmbed } = await loadAiModule();
    const res = await aiEmbed({
      model: this.sdkModel,
      value: text,
      maxRetries: 0,
      // A stalled provider must never hang a request or a background indexing job forever.
      abortSignal: AbortSignal.timeout(resolveEmbeddingRequestTimeoutMs()),
    });
    if (!Array.isArray(res.embedding) || res.embedding.length === 0) {
      throw new Error(`${this.providerName} embedding response missing vector`);
    }
    return res.embedding;
  }

  async embedMany(texts: readonly string[]): Promise<readonly (readonly number[])[]> {
    if (texts.length === 0) return [];
    const { embedMany: aiEmbedMany } = await loadAiModule();
    const res = await aiEmbedMany({
      model: this.sdkModel,
      values: [...texts],
      maxRetries: 0,
      abortSignal: AbortSignal.timeout(resolveEmbeddingRequestTimeoutMs()),
    });
    return res.embeddings;
  }
}

export function createEmbeddingProviderFromEnv(
  fetchFn?: EmbeddingFetchFn,
): EmbeddingProvider {
  const providerRaw = (process.env.INKADE_EMBEDDING_PROVIDER ?? "local").trim().toLowerCase();

  if (providerRaw === "openai" || providerRaw === "openai-compatible") {
    const apiKey = (process.env.INKADE_EMBEDDING_API_KEY ?? "").trim();
    const baseUrl = (
      process.env.INKADE_EMBEDDING_BASE_URL ?? "https://api.openai.com/v1"
    ).trim();
    const model = (process.env.INKADE_EMBEDDING_MODEL ?? "text-embedding-3-small").trim();
    if (apiKey || process.env.INKADE_EMBEDDING_BASE_URL) {
      const preset = providerRaw === "openai" ? "openai" : "openai-compatible";
      return new VercelAiSdkEmbeddingProvider({
        providerName: preset,
        model,
        knownSecrets: apiKey ? [apiKey] : [],
        sdkModel: createAiSdkEmbeddingModel({
          provider: preset,
          baseUrl,
          model,
          apiKey,
          fetchFn: fetchFn ?? createDefaultAiFetch(baseUrl),
        }),
      });
    }
  }

  if (providerRaw === "ollama") {
    const baseUrl = (process.env.INKADE_EMBEDDING_BASE_URL ?? "http://127.0.0.1:11434").trim();
    const model = (process.env.INKADE_EMBEDDING_MODEL ?? "nomic-embed-text").trim();
    return new VercelAiSdkEmbeddingProvider({
      providerName: EMBEDDING_PROVIDER_PRESETS.byKey.Ollama,
      model,
      sdkModel: createAiSdkEmbeddingModel({
        provider: EMBEDDING_PROVIDER_PRESETS.byKey.Ollama,
        baseUrl,
        model,
        apiKey: "",
        fetchFn: fetchFn ?? createDefaultAiFetch(baseUrl),
      }),
    });
  }

  return new LocalEmbeddingProvider();
}

export async function resolveActiveEmbedder(params: {
  readonly workspaceId: WorkspaceId;
  readonly workspaceAuth: AiSettingsReader;
  readonly injectedProvider: EmbeddingProvider | undefined;
  readonly envFallbackProvider: EmbeddingProvider;
  readonly fallbackProvider: LocalEmbeddingProvider;
  readonly transport: SemanticRuntimeTransport;
  readonly logger?: ServerLogger | undefined;
}): Promise<EmbeddingProvider> {
  if (params.injectedProvider) {
    return params.injectedProvider;
  }

  const settings = await params.workspaceAuth.getAiSettingsSecret(params.workspaceId);
  if (settings.embeddingProvider === EMBEDDING_PROVIDER_PRESETS.byKey.Local) {
    if ((process.env.INKADE_EMBEDDING_PROVIDER ?? "local").trim().toLowerCase() !== "local") {
      return params.envFallbackProvider;
    }
    return params.fallbackProvider;
  }

  const preset = settings.embeddingProvider;
  const defaults = EMBEDDING_PROVIDER_DEFAULTS[preset];
  const baseUrl = settings.embeddingBaseUrl.trim() || defaults.baseUrl;
  const model = settings.embeddingModel.trim() || defaults.model;
  const apiKey = settings.embeddingApiKey.trim() || settings.apiKey.trim();

  if (!baseUrl) {
    return params.fallbackProvider;
  }
  if ((preset === EMBEDDING_PROVIDER_PRESETS.byKey.Openai || preset === EMBEDDING_PROVIDER_PRESETS.byKey.OpenaiCompatible) && !apiKey) {
    return params.fallbackProvider;
  }

  try {
    const validated = await validateAiEndpointUrl(baseUrl, {
      allowPrivateLoopback: preset === EMBEDDING_PROVIDER_PRESETS.byKey.Ollama,
      resolveDns: params.transport.resolveDns,
      allowLocalForTest: params.transport.allowLocalForTest,
    });
    return new VercelAiSdkEmbeddingProvider({
      providerName: preset,
      model,
      knownSecrets: apiKey ? [apiKey] : [],
      sdkModel: createAiSdkEmbeddingModel({
        provider: preset,
        baseUrl: validated,
        model,
        apiKey,
        fetchFn: createPinnedFetchForTransport(params.transport, {
          allowPrivateLoopback: isPrivateAiEndpointExplicitlyAllowed(validated),
          rejectRedirects: true,
        }),
      }),
    });
  } catch (err) {
    params.logger?.warn(
      {
        error: redactErrorForLogging(err, [apiKey]),
        workspaceId: params.workspaceId,
        preset,
      },
      "Invalid embedding endpoint; falling back to local",
    );
    return params.fallbackProvider;
  }
}

export async function embedTextsWithFallback(params: {
  readonly embedder: EmbeddingProvider;
  readonly fallbackProvider: LocalEmbeddingProvider;
  readonly texts: readonly string[];
  readonly logger?: ServerLogger | undefined;
}): Promise<{
  readonly vectors: readonly (readonly number[])[];
  readonly provider: string;
  readonly model: string;
  readonly modelKey: string;
}> {
  const { embedder, fallbackProvider, texts, logger } = params;
  if (texts.length === 0) {
    return {
      vectors: [],
      provider: embedder.providerName,
      model: embedder.model,
      modelKey: buildEmbeddingModelKey(embedder.providerName, embedder.model),
    };
  }

  try {
    const vectors = embedder.embedMany
      ? await embedder.embedMany(texts)
      : await Promise.all(texts.map((text) => embedder.embed(text)));
    const firstLen = vectors[0]?.length ?? 0;
    if (vectors.length !== texts.length || firstLen === 0) {
      throw new Error("Embedding batch dimension mismatch");
    }
    return {
      vectors,
      provider: embedder.providerName,
      model: embedder.model,
      modelKey: buildEmbeddingModelKey(embedder.providerName, embedder.model),
    };
  } catch (err) {
    if (embedder.providerName !== EMBEDDING_PROVIDER_PRESETS.byKey.Local) {
      logger?.warn(
        { error: redactErrorForLogging(err, embedder.knownSecrets), model: embedder.model },
        "Embedding provider failed, falling back to local-ngram-128",
      );
    }
    const vectors = await fallbackProvider.embedMany(texts);
    return {
      vectors,
      provider: fallbackProvider.providerName,
      model: fallbackProvider.model,
      modelKey: buildEmbeddingModelKey(fallbackProvider.providerName, fallbackProvider.model),
    };
  }
}

export async function testEmbeddingConnectionConfig(params: {
  readonly workspaceId: WorkspaceId;
  readonly workspaceAuth: AiSettingsReader;
  readonly fallbackProvider: LocalEmbeddingProvider;
  readonly transport: SemanticRuntimeTransport;
  readonly input: TestEmbeddingInput;
}): Promise<TestEmbeddingResult> {
  const settings = await params.workspaceAuth.getAiSettingsSecret(params.workspaceId);
  const preset: EmbeddingProviderPreset = params.input.embeddingProvider ?? settings.embeddingProvider;
  const defaults = EMBEDDING_PROVIDER_DEFAULTS[preset];
  const model = (params.input.embeddingModel ?? settings.embeddingModel ?? "").trim() || defaults.model;
  const modelKey = buildEmbeddingModelKey(preset, model);
  const start = performance.now();

  if (preset === EMBEDDING_PROVIDER_PRESETS.byKey.Local) {
    const vec = await params.fallbackProvider.embed("inkade embedding connectivity check");
    return {
      ok: true,
      provider: EMBEDDING_PROVIDER_PRESETS.byKey.Local,
      model: params.fallbackProvider.model,
      modelKey: buildEmbeddingModelKey("local", params.fallbackProvider.model),
      dimensions: vec.length,
      latencyMs: Math.max(1, Math.round(performance.now() - start)),
    };
  }

  const baseUrl =
    (params.input.embeddingBaseUrl ?? settings.embeddingBaseUrl ?? "").trim() || defaults.baseUrl;
  const apiKey =
    (params.input.embeddingApiKey ?? "").trim() ||
    settings.embeddingApiKey.trim() ||
    settings.apiKey.trim();

  const validatedBase = await validateAiEndpointUrl(baseUrl, {
    allowPrivateLoopback: preset === EMBEDDING_PROVIDER_PRESETS.byKey.Ollama,
    resolveDns: params.transport.resolveDns,
    allowLocalForTest: params.transport.allowLocalForTest,
  });

  if ((preset === EMBEDDING_PROVIDER_PRESETS.byKey.Openai || preset === EMBEDDING_PROVIDER_PRESETS.byKey.OpenaiCompatible) && !apiKey) {
    throw new InkadeError(
      "VALIDATION_ERROR",
      "Embedding API key is required for OpenAI / OpenAI-compatible provider",
    );
  }

  const sdkModel = createAiSdkEmbeddingModel({
    provider: preset,
    baseUrl: validatedBase,
    model,
    apiKey,
    fetchFn: createPinnedFetchForTransport(params.transport, {
      allowPrivateLoopback: isPrivateAiEndpointExplicitlyAllowed(validatedBase),
      rejectRedirects: true,
    }),
  });

  try {
    const { embed: aiEmbed } = await loadAiModule();
    const res = await aiEmbed({
      model: sdkModel,
      value: "inkade connectivity check",
      maxRetries: 0,
      abortSignal: AbortSignal.timeout(EMBEDDING_CONNECTIVITY_TIMEOUT_MS),
    });
    return {
      // intentional-fallback: best-effort operation failed; return structured fallback result
      ok: true,
      provider: preset,
      model,
      modelKey,
      dimensions: res.embedding.length,
      latencyMs: Math.max(1, Math.round(performance.now() - start)),
    };
  } catch (err) {
    return {
      ok: false,
      provider: preset,
      model,
      modelKey,
      dimensions: 0,
      latencyMs: Math.max(1, Math.round(performance.now() - start)),
      message: redactSensitiveSecrets(
        err instanceof Error ? err.message : "Embedding connection failed",
        [apiKey],
      ),
    };
  }
}
