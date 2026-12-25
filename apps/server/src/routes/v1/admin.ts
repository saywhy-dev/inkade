import type { Hono } from "hono";
import {
  apiTokenIdParamSchema,
  AUDIT_PRINCIPAL_KINDS,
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
  type ProjectRuleId,
} from "@inkade/core";
import {
  DELETE_SCOPE_RULE_ENDPOINT,
  GET_ADMIN_MEMORY_DIAGNOSTICS_ENDPOINT,
  GET_API_TOKENS_ENDPOINT,
  GET_AUDIT_BATCHES_ENDPOINT,
  GET_AUDIT_BATCH_ROLLBACK_PREVIEW_ENDPOINT,
  GET_AUDIT_LOGS_ENDPOINT,
  GET_SCOPE_RULES_ENDPOINT,
  PATCH_API_TOKEN_ENDPOINT,
  PATCH_SCOPE_RULE_ENDPOINT,
  POST_API_TOKENS_ENDPOINT,
  POST_API_TOKEN_REVOKE_ENDPOINT,
  POST_AUDIT_BATCH_ROLLBACK_ENDPOINT,
  POST_AUDIT_LOG_ROLLBACK_ENDPOINT,
  POST_SCOPE_RULES_ENDPOINT,
  POST_SCOPE_RULES_MATCH_ENDPOINT,
} from "@inkade/core/contracts";
import { projectScopeRulePatchSchema } from "@inkade/core/validators";
import type { ServerMemoryDiagnosticsSnapshot } from "../../lib/memory-diagnostics.ts";
import {
  DEFAULT_TOKEN_MUTATION_MAX_REQUESTS,
  DEFAULT_TOKEN_MUTATION_WINDOW_MS,
  isRateLimitDisabled,
  resolveRateLimitEnvOverride,
  SlidingWindowRateLimiter,
} from "../../lib/rate-limiter.ts";
import type { InkadeServices } from "../../services/index.ts";
import { isUnrestrictedAdmin } from "../../services/scope-guard.ts";
import type { InkadeAppEnv, Principal } from "../../types.ts";
import {
  contractJson,
  parseContractOptionalJson,
  v1Subpath,
  validateContractJson,
  validateContractParam,
  validateContractQuery,
} from "../contract-route.ts";
import { restWriteCommand } from "./write-command.ts";

/**
 * Owner governance routes. Token and scope-rule rows never append `sync_changelog` entries, so
 * these commands are audited but publish no `sync.poke`.
 */
function createAdminRouteCommands(services: InkadeServices) {
  const { token, scopeRule } = services;

  return {
    createToken: restWriteCommand<
      Parameters<InkadeServices["token"]["createToken"]>[1],
      Awaited<ReturnType<InkadeServices["token"]["createToken"]>>
    >({
      kind: "token.create",
      auditAction: "create_api_token",
      mutatesSync: false,
      write: (principal, input, execCtx) => token.createToken(principal, input, execCtx),
    }),

    updateToken: restWriteCommand<
      { readonly tokenId: Parameters<InkadeServices["token"]["updateToken"]>[1] } & Parameters<
        InkadeServices["token"]["updateToken"]
      >[2],
      { readonly token: Awaited<ReturnType<InkadeServices["token"]["updateToken"]>> }
    >({
      kind: "token.update",
      auditAction: "update_api_token",
      mutatesSync: false,
      write: async (principal, input, execCtx) => {
        const { tokenId, ...patch } = input;
        return { token: await token.updateToken(principal, tokenId, patch, execCtx) };
      },
    }),

    revokeToken: restWriteCommand<
      { readonly tokenId: Parameters<InkadeServices["token"]["revokeToken"]>[1] },
      { readonly token: Awaited<ReturnType<InkadeServices["token"]["revokeToken"]>> }
    >({
      kind: "token.revoke",
      auditAction: "revoke_api_token",
      mutatesSync: false,
      write: async (principal, input, execCtx) => ({
        token: await token.revokeToken(principal, input.tokenId, execCtx),
      }),
    }),

    createRule: restWriteCommand<
      Parameters<InkadeServices["scopeRule"]["createRule"]>[1],
      { readonly rule: Awaited<ReturnType<InkadeServices["scopeRule"]["createRule"]>> }
    >({
      kind: "scope_rule.create",
      auditAction: "create_scope_rule",
      mutatesSync: false,
      write: async (principal, input) => ({ rule: await scopeRule.createRule(principal, input) }),
    }),

    updateRule: restWriteCommand<
      { readonly ruleId: Parameters<InkadeServices["scopeRule"]["updateRule"]>[1] } & Parameters<
        InkadeServices["scopeRule"]["updateRule"]
      >[2],
      { readonly rule: Awaited<ReturnType<InkadeServices["scopeRule"]["updateRule"]>> }
    >({
      kind: "scope_rule.update",
      auditAction: "update_scope_rule",
      mutatesSync: false,
      write: async (principal, input) => {
        const { ruleId, ...patch } = input;
        return { rule: await scopeRule.updateRule(principal, ruleId, patch) };
      },
    }),

    deleteRule: restWriteCommand<
      { readonly ruleId: Parameters<InkadeServices["scopeRule"]["deleteRule"]>[1] },
      { readonly deleted: true; readonly id: ProjectRuleId }
    >({
      kind: "scope_rule.delete",
      auditAction: "delete_scope_rule",
      mutatesSync: false,
      write: async (principal, input) => {
        await scopeRule.deleteRule(principal, input.ruleId);
        return { deleted: true, id: input.ruleId };
      },
    }),
  };
}

export function registerAdminRoutes(
  router: Hono<InkadeAppEnv>,
  services: InkadeServices,
  getMemoryDiagnostics?: () => ServerMemoryDiagnosticsSnapshot,
): void {
  const commands = createAdminRouteCommands(services);
  const { commandPipeline } = services;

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
      principal.kind === AUDIT_PRINCIPAL_KINDS.byKey.User ? `user:${principal.userId}` : `token:${principal.tokenId}`,
    );
  };

  router.get(v1Subpath(GET_API_TOKENS_ENDPOINT), async (c) => {
    const tokens = await services.token.listTokens(c.get("principal"));
    return contractJson(c, GET_API_TOKENS_ENDPOINT, { tokens });
  });

  router.post(
    v1Subpath(POST_API_TOKENS_ENDPOINT),
    validateContractJson(POST_API_TOKENS_ENDPOINT, createApiTokenInputSchema),
    async (c) => {
      const principal = c.get("principal");
      consumeTokenMutationBudget(principal);
      const created = await commandPipeline.run(
        commands.createToken,
        principal,
        c.req.valid("json"),
        c.get("execCtx"),
      );
      return contractJson(c, POST_API_TOKENS_ENDPOINT, created, 201);
    },
  );

  router.patch(
    v1Subpath(PATCH_API_TOKEN_ENDPOINT),
    validateContractParam(PATCH_API_TOKEN_ENDPOINT, apiTokenIdParamSchema),
    validateContractJson(PATCH_API_TOKEN_ENDPOINT, updateApiTokenInputSchema),
    async (c) => {
      const principal = c.get("principal");
      consumeTokenMutationBudget(principal);
      const result = await commandPipeline.run(
        commands.updateToken,
        principal,
        {
          tokenId: c.req.valid("param").id,
          ...c.req.valid("json"),
        },
        c.get("execCtx"),
      );
      return contractJson(c, PATCH_API_TOKEN_ENDPOINT, result);
    },
  );

  router.post(
    v1Subpath(POST_API_TOKEN_REVOKE_ENDPOINT),
    validateContractParam(POST_API_TOKEN_REVOKE_ENDPOINT, apiTokenIdParamSchema),
    async (c) => {
      const principal = c.get("principal");
      consumeTokenMutationBudget(principal);
      const result = await commandPipeline.run(
        commands.revokeToken,
        principal,
        { tokenId: c.req.valid("param").id },
        c.get("execCtx"),
      );
      return contractJson(c, POST_API_TOKEN_REVOKE_ENDPOINT, result);
    },
  );

  router.get(v1Subpath(GET_SCOPE_RULES_ENDPOINT), async (c) => {
    const rules = await services.scopeRule.listRules(c.get("principal"));
    return contractJson(c, GET_SCOPE_RULES_ENDPOINT, { rules });
  });

  router.post(
    v1Subpath(POST_SCOPE_RULES_MATCH_ENDPOINT),
    validateContractJson(POST_SCOPE_RULES_MATCH_ENDPOINT, matchProjectScopeRulesInputSchema),
    async (c) => {
      const result = await services.scopeRule.matchRules(c.get("principal"), c.req.valid("json"));
      return contractJson(c, POST_SCOPE_RULES_MATCH_ENDPOINT, result);
    },
  );

  router.post(
    v1Subpath(POST_SCOPE_RULES_ENDPOINT),
    validateContractJson(POST_SCOPE_RULES_ENDPOINT, projectScopeRuleInputSchema),
    async (c) => {
      const result = await commandPipeline.run(
        commands.createRule,
        c.get("principal"),
        c.req.valid("json"),
        c.get("execCtx"),
      );
      return contractJson(c, POST_SCOPE_RULES_ENDPOINT, result, 201);
    },
  );

  router.patch(
    v1Subpath(PATCH_SCOPE_RULE_ENDPOINT),
    validateContractParam(PATCH_SCOPE_RULE_ENDPOINT, projectRuleIdParamSchema),
    validateContractJson(PATCH_SCOPE_RULE_ENDPOINT, projectScopeRulePatchSchema),
    async (c) => {
      const result = await commandPipeline.run(
        commands.updateRule,
        c.get("principal"),
        {
          ruleId: c.req.valid("param").id,
          ...c.req.valid("json"),
        },
        c.get("execCtx"),
      );
      return contractJson(c, PATCH_SCOPE_RULE_ENDPOINT, result);
    },
  );

  router.delete(
    v1Subpath(DELETE_SCOPE_RULE_ENDPOINT),
    validateContractParam(DELETE_SCOPE_RULE_ENDPOINT, projectRuleIdParamSchema),
    async (c) => {
      const result = await commandPipeline.run(
        commands.deleteRule,
        c.get("principal"),
        { ruleId: c.req.valid("param").id },
        c.get("execCtx"),
      );
      return contractJson(c, DELETE_SCOPE_RULE_ENDPOINT, result);
    },
  );

  router.get(
    v1Subpath(GET_AUDIT_LOGS_ENDPOINT),
    validateContractQuery(GET_AUDIT_LOGS_ENDPOINT, listAuditLogsQuerySchema),
    async (c) => {
      const auditLogs = await services.audit.listLogs(c.get("principal"), c.req.valid("query"));
      return contractJson(c, GET_AUDIT_LOGS_ENDPOINT, { auditLogs });
    },
  );

  router.post(
    v1Subpath(POST_AUDIT_LOG_ROLLBACK_ENDPOINT),
    validateContractParam(POST_AUDIT_LOG_ROLLBACK_ENDPOINT, auditLogIdParamSchema),
    async (c) => {
      const result = await services.auditRollback.rollback(
        c.get("principal"),
        c.req.valid("param").id,
        c.get("execCtx"),
      );
      return contractJson(c, POST_AUDIT_LOG_ROLLBACK_ENDPOINT, result);
    },
  );

  router.get(
    v1Subpath(GET_AUDIT_BATCHES_ENDPOINT),
    validateContractQuery(GET_AUDIT_BATCHES_ENDPOINT, listAuditBatchesQuerySchema),
    async (c) => {
      const { limit } = c.req.valid("query");
      const batches = await services.audit.listBatchSummaries(c.get("principal"), limit);
      return contractJson(c, GET_AUDIT_BATCHES_ENDPOINT, { batches });
    },
  );

  router.get(
    v1Subpath(GET_AUDIT_BATCH_ROLLBACK_PREVIEW_ENDPOINT),
    validateContractParam(GET_AUDIT_BATCH_ROLLBACK_PREVIEW_ENDPOINT, auditBatchIdParamSchema),
    async (c) => {
      const preview = await services.auditRollback.previewBatchRollback(
        c.get("principal"),
        c.req.valid("param").batchId,
      );
      return contractJson(c, GET_AUDIT_BATCH_ROLLBACK_PREVIEW_ENDPOINT, preview);
    },
  );

  router.post(
    v1Subpath(POST_AUDIT_BATCH_ROLLBACK_ENDPOINT),
    validateContractParam(POST_AUDIT_BATCH_ROLLBACK_ENDPOINT, auditBatchIdParamSchema),
    async (c) => {
      const body = await parseContractOptionalJson(
        c,
        POST_AUDIT_BATCH_ROLLBACK_ENDPOINT,
        batchRollbackInputSchema,
        { message: "Invalid batch rollback payload" },
      );
      const result = await services.auditRollback.rollbackBatch(
        c.get("principal"),
        c.req.valid("param").batchId,
        body,
        c.get("execCtx"),
      );
      return contractJson(c, POST_AUDIT_BATCH_ROLLBACK_ENDPOINT, result);
    },
  );

  router.get(v1Subpath(GET_ADMIN_MEMORY_DIAGNOSTICS_ENDPOINT), (c) => {
    const principal = c.get("principal");
    if (!isUnrestrictedAdmin(principal) || principal.scope.denyHardDelete !== false) {
      throw new InkadeError(
        "FORBIDDEN",
        "Unrestricted admin permission across all spaces is required",
      );
    }
    if (!getMemoryDiagnostics) {
      return c.json(
        {
          error: {
            code: "SERVICE_UNAVAILABLE",
            message: "Memory diagnostics are not configured",
          },
        },
        503,
      );
    }
    return contractJson(c, GET_ADMIN_MEMORY_DIAGNOSTICS_ENDPOINT, getMemoryDiagnostics());
  });
}
