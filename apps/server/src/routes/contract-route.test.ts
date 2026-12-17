import { describe, expect, test } from "bun:test";
import { Hono } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { z } from "zod";
import { isInkadeError } from "@inkade/core";
import { defineEndpointDescriptor } from "@inkade/core/contracts";
import {
  contractJson,
  v1Subpath,
  validateContractJson,
  validateContractParam,
  validateContractQuery,
} from "./contract-route.ts";

describe("contract-route server helpers", () => {
  const sampleEndpoint = defineEndpointDescriptor<
    "POST",
    "/api/v1/items/:id",
    { readonly id: string },
    { readonly dryRun?: boolean | undefined },
    { readonly title: string },
    { readonly id: string; readonly title: string; readonly dryRun: boolean },
    readonly [200, 201]
  >({
    method: "POST",
    path: "/api/v1/items/:id",
    statuses: [200, 201] as const,
  });

  test("v1Subpath strips /api/v1 prefix and rejects non-v1 paths", () => {
    expect(v1Subpath(sampleEndpoint)).toBe("/items/:id");
    const rootV1 = defineEndpointDescriptor<"GET", "/api/v1", Record<never, never>, Record<never, never>, undefined, { readonly ok: true }, readonly [200]>({
      method: "GET",
      path: "/api/v1",
      statuses: [200] as const,
    });
    expect(v1Subpath(rootV1)).toBe("/");

    const badEndpoint = defineEndpointDescriptor<"GET", "/internal/shutdown", Record<never, never>, Record<never, never>, undefined, { readonly ok: true }, readonly [200]>({
      method: "GET",
      path: "/internal/shutdown",
      statuses: [200] as const,
    });
    expect(() => v1Subpath(badEndpoint)).toThrow('Expected /api/v1 prefix on endpoint path "/internal/shutdown"');
  });

  test("validateContract* and contractJson enforce schemas, preserve headers, and support conditional 200/201", async () => {
    const app = new Hono();
    app.post(
      v1Subpath(sampleEndpoint),
      validateContractParam(z.object({ id: z.string().min(1) })),
      validateContractQuery(z.object({ dryRun: z.enum(["true", "false"]).optional() })),
      validateContractJson(z.object({ title: z.string().min(1) })),
      (c) => {
        const { id } = c.req.valid("param");
        const { dryRun } = c.req.valid("query");
        const { title } = c.req.valid("json");
        c.header("X-Inkade-Contract", "ok");
        const isDryRun = dryRun === "true";
        return contractJson(
          c,
          sampleEndpoint,
          { id, title, dryRun: isDryRun },
          isDryRun ? 200 : 201,
        );
      },
    );

    const created = await app.request("/items/itm_1", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "Hello" }),
    });
    expect(created.status).toBe(201);
    expect(created.headers.get("x-inkade-contract")).toBe("ok");
    expect(await created.json()).toEqual({ id: "itm_1", title: "Hello", dryRun: false });

    const dry = await app.request("/items/itm_1?dryRun=true", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "Hello" }),
    });
    expect(dry.status).toBe(200);
    expect(await dry.json()).toEqual({ id: "itm_1", title: "Hello", dryRun: true });
  });

  test("contractJson defaults to 200 without an explicit status and preserves response headers", async () => {
    const app = new Hono();
    app.get("/default-status", (c) => {
      c.header("X-Inkade-Contract", "default-status");
      return contractJson(c, sampleEndpoint, { id: "itm_1", title: "Hello", dryRun: false });
    });

    const res = await app.request("/default-status");
    expect(res.status).toBe(200);
    expect(res.headers.get("x-inkade-contract")).toBe("default-status");
    expect(await res.json()).toEqual({ id: "itm_1", title: "Hello", dryRun: false });
  });

  test("validateContract* rejects invalid param/query/json targets and enforces maxBytes", async () => {
    const app = new Hono();
    app.onError((err, c) => {
      if (isInkadeError(err)) {
        return c.json(
          {
            error: {
              code: err.code,
              message: err.message,
              ...(err.details ? { details: err.details } : {}),
            },
          },
          err.httpStatus as ContentfulStatusCode,
        );
      }
      return c.json({ error: { code: "INTERNAL_ERROR", message: String(err) } }, 500);
    });
    app.post(
      "/items/:id",
      validateContractParam(z.object({ id: z.string().regex(/^itm_/) })),
      validateContractQuery(z.object({ dryRun: z.enum(["true", "false"]).optional() })),
      validateContractJson(z.object({ title: z.string().min(1) }), { maxBytes: 64 }),
      (c) => {
        const { id } = c.req.valid("param");
        const { title } = c.req.valid("json");
        return contractJson(c, sampleEndpoint, { id, title, dryRun: false });
      },
    );

    const invalidParam = await app.request("/items/bad", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "Hello" }),
    });
    expect(invalidParam.status).toBe(400);
    const invalidParamBody = (await invalidParam.json()) as {
      error: { code: string; details?: { target?: string; issues?: unknown[] } };
    };
    expect(invalidParamBody.error.code).toBe("VALIDATION_ERROR");
    expect(invalidParamBody.error.details?.target).toBe("param");

    const invalidQuery = await app.request("/items/itm_1?dryRun=maybe", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "Hello" }),
    });
    expect(invalidQuery.status).toBe(400);
    const invalidQueryBody = (await invalidQuery.json()) as {
      error: { code: string; details?: { target?: string; issues?: unknown[] } };
    };
    expect(invalidQueryBody.error.code).toBe("VALIDATION_ERROR");
    expect(invalidQueryBody.error.details?.target).toBe("query");

    const invalidJson = await app.request("/items/itm_1", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "" }),
    });
    expect(invalidJson.status).toBe(400);
    const invalidJsonBody = (await invalidJson.json()) as {
      error: { code: string; details?: { target?: string; issues?: unknown[] } };
    };
    expect(invalidJsonBody.error.code).toBe("VALIDATION_ERROR");
    expect(invalidJsonBody.error.details?.target).toBe("json");

    const oversizeBody = await app.request("/items/itm_1", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "This payload is deliberately longer than sixty-four bytes" }),
    });
    expect(oversizeBody.status).toBe(400);
    const oversizeJson = (await oversizeBody.json()) as {
      error: { code: string; message: string; details?: { maxBytes?: number } };
    };
    expect(oversizeJson.error.code).toBe("VALIDATION_ERROR");
    expect(oversizeJson.error.message).toContain("exceeds maximum 64 bytes");
    expect(oversizeJson.error.details?.maxBytes).toBe(64);

    const valid = await app.request("/items/itm_1?dryRun=true", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "Hello" }),
    });
    expect(valid.status).toBe(200);
    expect(await valid.json()).toEqual({ id: "itm_1", title: "Hello", dryRun: false });
  });
});
