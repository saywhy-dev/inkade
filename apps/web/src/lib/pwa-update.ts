import { withBasePath } from "./base-path.ts";

export interface PwaUpdateSnapshot {
  readonly updateAvailable: boolean;
  readonly updating: boolean;
  readonly preloadErrorDetected: boolean;
}

export interface RegisterSafePwaOptions {
  readonly embed?: boolean | undefined;
  readonly isProd?: boolean | undefined;
  readonly serviceWorker?: ServiceWorkerContainerLike | undefined;
  readonly onError?: ((err: unknown) => void) | undefined;
}

export interface ApplySafePwaUpdateOptions {
  readonly flushAndCloseStores: () => Promise<void>;
  readonly serviceWorker?: ServiceWorkerContainerLike | undefined;
  readonly locationReload?: (() => void) | undefined;
  readonly fallbackReloadTimeoutMs?: number | undefined;
}

export interface ServiceWorkerContainerLike {
  readonly controller: { postMessage(message: unknown): void } | null;
  readonly ready?: Promise<{ readonly active: { postMessage(message: unknown): void } | null }>;
  register(
    scriptURL: string,
    options?: RegistrationOptions,
  ): Promise<ServiceWorkerRegistrationLike>;
  getRegistration?(clientURL?: string): Promise<ServiceWorkerRegistrationLike | undefined>;
  addEventListener(type: "controllerchange", listener: () => void): void;
  removeEventListener(type: "controllerchange", listener: () => void): void;
}

export interface ServiceWorkerRegistrationLike {
  readonly waiting: { postMessage(message: unknown): void } | null;
  readonly installing: {
    readonly state: string;
    addEventListener(type: "statechange", listener: () => void): void;
  } | null;
  readonly active?: { postMessage(message: unknown): void } | null;
  update(): Promise<unknown>;
  addEventListener(type: "updatefound", listener: () => void): void;
}

const ATTACHMENT_CACHE_PREFIX = "inkade-att-";
const PREWARM_MANIFEST_PATH = "/prewarm-manifest.json";
const DEFAULT_RELOAD_FALLBACK_MS = 4_000;

let snapshot: PwaUpdateSnapshot = {
  updateAvailable: false,
  updating: false,
  preloadErrorDetected: false,
};

const listeners = new Set<() => void>();
let activeRegistration: ServiceWorkerRegistrationLike | null = null;
let lastKnownNamespace: string | null = null;
let registeredCleanup: (() => void) | null = null;

function updateSnapshot(patch: Partial<PwaUpdateSnapshot>): void {
  const next: PwaUpdateSnapshot = {
    updateAvailable: patch.updateAvailable ?? snapshot.updateAvailable,
    updating: patch.updating ?? snapshot.updating,
    preloadErrorDetected: patch.preloadErrorDetected ?? snapshot.preloadErrorDetected,
  };
  if (
    next.updateAvailable === snapshot.updateAvailable &&
    next.updating === snapshot.updating &&
    next.preloadErrorDetected === snapshot.preloadErrorDetected
  ) {
    return;
  }
  snapshot = next;
  for (const listener of listeners) {
    listener();
  }
}

export function getPwaUpdateSnapshot(): PwaUpdateSnapshot {
  return snapshot;
}

export function subscribePwaUpdate(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function resetPwaUpdateStateForTesting(): void {
  registeredCleanup?.();
  registeredCleanup = null;
  activeRegistration = null;
  lastKnownNamespace = null;
  snapshot = { updateAvailable: false, updating: false, preloadErrorDetected: false };
  listeners.clear();
}

function getDefaultServiceWorkerContainer(): ServiceWorkerContainerLike | null {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return null;
  return navigator.serviceWorker;
}

function postMessageToSw(sw: ServiceWorkerContainerLike | null, message: unknown): void {
  if (!sw) return;
  if (sw.controller) {
    sw.controller.postMessage(message);
    return;
  }
  if (activeRegistration?.active) {
    activeRegistration.active.postMessage(message);
    return;
  }
  if (sw.ready && typeof sw.ready.then === "function") {
    void sw.ready
      .then((reg) => {
        reg.active?.postMessage(message);
      })
      .catch(() => {
        // Ignore SW ready failures in restricted or non-controlled contexts.
      });
  }
}

export function postSwNamespace(
  namespace: string,
  serviceWorker?: ServiceWorkerContainerLike,
): void {
  lastKnownNamespace = namespace;
  postMessageToSw(serviceWorker ?? getDefaultServiceWorkerContainer(), {
    type: "INKADE_SW_SET_NAMESPACE",
    namespace,
  });
}

export async function purgeSwAttachmentCache(
  namespace: string,
  serviceWorker?: ServiceWorkerContainerLike,
): Promise<void> {
  if (lastKnownNamespace === namespace) {
    lastKnownNamespace = null;
  }
  postMessageToSw(serviceWorker ?? getDefaultServiceWorkerContainer(), {
    type: "INKADE_SW_PURGE_NAMESPACE",
    namespace,
  });
  if (typeof caches !== "undefined" && typeof caches.delete === "function") {
    try {
      await caches.delete(`${ATTACHMENT_CACHE_PREFIX}${namespace}`);
    } catch {
      // CacheStorage deletion failure in restricted frames is non-fatal after SW purge message.
    }
  }
}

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
        (allowAnyAsset ? isPrewarmManifestAssetUrl(resolved.pathname) : isEditorChunkUrl(resolved.pathname))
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

function scheduleIdleCallback(cb: () => void): () => void {
  if (typeof window !== "undefined") {
    const winWithIdle = window as Window & {
      requestIdleCallback?: (fn: () => void, opts?: { readonly timeout: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    };
    if (typeof winWithIdle.requestIdleCallback === "function") {
      const id = winWithIdle.requestIdleCallback(cb, { timeout: 5_000 });
      return () => winWithIdle.cancelIdleCallback?.(id);
    }
  }
  const timer = setTimeout(cb, 1_500);
  return () => clearTimeout(timer);
}

function attachRegistrationListeners(
  reg: ServiceWorkerRegistrationLike,
  sw: ServiceWorkerContainerLike,
): void {
  activeRegistration = reg;
  if (reg.waiting) updateSnapshot({ updateAvailable: true });
  if (lastKnownNamespace) {
    postMessageToSw(sw, { type: "INKADE_SW_SET_NAMESPACE", namespace: lastKnownNamespace });
  }
  reg.addEventListener("updatefound", () => {
    const installing = reg.installing;
    if (!installing) return;
    installing.addEventListener("statechange", () => {
      if (installing.state === "installed" && sw.controller) {
        updateSnapshot({ updateAvailable: true });
      }
    });
  });
}

function isBundledNativeOfflineShell(): boolean {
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
    readonly __INKADE_MOBILE_SHELL__?: { readonly nativeBridge?: boolean | undefined } | undefined;
    readonly __TAURI__?: unknown;
    readonly __TAURI_INTERNALS__?: unknown;
  };
  return (
    win.__INKADE_MOBILE_SHELL__?.nativeBridge === true ||
    Boolean(win.__TAURI__ || win.__TAURI_INTERNALS__)
  );
}

export function registerSafePwa(options: RegisterSafePwaOptions = {}): () => void {
  registeredCleanup?.();
  registeredCleanup = null;

  const isProd = options.isProd ?? Boolean(import.meta.env?.PROD);
  const sw = options.serviceWorker ?? getDefaultServiceWorkerContainer();
  if (
    !isProd ||
    options.embed ||
    typeof window === "undefined" ||
    !sw ||
    isBundledNativeOfflineShell()
  ) {
    return () => {
      // PWA registration is disabled outside production, inside ?embed=1, or inside native offline shells.
    };
  }

  let disposed = false;
  let cancelIdle: (() => void) | null = null;

  const onPreloadError = (event: Event): void => {
    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      return;
    }
    if (typeof event.preventDefault === "function") event.preventDefault();
    updateSnapshot({ preloadErrorDetected: true, updateAvailable: true });
    void activeRegistration?.update().catch(() => {
      // Update probe after vite:preloadError may fail while offline.
    });
  };
  window.addEventListener("vite:preloadError", onPreloadError);

  const scheduleEditorPrewarm = (): void => {
    if (disposed) return;
    cancelIdle = scheduleIdleCallback(() => {
      if (disposed || (typeof navigator !== "undefined" && navigator.onLine === false)) return;
      void discoverEditorPrewarmUrls()
        .then((urls) => {
          if (!disposed && urls.length > 0) {
            postMessageToSw(sw, { type: "INKADE_SW_PREWARM_URLS", urls });
          }
        })
        .catch(() => {
          // Best-effort idle prewarm must never surface unhandled errors.
        });
    });
  };

  const performRegistration = (): void => {
    if (disposed) return;
    void sw
      .register(withBasePath("/sw.js"), { scope: withBasePath("/") })
      .then((reg) => {
        if (disposed) return;
        attachRegistrationListeners(reg, sw);
        scheduleEditorPrewarm();
        return reg.update().catch(() => undefined);
      })
      .catch((err) => options.onError?.(err));
  };

  const waitForLoad = typeof document !== "undefined" && document.readyState !== "complete";
  if (waitForLoad) {
    window.addEventListener("load", performRegistration, { once: true });
  } else {
    performRegistration();
  }

  const cleanup = (): void => {
    if (disposed) return;
    disposed = true;
    cancelIdle?.();
    cancelIdle = null;
    window.removeEventListener("vite:preloadError", onPreloadError);
    if (waitForLoad) window.removeEventListener("load", performRegistration);
    if (registeredCleanup === cleanup) registeredCleanup = null;
  };

  registeredCleanup = cleanup;
  return cleanup;
}

export async function applySafePwaUpdate(options: ApplySafePwaUpdateOptions): Promise<void> {
  const sw = options.serviceWorker ?? getDefaultServiceWorkerContainer();
  const reload =
    options.locationReload ??
    (() => {
      if (typeof window !== "undefined") window.location.reload();
    });

  updateSnapshot({ updating: true });
  try {
    await options.flushAndCloseStores();
  } catch (err) {
    updateSnapshot({ updating: false });
    throw err;
  }

  const reg =
    activeRegistration ??
    (sw && typeof sw.getRegistration === "function"
      ? ((await sw.getRegistration(withBasePath("/"))) ?? null)
      : null);

  if (!sw || !reg?.waiting) {
    updateSnapshot({ updating: false, updateAvailable: false });
    reload();
    return;
  }

  const waitingWorker = reg.waiting;
  await new Promise<void>((resolve) => {
    let settled = false;
    let fallbackTimer: ReturnType<typeof setTimeout> | null = null;
    const finish = (): void => {
      if (settled) return;
      settled = true;
      if (fallbackTimer !== null) {
        clearTimeout(fallbackTimer);
        fallbackTimer = null;
      }
      sw.removeEventListener("controllerchange", finish);
      updateSnapshot({ updating: false, updateAvailable: false });
      reload();
      resolve();
    };
    sw.addEventListener("controllerchange", finish);
    fallbackTimer = setTimeout(
      finish,
      options.fallbackReloadTimeoutMs ?? DEFAULT_RELOAD_FALLBACK_MS,
    );
    waitingWorker.postMessage({ type: "INKADE_SKIP_WAITING" });
  });
}
