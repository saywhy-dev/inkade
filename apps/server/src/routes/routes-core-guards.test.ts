import { describe, expect, spyOn, test } from "bun:test";
import * as fs from "node:fs";
import { Hono } from "hono";
import { asProjectId, asSpaceId, InkadeError } from "@inkade/core";
import { EmbedTicketManager } from "../auth/embed-ticket.ts";
import { createTestApp, makeOwnerPrincipal, registerAutoCleanup } from "../test/harness.ts";
import { createExecutionContext } from "../application/execution-context.ts";
import type { InkadeServices } from "../services/index.ts";
import type { InkadeAppEnv } from "../types.ts";
import { createApiV1Router } from "./api-v1.ts";
import { registerContextPackRoutes } from "./v1/context-packs.ts";
import { registerEntityRoutes } from "./v1/entities.ts";

registerAutoCleanup();

describe("core route guard boundaries (entities, context-packs, api-v1)", () => {
  test("entities GET /guidance/resolve forwards only defined query params", async () => {
    const calls: Array<Record<string, unknown>> = [];
    const fakeServices = {
      tag: {},
      entityPropertySchema: {},
      attachment: {},
      viewQuery: {},
      commandPipeline: {},
      guidance: {
        resolveGuidance: (_principal: unknown, input: Record<string, unknown>) => {
          calls.push(input);
          return Promise.resolve({
            sources: [],
            combinedMarkdown: "",
            totalTokens: 0,
            truncated: false,
          });
        },
      },
    } as unknown as InkadeServices;

    const app = new Hono<InkadeAppEnv>();
    app.use("*", async (c, next) => {
      c.set("principal", makeOwnerPrincipal());
      c.set("workspaceId", makeOwnerPrincipal().workspaceId);
      c.set("execCtx", createExecutionContext({ transport: "rest" }));
      await next();
    });
    registerEntityRoutes(app, fakeServices);

    const emptyRes = await app.request("http://localhost/guidance/resolve");
    expect(emptyRes.status).toBe(200);
    const fullRes = await app.request(
      `http://localhost/guidance/resolve?spaceId=${asSpaceId("spc_research")}&projectId=${asProjectId("prj_1")}&maxTotalTokens=1200`,
    );
    expect(fullRes.status).toBe(200);
    expect(calls[0]).toEqual({});
    expect(calls[1]).toEqual({
      spaceId: asSpaceId("spc_research"),
      projectId: asProjectId("prj_1"),
      maxTotalTokens: 1200,
    });
  });

  test("context-packs GET /connect/plugins/archive fails closed with 404 when archive is absent", async () => {
    const app = new Hono<InkadeAppEnv>();
    const fakeServices = { contextPack: {}, commandPipeline: {} } as unknown as InkadeServices;
    registerContextPackRoutes(app, fakeServices);
    app.onError((err, c) => {
      const status = (err as { httpStatus?: number }).httpStatus ?? 500;
      return c.json({ error: { code: (err as { code?: string }).code ?? "INTERNAL_ERROR" } }, status as 404);
    });

    const spy = spyOn(fs, "existsSync").mockReturnValue(false);
    const prevEnv = process.env.INKADE_PLUGINS_ZIP_PATH;
    delete process.env.INKADE_PLUGINS_ZIP_PATH;
    try {
      const res = await app.request("http://localhost/connect/plugins/archive");
      expect(res.status).toBe(404);
      const body = (await res.json()) as { error?: { code?: string } };
      expect(body.error?.code).toBe("NOT_FOUND");
    } finally {
      spy.mockRestore();
      if (prevEnv !== undefined) process.env.INKADE_PLUGINS_ZIP_PATH = prevEnv;
    }
  });

  test("api-v1 forwards trustProxy=true strictly to public forwarded-prefix resolution", async () => {
    const seenBasePaths: Array<string | undefined> = [];
    const harness = await createTestApp({ prefix: "inkade-apiv1-trust-", inMemory: true });
    const spy = spyOn(harness.instance.services.share, "getPublicShare").mockImplementation(
      (_token, options) => {
        seenBasePaths.push(options?.basePath ?? undefined);
        return Promise.reject(new InkadeError("NOT_FOUND", "probe"));
      },
    );
    try {
      const makeRouter = (trustProxy: boolean) =>
        createApiV1Router({
          kernel: harness.instance.kernel,
          auth: harness.instance.auth,
          embedTickets: new EmbedTicketManager(),
          sseHub: harness.instance.sseHub,
          services: harness.instance.services,
          principalMiddleware: async (_c, next) => next(),
          resolvePrincipal: () => {
            throw new Error("unused");
          },
          trustProxy,
        });

      const req = () =>
        new Request("http://localhost/public/shares/shr_testtoken1234567890", {
          headers: { "x-forwarded-prefix": "/proxied" },
        });
      await makeRouter(false).request(req());
      await makeRouter(true).request(req());
      expect(seenBasePaths).toEqual(["", "/proxied"]);
    } finally {
      spy.mockRestore();
    }
  });
});
