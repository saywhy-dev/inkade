import type { StrategyOptions } from "workbox-strategies";

export interface SwMessageEvent {
  readonly data: unknown;
  readonly ports: readonly MessagePort[];
  waitUntil(promise: Promise<unknown>): void;
}

export interface SwGlobalScope {
  readonly location: Location;
  readonly registration: ServiceWorkerRegistration;
  readonly caches: CacheStorage;
  skipWaiting(): Promise<void>;
  addEventListener(type: "message", listener: (event: SwMessageEvent) => void): void;
}

export type SwStrategyPlugin = NonNullable<StrategyOptions["plugins"]>[number];

export const LAZY_ASSETS_CACHE = "inkade-lazy-assets";
export const ATTACHMENT_DOWNLOAD_RE = /\/api\/v1\/attachments\/(att_[A-Za-z0-9_-]+)\/download$/;
export const LAZY_ASSET_PATH_RE = /\/assets\/.*\.(?:js|mjs|css|woff2|wasm)$/;

const SW_META_CACHE = "inkade-sw-meta";
const ATTACHMENT_CACHE_PREFIX = "inkade-att-";
const ACTIVE_NAMESPACE_META_KEY = "__inkade_sw_meta/active-namespace";
const NAV_FEED_PATH_RE = /^\/site\/[^/]+\/feed\.xml$/;
const SAFE_NAMESPACE_RE = /^[A-Za-z0-9_-]{1,64}$/;
const MAX_PREWARM_URLS = 320;
// Keep background SW prewarm strictly below the browser's 6-connection per-origin limit so
// interactive API calls and route chunks never queue behind idle precaching on remote links.
const PREWARM_CONCURRENCY = 3;

export function isValidNamespace(value: unknown): value is string {
  return typeof value === "string" && SAFE_NAMESPACE_RE.test(value);
}

function getAttachmentCacheName(namespace: string): string {
  return `${ATTACHMENT_CACHE_PREFIX}${namespace}`;
}

function withSandboxAttachmentHeaders(response: Response): Response {
  const headers = new Headers(response.headers);
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Content-Security-Policy", "sandbox");
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

const namespaceEpochByReader = new WeakMap<() => Promise<string | null>, () => number>();

export function createSwNamespaceController(swSelf: SwGlobalScope) {
  let inMemoryNamespace: string | null | undefined = undefined;
  let namespaceEpoch = 0;
  const getMetaRequestUrl = (): string =>
    new URL(ACTIVE_NAMESPACE_META_KEY, swSelf.registration.scope).href;

  const getNamespaceEpoch = (): number => namespaceEpoch;

  const readPersistedNamespace = async (): Promise<string | null> => {
    if (inMemoryNamespace !== undefined) return inMemoryNamespace;
    const epochBeforeRead = namespaceEpoch;
    try {
      const cache = await swSelf.caches.open(SW_META_CACHE);
      const hit = await cache.match(getMetaRequestUrl());
      if (namespaceEpoch !== epochBeforeRead) {
        return inMemoryNamespace ?? null;
      }
      if (!hit) {
        inMemoryNamespace = null;
        return null;
      }
      const parsed = (await hit.json()) as { readonly namespace?: unknown } | null;
      if (namespaceEpoch !== epochBeforeRead) {
        return inMemoryNamespace ?? null;
      }
      inMemoryNamespace = parsed && isValidNamespace(parsed.namespace) ? parsed.namespace : null;
      return inMemoryNamespace;
    } catch {
      if (namespaceEpoch !== epochBeforeRead) {
        return inMemoryNamespace ?? null;
      }
      inMemoryNamespace = null;
      return null;
    }
  };
  namespaceEpochByReader.set(readPersistedNamespace, getNamespaceEpoch);

  const persistActiveNamespace = async (namespace: string): Promise<void> => {
    if (!isValidNamespace(namespace)) return;
    if (inMemoryNamespace !== namespace) {
      namespaceEpoch += 1;
    }
    inMemoryNamespace = namespace;
    try {
      const cache = await swSelf.caches.open(SW_META_CACHE);
      await cache.put(
        getMetaRequestUrl(),
        new Response(JSON.stringify({ namespace }), {
          headers: { "content-type": "application/json" },
        }),
      );
    } catch (err) {
      console.warn("[sw-helpers] failed to persist active namespace metadata:", err);
    }
  };

  const purgeNamespaceBucket = async (namespace: string): Promise<void> => {
    if (!isValidNamespace(namespace)) return;
    namespaceEpoch += 1;
    await swSelf.caches.delete(getAttachmentCacheName(namespace));
    const current = await readPersistedNamespace();
    if (inMemoryNamespace === namespace || current === namespace) {
      inMemoryNamespace = null;
      const cache = await swSelf.caches.open(SW_META_CACHE);
      await cache.delete(getMetaRequestUrl());
    }
  };

  return {
    readPersistedNamespace,
    persistActiveNamespace,
    purgeNamespaceBucket,
    getNamespaceEpoch,
  };
}

export async function handleSwAttachmentDownload(
  swSelf: SwGlobalScope,
  readPersistedNamespace: () => Promise<string | null>,
  request: Request,
  getNamespaceEpoch?: () => number,
): Promise<Response> {
  const readEpoch = getNamespaceEpoch ?? namespaceEpochByReader.get(readPersistedNamespace);
  const namespace = await readPersistedNamespace();
  const epochBefore = readEpoch ? readEpoch() : undefined;
  let cacheUnavailable = false;

  if (namespace !== null) {
    try {
      const attCache = await swSelf.caches.open(getAttachmentCacheName(namespace));
      const cached = await attCache.match(request.url);
      if (cached) {
        if (epochBefore === undefined || !readEpoch || readEpoch() === epochBefore) {
          return withSandboxAttachmentHeaders(cached);
        }
      }
    } catch (err) {
      cacheUnavailable = true;
      console.warn("[sw-helpers] attachment CacheStorage match failed", err);
    }
  }

  let networkResponse: Response;
  try {
    networkResponse = await fetch(request);
  } catch {
    // intentional-fallback: best-effort operation failed; use safe fallback value
    return Response.error();
  }

  if (
    networkResponse.status === 404 &&
    networkResponse.headers.get("X-Inkade-Attachment-Status") === "uploading"
  ) {
    return networkResponse;
  }

  if (!cacheUnavailable && networkResponse.ok && networkResponse.status === 200 && namespace !== null) {
    if (epochBefore !== undefined && readEpoch && readEpoch() !== epochBefore) {
      return networkResponse;
    }
    const activeNamespaceAfter = await readPersistedNamespace();
    if (
      activeNamespaceAfter !== namespace ||
      (epochBefore !== undefined && readEpoch && readEpoch() !== epochBefore)
    ) {
      return networkResponse;
    }
    try {
      const attCache = await swSelf.caches.open(getAttachmentCacheName(namespace));
      if (epochBefore !== undefined && readEpoch && readEpoch() !== epochBefore) {
        return networkResponse;
      }
      await attCache.put(request.url, withSandboxAttachmentHeaders(networkResponse.clone()));
    } catch (err) {
      console.warn("[sw-helpers] failed to cache attachment response:", request.url, err);
    }
  }
  return networkResponse;
}

export async function prewarmSwLazyUrls(
  swSelf: SwGlobalScope,
  urls: readonly unknown[],
): Promise<void> {
  const cache = await swSelf.caches.open(LAZY_ASSETS_CACHE);
  const targets: string[] = [];
  for (const rawUrl of urls) {
    if (targets.length >= MAX_PREWARM_URLS) break;
    if (typeof rawUrl !== "string") continue;
    let parsed: URL;
    try {
      parsed = new URL(rawUrl, swSelf.registration.scope);
    } catch {
      continue;
    }
    if (parsed.origin !== swSelf.location.origin || !LAZY_ASSET_PATH_RE.test(parsed.pathname)) {
      continue;
    }
    targets.push(parsed.href);
  }

  let cursor = 0;
  const worker = async (): Promise<void> => {
    while (cursor < targets.length) {
      const idx = cursor;
      cursor += 1;
      const href = targets[idx];
      if (!href) continue;
      try {
        if (await cache.match(href)) continue;
        const response = await fetch(new Request(href, { credentials: "same-origin" }));
        if (response.ok && response.status === 200) {
          await cache.put(href, response);
        }
      } catch (err) {
        console.debug("[sw-helpers] idle prewarm fetch skipped:", href, err);
      }
    }
  };

  const workerCount = Math.min(PREWARM_CONCURRENCY, targets.length);
  await Promise.all(Array.from({ length: workerCount }, () => worker()));
}

export function isNavigationExcludedPath(pathname: string, scopePrefix: string): boolean {
  const stripped =
    scopePrefix && (pathname === scopePrefix || pathname.startsWith(`${scopePrefix}/`))
      ? pathname.slice(scopePrefix.length) || "/"
      : pathname;
  return (
    stripped.startsWith("/api/") ||
    stripped === "/mcp" ||
    stripped.startsWith("/mcp/") ||
    stripped === "/sandbox" ||
    stripped.startsWith("/sandbox/") ||
    stripped === "/share" ||
    stripped.startsWith("/share/") ||
    stripped === "/site" ||
    stripped.startsWith("/site/") ||
    NAV_FEED_PATH_RE.test(stripped)
  );
}

export function toStrategyPlugin(plugin: {
  readonly cacheWillUpdate?: SwStrategyPlugin["cacheWillUpdate"] | undefined;
  readonly cachedResponseWillBeUsed?: SwStrategyPlugin["cachedResponseWillBeUsed"] | undefined;
  readonly cacheDidUpdate?: SwStrategyPlugin["cacheDidUpdate"] | undefined;
}): SwStrategyPlugin {
  return {
    ...(plugin.cacheWillUpdate ? { cacheWillUpdate: plugin.cacheWillUpdate.bind(plugin) } : {}),
    ...(plugin.cachedResponseWillBeUsed
      ? { cachedResponseWillBeUsed: plugin.cachedResponseWillBeUsed.bind(plugin) }
      : {}),
    ...(plugin.cacheDidUpdate ? { cacheDidUpdate: plugin.cacheDidUpdate.bind(plugin) } : {}),
  };
}
