import { describe, expect, test } from "bun:test";
import { createTestApp, registerAutoCleanup } from "../../test/harness.ts";

registerAutoCleanup();

describe("SSE replay cleanup", () => {
  test("releases replay window and subscription when scope filtering throws", async () => {
    const { instance } = await createTestApp({ prefix: "inkade-sse-cleanup-", inMemory: true });
    const hub = instance.sseHub;
    const originalOpen = hub.openReplayWindow.bind(hub);
    const originalSubscribe = hub.subscribe.bind(hub);
    let closed = 0;
    let unsubscribed = 0;

    hub.openReplayWindow = (...args) => {
      const window = originalOpen(...args);
      const originalClose = window.close.bind(window);
      window.close = () => {
        closed += 1;
        originalClose();
      };
      return window;
    };
    hub.subscribe = (...args) => {
      const unsubscribe = originalSubscribe(...args);
      return () => {
        unsubscribed += 1;
        unsubscribe();
      };
    };
    hub.filterEventsForScope = () => Promise.reject(new Error("scope filter exploded"));

    const controller = new AbortController();
    const abortTimer = setTimeout(() => controller.abort(), 1_500);
    try {
      const response = await instance.app.request("http://localhost/api/v1/events", {
        headers: { "Last-Event-ID": "0" },
        signal: controller.signal,
      });
      await response.arrayBuffer().catch(() => undefined);
    } finally {
      clearTimeout(abortTimer);
      controller.abort();
    }

    expect(closed).toBeGreaterThan(0);
    expect(unsubscribed).toBeGreaterThan(0);
  });
});
