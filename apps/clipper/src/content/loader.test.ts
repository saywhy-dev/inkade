import { afterAll, describe, expect, test } from "bun:test";
import { installWebExtMock, type InstalledWebExtMock } from "../test-helpers/mock-webext.ts";

type Listener = (event: unknown) => void;

interface Harness {
  readonly sentMessages: unknown[];
  readonly sentPairingMessages: () => unknown[];
  readonly postedAcks: Array<{ readonly targetOrigin: string; readonly message: unknown }>;
  readonly dispatch: (data: unknown) => void;
  readonly setLocation: (origin: string, protocol: string, href: string) => void;
  readonly restore: () => void;
}

const prevWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
const prevDocument = Object.getOwnPropertyDescriptor(globalThis, "document");

function installHarness(origin: string): Harness {
  const windowListeners = new Map<string, Listener>();
  const postedAcks: Array<{ readonly targetOrigin: string; readonly message: unknown }> = [];

  const fakeWindow: Record<string, unknown> = {
    __inkadeLoaderAttached: false,
    location: { href: "https://inkade.app/clipper/pair", origin, protocol: "https:" },
    addEventListener(type: string, listener: Listener) {
      windowListeners.set(type, listener);
    },
    postMessage(message: unknown, targetOrigin: string) {
      postedAcks.push({ targetOrigin, message });
    },
  };
  Object.defineProperty(globalThis, "window", {
    value: fakeWindow,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, "document", {
    value: { addEventListener: () => {} },
    configurable: true,
    writable: true,
  });

  const webExt: InstalledWebExtMock = installWebExtMock({
    runtimeSendMessage: () =>
      Promise.resolve({ ok: true, tokenName: "Browser Clipper", spacesCount: 2 }),
  });

  const sentPairingMessages = (): unknown[] =>
    webExt.sentMessages.filter(
      (message) => (message as { readonly type?: string }).type === "INKADE_COMPLETE_PAIRING",
    );

  return {
    sentMessages: webExt.sentMessages,
    sentPairingMessages,
    postedAcks,
    dispatch(data: unknown) {
      windowListeners.get("message")?.({ source: fakeWindow, data });
    },
    setLocation(nextOrigin: string, protocol: string, href: string) {
      Object.defineProperty(fakeWindow, "location", {
        value: { href, origin: nextOrigin, protocol },
        configurable: true,
        writable: true,
      });
    },
    restore() {
      webExt.restore();
    },
  };
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 4; i++) {
    await new Promise<void>((resolve) => queueMicrotask(resolve));
  }
}

describe("@inkade/clipper content loader pairing bridge", () => {
  let harness: Harness | null = null;

  afterAll(() => {
    harness?.restore();
    if (prevWindow) Object.defineProperty(globalThis, "window", prevWindow);
    else Reflect.deleteProperty(globalThis, "window");
    if (prevDocument) Object.defineProperty(globalThis, "document", prevDocument);
    else Reflect.deleteProperty(globalThis, "document");
  });

  test("rejects short nonces, fails closed on a null origin, and ACKs only to the page origin", async () => {
    harness = installHarness("https://inkade.app");
    await import("./loader.ts");

    const pairingResponse = {
      type: "INKADE_CLIPPER_PAIRING_RESPONSE",
      serverUrl: "https://api.inkade.app",
      token: "tok_pairing",
    };

    harness.dispatch({ ...pairingResponse, nonce: "short" });
    await flushMicrotasks();
    expect(harness.sentPairingMessages()).toHaveLength(0);

    // A null-origin page (sandboxed or data: document) must never receive the pairing ACK.
    harness.setLocation("null", "about:", "about:blank");
    harness.dispatch({ ...pairingResponse, nonce: "nonce_0123456789abcdef" });
    await flushMicrotasks();
    expect(harness.sentPairingMessages()).toHaveLength(0);
    expect(harness.postedAcks).toHaveLength(0);

    harness.setLocation("https://inkade.app", "https:", "https://inkade.app/clipper/pair");
    harness.dispatch({ ...pairingResponse, nonce: "nonce_0123456789abcdef" });
    await flushMicrotasks();
    expect(harness.sentPairingMessages()).toHaveLength(1);
    expect(harness.postedAcks).toHaveLength(1);
    expect(harness.postedAcks[0]?.targetOrigin).toBe("https://inkade.app");
    expect(harness.postedAcks[0]?.message).toMatchObject({
      type: "INKADE_CLIPPER_PAIRING_ACK",
      nonce: "nonce_0123456789abcdef",
      ok: true,
    });
  });
});
