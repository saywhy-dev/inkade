import type { Hono } from "hono";
import {
  aiRewriteStreamInputSchema,
  askRequestInputSchema,
  testEmbeddingInputSchema,
  updateAiSettingsInputSchema,
} from "@inkade/core";
import {
  GET_AI_SETTINGS_ENDPOINT,
  POST_AI_REWRITE_STREAM_ENDPOINT,
  POST_AI_TEST_EMBEDDING_ENDPOINT,
  POST_ASK_ENDPOINT,
  PUT_AI_SETTINGS_ENDPOINT,
} from "@inkade/core/contracts";
import { defineCommand } from "../../application/command-contract.ts";
import type { InkadeServices } from "../../services/index.ts";
import type { InkadeAppEnv } from "../../types.ts";
import {
  contractJson,
  v1Subpath,
  validateContractJson,
} from "../contract-route.ts";
import { streamJsonSseEvents } from "../http-io.ts";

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

  router.get(v1Subpath(GET_AI_SETTINGS_ENDPOINT), async (c) => {
    const settings = await services.aiRewrite.getSettings(c.get("principal"));
    return contractJson(c, GET_AI_SETTINGS_ENDPOINT, { settings });
  });

  router.put(
    v1Subpath(PUT_AI_SETTINGS_ENDPOINT),
    validateContractJson(PUT_AI_SETTINGS_ENDPOINT, updateAiSettingsInputSchema),
    async (c) => {
      const settings = await services.commandPipeline.run(
        updateSettingsCommand,
        c.get("principal"),
        c.req.valid("json"),
        c.get("execCtx"),
      );
      return contractJson(c, PUT_AI_SETTINGS_ENDPOINT, { settings });
    },
  );

  router.post(
    v1Subpath(POST_AI_TEST_EMBEDDING_ENDPOINT),
    validateContractJson(POST_AI_TEST_EMBEDDING_ENDPOINT, testEmbeddingInputSchema),
    async (c) => {
      const result = await services.semanticSearch.testEmbeddingConnection(
        c.get("principal"),
        c.req.valid("json"),
      );
      return contractJson(c, POST_AI_TEST_EMBEDDING_ENDPOINT, result);
    },
  );

  router.post(
    v1Subpath(POST_AI_REWRITE_STREAM_ENDPOINT),
    validateContractJson(POST_AI_REWRITE_STREAM_ENDPOINT, aiRewriteStreamInputSchema),
    async (c) => {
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
    },
  );

  router.post(
    v1Subpath(POST_ASK_ENDPOINT),
    validateContractJson(POST_ASK_ENDPOINT, askRequestInputSchema),
    async (c) => {
    const validated = await services.ask.validateAsk(c.get("principal"), c.req.valid("json"));

    return streamJsonSseEvents(
      c,
      (signal) => services.ask.streamValidatedAsk(validated, signal),
      "Ask stream error",
      { initialComment: ": connected\n\n" },
    );
  });
}
