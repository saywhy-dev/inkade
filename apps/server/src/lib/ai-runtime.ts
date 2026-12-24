/**
 * Centralized lazy dynamic loaders for Vercel AI SDK packages.
 *
 * Keeping all `ai` and `@ai-sdk/*` value imports behind cached dynamic `import()` promises avoids
 * paying SDK parse/init memory at server startup when no AI feature has been invoked yet.
 */
export type AiModule = typeof import("ai");
export type OpenAiProviderModule = typeof import("@ai-sdk/openai");
export type AnthropicProviderModule = typeof import("@ai-sdk/anthropic");
export type OpenAiCompatibleProviderModule = typeof import("@ai-sdk/openai-compatible");

/**
 * Caches the in-flight or resolved promise from a loader factory. A rejection clears the cache so
 * later calls can retry while concurrent callers of the failing attempt share the same error.
 */
export function createCachedModuleLoader<T>(factory: () => Promise<T>): () => Promise<T> {
  let pending: Promise<T> | null = null;
  return () => {
    if (pending !== null) return pending;
    const next = factory().catch((err: unknown) => {
      if (pending === next) pending = null;
      throw err;
    });
    pending = next;
    return next;
  };
}

export const loadAiModule = createCachedModuleLoader<AiModule>(() => import("ai"));

export const loadOpenAiProviderModule = createCachedModuleLoader<OpenAiProviderModule>(
  () => import("@ai-sdk/openai"),
);

export const loadAnthropicProviderModule = createCachedModuleLoader<AnthropicProviderModule>(
  () => import("@ai-sdk/anthropic"),
);

export const loadOpenAiCompatibleProviderModule =
  createCachedModuleLoader<OpenAiCompatibleProviderModule>(
    () => import("@ai-sdk/openai-compatible"),
  );
