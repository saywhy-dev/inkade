import { afterEach, describe, expect, test } from "bun:test";
import { Hono } from "hono";
import {
  asApiTokenId,
  isInkadeError,
  type ApiTokenRecord,
  type TokenScope,
} from "@inkade/core";
import { DEFAULT_WORKSPACE_ID } from "@inkade/db";
import { createInkadeClient } from "@inkade/sdk";
import type { InkadeAuth } from "../auth/better-auth.ts";
import { createExecutionContext } from "../application/execution-context.ts";
import { PostCommitQueue } from "../application/post-commit.ts";
import { registerAccountRoutes } from "../routes/v1/account.ts";
import { TokenService } from "../services/token-service.ts";
import type { InkadeAppEnv, Principal } from "../types.ts";
import {
  cleanupAllTestServers,
  createCookieFetch,
  createTestApp,
  expectInkadeError,
  makeOwnerPrincipal,
  makeScopedPrincipal,
  startTestServer,
} from "../test/harness.ts";

afterEach(cleanupAllTestServers);

const DEVICE_SCOPE: TokenScope = {
  permission: "write",
  spaceIds: "*",
  includeDescendants: true,
  denyHardDelete: true,
};

const OWNER_PAT_SCOPE: TokenScope = {
  permission: "admin",
  spaceIds: "*",
  includeDescendants: true,
  denyHardDelete: true,
  allowGovernanceMutation: true,
};

function bearerFetch(token: string): typeof fetch {
  return ((input, init) => {
    const headers = new Headers(init?.headers);
    headers.set("authorization", `Bearer ${token}`);
    return fetch(input, { ...init, headers });
  }) as typeof fetch;
}

describe("P1-16 — real server mobile sign-out credential contract", () => {
  test("admin governance stays 403, self-revoke only affects the presented token, and owner PAT self-revoke is refused", async () => {
    const { baseUrl } = await startTestServer({ prefix: "inkade-p116-http-" });
    const owner = createInkadeClient({ baseUrl });
    const device = await owner.tokens.create({
      name: "p116-device-session",
      scope: DEVICE_SCOPE,
    });
    const other = await owner.tokens.create({
      name: "p116-other-token",
      scope: DEVICE_SCOPE,
    });
    const ownerPat = await owner.tokens.create({
      name: "p116-owner-pat",
      scope: OWNER_PAT_SCOPE,
    });

    const deviceFetch = bearerFetch(device.rawToken);
    const adminRevokeOther = await deviceFetch(
      `${baseUrl}/api/v1/tokens/${other.token.id}/revoke`,
      { method: "POST" },
    );
    expect(adminRevokeOther.status).toBe(403);
    const adminRevokeSelf = await deviceFetch(
      `${baseUrl}/api/v1/tokens/${device.token.id}/revoke`,
      { method: "POST" },
    );
    expect(adminRevokeSelf.status).toBe(403);
    expect((await deviceFetch(`${baseUrl}/api/v1/whoami`)).status).toBe(200);

    const patFetch = bearerFetch(ownerPat.rawToken);
    const patSelfRevoke = await patFetch(`${baseUrl}/api/v1/tokens/self/revoke`, {
      method: "POST",
    });
    expect(patSelfRevoke.status).toBe(403);
    const patBody = (await patSelfRevoke.json()) as {
      readonly error: {
        readonly code: string;
        readonly details?: { readonly requiresOwner?: boolean };
      };
    };
    expect(patBody.error.code).toBe("FORBIDDEN");
    expect(patBody.error.details?.requiresOwner).toBe(true);
    expect((await patFetch(`${baseUrl}/api/v1/whoami`)).status).toBe(200);

    const selfRevoke = await deviceFetch(`${baseUrl}/api/v1/tokens/self/revoke`, {
      method: "POST",
    });
    expect(selfRevoke.status).toBe(200);
    const selfRevokeBody = (await selfRevoke.json()) as {
      readonly revoked: boolean;
      readonly tokenId: string;
    };
    expect(selfRevokeBody).toEqual({ revoked: true, tokenId: device.token.id });
    expect((await deviceFetch(`${baseUrl}/api/v1/whoami`)).status).toBe(401);
    expect(
      (await bearerFetch(other.rawToken)(`${baseUrl}/api/v1/whoami`)).status,
    ).toBe(200);

    await owner.tokens.revoke(ownerPat.token.id);
  });

  test("an authenticated user session sign-out really invalidates that session cookie", async () => {
    const { baseUrl } = await startTestServer({
      prefix: "inkade-p116-session-",
      localAutoAuth: false,
      allowSignup: true,
    });
    const cookies = new Map<string, string>();
    const cookieFetch = createCookieFetch(cookies);
    const signUp = await cookieFetch(`${baseUrl}/api/auth/sign-up/email`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "P116 User",
        email: "p116-user@example.com",
        password: "P116Password123!",
      }),
    });
    expect(signUp.status).toBe(200);
    expect((await cookieFetch(`${baseUrl}/api/v1/whoami`)).status).toBe(200);

    const sessionClient = createInkadeClient({ baseUrl, fetch: cookieFetch });
    await sessionClient.auth.signOut();
    expect((await cookieFetch(`${baseUrl}/api/v1/whoami`)).status).toBe(401);
  }, 30_000);

  test("account.ts handles embed/token/local-owner guards, revokeOtherSessions forwarding, single set-cookie fallback, and all error-message shapes", async () => {
    const harness = await createTestApp({ prefix: "inkade-account-branches-", inMemory: true });
    try {
      let currentPrincipal: Principal = makeOwnerPrincipal({ userId: "usr_real_account" });
      let currentEmbedSessionId: string | undefined;
      let capturedBody: Record<string, unknown> | undefined;
      let changePasswordImpl: () => Promise<Response> = () =>
        Promise.resolve(
          new Response(JSON.stringify({ ok: true }), {
            status: 200,
            headers: { "set-cookie": "ink_pw=rotated; Path=/" },
          }),
        );

      const fakeAuth = {
        api: {
          changePassword: (opts: { readonly body: Record<string, unknown> }) => {
            capturedBody = opts.body;
            return changePasswordImpl();
          },
        },
      } as unknown as InkadeAuth;

      const app = new Hono<InkadeAppEnv>();
      app.onError((err, c) => {
        if (isInkadeError(err)) {
          return c.json({ error: { code: err.code, message: err.message } }, err.httpStatus as 400);
        }
        return c.json({ error: { code: "INTERNAL_ERROR", message: String(err) } }, 500);
      });
      app.use("*", async (c, next) => {
        c.set("principal", currentPrincipal);
        c.set("execCtx", createExecutionContext({ transport: "rest" }));
        if (currentEmbedSessionId) c.set("embedSessionId", currentEmbedSessionId);
        await next();
      });
      registerAccountRoutes(app, harness.instance.services, fakeAuth);

      const postChangePw = (extra: Record<string, unknown> = {}) =>
        app.request("/account/change-password", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            currentPassword: "OldPassword123!",
            newPassword: "NewPassword123!",
            ...extra,
          }),
        });

      // Embed session cannot self-revoke its parent token.
      currentEmbedSessionId = "emb_session_1";
      const embedRevoke = await app.request("/tokens/self/revoke", { method: "POST" });
      expect(embedRevoke.status).toBe(403);
      currentEmbedSessionId = undefined;

      // Token principal cannot call change-password (403).
      currentPrincipal = makeScopedPrincipal(DEVICE_SCOPE, { tokenId: "tok_acct_1", tokenName: "acct" });
      expect((await postChangePw()).status).toBe(403);

      // Local auto-auth owner cannot call change-password (400).
      currentPrincipal = makeOwnerPrincipal();
      expect((await postChangePw()).status).toBe(400);

      // Real user: success forwards revokeOtherSessions and falls back to single set-cookie header when getSetCookie is empty.
      currentPrincipal = makeOwnerPrincipal({ userId: "usr_real_account" });
      changePasswordImpl = () => {
        const headers = new Headers();
        headers.set("set-cookie", "ink_pw=single-fallback; Path=/");
        Object.defineProperty(headers, "getSetCookie", { value: () => [] });
        return Promise.resolve(new Response("{}", { status: 200, headers }));
      };
      const okWithFlag = await postChangePw({ revokeOtherSessions: true });
      expect(okWithFlag.status).toBe(200);
      expect(await okWithFlag.json()).toEqual({ changed: true });
      expect(capturedBody?.revokeOtherSessions).toBe(true);
      expect(okWithFlag.headers.get("set-cookie")).toContain("ink_pw=single-fallback");

      // Omitting revokeOtherSessions must not attach the key.
      const okWithoutFlag = await postChangePw();
      expect(okWithoutFlag.status).toBe(200);
      expect("revokeOtherSessions" in (capturedBody ?? {})).toBe(false);

      // Non-ok Response error shapes: empty body, top-level message, blank top-level, nested error.message, blank nested, 401 vs 400.
      const responseCases: readonly {
        readonly status: number;
        readonly body: string;
        readonly expectedCode: string;
        readonly expectedMessage: string;
      }[] = [
        { status: 400, body: "   ", expectedCode: "VALIDATION_ERROR", expectedMessage: "Failed to change password" },
        { status: 401, body: JSON.stringify({ message: "Wrong current password" }), expectedCode: "UNAUTHORIZED", expectedMessage: "Wrong current password" },
        { status: 400, body: JSON.stringify({ message: "   " }), expectedCode: "VALIDATION_ERROR", expectedMessage: "Failed to change password" },
        { status: 400, body: JSON.stringify({ error: { message: "Nested error text" } }), expectedCode: "VALIDATION_ERROR", expectedMessage: "Nested error text" },
        { status: 400, body: JSON.stringify({ error: { message: "   " } }), expectedCode: "VALIDATION_ERROR", expectedMessage: "Failed to change password" },
        { status: 400, body: "Plain text failure", expectedCode: "VALIDATION_ERROR", expectedMessage: "Plain text failure" },
      ];
      for (const tc of responseCases) {
        changePasswordImpl = () => Promise.resolve(new Response(tc.body, { status: tc.status }));
        const res = await postChangePw();
        expect(res.status).toBe(tc.status);
        const json = (await res.json()) as { error: { code: string; message: string } };
        expect(json.error).toEqual({ code: tc.expectedCode, message: tc.expectedMessage });
      }

      // Thrown error shapes: body.message + 401, blank body.message falling back to message + 400, blank both -> default.
      const thrownCases: readonly {
        readonly thrown: unknown;
        readonly expectedStatus: number;
        readonly expectedCode: string;
        readonly expectedMessage: string;
      }[] = [
        {
          thrown: { statusCode: 401, body: { message: "Invalid password from body" }, message: "fallback" },
          expectedStatus: 401,
          expectedCode: "UNAUTHORIZED",
          expectedMessage: "Invalid password from body",
        },
        {
          thrown: { statusCode: 400, body: { message: "   " }, message: "Top level thrown message" },
          expectedStatus: 400,
          expectedCode: "VALIDATION_ERROR",
          expectedMessage: "Top level thrown message",
        },
        {
          thrown: { statusCode: 400, body: { message: "  " }, message: "  " },
          expectedStatus: 400,
          expectedCode: "VALIDATION_ERROR",
          expectedMessage: "Failed to change password",
        },
      ];
      for (const tc of thrownCases) {
        changePasswordImpl = async () => {
          await Promise.resolve();
          throw tc.thrown;
        };
        const res = await postChangePw();
        expect(res.status).toBe(tc.expectedStatus);
        const json = (await res.json()) as { error: { code: string; message: string } };
        expect(json.error).toEqual({ code: tc.expectedCode, message: tc.expectedMessage });
      }
    } finally {
      await harness.cleanup();
    }
  });

  test("admin.ts rate-limits API token mutations per authenticated user ID instead of sharing a token bucket", async () => {
    const prevDisabled = process.env.INKADE_RATE_LIMIT_DISABLED;
    const prevMax = process.env.INKADE_TOKEN_MUTATION_MAX_REQUESTS;
    process.env.INKADE_RATE_LIMIT_DISABLED = "false";
    process.env.INKADE_TOKEN_MUTATION_MAX_REQUESTS = "2";
    try {
      const { baseUrl } = await startTestServer({
        prefix: "inkade-admin-rl-user-",
        localAutoAuth: false,
        allowSignup: true,
      });
      const userACookies = new Map<string, string>();
      const userAFetch = createCookieFetch(userACookies);
      const userBCookies = new Map<string, string>();
      const userBFetch = createCookieFetch(userBCookies);

      const signUpA = await userAFetch(`${baseUrl}/api/auth/sign-up/email`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "RL A", email: "rl-a@example.com", password: "Password123!" }),
      });
      expect(signUpA.status).toBe(200);
      const signUpB = await userBFetch(`${baseUrl}/api/auth/sign-up/email`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "RL B", email: "rl-b@example.com", password: "Password123!" }),
      });
      expect(signUpB.status).toBe(200);

      const mint = (f: typeof fetch, name: string) =>
        f(`${baseUrl}/api/v1/tokens`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ name, scope: DEVICE_SCOPE }),
        });

      expect((await mint(userAFetch, "a-1")).status).toBe(201);
      expect((await mint(userAFetch, "a-2")).status).toBe(201);
      expect((await mint(userAFetch, "a-3")).status).toBe(429);
      // User B must have its own independent rate-limit bucket (not collided with User A under token:undefined).
      expect((await mint(userBFetch, "b-1")).status).toBe(201);
    } finally {
      if (prevDisabled === undefined) delete process.env.INKADE_RATE_LIMIT_DISABLED;
      else process.env.INKADE_RATE_LIMIT_DISABLED = prevDisabled;
      if (prevMax === undefined) delete process.env.INKADE_TOKEN_MUTATION_MAX_REQUESTS;
      else process.env.INKADE_TOKEN_MUTATION_MAX_REQUESTS = prevMax;
    }
  });

  test("token-service.ts covers suppressSse, postCommit deferral, archived spaces, whoamiScope fallback, and self-revoke revoked/expired states", async () => {
    const harness = await createTestApp({ prefix: "inkade-token-svc-branches-", inMemory: true });
    try {
      const { instance } = harness;
      const owner = makeOwnerPrincipal();
      const tokenSvc = new TokenService(instance.kernel, instance.sseHub);
      const sseEvents: string[] = [];
      const listenerActions: string[] = [];
      const unsubSse = instance.sseHub.onPublish((evt) => {
        if (evt.type === "entity.changed" && evt.payload.entity === "workspace") {
          sseEvents.push(evt.payload.action);
        }
      });
      const unsubListener = tokenSvc.onTokenChanged((id, action) => {
        listenerActions.push(`${action}:${id}`);
      });

      try {
        // suppressSse: true emits zero SSE events.
        const suppressed = await tokenSvc.createToken(
          owner,
          { name: "suppressed-tok", scope: DEVICE_SCOPE },
          createExecutionContext({ transport: "rest", suppressSse: true }),
        );
        expect(sseEvents).toHaveLength(0);

        // postCommit queue defers both SSE publication and listener notification until flushed.
        const queue = new PostCommitQueue(instance.kernel.tx);
        const deferredCtx = createExecutionContext({ transport: "rest", postCommit: queue });
        const deferredTok = await tokenSvc.createToken(
          owner,
          { name: "deferred-tok", scope: DEVICE_SCOPE },
          deferredCtx,
        );
        expect(sseEvents).toHaveLength(0);
        await tokenSvc.updateToken(owner, deferredTok.token.id, { name: "deferred-tok-v2" }, deferredCtx);
        expect(sseEvents).toHaveLength(0);
        expect(listenerActions).toHaveLength(0);

        await queue.flush({
          syncAudit: instance.kernel.syncAudit,
          publish: (event) => instance.sseHub.publish(event),
        });
        expect(sseEvents).toEqual(["created", "updated"]);
        expect(listenerActions).toEqual([`updated:${deferredTok.token.id}`]);

        // Direct call without postCommit notifies synchronously.
        await tokenSvc.revokeToken(owner, suppressed.token.id);
        expect(sseEvents).toEqual(["created", "updated", "revoked"]);
        expect(listenerActions).toEqual([
          `updated:${deferredTok.token.id}`,
          `revoked:${suppressed.token.id}`,
        ]);

        // whoamiScope excludes archived spaces, distinguishes user vs token fields, and handles empty membership fallback.
        const archived = await instance.services.space.createSpace(owner, {
          name: "ArchivedWhoAmI",
          slug: "archived-whoami",
        });
        await instance.services.space.archiveSpace(owner, archived.id);

        const localWhoami = await tokenSvc.whoamiScope(owner);
        expect(localWhoami.tokenId).toBeNull();
        expect(localWhoami.tokenName).toBe("Owner Session");
        expect(localWhoami.userId).toBe(owner.kind === "user" ? owner.userId : null);
        expect(localWhoami.visibleSpaces.some((s) => s.id === archived.id)).toBe(false);
        expect(localWhoami.workspaces?.length).toBeGreaterThanOrEqual(1);

        const nonLocalWhoami = await tokenSvc.whoamiScope(makeOwnerPrincipal({ userId: "usr_no_memberships" }));
        expect(nonLocalWhoami.workspaces).toEqual([]);

        const tokPrincipal = makeScopedPrincipal(DEVICE_SCOPE, {
          tokenId: deferredTok.token.id,
          tokenName: "deferred-tok-v2",
        });
        const tokWhoami = await tokenSvc.whoamiScope(tokPrincipal);
        expect(tokWhoami.tokenId).toBe(deferredTok.token.id);
        expect(tokWhoami.tokenName).toBe("deferred-tok-v2");
        expect(tokWhoami.userId).toBeNull();
        expect("workspaces" in tokWhoami).toBe(false);

        // User principal calling revokeSelfToken fails with FORBIDDEN and selfRevokeSupported: false.
        await expectInkadeError(tokenSvc.revokeSelfToken(owner), {
          status: 403,
          code: "FORBIDDEN",
        });

        // Already-revoked token throws TOKEN_REVOKED.
        const revokedPrincipal = makeScopedPrincipal(DEVICE_SCOPE, {
          tokenId: suppressed.token.id,
          tokenName: "suppressed-tok",
        });
        await expectInkadeError(tokenSvc.revokeSelfToken(revokedPrincipal), {
          code: "TOKEN_REVOKED",
        });

        // Nonexistent token throws TOKEN_REVOKED.
        const missingPrincipal = makeScopedPrincipal(DEVICE_SCOPE, {
          tokenId: asApiTokenId("tok_nonexistent_self"),
          tokenName: "missing",
        });
        await expectInkadeError(tokenSvc.revokeSelfToken(missingPrincipal), {
          code: "TOKEN_REVOKED",
        });

        // Expired token throws UNAUTHORIZED.
        const expiredTok = await tokenSvc.createToken(owner, {
          name: "expired-tok",
          scope: DEVICE_SCOPE,
          expiresAt: new Date(Date.now() - 60_000).toISOString(),
        });
        const expiredPrincipal = makeScopedPrincipal(DEVICE_SCOPE, {
          tokenId: expiredTok.token.id,
          tokenName: "expired-tok",
        });
        await expectInkadeError(tokenSvc.revokeSelfToken(expiredPrincipal), {
          status: 401,
          code: "UNAUTHORIZED",
        });

        // Future expiresAt succeeds on self-revoke.
        const futureTok = await tokenSvc.createToken(owner, {
          name: "future-tok",
          scope: DEVICE_SCOPE,
          expiresAt: new Date(Date.now() + 60 * 60_000).toISOString(),
        });
        const futurePrincipal = makeScopedPrincipal(DEVICE_SCOPE, {
          tokenId: futureTok.token.id,
          tokenName: "future-tok",
        });
        const revokedFuture: ApiTokenRecord = await tokenSvc.revokeSelfToken(futurePrincipal);
        expect(revokedFuture.id).toBe(futureTok.token.id);
        expect(revokedFuture.revokedAt).not.toBeNull();
        expect(revokedFuture.workspaceId).toBe(DEFAULT_WORKSPACE_ID);
      } finally {
        unsubSse();
        unsubListener();
      }
    } finally {
      await harness.cleanup();
    }
  });
});
