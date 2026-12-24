import { afterEach, describe, expect, test } from "bun:test";
import { connect } from "node:net";
import {
  cleanupAllTestServers,
  createTestApp,
  startTestServer,
} from "../test/harness.ts";
import {
  DEFAULT_JSON_BODY_MAX_BYTES,
  DOCUMENT_JSON_BODY_MAX_BYTES,
  MCP_JSON_BODY_MAX_BYTES,
} from "./http-body-limit.ts";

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
        expect(res.status).toBe(413);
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
          expect(body.error.data?.code).toBe("PAYLOAD_TOO_LARGE");
          expect(body.error.data?.details?.maxBytes).toBe(DOCUMENT_JSON_BODY_MAX_BYTES);
        } else {
          const body = (await res.json()) as {
            error: { code: string; message: string; details?: { maxBytes?: number } };
          };
          expect(body.error.code).toBe("PAYLOAD_TOO_LARGE");
          expect(body.error.message).toContain("exceeds maximum");
          expect(body.error.details?.maxBytes).toBe(DOCUMENT_JSON_BODY_MAX_BYTES);
        }
        // The read aborts after the budget, never after buffering all 12 MiB.
        expect(Date.now() - startedAt).toBeLessThan(5_000);
      }
    } finally {
      await harness.cleanup();
    }
  });

  test("document and MCP write caps are aligned at 6.25 MiB while default JSON/sync stay at 3 MiB", async () => {
    const harness = await createTestApp({
      prefix: "inkade-json-body-split-budget-",
      inMemory: true,
      localAutoAuth: true,
    });
    const { instance } = harness;
    try {
      expect(MCP_JSON_BODY_MAX_BYTES).toBe(DOCUMENT_JSON_BODY_MAX_BYTES);
      expect(DOCUMENT_JSON_BODY_MAX_BYTES).toBe(6.25 * 1024 * 1024);
      expect(DEFAULT_JSON_BODY_MAX_BYTES).toBe(3 * 1024 * 1024);
      const overDocument = JSON.stringify({
        spaceId: "spc_inbox",
        kind: "article",
        title: "too large",
        contentMarkdown: "x".repeat(DOCUMENT_JSON_BODY_MAX_BYTES),
      });
      for (const path of ["/api/v1/documents", "/mcp"]) {
        const res = await instance.app.request(`http://inkade.test${path}`, {
          method: "POST",
          headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
          body: overDocument,
        });
        expect(res.status).toBe(413);
        expect(res.headers.get("connection")?.toLowerCase()).toBe("close");
        const body = (await res.json()) as {
          error?: {
            code?: string | number;
            details?: { maxBytes?: number };
            data?: { code?: string; details?: { maxBytes?: number } };
          };
        };
        if (path === "/mcp") {
          expect(body.error?.code).toBe(-32600);
          expect(body.error?.data?.code).toBe("PAYLOAD_TOO_LARGE");
          expect(body.error?.data?.details?.maxBytes).toBe(DOCUMENT_JSON_BODY_MAX_BYTES);
        } else {
          expect(body.error?.code).toBe("PAYLOAD_TOO_LARGE");
          expect(body.error?.details?.maxBytes).toBe(DOCUMENT_JSON_BODY_MAX_BYTES);
        }
      }
      const syncBody = JSON.stringify({
        clientId: "body-budget-client",
        protocolVersion: 4,
        mutations: [],
        pad: "y".repeat(DEFAULT_JSON_BODY_MAX_BYTES),
      });
      const syncRes = await instance.app.request("http://inkade.test/api/v1/sync/push", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: syncBody,
      });
      expect(syncRes.status).toBe(413);
      const syncJson = (await syncRes.json()) as {
        error: { code: string; details?: { maxBytes?: number } };
      };
      expect(syncJson.error.code).toBe("PAYLOAD_TOO_LARGE");
      expect(syncJson.error.details?.maxBytes).toBe(DEFAULT_JSON_BODY_MAX_BYTES);
    } finally {
      await harness.cleanup();
    }
  });

  test("MCP accepts a 6 MiB JSON body and rejects 6.4 MiB at the 6.25 MiB boundary", async () => {
    const harness = await createTestApp({
      prefix: "inkade-mcp-body-boundary-",
      inMemory: true,
      localAutoAuth: true,
    });
    const { instance } = harness;
    try {
      const under = JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/list",
        params: {},
        pad: "z".repeat(6 * 1024 * 1024),
      });
      const underRes = await instance.app.request("http://inkade.test/mcp", {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
        body: under,
      });
      expect(underRes.status).not.toBe(413);
      const over = JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/list",
        params: {},
        pad: "z".repeat(Math.ceil(6.4 * 1024 * 1024)),
      });
      const overRes = await instance.app.request("http://inkade.test/mcp", {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
        body: over,
      });
      expect(overRes.status).toBe(413);
      const overBody = (await overRes.json()) as { error: { data?: { code?: string } } };
      expect(overBody.error.data?.code).toBe("PAYLOAD_TOO_LARGE");
    } finally {
      await harness.cleanup();
    }
  });

  test("real HTTP/1.1 declared oversize receives 413 + FIN and leaves the Bun fetch pool healthy", async () => {
    const server = await startTestServer({
      prefix: "inkade-body-fin-",
      inMemory: true,
      localAutoAuth: true,
    });
    try {
      const port = Number(new URL(server.baseUrl).port);
      const socketOutcome = await new Promise<{ readonly header: string; readonly closed: boolean }>((resolve, reject) => {
        const socket = connect(port, "127.0.0.1");
        let header = "";
        let settled = false;
        const finish = (closed: boolean): void => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          socket.destroy();
          resolve({ header, closed });
        };
        const timer = setTimeout(() => finish(false), 1_500);
        socket.on("connect", () => {
          socket.write(
            "POST /api/v1/documents HTTP/1.1\r\n" +
              `Host: 127.0.0.1:${port}\r\n` +
              "Content-Type: application/json\r\n" +
              "Content-Length: 7000000\r\n\r\n{}",
          );
        });
        socket.on("data", (chunk) => {
          header += chunk.toString("utf8");
        });
        socket.on("close", () => finish(true));
        socket.on("error", (err) => {
          if (!settled) reject(err);
        });
      });
      expect(socketOutcome.header).toContain("413");
      expect(socketOutcome.closed).toBe(true);

      const started = Date.now();
      const health = await fetch(`${server.baseUrl}/api/v1/health`);
      expect(health.status).toBe(200);
      expect(Date.now() - started).toBeLessThan(1_000);

      const pool413 = await fetch(`${server.baseUrl}/api/v1/documents`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          spaceId: "spc_inbox",
          kind: "article",
          title: "pool probe",
          contentMarkdown: "x".repeat(Math.ceil(6.4 * 1024 * 1024)),
        }),
      });
      expect(pool413.status).toBe(413);
      const afterPool = await fetch(`${server.baseUrl}/api/v1/health`);
      expect(afterPool.status).toBe(200);
    } finally {
      await server.cleanup();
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
