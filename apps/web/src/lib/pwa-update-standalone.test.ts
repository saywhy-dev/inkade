import "../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import { installWebDomHarness, type WebDomHarness } from "../test-utils/dom-harness.ts";
import {
  activateWaitingSwAndReload,
  isPublicOrPreAuthRoute,
  type ServiceWorkerContainerLike,
  type ServiceWorkerRegistrationLike,
} from "./pwa-update.ts";

function makeSwMock(options: { readonly waiting: boolean }) {
  const controllerListeners = new Set<() => void>();
  const postedToWaiting: unknown[] = [];
  const waitingWorker: { postMessage(message: unknown): void } | null = options.waiting
    ? {
        postMessage(message: unknown) {
          postedToWaiting.push(message);
        },
      }
    : null;
  const registration: ServiceWorkerRegistrationLike = {
    get waiting() {
      return waitingWorker;
    },
    installing: null,
    active: { postMessage: () => undefined },
    update: () => Promise.resolve(),
    addEventListener: () => undefined,
  };
  const sw: ServiceWorkerContainerLike = {
    controller: { postMessage: () => undefined },
    ready: Promise.resolve({ active: registration.active ?? null }),
    register: () => Promise.resolve(registration),
    getRegistration: () => Promise.resolve(registration),
    addEventListener(type, listener) {
      if (type === "controllerchange") controllerListeners.add(listener);
    },
    removeEventListener(type, listener) {
      if (type === "controllerchange") controllerListeners.delete(listener);
    },
  };
  return {
    sw,
    postedToWaiting,
    emitControllerChange() {
      for (const listener of [...controllerListeners]) listener();
    },
  };
}

describe("standalone PWA stale-chunk recovery", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    delete window.__INKADE_BASE_PATH__;
    harness?.cleanup();
    harness = null;
  });

  it("classifies public/pre-auth routes with basePath stripped and keeps authenticated routes out", () => {
    harness = installWebDomHarness({ url: "https://host.example/notes/share/tok", locale: "en-US" });
    window.__INKADE_BASE_PATH__ = "/notes";
    expect(isPublicOrPreAuthRoute("/notes/share/tok")).toBe(true);
    expect(isPublicOrPreAuthRoute("/notes/site/garden")).toBe(true);
    expect(isPublicOrPreAuthRoute("/notes/invite/abc")).toBe(true);
    expect(isPublicOrPreAuthRoute("/notes/quick-capture")).toBe(true);
    expect(isPublicOrPreAuthRoute("/notes/")).toBe(true);
    expect(isPublicOrPreAuthRoute("/notes/spaces")).toBe(false);
    expect(isPublicOrPreAuthRoute("/notes/docs/doc_1")).toBe(false);
  });

  it("activates a waiting service worker and reloads once on controllerchange", async () => {
    harness = installWebDomHarness({ url: "https://host.example/notes/", locale: "en-US" });
    window.__INKADE_BASE_PATH__ = "/notes";
    const mocked = makeSwMock({ waiting: true });
    let reloads = 0;
    const activation = activateWaitingSwAndReload({
      serviceWorker: mocked.sw,
      locationReload: () => {
        reloads += 1;
      },
      fallbackReloadTimeoutMs: 500,
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(mocked.postedToWaiting).toEqual([{ type: "INKADE_SKIP_WAITING" }]);
    expect(reloads).toBe(0);
    mocked.emitControllerChange();
    await activation;
    expect(reloads).toBe(1);
  });

  it("reloads immediately when no waiting worker exists", async () => {
    harness = installWebDomHarness({ url: "https://host.example/" });
    const mocked = makeSwMock({ waiting: false });
    let reloads = 0;
    await activateWaitingSwAndReload({
      serviceWorker: mocked.sw,
      locationReload: () => {
        reloads += 1;
      },
    });
    expect(mocked.postedToWaiting).toEqual([]);
    expect(reloads).toBe(1);
  });
});
