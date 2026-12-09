import type { Hono } from "hono";
import {
  apiTokenIdParamSchema,
  auditBatchIdParamSchema,
  auditLogIdParamSchema,
  batchRollbackInputSchema,
  createApiTokenInputSchema,
  InkadeError,
  listAuditBatchesQuerySchema,
  listAuditLogsQuerySchema,
  matchProjectScopeRulesInputSchema,
  projectRuleIdParamSchema,
  projectScopeRuleInputSchema,
  updateApiTokenInputSchema,
} from "@inkade/core";
import type { UseCaseDispatcher } from "../../application/dispatcher.ts";
import {
  DEFAULT_TOKEN_MUTATION_MAX_REQUESTS,
  DEFAULT_TOKEN_MUTATION_WINDOW_MS,
  isRateLimitDisabled,
  resolveRateLimitEnvOverride,
  SlidingWindowRateLimiter,
} from "../../lib/rate-limiter.ts";
import type { InkadeServices } from "../../services/index.ts";
import type { InkadeAppEnv, Principal } from "../../types.ts";
import { parseOptionalJsonBody } from "../http-io.ts";
import { zValidate } from "../validation.ts";

export function registerAdminRoutes(
  router: Hono<InkadeAppEnv>,
  services: InkadeServices,
  dispatcher: UseCaseDispatcher,
): void {
  // Online brute-force / abuse guard for API token minting, rotation, and revocation.
  const tokenMutationLimiter = new SlidingWindowRateLimiter({
    maxRequests: resolveRateLimitEnvOverride(
      "INKADE_TOKEN_MUTATION_MAX_REQUESTS",
      DEFAULT_TOKEN_MUTATION_MAX_REQUESTS,
    ),
    windowMs: resolveRateLimitEnvOverride(
      "INKADE_TOKEN_MUTATION_WINDOW_MS",
      DEFAULT_TOKEN_MUTATION_WINDOW_MS,
    ),
    message: "Too many API token mutations. Please wait before retrying.",
  });
  const tokenMutationRateLimitDisabled = isRateLimitDisabled();
  const consumeTokenMutationBudget = (principal: Principal): void => {
    if (tokenMutationRateLimitDisabled) return;
    tokenMutationLimiter.consume(
      principal.kind === "user" ? `user:${principal.userId}` : `token:${principal.tokenId}`,
    );
  };

  router.get("/tokens", async (c) => {
    const tokens = await services.token.listTokens(c.get("principal"));
    return c.json({ tokens });
  });

  router.post("/tokens", zValidate("json", createApiTokenInputSchema), async (c) => {
    const principal = c.get("principal");
    consumeTokenMutationBudget(principal);
    const created = await services.token.createToken(principal, c.req.valid("json"));
    return c.json(created, 201);
  });

  router.patch(
    "/tokens/:id",
    zValidate("param", apiTokenIdParamSchema),
    zValidate("json", updateApiTokenInputSchema),
    async (c) => {
      const principal = c.get("principal");
      consumeTokenMutationBudget(principal);
      const token = await services.token.updateToken(
        principal,
        c.req.valid("param").id,
        c.req.valid("json"),
      );
      return c.json({ token });
    },
  );

  router.post("/tokens/:id/revoke", zValidate("param", apiTokenIdParamSchema), async (c) => {
    const principal = c.get("principal");
    consumeTokenMutationBudget(principal);
    const token = await services.token.revokeToken(principal, c.req.valid("param").id);
    return c.json({ token });
  });

  router.get("/scope-rules", async (c) => {
    const rules = await services.scopeRule.listRules(c.get("principal"));
    return c.json({ rules });
  });

  router.post(
    "/scope-rules/match",
    zValidate("json", matchProjectScopeRulesInputSchema),
    async (c) => {
      const result = await services.scopeRule.matchRules(c.get("principal"), c.req.valid("json"));
      return c.json(result);
    },
  );

  router.post("/scope-rules", zValidate("json", projectScopeRuleInputSchema), async (c) => {
    const rule = await services.scopeRule.createRule(c.get("principal"), c.req.valid("json"));
    return c.json({ rule }, 201);
  });

  router.patch(
    "/scope-rules/:id",
    zValidate("param", projectRuleIdParamSchema),
    zValidate("json", projectScopeRuleInputSchema.partial()),
    async (c) => {
      const rule = await services.scopeRule.updateRule(
        c.get("principal"),
        c.req.valid("param").id,
        c.req.valid("json"),
      );
      return c.json({ rule });
    },
  );

  router.delete("/scope-rules/:id", zValidate("param", projectRuleIdParamSchema), async (c) => {
    const { id } = c.req.valid("param");
    await services.scopeRule.deleteRule(c.get("principal"), id);
    return c.json({ deleted: true, id });
  });

  router.get("/audit-logs", zValidate("query", listAuditLogsQuerySchema), async (c) => {
    const result = await dispatcher.dispatch({
      op: "get_audit_logs",
      principal: c.get("principal"),
      input: c.req.valid("query"),
      ctx: c.get("execCtx"),
    });
    return c.json(result);
  });

  router.post("/audit-logs/:id/rollback", zValidate("param", auditLogIdParamSchema), async (c) => {
    const result = await services.auditRollback.rollback(
      c.get("principal"),
      c.req.valid("param").id,
      c.get("execCtx"),
    );
    return c.json(result);
  });

  router.get("/audit-batches", zValidate("query", listAuditBatchesQuerySchema), async (c) => {
    const { limit } = c.req.valid("query");
    const batches = await services.audit.listBatchSummaries(c.get("principal"), limit);
    return c.json({ batches });
  });

  router.post(
    "/audit/batches/:batchId/rollback",
    zValidate("param", auditBatchIdParamSchema),
    async (c) => {
      const rawBody = await parseOptionalJsonBody<unknown>(c.req);
      const parsed = batchRollbackInputSchema.safeParse(rawBody);
      if (!parsed.success) {
        throw new InkadeError("VALIDATION_ERROR", "Invalid batch rollback payload", {
          issues: parsed.error.issues,
        });
      }
      const result = await services.auditRollback.rollbackBatch(
        c.get("principal"),
        c.req.valid("param").batchId,
        parsed.data,
        c.get("execCtx"),
      );
      return c.json(result);
    },
  );
}
