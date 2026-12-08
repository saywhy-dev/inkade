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
  ({ url, request }) => {
    const attachmentId = ATTACHMENT_DOWNLOAD_RE.exec(url.pathname)?.[1];
    return attachmentId
      ? handleSwAttachmentDownload(swSelf, nsController.readPersistedNamespace, attachmentId, request)
      : fetch(request);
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
    event.waitUntil(nsController.persistActiveNamespace(msg.namespace).then(() => replyAck(event)));
    return;
  }
  if (msg.type === "INKADE_SW_PURGE_NAMESPACE" && isValidNamespace(msg.namespace)) {
    event.waitUntil(nsController.purgeNamespaceBucket(msg.namespace).then(() => replyAck(event)));
    return;
  }
  if (msg.type === "INKADE_SW_PREWARM_URLS" && Array.isArray(msg.urls)) {
    event.waitUntil(prewarmSwLazyUrls(swSelf, msg.urls).then(() => replyAck(event)));
  }
});
