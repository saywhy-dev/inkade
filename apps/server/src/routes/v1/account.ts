import type { Hono } from "hono";
import {
  AUDIT_PRINCIPAL_KINDS,
  DEFAULT_LOCAL_OWNER_ID,
  InkadeError,
  isPlainRecord,
  type ApiTokenId,
} from "@inkade/core";
import {
  DELETE_ACCOUNT_SESSION_ENDPOINT,
  GET_ACCOUNT_SESSIONS_ENDPOINT,
  POST_ACCOUNT_CHANGE_PASSWORD_ENDPOINT,
  POST_TOKEN_SELF_REVOKE_ENDPOINT,
} from "@inkade/core/contracts";
import {
  accountSessionIdParamSchema,
  changePasswordBodySchema,
} from "@inkade/core/validators";
import type { InkadeAuth } from "../../auth/better-auth.ts";
import { defineCommand } from "../../application/command-contract.ts";
import type { InkadeServices } from "../../services/index.ts";
import type { InkadeAppEnv } from "../../types.ts";
import {
  contractJson,
  v1Subpath,
  validateContractJson,
  validateContractParam,
} from "../contract-route.ts";
import { restWriteCommand } from "./write-command.ts";

async function extractAuthErrorMessage(response: Response): Promise<string> {
  let raw = "";
  try {
    raw = await response.text();
  } catch (err) {
    console.warn("Failed to read change-password error response body:", err);
    return "Failed to change password";
  }
  if (!raw.trim()) return "Failed to change password";
  try {
    const parsed: unknown = JSON.parse(raw);
    if (isPlainRecord(parsed)) {
      if (typeof parsed.message === "string" && parsed.message.trim()) {
        return parsed.message.trim();
      }
      if (
        isPlainRecord(parsed.error) &&
        typeof parsed.error.message === "string" &&
        parsed.error.message.trim()
      ) {
        return parsed.error.message.trim();
      }
    }
  } catch {
    // intentional-fallback: best-effort operation failed; use safe fallback value
    return raw.trim().slice(0, 200);
  }
  return "Failed to change password";
}

function resolveChangePasswordError(err: unknown): InkadeError {
  if (err instanceof InkadeError) return err;
  const candidate = err as {
    readonly statusCode?: unknown;
    readonly status?: unknown;
    readonly message?: unknown;
    readonly body?: { readonly message?: unknown } | undefined;
  };
  let msg = "Failed to change password";
  if (typeof candidate?.body?.message === "string" && candidate.body.message.trim()) {
    msg = candidate.body.message;
  } else if (typeof candidate?.message === "string" && candidate.message.trim()) {
    msg = candidate.message;
  }
  const status = typeof candidate?.statusCode === "number" ? candidate.statusCode : 400;
  return new InkadeError(status === 401 ? "UNAUTHORIZED" : "VALIDATION_ERROR", msg);
}

export function registerAccountRoutes(
  router: Hono<InkadeAppEnv>,
  services: InkadeServices,
  auth: InkadeAuth,
): void {
  const { commandPipeline } = services;

  const revokeSelfTokenCommand = restWriteCommand<
    Record<string, never>,
    { readonly revoked: true; readonly tokenId: ApiTokenId }
  >({
    kind: "token.self_revoke",
    auditAction: "revoke_self_token",
    mutatesSync: false,
    write: async (principal, _input, execCtx) => {
      const token = await services.token.revokeSelfToken(principal, execCtx);
      return { revoked: true, tokenId: token.id };
    },
  });

  const revokeAccountSessionCommand = restWriteCommand<
    { readonly sessionId: string },
    { readonly revoked: true; readonly sessionId: string }
  >({
    kind: "account.session.revoke",
    auditAction: "revoke_account_session",
    mutatesSync: false,
    write: async (principal, input) => {
      await services.workspaceSaas.revokeAccountSession(principal, input.sessionId);
      return { revoked: true, sessionId: input.sessionId };
    },
  });

  // `openTx: false`: `auth.api.changePassword` performs two deliberately slow password hashes and
  // must never hold `BEGIN IMMEDIATE`. The pipeline still records the audited decision and the
  // `account.change_password` command label; the handler keeps the exact response/Set-Cookie
  // contract of the pre-pipeline route.
  const changePasswordCommand = defineCommand<
    {
      readonly currentPassword: string;
      readonly newPassword: string;
      readonly revokeOtherSessions?: boolean | undefined;
      readonly headers: Headers;
    },
    undefined,
    { readonly setCookies: readonly string[] }
  >({
    kind: "account.change_password",
    auditAction: "change_password",
    mutating: true,
    mutatesSync: false,
    openTx: false,
    commit: async ({ input }) => {
      let authResponse: Response;
      try {
        authResponse = await auth.api.changePassword({
          body: {
            currentPassword: input.currentPassword,
            newPassword: input.newPassword,
            ...(input.revokeOtherSessions !== undefined
              ? { revokeOtherSessions: input.revokeOtherSessions }
              : {}),
          },
          headers: input.headers,
          asResponse: true,
        });
      } catch (err) {
        throw resolveChangePasswordError(err);
      }

      if (!authResponse.ok) {
        const message = await extractAuthErrorMessage(authResponse);
        throw new InkadeError(
          authResponse.status === 401 ? "UNAUTHORIZED" : "VALIDATION_ERROR",
          message,
        );
      }

      const setCookies = authResponse.headers.getSetCookie?.() ?? [];
      if (setCookies.length > 0) return { setCookies };
      const singleCookie = authResponse.headers.get("set-cookie");
      return { setCookies: singleCookie ? [singleCookie] : [] };
    },
  });

  // Keep this before the admin `/tokens/:id/revoke` route so "self" is never parsed as a token ID.
  router.post(v1Subpath(POST_TOKEN_SELF_REVOKE_ENDPOINT), async (c) => {
    if (c.get("embedSessionId")) {
      throw new InkadeError(
        "FORBIDDEN",
        "Embed sessions cannot self-revoke their parent API token",
      );
    }
    const result = await commandPipeline.run(
      revokeSelfTokenCommand,
      c.get("principal"),
      {},
      c.get("execCtx"),
    );
    return contractJson(c, POST_TOKEN_SELF_REVOKE_ENDPOINT, result);
  });

  router.get(v1Subpath(GET_ACCOUNT_SESSIONS_ENDPOINT), async (c) => {
    const sessions = await services.workspaceSaas.listAccountSessions(
      c.get("principal"),
      c.get("authSessionId") ?? null,
    );
    return contractJson(c, GET_ACCOUNT_SESSIONS_ENDPOINT, { sessions });
  });

  router.delete(
    v1Subpath(DELETE_ACCOUNT_SESSION_ENDPOINT),
    validateContractParam(DELETE_ACCOUNT_SESSION_ENDPOINT, accountSessionIdParamSchema),
    async (c) => {
      const result = await commandPipeline.run(
        revokeAccountSessionCommand,
        c.get("principal"),
        { sessionId: c.req.valid("param").sessionId },
        c.get("execCtx"),
      );
      return contractJson(c, DELETE_ACCOUNT_SESSION_ENDPOINT, result);
    },
  );

  router.post(
    v1Subpath(POST_ACCOUNT_CHANGE_PASSWORD_ENDPOINT),
    validateContractJson(POST_ACCOUNT_CHANGE_PASSWORD_ENDPOINT, changePasswordBodySchema),
    async (c) => {
      const principal = c.get("principal");
      if (principal.kind !== AUDIT_PRINCIPAL_KINDS.byKey.User) {
        throw new InkadeError("FORBIDDEN", "Authenticated user session required to change password");
      }
      if (principal.userId === DEFAULT_LOCAL_OWNER_ID) {
        throw new InkadeError(
          "VALIDATION_ERROR",
          "Password change is unavailable in local auto-auth mode",
        );
      }

      const result = await commandPipeline.run(
        changePasswordCommand,
        principal,
        { ...c.req.valid("json"), headers: c.req.raw.headers },
        c.get("execCtx"),
      );
      for (const cookie of result.setCookies) {
        c.header("Set-Cookie", cookie, { append: true });
      }
      return contractJson(c, POST_ACCOUNT_CHANGE_PASSWORD_ENDPOINT, { changed: true });
    },
  );
}
