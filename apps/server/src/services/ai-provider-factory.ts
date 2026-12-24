import {
  AI_PROVIDER_PRESETS,
  EMBEDDING_PROVIDER_PRESETS,
  INKADE_ERROR_CODES,
  InkadeError,
  isPlainRecord,
  type AiProviderPreset,
  type EmbeddingProviderPreset,
} from "@inkade/core";
import type { EmbeddingModel, LanguageModel } from "ai";
import ipaddr from "ipaddr.js";
import {
  loadAnthropicProviderModule,
  loadOpenAiCompatibleProviderModule,
  loadOpenAiProviderModule,
} from "../lib/ai-runtime.ts";
import {
  assertNoCloudMetadataAddress,
  assertSafeExternalUrl,
  cleanIpLiteral,
  createPinnedFetchForTransport,
  createSafeFetchTransport,
  type DnsResolver,
  type FetchFn,
} from "../lib/ssrf-fetch.ts";
import { redactSensitiveSecrets } from "../lib/redact-secrets.ts";

export interface AiSdkTransportConfig {
  readonly fetchFn: FetchFn;
  readonly resolveDns: DnsResolver;
  readonly allowLocalForTest: boolean;
}

const TRUE_ENV_VALUES = new Set(["1", "true", "yes", "on"]);
const PRIVATE_ENDPOINT_ALLOWLIST_ENV_NAMES = [
  "INKADE_OLLAMA_ALLOWLIST",
  "INKADE_PRIVATE_AI_ALLOWLIST",
] as const;

export interface PrivateAiEndpointPolicy {
  readonly allowAll: boolean;
  readonly allowedOrigins: ReadonlySet<string>;
}

function normalizeEndpointOrigin(raw: string): string | null {
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

/**
 * Operator-controlled private AI egress policy. Tenant-writable AI settings can never opt
 * themselves into loopback/RFC1918 access; only environment configuration can.
 */
function readPrivateAiEndpointPolicy(): PrivateAiEndpointPolicy {
  const allowAll = TRUE_ENV_VALUES.has(
    (process.env.INKADE_ALLOW_PRIVATE_AI_ENDPOINTS ?? "").trim().toLowerCase(),
  );
  const allowedOrigins = new Set<string>();
  for (const envName of PRIVATE_ENDPOINT_ALLOWLIST_ENV_NAMES) {
    for (const entry of (process.env[envName] ?? "").split(/[\s,]+/)) {
      const origin = normalizeEndpointOrigin(entry);
      if (origin) allowedOrigins.add(origin);
    }
  }
  return { allowAll, allowedOrigins };
}

/**
 * Returns whether the operator explicitly opted this exact `scheme://host:port` origin into
 * private/loopback AI egress. Used both by URL validation and by the pinned-IP fetch adapter.
 */
export function isPrivateAiEndpointExplicitlyAllowed(rawUrl: string): boolean {
  const policy = readPrivateAiEndpointPolicy();
  if (policy.allowAll) return true;
  try {
    return policy.allowedOrigins.has(new URL(rawUrl.trim()).origin);
  } catch {
    return false;
  }
}

/**
 * Validates an AI / Embedding endpoint URL against SSRF rules.
 *
 * Private/loopback/LAN AI gateways are fail-closed by default, regardless of the provider
 * preset. Operators may explicitly opt in via `INKADE_ALLOW_PRIVATE_AI_ENDPOINTS=true` or an
 * exact `scheme://host:port` entry in `INKADE_PRIVATE_AI_ALLOWLIST` / `INKADE_OLLAMA_ALLOWLIST`.
 * Cloud metadata addresses remain blocked even under a blanket opt-in.
 */
export async function validateAiEndpointUrl(
  rawUrl: string,
  options: {
    readonly allowPrivateLoopback?: boolean | undefined;
    readonly resolveDns: DnsResolver;
    readonly allowLocalForTest: boolean;
  },
): Promise<string> {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    throw new InkadeError("VALIDATION_ERROR", "AI base URL must not be empty");
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    // An unparseable base URL is a caller validation error, not a network failure;
    // normalize it to VALIDATION_ERROR so the API layer returns a stable 400 contract.
    throw new InkadeError("VALIDATION_ERROR", "Invalid AI base URL");
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new InkadeError("FORBIDDEN", "Only HTTP and HTTPS AI gateway URLs are permitted");
  }
  if (parsed.username || parsed.password) {
    throw new InkadeError("FORBIDDEN", "AI base URL must not contain embedded credentials");
  }

  if (options.allowLocalForTest) {
    return parsed.toString().replace(/\/+$/, "");
  }

  try {
    const safeUrl = await assertSafeExternalUrl(trimmed, options.resolveDns);
    return safeUrl.toString().replace(/\/+$/, "");
  } catch (err) {
    if (!isPrivateAiEndpointExplicitlyAllowed(trimmed)) throw err;
    if (
      !(err instanceof InkadeError) ||
      (err.code !== INKADE_ERROR_CODES.byKey.Forbidden &&
        err.code !== INKADE_ERROR_CODES.byKey.ValidationError)
    ) {
      throw err;
    }
  }

  // The operator explicitly allowlisted this origin. Keep blocking cloud metadata and
  // non-gateway reserved ranges, but permit the configured private/loopback gateway.
  const host = cleanIpLiteral(parsed.hostname.toLowerCase());
  assertNoCloudMetadataAddress(host, "AI host");
  if (!ipaddr.isValid(host)) {
    try {
      for (const address of await options.resolveDns(host)) {
        assertNoCloudMetadataAddress(address, "AI host");
      }
    } catch (err) {
      if (err instanceof InkadeError) throw err;
      // Let an allowlisted non-metadata LAN hostname fail at connection time if DNS is offline.
    }
  }
  return parsed.toString().replace(/\/+$/, "");
}

function normalizeOpenAiV1BaseUrl(baseUrl: string): string {
  const clean = baseUrl.replace(/\/+$/, "");
  return clean.endsWith("/chat/completions")
    ? clean.slice(0, -"/chat/completions".length)
    : clean;
}

/**
 * Default transport for direct AI SDK factory calls (no service-owned transport). Using the
 * pinned transport keeps abort teardown on our own socket instead of an opaque global fetch.
 */
export function createDefaultAiFetch(baseUrl: string): FetchFn {
  return createPinnedFetchForTransport(createSafeFetchTransport(), {
    allowPrivateLoopback: isPrivateAiEndpointExplicitlyAllowed(baseUrl),
    rejectRedirects: true,
  });
}

type LanguageModelV4Object = Extract<LanguageModel, { readonly specificationVersion: "v4" }>;
type EmbeddingModelV4Object = Extract<EmbeddingModel, { readonly specificationVersion: "v4" }>;

export function createChatLanguageModel(options: {
  readonly provider: AiProviderPreset;
  readonly baseUrl: string;
  readonly model: string;
  readonly apiKey: string;
  readonly fetchFn?: FetchFn | undefined;
}): LanguageModel {
  const cleanBase = normalizeOpenAiV1BaseUrl(options.baseUrl);
  const customFetch = (options.fetchFn ?? createDefaultAiFetch(cleanBase)) as unknown as typeof fetch;
  let modelPromise: Promise<LanguageModelV4Object> | null = null;

  const getModel = (): Promise<LanguageModelV4Object> => {
    if (modelPromise !== null) return modelPromise;
    const next = (async (): Promise<LanguageModelV4Object> => {
      if (options.provider === AI_PROVIDER_PRESETS.byKey.Anthropic) {
        const { createAnthropic } = await loadAnthropicProviderModule();
        const anthropic = createAnthropic({
          baseURL: cleanBase || "https://api.anthropic.com/v1",
          apiKey: options.apiKey,
          fetch: customFetch,
        });
        return anthropic(options.model);
      }
      // Use OpenAI-compatible Chat Completions across OpenAI / DeepSeek / Ollama / Custom
      // so every gateway targets `${baseURL}/chat/completions` consistently.
      const { createOpenAICompatible } = await loadOpenAiCompatibleProviderModule();
      const compat = createOpenAICompatible({
        name: options.provider,
        baseURL: cleanBase,
        apiKey: options.apiKey || (options.provider === AI_PROVIDER_PRESETS.byKey.Ollama ? "ollama" : ""),
        fetch: customFetch,
      });
      return compat.chatModel(options.model);
    })().catch((err: unknown) => {
      if (modelPromise === next) modelPromise = null;
      throw err;
    });
    modelPromise = next;
    return next;
  };

  return {
    specificationVersion: "v4",
    provider:
      options.provider === AI_PROVIDER_PRESETS.byKey.Anthropic
        ? "anthropic.messages"
        : `${options.provider}.chat`,
    modelId: options.model,
    get supportedUrls() {
      return getModel().then((model) => model.supportedUrls);
    },
    doGenerate: (callOptions) => getModel().then((model) => model.doGenerate(callOptions)),
    doStream: (callOptions) => getModel().then((model) => model.doStream(callOptions)),
  };
}

const MAX_INPUT_BYTES_PER_CALL_SYM = Symbol.for("vercel.ai.embeddingModel.maxInputBytesPerCall");

export function createAiSdkEmbeddingModel(options: {
  readonly provider: Exclude<EmbeddingProviderPreset, "local">;
  readonly baseUrl: string;
  readonly model: string;
  readonly apiKey: string;
  readonly fetchFn?: FetchFn | undefined;
}): EmbeddingModel {
  const cleanBase = options.baseUrl.replace(/\/+$/, "");
  const customFetch = (options.fetchFn ?? createDefaultAiFetch(cleanBase)) as unknown as typeof fetch;
  let modelPromise: Promise<EmbeddingModelV4Object> | null = null;

  const getModel = (): Promise<EmbeddingModelV4Object> => {
    if (modelPromise !== null) return modelPromise;
    const next = (async (): Promise<EmbeddingModelV4Object> => {
      if (options.provider === EMBEDDING_PROVIDER_PRESETS.byKey.Openai) {
        const { createOpenAI } = await loadOpenAiProviderModule();
        const openai = createOpenAI({
          baseURL: cleanBase || "https://api.openai.com/v1",
          apiKey: options.apiKey,
          fetch: customFetch,
        });
        return openai.embeddingModel(options.model);
      }

      const resolvedBase =
        options.provider === EMBEDDING_PROVIDER_PRESETS.byKey.Ollama
          ? cleanBase.endsWith("/v1")
            ? cleanBase
            : `${cleanBase || "http://127.0.0.1:11434"}/v1`
          : cleanBase;

      const { createOpenAICompatible } = await loadOpenAiCompatibleProviderModule();
      const compat = createOpenAICompatible({
        name: options.provider,
        baseURL: resolvedBase,
        apiKey: options.apiKey || (options.provider === EMBEDDING_PROVIDER_PRESETS.byKey.Ollama ? "ollama" : ""),
        fetch: customFetch,
      });
      return compat.embeddingModel(options.model);
    })().catch((err: unknown) => {
      if (modelPromise === next) modelPromise = null;
      throw err;
    });
    modelPromise = next;
    return next;
  };

  const wrapper: EmbeddingModelV4Object = {
    specificationVersion: "v4",
    provider: `${options.provider}.embedding`,
    modelId: options.model,
    get maxEmbeddingsPerCall() {
      return getModel().then((model) => model.maxEmbeddingsPerCall);
    },
    get supportsParallelCalls() {
      return getModel().then((model) => model.supportsParallelCalls);
    },
    doEmbed: (callOptions) => getModel().then((model) => model.doEmbed(callOptions)),
  };
  Object.defineProperty(wrapper, MAX_INPUT_BYTES_PER_CALL_SYM, {
    enumerable: false,
    configurable: true,
    get: (): Promise<number | undefined> =>
      getModel().then((model) => {
        const value: unknown = Reflect.get(model, MAX_INPUT_BYTES_PER_CALL_SYM);
        return typeof value === "number" ? value : undefined;
      }),
  });
  return wrapper;
}

/**
 * Extracts a concise human-readable error message from Vercel AI SDK / upstream provider errors.
 */
export function extractUpstreamErrorMessage(
  err: unknown,
  fallback = "Failed to reach AI provider",
  knownSecrets: readonly string[] = [],
): string {
  let message = fallback;
  if (err && typeof err === "object") {
    const rec = err as { responseBody?: string; message?: string };
    if (typeof rec.responseBody === "string" && rec.responseBody.trim()) {
      try {
        const parsed: unknown = JSON.parse(rec.responseBody);
        if (isPlainRecord(parsed)) {
          if (isPlainRecord(parsed.error) && typeof parsed.error.message === "string" && parsed.error.message) {
            message = parsed.error.message;
          } else if (typeof parsed.message === "string" && parsed.message) {
            message = parsed.message;
          }
        }
      } catch {
        // intentional-fallback: provider error bodies are not guaranteed to be JSON. Keep the
        // `message`/fallback below so diagnostics stay useful without leaking response bytes.
      }
    }
    if (message === fallback && typeof rec.message === "string" && rec.message.trim()) {
      message = rec.message;
    }
  } else if (err instanceof Error) {
    message = err.message;
  } else if (typeof err === "string" && err.trim()) {
    message = err;
  }
  return redactSensitiveSecrets(message, knownSecrets);
}

/**
 * OpenAI-compatible gateways occasionally close `[DONE]` cleanly right after deltas without a trailing `finish_reason` frame.
 */
export function isStreamEndedWithoutFinishReason(err: unknown): boolean {
  const msg = extractUpstreamErrorMessage(err, "");
  return msg.includes("ended without a finish reason");
}
