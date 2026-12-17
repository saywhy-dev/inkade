import { lazyRouteComponent } from "@tanstack/react-router";
import { isStaleChunkError, StaleChunkLoadError } from "./lazy-named.ts";

/**
 * Wraps TanStack Router's native `lazyRouteComponent` so Vite's `vite:preloadError`
 * `preventDefault()` (which resolves failed dynamic imports to `undefined`) and stale-deploy
 * chunk 404s surface a typed `StaleChunkLoadError` instead of an opaque `TypeError`.
 */
export function lazyRouteNamed<
  TModule extends Record<string, unknown>,
  TKey extends keyof TModule,
>(importer: () => Promise<TModule>, exportName: TKey) {
  return lazyRouteComponent(async () => {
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
    return mod;
  }, exportName);
}
