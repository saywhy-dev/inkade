import { describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { InkadeError } from "@inkade/core";
import { createTestApp, makeOwnerPrincipal, registerAutoCleanup } from "../../test/harness.ts";
import type { InkadeAppEnv } from "../../types.ts";
import { createRestAuditMiddleware } from "./audit-middleware.ts";

registerAutoCleanup();

describe("createRestAuditMiddleware", () => {
  test("records allowed mutations and denied errors while skipping reads, 4xx/5xx, non-access errors, missing principals, and pre-recorded sinks", async () => {
    const { instance } = await createTestApp({ inMemory: true, seedMode: "structure_only" });
    const { audit, wake } = instance.services;
    const owner = makeOwnerPrincipal();

    const buildApp = (opts?: { readonly omitPrincipal?: boolean }) => {
      const app = new Hono<InkadeAppEnv>();
      app.use("*", async (c, next) => {
        if (!opts?.omitPrincipal) {
          c.set("principal", owner);
        }
        await next();
      });
      app.use("*", createRestAuditMiddleware(audit, wake));
      app.get("/api/v1/events", (c) => c.text("sse"));
      app.get("/api/v1/viewer-context", (c) => c.json({ ok: true }));
      app.get("/api/v1/read-head", (c) => c.body(null, 204));
      app.on(["OPTIONS"], "/api/v1/read-options", (c) => c.body(null, 204));
      app.get("/api/v1/read", (c) => c.json({ ok: true }));
      app.post("/api/v1/write-ok", (c) => c.json({ ok: true }, 201));
      app.post("/api/v1/write-400", (c) => c.json({ error: "bad" }, 400));
      app.post("/api/v1/write-recorded", (c) => {
        const sink = c.get("execCtx").auditSink;
        if (sink) sink.recorded = true;
        return c.json({ ok: true }, 200);
      });
      app.get("/api/v1/denied", () => {
        throw new InkadeError("FORBIDDEN", "blocked by scope");
      });
      app.post("/api/v1/validation-err", () => {
        throw new InkadeError("VALIDATION_ERROR", "invalid payload");
      });
      app.onError((err, c) => c.json({ message: err.message }, 500));
      return app;
    };

    const countLogs = async () => (await audit.listLogs(owner, { limit: 100 })).length;

    const app = buildApp();
    expect((await app.request("http://inkade.test/api/v1/events")).status).toBe(200);
    expect((await app.request("http://inkade.test/api/v1/viewer-context")).status).toBe(200);
    expect((await app.request("http://inkade.test/api/v1/read")).status).toBe(200);
    expect((await app.request("http://inkade.test/api/v1/read-head", { method: "HEAD" })).status).toBe(204);
    expect((await app.request("http://inkade.test/api/v1/read-options", { method: "OPTIONS" })).status).toBe(204);
    expect((await app.request("http://inkade.test/api/v1/write-400", { method: "POST" })).status).toBe(400);
    expect((await app.request("http://inkade.test/api/v1/write-recorded", { method: "POST" })).status).toBe(200);
    expect((await app.request("http://inkade.test/api/v1/validation-err", { method: "POST" })).status).toBe(500);
    expect(await countLogs()).toBe(0);

    // No principal on mutation -> skipped.
    const anonApp = buildApp({ omitPrincipal: true });
    expect((await anonApp.request("http://inkade.test/api/v1/write-ok", { method: "POST" })).status).toBe(201);
    expect(await countLogs()).toBe(0);

    // Successful mutation -> recorded as allowed.
    expect((await app.request("http://inkade.test/api/v1/write-ok", { method: "POST" })).status).toBe(201);
    const afterAllowed = await audit.listLogs(owner, { limit: 100 });
    expect(afterAllowed).toHaveLength(1);
    expect(afterAllowed[0]).toMatchObject({
      action: "POST /api/v1/write-ok",
      decision: "allowed",
    });

    // Denied error on GET -> recorded as denied.
    expect((await app.request("http://inkade.test/api/v1/denied")).status).toBe(500);
    const afterDenied = await audit.listLogs(owner, { limit: 100 });
    expect(afterDenied).toHaveLength(2);
    expect(afterDenied.some((log) => log.action === "GET /api/v1/denied" && log.decision === "denied")).toBe(true);
  });
});
