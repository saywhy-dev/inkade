import "../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, test } from "bun:test";
import { INKADE_EMBED_PROTOCOL } from "@inkade/core/pure";
import React, { act } from "react";
import {
  createRoot,
  installWebDomHarness,
  type WebDomHarness,
} from "../test-utils/dom-harness.ts";
import {
  resolveParentOriginFromReferrer,
  useEmbedBridge,
  type EmbedBridgeApi,
} from "./embed-bridge.ts";

describe("embed bridge parent origin resolution", () => {
  test("returns the exact http(s) origin of the embedding document", () => {
    expect(resolveParentOriginFromReferrer("https://ide.example/app?tab=1#x")).toBe(
      "https://ide.example",
    );
    expect(resolveParentOriginFromReferrer("http://127.0.0.1:5210/host.html")).toBe(
      "http://127.0.0.1:5210",
    );
  });

  test("never falls back to a wildcard target origin", () => {
    const referrers = [
      "",
      undefined,
      null,
      "null",
      "about:blank",
      "javascript:alert(1)",
      "data:text/html,<script>alert(1)</script>",
      "file:///etc/passwd",
      "not a url",
    ];
    let refusals = 0;
    for (const referrer of referrers) {
      const resolved = resolveParentOriginFromReferrer(referrer);
      expect(resolved).not.toBe("*");
      if (resolved === null) refusals += 1;
    }
    expect(refusals).toBe(referrers.length);
  });
});

describe("useEmbedBridge origin locking and unmount rejection", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    harness?.cleanup();
    harness = null;
  });

  test("locks parentOrigin on host.hello, rejects foreign-origin messages afterwards, and rejects pending requests on unmount", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const postedToParent: Array<{ readonly message: unknown; readonly targetOrigin: string }> = [];
    const fakeParentWindow = {
      postMessage(message: unknown, targetOrigin: string) {
        postedToParent.push({ message, targetOrigin });
      },
    } as unknown as Window;

    Object.defineProperty(window, "parent", {
      configurable: true,
      value: fakeParentWindow,
    });

    const navigatedPaths: string[] = [];
    let bridgeApi!: EmbedBridgeApi;

    function BridgeProbe() {
      bridgeApi = useEmbedBridge({
        enabled: true,
        currentPath: "/daily",
        onNavigatePath: (path) => navigatedPaths.push(path),
      });
      return React.createElement("div", { "data-connected": String(bridgeApi.connected) });
    }

    const root = createRoot(harness.container);
    await act(async () => {
      root.render(React.createElement(BridgeProbe));
      await Promise.resolve();
    });

    // Before host.hello locks parentOrigin, host.navigate is ignored and no wildcard ready was sent
    expect(postedToParent).toHaveLength(0);
    act(() => {
      window.dispatchEvent(
        new window.MessageEvent("message", {
          origin: "https://ide.trusted.test",
          source: fakeParentWindow as unknown as MessageEventSource,
          data: {
            protocol: INKADE_EMBED_PROTOCOL,
            type: "host.navigate",
            payload: { path: "/premature" },
          },
        }),
      );
    });
    expect(navigatedPaths).toEqual([]);

    // Valid host.hello locks parentOrigin to https://ide.trusted.test and replies with inkade.ready
    await act(async () => {
      window.dispatchEvent(
        new window.MessageEvent("message", {
          origin: "https://ide.trusted.test",
          source: fakeParentWindow as unknown as MessageEventSource,
          data: {
            protocol: INKADE_EMBED_PROTOCOL,
            type: "host.hello",
            payload: {
              hostId: "cursor",
              capabilities: ["copy_clipboard"],
            },
          },
        }),
      );
      await Promise.resolve();
    });

    expect(bridgeApi.connected).toBe(true);
    expect(bridgeApi.canCopyClipboard).toBe(true);
    expect(postedToParent).toHaveLength(1);
    expect(postedToParent[0]?.targetOrigin).toBe("https://ide.trusted.test");
    expect((postedToParent[0]?.message as { type?: string }).type).toBe("inkade.ready");

    // Foreign-origin message from same source is dropped after lock
    act(() => {
      window.dispatchEvent(
        new window.MessageEvent("message", {
          origin: "https://evil.attacker.test",
          source: fakeParentWindow as unknown as MessageEventSource,
          data: {
            protocol: INKADE_EMBED_PROTOCOL,
            type: "host.navigate",
            payload: { path: "/evil" },
          },
        }),
      );
    });
    expect(navigatedPaths).toEqual([]);

    // Locked-origin host.navigate succeeds
    act(() => {
      window.dispatchEvent(
        new window.MessageEvent("message", {
          origin: "https://ide.trusted.test",
          source: fakeParentWindow as unknown as MessageEventSource,
          data: {
            protocol: INKADE_EMBED_PROTOCOL,
            type: "host.navigate",
            payload: { path: "/tasks" },
          },
        }),
      );
    });
    expect(navigatedPaths).toEqual(["/tasks"]);

    // In-flight request is rejected cleanly when the hook unmounts
    const pendingErrPromise = bridgeApi
      .requestCopy("hello world")
      .then(() => null)
      .catch((err: unknown) => err);
    await act(async () => {
      root.unmount();
      await Promise.resolve();
    });

    const caughtErr = await pendingErrPromise;
    expect(caughtErr).toBeInstanceOf(Error);
    expect((caughtErr as Error).message).toBe("Host bridge closed");
  });
});
