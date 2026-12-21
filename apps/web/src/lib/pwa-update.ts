import { ignoreExpectedError } from "@inkade/core";
import { getAppBasePath, withBasePath } from "@inkade/editor/base-path";
import {
  discoverEditorPrewarmUrls,
  isBundledNativeOfflineShell,
  resolveAppRootAssetUrl,
  scheduleIdleCallback,
} from "./pwa-prewarm.ts";

export { discoverEditorPrewarmUrls, resolveAppRootAssetUrl };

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

export interface SwWorkerPostTarget {
  postMessage(message: unknown, transfer?: Transferable[]): void;
}

export interface PurgeSwAttachmentCacheOptions {
  readonly serviceWorker?: ServiceWorkerContainerLike | undefined;
  readonly strict?: boolean | undefined;
  readonly ackTimeoutMs?: number | undefined;
}

export interface ServiceWorkerContainerLike {
  readonly controller: SwWorkerPostTarget | null;
  readonly ready?: Promise<{ readonly active: SwWorkerPostTarget | null }>;
  register(
    scriptURL: string,
    options?: RegistrationOptions,
  ): Promise<ServiceWorkerRegistrationLike>;
  getRegistration?(clientURL?: string): Promise<ServiceWorkerRegistrationLike | undefined>;
  addEventListener(type: "controllerchange", listener: () => void): void;
  removeEventListener(type: "controllerchange", listener: () => void): void;
}

export interface ServiceWorkerRegistrationLike {
  readonly waiting: SwWorkerPostTarget | null;
  readonly installing: {
    readonly state: string;
    addEventListener(type: "statechange", listener: () => void): void;
  } | null;
  readonly active?: SwWorkerPostTarget | null;
  update(): Promise<unknown>;
  addEventListener(type: "updatefound", listener: () => void): void;
}

const ATTACHMENT_CACHE_PREFIX = "inkade-att-";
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
let pendingStandaloneActivation: Promise<void> | null = null;

function stripAppBasePath(pathname: string): string {
  const basePath = getAppBasePath();
  if (!basePath) return pathname || "/";
  if (pathname === basePath) return "/";
  if (pathname.startsWith(`${basePath}/`)) return pathname.slice(basePath.length) || "/";
  return pathname || "/";
}

/** Public, invite, quick-capture, and pre-auth entry routes where no WebSyncProvider is mounted. */
export function isPublicOrPreAuthRoute(pathname: string): boolean {
  const path = stripAppBasePath(pathname);
  return (
    path === "/" ||
    path.startsWith("/share/") ||
    path.startsWith("/site/") ||
    path.startsWith("/invite/") ||
    path.startsWith("/quick-capture") ||
    path.startsWith("/mobile-editor/")
  );
}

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

/**
 * Probes the active Service Worker registration for a waiting update (and triggers a background
 * update check) so error boundaries can offer one-click activation even if the tab is running
 * an older cached bundle before `WebSyncProvider` mounted.
 */
export async function checkForWaitingSwUpdate(
  serviceWorker?: ServiceWorkerContainerLike,
): Promise<boolean> {
  if (activeRegistration?.waiting) {
    updateSnapshot({ updateAvailable: true });
    return true;
  }
  const sw = serviceWorker ?? getDefaultServiceWorkerContainer();
  if (!sw || typeof sw.getRegistration !== "function") {
    return snapshot.updateAvailable;
  }
  try {
    const reg = await sw.getRegistration(withBasePath("/"));
    if (!reg) return snapshot.updateAvailable;
    if (!activeRegistration) {
      attachRegistrationListeners(reg, sw);
    } else if (reg.waiting) {
      updateSnapshot({ updateAvailable: true });
    }
    if (reg.waiting) return true;
    void reg.update().catch((err: unknown) => {
      ignoreExpectedError(err, "network_offline");
    });
    return snapshot.updateAvailable;
  } catch (err) {
    console.warn("[pwa-update] Failed probing Service Worker registration for waiting update", err);
    return snapshot.updateAvailable;
  }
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

async function resolveActiveSwWorker(
  sw: ServiceWorkerContainerLike | null,
): Promise<SwWorkerPostTarget | null> {
  if (!sw) return null;
  if (sw.controller) return sw.controller;
  if (activeRegistration?.active) return activeRegistration.active;
  if (typeof sw.getRegistration === "function") {
    try {
      const reg = await sw.getRegistration(withBasePath("/"));
      if (reg?.active) return reg.active;
    } catch {
      // Ignore registration lookup errors in restricted frames.
    }
  }
  if (sw.ready && typeof sw.ready.then === "function") {
    try {
      const readyReg = await Promise.race([
        sw.ready,
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 20)),
      ]);
      if (readyReg?.active) return readyReg.active;
    } catch {
      // Ignore SW ready failures in restricted or non-controlled contexts.
    }
  }
  return null;
}

async function postSwMessageWithAck(
  worker: SwWorkerPostTarget,
  message: unknown,
  ackTimeoutMs: number,
): Promise<{ readonly ok: boolean; readonly timedOut: boolean; readonly error?: string | undefined }> {
  if (typeof MessageChannel !== "function") {
    worker.postMessage(message);
    return { ok: false, timedOut: false, error: "MessageChannel unavailable for Service Worker ack" };
  }
  const channel = new MessageChannel();
  return new Promise((resolve) => {
    let settled = false;
    const finish = (outcome: {
      readonly ok: boolean;
      readonly timedOut: boolean;
      readonly error?: string | undefined;
    }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      channel.port1.onmessage = null;
      channel.port1.close();
      resolve(outcome);
    };
    const timer = setTimeout(() => {
      finish({
        ok: false,
        timedOut: true,
        error: `Service Worker purge timed out after ${ackTimeoutMs}ms`,
      });
    }, ackTimeoutMs);
    channel.port1.onmessage = (event: MessageEvent<unknown>) => {
      const data = event.data;
      if (data && typeof data === "object" && "ok" in data && data.ok === true) {
        finish({ ok: true, timedOut: false });
        return;
      }
      const errText =
        data && typeof data === "object" && "error" in data && typeof data.error === "string"
          ? data.error
          : "Service Worker failed purging attachment cache";
      finish({ ok: false, timedOut: false, error: errText });
    };
    channel.port1.start?.();
    try {
      worker.postMessage(message, [channel.port2]);
    } catch (err) {
      channel.port2.close();
      finish({
        ok: false,
        timedOut: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });
}

export async function purgeSwAttachmentCache(
  namespace: string,
  serviceWorkerOrOptions?: ServiceWorkerContainerLike | PurgeSwAttachmentCacheOptions,
): Promise<void> {
  const opts: PurgeSwAttachmentCacheOptions =
    serviceWorkerOrOptions && "register" in serviceWorkerOrOptions
      ? { serviceWorker: serviceWorkerOrOptions }
      : (serviceWorkerOrOptions ?? {});
  const strict = opts.strict ?? true;
  const ackTimeoutMs = opts.ackTimeoutMs ?? 2_000;
  if (lastKnownNamespace === namespace) {
    lastKnownNamespace = null;
  }
  const sw = opts.serviceWorker ?? getDefaultServiceWorkerContainer();
  const activeWorker = await resolveActiveSwWorker(sw);
  const swAckPromise = activeWorker
    ? postSwMessageWithAck(
        activeWorker,
        { type: "INKADE_SW_PURGE_NAMESPACE", namespace },
        ackTimeoutMs,
      )
    : null;

  const hasCaches = typeof caches !== "undefined" && typeof caches.delete === "function";
  let pageCacheError: unknown = null;
  if (hasCaches) {
    try {
      await caches.delete(`${ATTACHMENT_CACHE_PREFIX}${namespace}`);
    } catch (err) {
      pageCacheError = err;
    }
  }

  const swAck = swAckPromise ? await swAckPromise : null;
  if (pageCacheError !== null) {
    if (strict) {
      throw pageCacheError instanceof Error
        ? pageCacheError
        : new Error(typeof pageCacheError === "string" ? pageCacheError : "CacheStorage delete failed");
    }
    console.warn("[pwa-update] CacheStorage purge failed in non-strict mode", pageCacheError);
  }
  if (swAck && !swAck.ok && strict && (!hasCaches || !swAck.timedOut)) {
    throw new Error(swAck.error ?? "Service Worker failed purging attachment cache");
  }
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
    if (typeof window !== "undefined" && isPublicOrPreAuthRoute(window.location.pathname)) {
      // Public/pre-auth routes have no WebSyncProvider to own stale-chunk recovery; escape the
      // reload loop by activating the waiting SW (or performing a standalone reload) directly.
      void activateWaitingSwAndReload({ serviceWorker: sw }).catch(() => {
        // Best-effort recovery; the route error fallback remains available.
      });
    }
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
        return reg.update().catch((err: unknown) => {
          ignoreExpectedError(err, "network_offline");
        });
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

interface ActivateWaitingSwAndReloadOptions {
  readonly serviceWorker?: ServiceWorkerContainerLike | undefined;
  readonly locationReload?: (() => void) | undefined;
  readonly fallbackReloadTimeoutMs?: number | undefined;
}

/**
 * Standalone stale-chunk / update recovery usable outside `WebSyncProvider` (public, share, invite,
 * and pre-auth login routes). Activates a waiting service worker if present and reloads once.
 */
export async function activateWaitingSwAndReload(
  options: ActivateWaitingSwAndReloadOptions = {},
): Promise<void> {
  if (pendingStandaloneActivation) return pendingStandaloneActivation;
  const run = (async (): Promise<void> => {
    const sw = options.serviceWorker ?? getDefaultServiceWorkerContainer();
    const reload =
      options.locationReload ??
      (() => {
        if (typeof window !== "undefined") window.location.reload();
      });
    const reg =
      activeRegistration ??
      (sw && typeof sw.getRegistration === "function"
        ? ((await sw.getRegistration(withBasePath("/")).catch((err: unknown) => {
            ignoreExpectedError(err, "storage_unavailable");
            return undefined;
          })) ?? null)
        : null);
    if (!sw || !reg?.waiting) {
      updateSnapshot({ updating: false, updateAvailable: false, preloadErrorDetected: false });
      reload();
      return;
    }
    const waitingWorker = reg.waiting;
    updateSnapshot({ updating: true });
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
        updateSnapshot({ updating: false, updateAvailable: false, preloadErrorDetected: false });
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
  })();
  pendingStandaloneActivation = run;
  try {
    await run;
  } finally {
    if (pendingStandaloneActivation === run) pendingStandaloneActivation = null;
  }
}
