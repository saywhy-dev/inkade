import { withBasePath } from "./base-path.ts";

const PREWARM_MANIFEST_PATH = "/prewarm-manifest.json";

function isEditorChunkUrl(href: string): boolean {
  return /\/assets\/vendor-(?:tiptap|markdown|structured)-[^/]+\.(?:js|css)$/i.test(href);
}

function isPrewarmManifestAssetUrl(href: string): boolean {
  return /\/assets\/[^/]+\.(?:js|css)$/i.test(href);
}

/**
 * Resolves chunk URLs against the app root (`withBasePath("/")` / `document.baseURI` origin), never
 * against `window.location.href`: on nested routes such as `/docs/:id` or `/settings/sync` the
 * latter would resolve `./assets/vendor-tiptap-*.js` to `/docs/assets/...` and 404 the prewarm.
 */
export function resolveAppRootAssetUrl(raw: string): URL {
  const basePath = withBasePath("/");
  const appRoot = `${window.location.origin}${basePath.endsWith("/") ? basePath : `${basePath}/`}`;
  const resolved = new URL(raw, appRoot);
  if (resolved.origin !== window.location.origin || basePath === "/") return resolved;
  if (resolved.pathname.startsWith(basePath)) return resolved;
  return new URL(`${basePath}${resolved.pathname.replace(/^\/+/, "")}`, window.location.origin);
}

export async function discoverEditorPrewarmUrls(): Promise<string[]> {
  if (typeof window === "undefined") return [];
  const urls = new Set<string>();
  const addIfPrewarmUrl = (raw: string, allowAnyAsset: boolean): void => {
    try {
      const resolved = resolveAppRootAssetUrl(raw);
      if (
        resolved.origin === window.location.origin &&
        (allowAnyAsset
          ? isPrewarmManifestAssetUrl(resolved.pathname)
          : isEditorChunkUrl(resolved.pathname))
      ) {
        urls.add(resolved.href);
      }
    } catch {
      // Ignore malformed chunk URLs during manifest/DOM discovery.
    }
  };

  if (typeof document !== "undefined") {
    for (const el of document.querySelectorAll("script[src], link[href]")) {
      const raw = el.getAttribute("src") ?? el.getAttribute("href");
      if (raw) addIfPrewarmUrl(raw, false);
    }
  }
  if (typeof fetch === "function") {
    try {
      const manifestUrl = new URL(withBasePath(PREWARM_MANIFEST_PATH), window.location.origin).href;
      const res = await fetch(manifestUrl, { credentials: "same-origin" });
      if (res.ok) {
        const json = (await res.json()) as { readonly urls?: unknown } | null;
        if (json && Array.isArray(json.urls)) {
          for (const item of json.urls) {
            if (typeof item === "string") addIfPrewarmUrl(item, true);
          }
        }
      }
    } catch {
      // Prewarm manifest discovery is best-effort and skipped if offline.
    }
  }
  return [...urls];
}

const PREWARM_INITIAL_DEFER_MS = 2_000;

export function scheduleIdleCallback(cb: () => void): () => void {
  let idleId: number | null = null;
  const winWithIdle =
    typeof window !== "undefined"
      ? (window as Window & {
          requestIdleCallback?: (fn: () => void, opts?: { readonly timeout: number }) => number;
          cancelIdleCallback?: (id: number) => void;
        })
      : null;

  const timer = setTimeout(() => {
    if (winWithIdle && typeof winWithIdle.requestIdleCallback === "function") {
      idleId = winWithIdle.requestIdleCallback(cb, { timeout: 5_000 });
      return;
    }
    cb();
  }, PREWARM_INITIAL_DEFER_MS);

  return () => {
    clearTimeout(timer);
    if (idleId !== null) {
      winWithIdle?.cancelIdleCallback?.(idleId);
      idleId = null;
    }
  };
}

export function isBundledNativeOfflineShell(): boolean {
  if (typeof window === "undefined") return false;
  const loc = window.location;
  if (
    loc?.hostname === "appassets.androidplatform.net" ||
    loc?.protocol === "inkade-app:" ||
    loc?.protocol === "tauri:" ||
    loc?.hostname === "tauri.localhost"
  ) {
    return true;
  }
  const win = window as {
    readonly __TAURI__?: unknown;
    readonly __TAURI_INTERNALS__?: unknown;
  };
  return Boolean(win.__TAURI__ || win.__TAURI_INTERNALS__);
}
