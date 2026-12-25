import type React from "react";
import { lazy } from "react";

const STALE_CHUNK_MESSAGE_RE =
  /failed to fetch dynamically imported module|importing a module script failed|error loading dynamically imported module|unable to preload css for|loading chunk [\w-]+ failed/i;

/**
 * Thrown when a lazy route chunk cannot be resolved after a server upgrade
 * (including when Vite's `__vitePreload` resolves to `undefined` because a
 * `vite:preloadError` listener called `event.preventDefault()`).
 */
export class StaleChunkLoadError extends Error {
  readonly code = "STALE_CHUNK_LOAD" as const;
  readonly exportName: string;

  constructor(exportName: string, cause?: unknown) {
    super(`Failed to load lazy view "${exportName}": deployed asset bundle has changed.`, {
      cause,
    });
    this.name = "StaleChunkLoadError";
    this.exportName = exportName;
  }
}

export function isStaleChunkError(error: unknown): boolean {
  if (error instanceof StaleChunkLoadError) return true;
  if (!(error instanceof Error)) return false;
  if (error.name === "StaleChunkLoadError") return true;
  if (typeof navigator !== "undefined" && navigator.onLine === false) return false;
  return STALE_CHUNK_MESSAGE_RE.test(error.message);
}

export function createLazyNamedLoader<
  TModule extends Record<string, unknown>,
  TKey extends keyof TModule,
>(
  importer: () => Promise<TModule>,
  exportName: TKey,
): {
  readonly get: () => React.LazyExoticComponent<
    TModule[TKey] extends React.ComponentType<infer P>
      ? React.ComponentType<P>
      : React.ComponentType<Record<string, never>>
  >;
  readonly reset: () => void;
} {
  type Comp = TModule[TKey] extends React.ComponentType<infer P>
    ? React.ComponentType<P>
    : React.ComponentType<Record<string, never>>;
  const load = async (): Promise<{ readonly default: Comp }> => {
    let mod: TModule | undefined;
    try {
      mod = await importer();
    } catch (error) {
      if (isStaleChunkError(error)) {
        throw new StaleChunkLoadError(String(exportName), error);
      }
      throw error;
    }
    if (!mod || typeof mod !== "object" || !(exportName in mod) || mod[exportName] === undefined) {
      if (typeof navigator !== "undefined" && navigator.onLine === false) {
        throw new Error(`Lazy view "${String(exportName)}" is unavailable while offline.`);
      }
      throw new StaleChunkLoadError(String(exportName));
    }
    return { default: mod[exportName] as Comp };
  };
  let current: React.LazyExoticComponent<Comp> = lazy(load);
  return {
    get: () => current,
    reset: () => {
      current = lazy(load);
    },
  };
}

export function lazyNamed<TModule extends Record<string, unknown>, TKey extends keyof TModule>(
  importer: () => Promise<TModule>,
  exportName: TKey,
): React.LazyExoticComponent<
  TModule[TKey] extends React.ComponentType<infer P>
    ? React.ComponentType<P>
    : React.ComponentType<Record<string, never>>
> {
  return createLazyNamedLoader(importer, exportName).get();
}
