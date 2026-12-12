import type { Hono } from "hono";
import { z } from "zod";
import {
  changePasswordInputSchema,
  DEFAULT_LOCAL_OWNER_ID,
  InkadeError,
} from "@inkade/core";
import type { InkadeAuth } from "../../auth/better-auth.ts";
import type { InkadeServices } from "../../services/index.ts";
import type { InkadeAppEnv } from "../../types.ts";
import { zValidate } from "../validation.ts";

const accountSessionIdParamSchema = z.object({
  sessionId: z
    .string()
    .trim()
    .min(1)
    .max(128)
    .regex(/^[^\r\n\0/\\]+$/, "Invalid session ID"),
});

const changePasswordBodySchema = changePasswordInputSchema.extend({
  revokeOtherSessions: z.boolean().optional(),
});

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
    const parsed = JSON.parse(raw) as {
      readonly message?: unknown;
      readonly error?: { readonly message?: unknown } | undefined;
    };
    if (typeof parsed.message === "string" && parsed.message.trim()) {
      return parsed.message.trim();
    }
    if (typeof parsed.error?.message === "string" && parsed.error.message.trim()) {
      return parsed.error.message.trim();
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
  // Keep this before the admin `/tokens/:id/revoke` route so "self" is never parsed as a token ID.
  router.post("/tokens/self/revoke", async (c) => {
    if (c.get("embedSessionId")) {
      throw new InkadeError(
        "FORBIDDEN",
        "Embed sessions cannot self-revoke their parent API token",
      );
    }
    const token = await services.token.revokeSelfToken(c.get("principal"));
    return c.json({ revoked: true, tokenId: token.id });
  });

  router.get("/account/sessions", async (c) => {
    const sessions = await services.workspaceSaas.listAccountSessions(
      c.get("principal"),
      c.get("authSessionId") ?? null,
    );
    return c.json({ sessions });
  });

  router.delete(
    "/account/sessions/:sessionId",
    zValidate("param", accountSessionIdParamSchema),
    async (c) => {
      const { sessionId } = c.req.valid("param");
      await services.workspaceSaas.revokeAccountSession(c.get("principal"), sessionId);
      return c.json({ revoked: true, sessionId });
    },
  );

  router.post(
    "/account/change-password",
    zValidate("json", changePasswordBodySchema),
    async (c) => {
      const principal = c.get("principal");
      if (principal.kind !== "user") {
        throw new InkadeError("FORBIDDEN", "Authenticated user session required to change password");
      }
      if (principal.userId === DEFAULT_LOCAL_OWNER_ID) {
        throw new InkadeError(
          "VALIDATION_ERROR",
          "Password change is unavailable in local auto-auth mode",
        );
      }

      const body = c.req.valid("json");
      let authResponse: Response;
      try {
        authResponse = await auth.api.changePassword({
          body: {
            currentPassword: body.currentPassword,
            newPassword: body.newPassword,
            ...(body.revokeOtherSessions !== undefined
              ? { revokeOtherSessions: body.revokeOtherSessions }
              : {}),
          },
          headers: c.req.raw.headers,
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
      for (const cookie of setCookies) {
        c.header("Set-Cookie", cookie, { append: true });
      }
      if (setCookies.length === 0) {
        const singleCookie = authResponse.headers.get("set-cookie");
        if (singleCookie) {
          c.header("Set-Cookie", singleCookie, { append: true });
        }
      }

      return c.json({ changed: true });
    },
  );
}
