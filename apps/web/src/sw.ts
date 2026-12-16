import { CacheableResponsePlugin } from "workbox-cacheable-response";
import { ExpirationPlugin } from "workbox-expiration";
import {
  cleanupOutdatedCaches,
  createHandlerBoundToURL,
  precacheAndRoute,
  type PrecacheEntry,
} from "workbox-precaching";
import { registerRoute } from "workbox-routing";
import { CacheFirst } from "workbox-strategies";
import {
  ATTACHMENT_DOWNLOAD_RE,
  createSwNamespaceController,
  handleSwAttachmentDownload,
  isNavigationExcludedPath,
  isValidNamespace,
  LAZY_ASSET_PATH_RE,
  LAZY_ASSETS_CACHE,
  prewarmSwLazyUrls,
  toStrategyPlugin,
  type SwGlobalScope,
  type SwMessageEvent,
} from "./lib/sw-helpers.ts";

declare global {
  interface Window {
    readonly __WB_MANIFEST: Array<PrecacheEntry | string>;
  }
}

const swSelf = globalThis as unknown as SwGlobalScope;
const nsController = createSwNamespaceController(swSelf);

// Never call self.skipWaiting() unconditionally in install; updates wait for explicit user approval.
precacheAndRoute(self.__WB_MANIFEST);
cleanupOutdatedCaches();

registerRoute(
  ({ url, request }) =>
    request.method === "GET" && ATTACHMENT_DOWNLOAD_RE.test(url.pathname),
  ({ request }) => handleSwAttachmentDownload(swSelf, nsController.readPersistedNamespace, request),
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

function replyError(event: SwMessageEvent, err: unknown): void {
  const error = err instanceof Error ? err.message : String(err);
  event.ports?.[0]?.postMessage({ ok: false, error });
}

function runMessageTask(event: SwMessageEvent, task: Promise<unknown>): void {
  event.waitUntil(
    task
      .then(() => {
        replyAck(event);
      })
      .catch((err: unknown) => {
        replyError(event, err);
        throw err;
      }),
  );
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
    runMessageTask(event, swSelf.skipWaiting());
    return;
  }
  if (msg.type === "INKADE_SW_SET_NAMESPACE" && isValidNamespace(msg.namespace)) {
    runMessageTask(event, nsController.persistActiveNamespace(msg.namespace));
    return;
  }
  if (msg.type === "INKADE_SW_PURGE_NAMESPACE") {
    if (!isValidNamespace(msg.namespace)) {
      replyError(event, new RangeError("Invalid namespace for SW purge"));
      return;
    }
    runMessageTask(event, nsController.purgeNamespaceBucket(msg.namespace));
    return;
  }
  if (msg.type === "INKADE_SW_PREWARM_URLS" && Array.isArray(msg.urls)) {
    runMessageTask(event, prewarmSwLazyUrls(swSelf, msg.urls));
  }
});
