import { afterEach, describe, expect, test } from "bun:test";
import { resolveRateLimitClientKey } from "./lib/rate-limiter.ts";
import { SHUTDOWN_GRACE_MS, stopListeningServer } from "./index.ts";
import { cleanupAllTestServers, createTestApp } from "./test/harness.ts";

afterEach(cleanupAllTestServers);

describe("standard server entry wiring", () => {
  test("instance.fetch forwards the Bun server so auth rate limits key on the real peer", async () => {
    const { instance } = await createTestApp({
      prefix: "inkade-server-peer-",
      inMemory: true,
      localAutoAuth: true,
    });
    const request = new Request("http://127.0.0.1/api/v1/health");

    const response = await instance.fetch(request, {
      requestIP: () => ({ address: "203.0.113.9" }),
    });
    expect(response.status).toBe(200);
    // Without the forwarded server handle this key would collapse to the shared "anonymous" bucket.
    expect(resolveRateLimitClientKey(request, "anonymous", false)).toBe("peer:203.0.113.9");
  });

  test("graceful shutdown force-closes connections without leaving a pending soft stop", async () => {
    const stopCalls: Array<boolean | undefined> = [];
    const server = {
      stop(closeActiveConnections?: boolean): Promise<void> {
        stopCalls.push(closeActiveConnections);
        return Promise.resolve();
      },
    };

    await stopListeningServer(server);
    expect(stopCalls).toEqual([true]);
  });

  test("graceful shutdown returns after the grace window even when force-stop hangs", async () => {
    const server = {
      stop(): Promise<void> {
        return new Promise<void>(() => {});
      },
    };

    const startedAt = Date.now();
    await stopListeningServer(server);
    expect(Date.now() - startedAt).toBeLessThan(SHUTDOWN_GRACE_MS + 2_000);
  });
});
