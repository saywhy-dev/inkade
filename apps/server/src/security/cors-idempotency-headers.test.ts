import { describe, expect, test } from "bun:test";
import { createTestApp, registerAutoCleanup } from "../test/harness.ts";

registerAutoCleanup();

describe("CORS preflight for idempotent create requests", () => {
  test("advertises both canonical and prefixed idempotency headers for allowed origins", async () => {
    const { instance } = await createTestApp({ prefix: "inkade-cors-idem-", inMemory: true });
    const preflight = await instance.app.request("http://localhost/api/v1/documents", {
      method: "OPTIONS",
      headers: {
        origin: "http://localhost:5173",
        "access-control-request-method": "POST",
        "access-control-request-headers":
          "content-type, Idempotency-Key, X-Inkade-Idempotency-Key",
      },
    });
    expect(preflight.status).toBe(204);
    const allowHeaders = preflight.headers.get("access-control-allow-headers")?.toLowerCase() ?? "";
    expect(allowHeaders).toContain("idempotency-key");
    expect(allowHeaders).toContain("x-inkade-idempotency-key");
    expect(preflight.headers.get("access-control-allow-origin")).toBe("http://localhost:5173");
  });
});
