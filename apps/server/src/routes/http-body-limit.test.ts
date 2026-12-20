import { afterEach, describe, expect, test } from "bun:test";
import { cleanupAllTestServers, createTestApp } from "../test/harness.ts";
import { DEFAULT_JSON_BODY_MAX_BYTES } from "./http-body-limit.ts";

afterEach(cleanupAllTestServers);

const CHUNK_BYTES = 256 * 1024;
const CHUNK_COUNT = 48; // 12 MiB, deliberately far above the 2 MiB JSON budget.

function oversizedJsonStream(): ReadableStream<Uint8Array> {
  const chunk = new Uint8Array(CHUNK_BYTES).fill(0x78);
  let sent = 0;
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      await Bun.sleep(0);
      if (sent >= CHUNK_COUNT) {
        controller.close();
        return;
      }
      controller.enqueue(chunk);
      sent += 1;
    },
  });
}

describe("streaming JSON body budget", () => {
  test("12 MiB chunked JSON is rejected mid-stream with Connection: close on /documents and /mcp", async () => {
    const harness = await createTestApp({
      prefix: "inkade-json-body-budget-",
      inMemory: true,
      localAutoAuth: true,
    });
    const { instance } = harness;
    try {
      for (const path of ["/api/v1/documents", "/mcp"]) {
        const startedAt = Date.now();
        const res = await instance.app.request(`http://inkade.test${path}`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
          },
          body: oversizedJsonStream(),
          // @ts-expect-error Bun accepts duplex streaming bodies for Request-like calls.
          duplex: "half",
        });
        expect(res.status).toBe(400);
        expect(res.headers.get("connection")?.toLowerCase()).toBe("close");
        if (path === "/mcp") {
          const body = (await res.json()) as {
            jsonrpc: string;
            id: null;
            error: {
              code: number;
              message: string;
              data?: { code?: string; details?: { maxBytes?: number } };
            };
          };
          expect(body.jsonrpc).toBe("2.0");
          expect(body.id).toBeNull();
          expect(body.error.code).toBe(-32600);
          expect(body.error.message).toContain("exceeds maximum");
          expect(body.error.data?.code).toBe("VALIDATION_ERROR");
          expect(body.error.data?.details?.maxBytes).toBe(DEFAULT_JSON_BODY_MAX_BYTES);
        } else {
          const body = (await res.json()) as {
            error: { code: string; message: string; details?: { maxBytes?: number } };
          };
          expect(body.error.code).toBe("VALIDATION_ERROR");
          expect(body.error.message).toContain("exceeds maximum");
          expect(body.error.details?.maxBytes).toBe(DEFAULT_JSON_BODY_MAX_BYTES);
        }
        // The read aborts after the budget, never after buffering all 12 MiB.
        expect(Date.now() - startedAt).toBeLessThan(5_000);
      }
    } finally {
      await harness.cleanup();
    }
  });

  test("a 2 MiB document write keeps /health responsive", async () => {
    const harness = await createTestApp({
      prefix: "inkade-large-doc-health-",
      inMemory: true,
      localAutoAuth: true,
    });
    const { instance } = harness;
    try {
      const healthLatencies: number[] = [];
      let sampling = true;
      const sampler = (async () => {
        while (sampling) {
          const startedAt = performance.now();
          const response = await instance.app.request("http://inkade.test/api/v1/health");
          expect(response.status).toBe(200);
          healthLatencies.push(performance.now() - startedAt);
          await Bun.sleep(5);
        }
      })();

      const createResponse = await instance.app.request("http://inkade.test/api/v1/documents", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          spaceId: "spc_inbox",
          kind: "article",
          title: "large document",
          contentMarkdown: "D".repeat(2 * 1024 * 1024),
        }),
      });
      sampling = false;
      await sampler;

      expect(createResponse.status).toBe(201);
      expect(healthLatencies.length).toBeGreaterThan(1);
      expect(Math.max(...healthLatencies)).toBeLessThan(200);
    } finally {
      await harness.cleanup();
    }
  });
});
