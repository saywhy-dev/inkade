import { CacheableResponsePlugin } from "workbox-cacheable-response";
import { ExpirationPlugin } from "workbox-expiration";
import {
  cleanupOutdatedCaches,
  createHandlerBoundToURL,
  precacheAndRoute,
  type PrecacheEntry,
} from "workbox-precaching";
import { registerRoute } from "workbox-routing";
import { CacheFirst, type StrategyOptions } from "workbox-strategies";

declare global {
  interface Window {
    readonly __WB_MANIFEST: Array<PrecacheEntry | string>;
  }
}

interface SwMessageEvent {
  readonly data: unknown;
  readonly ports: readonly MessagePort[];
  waitUntil(promise: Promise<unknown>): void;
}

interface SwGlobalScope {
  readonly location: Location;
  readonly registration: ServiceWorkerRegistration;
  readonly caches: CacheStorage;
  readonly indexedDB: IDBFactory;
  skipWaiting(): Promise<void>;
  addEventListener(type: "message", listener: (event: SwMessageEvent) => void): void;
}

type SwStrategyPlugin = NonNullable<StrategyOptions["plugins"]>[number];

const swSelf = globalThis as unknown as SwGlobalScope;
const LAZY_ASSETS_CACHE = "inkade-lazy-assets";
const SW_META_CACHE = "inkade-sw-meta";
const ATTACHMENT_CACHE_PREFIX = "inkade-att-";
const OUTBOX_DB_PREFIX = "inkade_outbox_";
const PENDING_BLOBS_STORE = "local_pending_blobs";
const ACTIVE_NAMESPACE_META_KEY = "__inkade_sw_meta/active-namespace";
const ATTACHMENT_DOWNLOAD_RE = /\/api\/v1\/attachments\/(att_[A-Za-z0-9_-]+)\/download$/;
const LAZY_ASSET_PATH_RE = /\/assets\/.*\.(?:js|css|woff2)$/;
const NAV_FEED_PATH_RE = /^\/site\/[^/]+\/feed\.xml$/;
const SAFE_NAMESPACE_RE = /^[A-Za-z0-9_-]{1,64}$/;
const MAX_PREWARM_URLS = 320;
const PREWARM_CONCURRENCY = 6;

let inMemoryNamespace: string | null | undefined = undefined;

function isValidNamespace(value: unknown): value is string {
  return typeof value === "string" && SAFE_NAMESPACE_RE.test(value);
}

function getAttachmentCacheName(namespace: string): string {
  return `${ATTACHMENT_CACHE_PREFIX}${namespace}`;
}

function getMetaRequestUrl(): string {
  return new URL(ACTIVE_NAMESPACE_META_KEY, swSelf.registration.scope).href;
}

async function readPersistedNamespace(): Promise<string | null> {
  if (inMemoryNamespace !== undefined) return inMemoryNamespace;
  try {
    const cache = await swSelf.caches.open(SW_META_CACHE);
    const hit = await cache.match(getMetaRequestUrl());
    if (!hit) {
      inMemoryNamespace = null;
      return null;
    }
    const parsed = (await hit.json()) as { readonly namespace?: unknown } | null;
    inMemoryNamespace = parsed && isValidNamespace(parsed.namespace) ? parsed.namespace : null;
    return inMemoryNamespace;
  } catch {
    // SW metadata cache read failure falls back cleanly to network fetch.
    inMemoryNamespace = null;
    return null;
  }
}

async function persistActiveNamespace(namespace: string): Promise<void> {
  if (!isValidNamespace(namespace)) return;
  inMemoryNamespace = namespace;
  try {
    const cache = await swSelf.caches.open(SW_META_CACHE);
    await cache.put(
      getMetaRequestUrl(),
      new Response(JSON.stringify({ namespace }), {
        headers: { "content-type": "application/json" },
      }),
    );
  } catch {
    // Keep in-memory namespace active even if CacheStorage metadata write is restricted.
  }
}

async function purgeNamespaceBucket(namespace: string): Promise<void> {
  if (!isValidNamespace(namespace)) return;
  try {
    await swSelf.caches.delete(getAttachmentCacheName(namespace));
  } catch {
    // Best-effort CacheStorage deletion during token or scope revocation.
  }
  const current = await readPersistedNamespace();
  if (inMemoryNamespace === namespace || current === namespace) {
    inMemoryNamespace = null;
    try {
      const cache = await swSelf.caches.open(SW_META_CACHE);
      await cache.delete(getMetaRequestUrl());
    } catch {
      // Ignore metadata cleanup errors once the attachment cache has been deleted.
    }
  }
}

function toCopiedBytes(raw: unknown): Uint8Array | null {
  if (raw instanceof Uint8Array) {
    const copy = new Uint8Array(raw.byteLength);
    copy.set(raw);
    return copy;
  }
  if (raw instanceof ArrayBuffer) return new Uint8Array(raw.slice(0));
  if (ArrayBuffer.isView(raw)) {
    const view = new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
    const copy = new Uint8Array(view.byteLength);
    copy.set(view);
    return copy;
  }
  return null;
}

interface PendingBlobEntry {
  readonly bytes: Uint8Array;
  readonly mimeType: string;
}

function extractPendingBlobEntry(raw: unknown): PendingBlobEntry | null {
  if (!raw || typeof raw !== "object") return null;
  const record = raw as { readonly bytes?: unknown; readonly mimeType?: unknown };
  const bytes = toCopiedBytes(record.bytes);
  if (!bytes) return null;
  const mimeType =
    typeof record.mimeType === "string" && record.mimeType.trim().length > 0
      ? record.mimeType.trim()
      : "application/octet-stream";
  return { bytes, mimeType };
}

async function outboxDbExists(dbName: string): Promise<boolean> {
  if (typeof swSelf.indexedDB.databases !== "function") return true;
  try {
    const existingDbs = await swSelf.indexedDB.databases();
    return existingDbs.some((entry) => entry.name === dbName);
  } catch {
    // Fall through to guarded open() when indexedDB.databases() is restricted.
    return true;
  }
}

async function readPendingOutboxBlob(
  namespace: string,
  attachmentId: string,
): Promise<PendingBlobEntry | null> {
  if (typeof swSelf.indexedDB === "undefined") return null;
  const dbName = `${OUTBOX_DB_PREFIX}${namespace}`;
  if (!(await outboxDbExists(dbName))) return null;

  return new Promise<PendingBlobEntry | null>((resolve) => {
    let openReq: IDBOpenDBRequest;
    try {
      openReq = swSelf.indexedDB.open(dbName);
    } catch {
      // IndexedDB unavailable in restricted SW execution context.
      resolve(null);
      return;
    }

    openReq.onupgradeneeded = (event) => {
      if (event.oldVersion === 0) {
        // Never initialize an empty v1 database before DexieOutboxStore creates its schema.
        try {
          openReq.transaction?.abort();
        } catch {
          // Ignore abort failure if transaction already closed.
        }
      }
    };
    openReq.onerror = () => resolve(null);
    openReq.onblocked = () => resolve(null);
    openReq.onsuccess = () => {
      const db = openReq.result;
      try {
        if (!db.objectStoreNames.contains(PENDING_BLOBS_STORE)) {
          db.close();
          resolve(null);
          return;
        }
        const tx = db.transaction(PENDING_BLOBS_STORE, "readonly");
        const getReq = tx.objectStore(PENDING_BLOBS_STORE).get(attachmentId);
        getReq.onsuccess = () => resolve(extractPendingBlobEntry(getReq.result));
        getReq.onerror = () => resolve(null);
        tx.oncomplete = () => db.close();
        tx.onabort = () => db.close();
        tx.onerror = () => db.close();
      } catch {
        // Close handle defensively if read-only transaction setup fails.
        db.close();
        resolve(null);
      }
    };
  });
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

async function handleAttachmentDownload(
  attachmentId: string,
  request: Request,
): Promise<Response> {
  const namespace = await readPersistedNamespace();

  if (namespace !== null) {
    const localBlob = await readPendingOutboxBlob(namespace, attachmentId);
    if (localBlob !== null) {
      const body = new Uint8Array(localBlob.bytes.byteLength);
      body.set(localBlob.bytes);
      return new Response(body, {
        status: 200,
        headers: {
          "Content-Type": localBlob.mimeType,
          "X-Content-Type-Options": "nosniff",
          "Content-Security-Policy": "sandbox",
          "Cache-Control": "private, no-store",
        },
      });
    }
    try {
      const attCache = await swSelf.caches.open(getAttachmentCacheName(namespace));
      const cached = await attCache.match(request.url);
      if (cached) return withSandboxAttachmentHeaders(cached);
    } catch {
      // Continue to network fetch if CacheStorage match fails.
    }
  }

  let networkResponse: Response;
  try {
    networkResponse = await fetch(request);
  } catch {
    // Offline and absent from outbox/cache: signal standard network failure.
    return Response.error();
  }

  if (
    networkResponse.status === 404 &&
    networkResponse.headers.get("X-Inkade-Attachment-Status") === "uploading"
  ) {
    return networkResponse;
  }

  if (networkResponse.ok && networkResponse.status === 200 && namespace !== null) {
    try {
      const attCache = await swSelf.caches.open(getAttachmentCacheName(namespace));
      await attCache.put(request.url, networkResponse.clone());
    } catch {
      // Cache write failure (e.g. QuotaExceededError) must not fail returning the response.
    }
  }
  return networkResponse;
}

async function prewarmLazyUrls(urls: readonly unknown[]): Promise<void> {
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
      } catch {
        // Idle pre-warming is strictly best-effort and must never abort remaining chunks.
      }
    }
  };

  const workerCount = Math.min(PREWARM_CONCURRENCY, targets.length);
  await Promise.all(Array.from({ length: workerCount }, () => worker()));
}

function isNavigationExcludedPath(pathname: string, scopePrefix: string): boolean {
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
    NAV_FEED_PATH_RE.test(stripped)
  );
}

function toStrategyPlugin(plugin: {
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

// Never call self.skipWaiting() unconditionally in install; updates wait for explicit user approval.
precacheAndRoute(self.__WB_MANIFEST);
cleanupOutdatedCaches();

registerRoute(
  ({ url, request }) =>
    request.method === "GET" && ATTACHMENT_DOWNLOAD_RE.test(url.pathname),
  ({ url, request }) => {
    const attachmentId = ATTACHMENT_DOWNLOAD_RE.exec(url.pathname)?.[1];
    return attachmentId ? handleAttachmentDownload(attachmentId, request) : fetch(request);
  },
  "GET",
);

registerRoute(
  ({ url, request }) =>
    request.method === "GET" &&
    url.origin === swSelf.location.origin &&
    LAZY_ASSET_PATH_RE.test(url.pathname),
  new CacheFirst({
    cacheName: LAZY_ASSETS_CACHE,
    plugins: [
      toStrategyPlugin(new CacheableResponsePlugin({ statuses: [0, 200] })),
      toStrategyPlugin(
        new ExpirationPlugin({ maxEntries: 400, maxAgeSeconds: 30 * 24 * 60 * 60 }),
      ),
    ],
  }),
  "GET",
);

const scopePrefix = new URL(swSelf.registration.scope).pathname.replace(/\/+$/, "");
const appShellHandler = createHandlerBoundToURL("index.html");

registerRoute(
  ({ request, url }) =>
    request.mode === "navigate" && !isNavigationExcludedPath(url.pathname, scopePrefix),
  appShellHandler,
);

function replyAck(event: SwMessageEvent): void {
  event.ports?.[0]?.postMessage({ ok: true });
}

swSelf.addEventListener("message", (event) => {
  const payload = event.data;
  if (!payload || typeof payload !== "object") return;
  const msg = payload as {
    readonly type?: unknown;
    readonly namespace?: unknown;
    readonly urls?: unknown;
  };
  if (msg.type === "INKADE_SKIP_WAITING") {
    event.waitUntil(swSelf.skipWaiting().then(() => replyAck(event)));
    return;
  }
  if (msg.type === "INKADE_SW_SET_NAMESPACE" && isValidNamespace(msg.namespace)) {
    event.waitUntil(persistActiveNamespace(msg.namespace).then(() => replyAck(event)));
    return;
  }
  if (msg.type === "INKADE_SW_PURGE_NAMESPACE" && isValidNamespace(msg.namespace)) {
    event.waitUntil(purgeNamespaceBucket(msg.namespace).then(() => replyAck(event)));
    return;
  }
  if (msg.type === "INKADE_SW_PREWARM_URLS" && Array.isArray(msg.urls)) {
    event.waitUntil(prewarmLazyUrls(msg.urls).then(() => replyAck(event)));
  }
});
