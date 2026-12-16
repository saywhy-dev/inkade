import type { Hono } from "hono";
import {
  aiRewriteStreamInputSchema,
  askRequestInputSchema,
  testEmbeddingInputSchema,
  updateAiSettingsInputSchema,
} from "@inkade/core";
import { defineCommand } from "../../application/command-contract.ts";
import type { InkadeServices } from "../../services/index.ts";
import type { InkadeAppEnv } from "../../types.ts";
import { streamJsonSseEvents } from "../http-io.ts";
import { zValidate } from "../validation.ts";

export function registerAiRoutes(
  router: Hono<InkadeAppEnv>,
  services: InkadeServices,
): void {
  // Every candidate base URL is DNS/SSRF-validated in the lock-free `prepare`, so the short
  // `commit` never resolves a hostname while holding `BEGIN IMMEDIATE`.
  const updateSettingsCommand = defineCommand<
    Parameters<InkadeServices["aiRewrite"]["prepareUpdateSettings"]>[1],
    Awaited<ReturnType<InkadeServices["aiRewrite"]["prepareUpdateSettings"]>>,
    Awaited<ReturnType<InkadeServices["aiRewrite"]["commitUpdateSettings"]>>
  >({
    kind: "ai.update_settings",
    auditAction: "update_ai_settings",
    mutating: true,
    mutatesSync: false,
    prepare: ({ principal, input }) => services.aiRewrite.prepareUpdateSettings(principal, input),
    commit: ({ principal, input, execCtx }) =>
      services.aiRewrite.commitUpdateSettings(principal, input, execCtx),
  });

  router.get("/ai/settings", async (c) => {
    const settings = await services.aiRewrite.getSettings(c.get("principal"));
    return c.json({ settings });
  });

  router.put("/ai/settings", zValidate("json", updateAiSettingsInputSchema), async (c) => {
    const settings = await services.commandPipeline.run(
      updateSettingsCommand,
      c.get("principal"),
      c.req.valid("json"),
      c.get("execCtx"),
    );
    return c.json({ settings });
  });

  router.post("/ai/test-embedding", zValidate("json", testEmbeddingInputSchema), async (c) => {
    const result = await services.semanticSearch.testEmbeddingConnection(
      c.get("principal"),
      c.req.valid("json"),
    );
    return c.json(result);
  });

  router.post("/ai/rewrite/stream", zValidate("json", aiRewriteStreamInputSchema), async (c) => {
    const prepared = await services.aiRewrite.prepareRewrite(
      c.get("principal"),
      c.req.valid("json"),
    );

    return streamJsonSseEvents(
      c,
      (signal) => services.aiRewrite.streamPreparedRewrite(prepared, signal),
      "AI stream error",
      { initialComment: ": connected\n\n" },
    );
  });

  router.post("/ask", zValidate("json", askRequestInputSchema), async (c) => {
    const validated = await services.ask.validateAsk(c.get("principal"), c.req.valid("json"));

    return streamJsonSseEvents(
      c,
      (signal) => services.ask.streamValidatedAsk(validated, signal),
      "Ask stream error",
      { initialComment: ": connected\n\n" },
    );
  });
}
