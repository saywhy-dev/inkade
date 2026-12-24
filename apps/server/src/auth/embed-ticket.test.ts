import { describe, expect, test } from "bun:test";
import {
  asApiTokenId,
  asDocumentId,
  asProjectId,
  asSpaceId,
  asTaskId,
  asUserId,
  asWorkspaceId,
  InkadeError,
  resolveScopeForWorkspaceRole,
  type ApiTokenRecord,
  type ProjectRecord,
  type TaskRecord,
  type WorkspaceMembershipSummary,
} from "@inkade/core";
import { INKADE_EMBED_PROTOCOL } from "@inkade/core/pure";
import { DEFAULT_SPACE_IDS, type WorkspaceAuthStore } from "@inkade/db";
import { createInkadeClient } from "@inkade/sdk";
import type { InkadeAuth } from "./better-auth.ts";
import { EmbedTicketManager } from "./embed-ticket.ts";
import {
  extractRequestedWorkspaceHeader,
  extractRequestedWorkspaceId,
  resolveCurrentPrincipalScope,
  resolvePrincipalContextFromRequest,
  type PrincipalResolverDeps,
} from "./principal.ts";
import {
  assertEmbedPrincipalActive,
  authorizeEmbedMessageTarget,
  extractEmbedMessageTarget,
  resolveAuthorizedEmbedSessionId,
} from "./embed-session-guard.ts";
import { CALENDAR_FEED_TOKEN_PREFIX, sha256Hex } from "./tokens.ts";
import {
  createCookieFetch,
  expectInkadeError,
  makeOwnerPrincipal,
  makeScopedPrincipal,
  registerAutoCleanup,
  startTestServer,
} from "../test/harness.ts";

registerAutoCleanup();

describe("EmbedTicketManager unit & embed session revocation / userId ownership security", () => {
  test("unit: single-use take, deterministic 0ms TTL expiry via injected now, and LRU eviction", async () => {
    let fakeNow = 1_750_000_000_000;
    const manager = new EmbedTicketManager({
      ticketTtlMs: 15_000,
      sessionTtlMs: 60_000,
      maxTickets: 2,
      maxSessions: 2,
      now: () => fakeNow,
    });

    const principal = makeScopedPrincipal(
      {
        permission: "write",
        spaceIds: [asSpaceId("spc_research")],
        includeDescendants: true,
        denyHardDelete: true,
      },
      {
        tokenId: "tok_embed_unit",
        tokenName: "Embed Unit Token",
        workspaceId: asWorkspaceId("ws_default"),
      },
    );

    // 1. Issue -> state is "issued"; single-use exchange -> state transitions to "active"; second take returns null
    const t1 = await manager.issueTicket(principal);
    expect(t1.ticket.startsWith("etk_")).toBe(true);
    expect(t1.embedSessionId.startsWith("esid_")).toBe(true);
    expect(manager.resolveSessionById(t1.embedSessionId)?.state).toBe("issued");

    const s1 = await manager.exchangeTicket(t1.ticket);
    expect(s1).not.toBeNull();
    expect(s1!.accessToken.startsWith("ink_emb_")).toBe(true);
    expect(s1!.embedSessionId).toBe(t1.embedSessionId);
    expect(manager.resolveSessionById(t1.embedSessionId)?.state).toBe("active");

    // Second take must fail (single-use)
    expect(await manager.exchangeTicket(t1.ticket)).toBeNull();
    // Invalid prefixes fail closed
    expect(await manager.exchangeTicket("invalid_prefix")).toBeNull();
    expect(await manager.resolveSessionDetails("invalid_prefix")).toBeNull();
    expect(manager.resolveSessionById("invalid_prefix")).toBeNull();

    // 2. Deterministic 0ms ticket TTL expiry also clears issued sessionsById registry
    const expiringTicket = await manager.issueTicket(principal);
    fakeNow += 15_001;
    expect(await manager.exchangeTicket(expiringTicket.ticket)).toBeNull();
    expect(manager.resolveSessionById(expiringTicket.embedSessionId)).toBeNull();

    // 3. Session LRU eviction: fill maxSessions=2, touch s1, insert s3 -> s2 evicted, s1 & s3 retained
    const t2 = await manager.issueTicket(principal);
    const s2 = await manager.exchangeTicket(t2.ticket);
    expect(s2).not.toBeNull();
    expect(manager.activeSessionCount).toBe(2);

    fakeNow += 5;
    expect(await manager.resolveSessionDetails(s1!.accessToken)).not.toBeNull();

    const t3 = await manager.issueTicket(principal);
    const s3 = await manager.exchangeTicket(t3.ticket);
    expect(s3).not.toBeNull();
    expect(manager.activeSessionCount).toBe(2);
    expect(await manager.resolveSessionDetails(s2!.accessToken)).toBeNull();
    expect(manager.resolveSessionById(s2!.embedSessionId)).toBeNull();
    expect(await manager.resolveSessionDetails(s1!.accessToken)).not.toBeNull();
    expect(await manager.resolveSessionDetails(s3!.accessToken)).not.toBeNull();

    // 4. Deterministic 0ms session TTL expiry invalidates both ink_emb_ and esid_
    fakeNow += 60_001;
    expect(await manager.resolveSessionDetails(s3!.accessToken)).toBeNull();
    expect(manager.resolveSessionById(s3!.embedSessionId)).toBeNull();
  });

  test("integration: revoking parent API token invalidates embedSessionId (401), ink_emb_ (401), and post-exchange /whoami (401)", async () => {
    const { baseUrl, instance } = await startTestServer({
      prefix: "inkade-embed-revocation-",
      localAutoAuth: false,
    });
    const ownerPrincipal = makeOwnerPrincipal({ userId: "usr_embed_owner" });

    const doc = await instance.services.document.createDocument(ownerPrincipal, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Embed Revocation Doc",
      contentMarkdown: "# Body",
    });

    const createdTok = await instance.services.token.createToken(ownerPrincipal, {
      name: "embed-parent-token",
      scope: {
        permission: "write",
        spaceIds: [DEFAULT_SPACE_IDS.research],
        includeDescendants: true,
        denyHardDelete: true,
      },
    });
    const hostSdk = createInkadeClient({ baseUrl, token: createdTok.rawToken });
    const unauthSdk = createInkadeClient({ baseUrl });

    // Issue two tickets BEFORE revoking parent token
    const ticketForActiveSession = await hostSdk.auth.createEmbedTicket();
    const activeSession = await unauthSdk.auth.exchangeEmbedTicket(ticketForActiveSession.ticket);
    const ticketExchangedAfterRevoke = await hostSdk.auth.createEmbedTicket();

    // Sanity check: embedSessionId works on /embed/command before revocation
    const okCmd = await fetch(`${baseUrl}/api/v1/embed/command`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        embedSessionId: activeSession.embedSessionId,
        message: {
          protocol: INKADE_EMBED_PROTOCOL,
          type: "host.goto_anchor",
          payload: { documentId: doc.id },
        },
      }),
    });
    expect(okCmd.status).toBe(200);

    // Revoke parent API token
    await instance.services.token.revokeToken(ownerPrincipal, createdTok.token.id);

    // 1. Tokenless POST /embed/command authenticating solely via embedSessionId MUST now return 401
    const revokedEmbedSessionCmd = await fetch(`${baseUrl}/api/v1/embed/command`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        embedSessionId: activeSession.embedSessionId,
        message: {
          protocol: INKADE_EMBED_PROTOCOL,
          type: "host.goto_anchor",
          payload: { documentId: doc.id },
        },
      }),
    });
    expect(revokedEmbedSessionCmd.status).toBe(401);
    const revokedCmdBody = (await revokedEmbedSessionCmd.json()) as {
      readonly error?: { readonly code?: string };
    };
    expect(revokedCmdBody.error?.code).toBe("UNAUTHORIZED");

    // 2. Bearer ink_emb_ on /embed/command and /embed/shell-event MUST return 401
    const revokedBearerCmd = await fetch(`${baseUrl}/api/v1/embed/command`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${activeSession.accessToken}`,
      },
      body: JSON.stringify({
        embedSessionId: activeSession.embedSessionId,
        message: {
          protocol: INKADE_EMBED_PROTOCOL,
          type: "host.goto_anchor",
          payload: { documentId: doc.id },
        },
      }),
    });
    expect(revokedBearerCmd.status).toBe(401);

    const revokedShellEvent = await fetch(`${baseUrl}/api/v1/embed/shell-event`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${activeSession.accessToken}`,
      },
      body: JSON.stringify({
        embedSessionId: activeSession.embedSessionId,
        message: {
          protocol: INKADE_EMBED_PROTOCOL,
          type: "inkade.place_changed",
          payload: { documentId: doc.id },
        },
      }),
    });
    expect(revokedShellEvent.status).toBe(401);

    // 3. Even if an already-issued etk_ ticket is exchanged after parent revocation, /whoami MUST return 401
    const lateExchanged = await unauthSdk.auth.exchangeEmbedTicket(
      ticketExchangedAfterRevoke.ticket,
    );
    const whoamiRes = await fetch(`${baseUrl}/api/v1/whoami`, {
      headers: { authorization: `Bearer ${lateExchanged.accessToken}` },
    });
    expect(whoamiRes.status).toBe(401);
    const whoamiBody = (await whoamiRes.json()) as {
      readonly error?: { readonly code?: string };
    };
    expect(whoamiBody.error?.code).toBe("UNAUTHORIZED");
  });

  test("integration: cross-user userId ownership check returns 403 FORBIDDEN on /embed/command and /embed/shell-event", async () => {
    const { baseUrl } = await startTestServer({
      prefix: "inkade-embed-userid-ownership-",
      localAutoAuth: false,
      allowSignup: true,
    });

    const cookieFetchA = createCookieFetch();
    const cookieFetchB = createCookieFetch();
    const sdkA = createInkadeClient({ baseUrl, fetch: cookieFetchA });

    // Bootstrap User A (owner)
    await sdkA.bootstrap.setupOwner({
      name: "User A",
      email: "user-a@inkade.local",
      password: "user-a-strong-password-2026",
    });

    // Sign up User B via Better Auth (enabled via allowSignup: true)
    const signUpB = await cookieFetchB(`${baseUrl}/api/auth/sign-up/email`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "User B",
        email: "user-b@inkade.local",
        password: "user-b-strong-password-2026",
      }),
    });
    expect(signUpB.status).toBe(200);

    const doc = await sdkA.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "User A Embed Doc",
      contentMarkdown: "# Shared Workspace Doc",
    });

    // User A creates and exchanges an embed ticket -> gets User A's embedSessionId
    const ticketA = await sdkA.auth.createEmbedTicket();
    const sessionA = await createInkadeClient({ baseUrl }).auth.exchangeEmbedTicket(ticketA.ticket);
    expect(sessionA.embedSessionId).toBeTruthy();

    // Sanity: User A can send /embed/command & /embed/shell-event to their own embedSessionId
    const ownCmd = await cookieFetchA(`${baseUrl}/api/v1/embed/command`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        embedSessionId: sessionA.embedSessionId,
        message: {
          protocol: INKADE_EMBED_PROTOCOL,
          type: "host.goto_anchor",
          payload: { documentId: doc.id },
        },
      }),
    });
    expect(ownCmd.status).toBe(200);

    const ownShell = await cookieFetchA(`${baseUrl}/api/v1/embed/shell-event`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        embedSessionId: sessionA.embedSessionId,
        message: {
          protocol: INKADE_EMBED_PROTOCOL,
          type: "inkade.place_changed",
          payload: { documentId: doc.id },
        },
      }),
    });
    expect(ownShell.status).toBe(200);

    // User B attempts to hijack User A's embedSessionId on /embed/command -> 403 FORBIDDEN
    const crossUserCmd = await cookieFetchB(`${baseUrl}/api/v1/embed/command`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        embedSessionId: sessionA.embedSessionId,
        message: {
          protocol: INKADE_EMBED_PROTOCOL,
          type: "host.goto_anchor",
          payload: { documentId: doc.id },
        },
      }),
    });
    expect(crossUserCmd.status).toBe(403);
    const crossCmdBody = (await crossUserCmd.json()) as {
      readonly error?: { readonly code?: string };
    };
    expect(crossCmdBody.error?.code).toBe("FORBIDDEN");

    // User B attempts to hijack User A's embedSessionId on /embed/shell-event -> 403 FORBIDDEN
    const crossUserShell = await cookieFetchB(`${baseUrl}/api/v1/embed/shell-event`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        embedSessionId: sessionA.embedSessionId,
        message: {
          protocol: INKADE_EMBED_PROTOCOL,
          type: "inkade.place_changed",
          payload: { documentId: doc.id },
        },
      }),
    });
    expect(crossUserShell.status).toBe(403);
    const crossShellBody = (await crossUserShell.json()) as {
      readonly error?: { readonly code?: string };
    };
    expect(crossShellBody.error?.code).toBe("FORBIDDEN");
  });

  test("unit: principal resolution enforces scheme, exact-ms token expiry across bearer/embed/live-scope, /embed/command path guard, and lastUsed throttling/eviction", async () => {
    const origDateNow = Date.now;
    let fakeNow = 1_900_000_000_000;
    Date.now = () => fakeNow;

    try {
      const workspaceId = asWorkspaceId("ws_principal_unit");
      const tokenByHash = new Map<string, ApiTokenRecord>();
      const tokenById = new Map<string, ApiTokenRecord>();
      const touchedIds: string[] = [];

      const registerToken = async (
        rawToken: string,
        id: string,
        overrides?: Partial<ApiTokenRecord>,
      ): Promise<ApiTokenRecord> => {
        const record: ApiTokenRecord = {
          id: asApiTokenId(id),
          workspaceId,
          name: `Token ${id}`,
          tokenPrefix: rawToken.slice(0, 8),
          scope: {
            permission: "write",
            spaceIds: "*",
            includeDescendants: true,
            denyHardDelete: true,
          },
          createdAt: new Date(fakeNow - 10_000).toISOString(),
          updatedAt: new Date(fakeNow - 10_000).toISOString(),
          lastUsedAt: null,
          expiresAt: null,
          revokedAt: null,
          ...overrides,
        };
        const hash = await sha256Hex(rawToken);
        tokenByHash.set(hash, record);
        tokenById.set(record.id, record);
        return record;
      };

      const fakeRepo = {
        findApiTokenByHash: (hash: string) => {
          const token = tokenByHash.get(hash);
          return Promise.resolve(token ? { token, workspaceId: token.workspaceId } : null);
        },
        getApiTokenById: (_wsId: string, tokenId: string) =>
          Promise.resolve(tokenById.get(tokenId) ?? null),
        touchApiTokenLastUsed: (tokenId: string) => {
          touchedIds.push(tokenId);
          return Promise.resolve();
        },
      } as unknown as WorkspaceAuthStore;

      const fakeAuth = {
        api: {
          getSession: () => Promise.resolve(null),
        },
      } as unknown as InkadeAuth;

      const embedTickets = new EmbedTicketManager({ now: () => fakeNow });
      const deps: PrincipalResolverDeps = {
        kernel: testKernel(fakeRepo),
        auth: fakeAuth,
        embedTickets,
        defaultWorkspaceId: workspaceId,
        localAutoAuth: false,
      };

      const expectUnauthorized = async (promise: Promise<unknown>): Promise<void> => {
        let caught: unknown = null;
        try {
          await promise;
        } catch (err) {
          caught = err;
        }
        expect(caught).toBeInstanceOf(InkadeError);
        expect((caught as InkadeError).code).toBe("UNAUTHORIZED");
      };

      // 1. Non-Bearer scheme with non-empty credential is rejected
      await expectUnauthorized(
        resolvePrincipalContextFromRequest(
          new Request("http://localhost/api/v1/whoami", {
            headers: { authorization: "Basic dXNlcjpwYXNz" },
          }),
          deps,
        ),
      );

      // 2. Exact-millisecond expiry boundary across Bearer token, embed token, and resolveCurrentPrincipalScope
      const futureIso = new Date(fakeNow + 60_000).toISOString();
      const exactNowIso = new Date(fakeNow).toISOString();

      const futureToken = await registerToken("ink_future_tok", "tok_future_1", {
        expiresAt: futureIso,
      });
      const exactExpiredToken = await registerToken("ink_exact_exp_tok", "tok_exact_exp_1", {
        expiresAt: exactNowIso,
      });

      // Direct Bearer: future succeeds, exact-now expires
      const resolvedFuture = await resolvePrincipalContextFromRequest(
        new Request("http://localhost/api/v1/whoami", {
          headers: { authorization: "Bearer ink_future_tok" },
        }),
        deps,
      );
      expect(resolvedFuture.principal.kind).toBe("token");

      await expectUnauthorized(
        resolvePrincipalContextFromRequest(
          new Request("http://localhost/api/v1/whoami", {
            headers: { authorization: "Bearer ink_exact_exp_tok" },
          }),
          deps,
        ),
      );

      // Embed token refresh: future succeeds, exact-now expires
      const ticketFuture = await embedTickets.issueTicket(resolvedFuture.principal);
      const sessionFuture = await embedTickets.exchangeTicket(ticketFuture.ticket);
      const embedOk = await resolvePrincipalContextFromRequest(
        new Request("http://localhost/api/v1/whoami", {
          headers: { authorization: `Bearer ${sessionFuture!.accessToken}` },
        }),
        deps,
      );
      expect(embedOk.embedSessionId).toBe(sessionFuture!.embedSessionId);

      // POST to non-/embed/command endpoint MUST NOT authenticate via embedSessionId body
      await expectUnauthorized(
        resolvePrincipalContextFromRequest(
          new Request("http://localhost/api/v1/documents", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ embedSessionId: sessionFuture!.embedSessionId }),
          }),
          deps,
        ),
      );

      // Move underlying token expiry to exact now -> embed refresh & resolveCurrentPrincipalScope must fail closed
      tokenById.set(futureToken.id, { ...futureToken, expiresAt: exactNowIso });
      await expectUnauthorized(
        resolvePrincipalContextFromRequest(
          new Request("http://localhost/api/v1/whoami", {
            headers: { authorization: `Bearer ${sessionFuture!.accessToken}` },
          }),
          deps,
        ),
      );
      expect(await resolveCurrentPrincipalScope(resolvedFuture.principal, testKernel(fakeRepo))).toBeNull();

      // Restore future expiry -> resolveCurrentPrincipalScope returns active scope
      tokenById.set(futureToken.id, { ...futureToken, expiresAt: futureIso });
      expect(await resolveCurrentPrincipalScope(resolvedFuture.principal, testKernel(fakeRepo))).toEqual(
        futureToken.scope,
      );
      expect(
        await resolveCurrentPrincipalScope(
          {
            kind: "token",
            tokenId: exactExpiredToken.id,
            tokenName: exactExpiredToken.name,
            workspaceId,
            scope: exactExpiredToken.scope,
            actorType: "agent",
            actorId: exactExpiredToken.id,
          },
          testKernel(fakeRepo),
        ),
      ).toBeNull();

      // 3. touchApiTokenLastUsed throttling (<30s suppressed, ===30s re-touched) & 1000-entry LRU cap eviction
      touchedIds.length = 0;
      const throttleRaw = "ink_throttle_tok";
      await registerToken(throttleRaw, "tok_throttle_0");
      const makeReq = (raw: string) =>
        new Request("http://localhost/api/v1/whoami", {
          headers: { authorization: `Bearer ${raw}` },
        });

      await resolvePrincipalContextFromRequest(makeReq(throttleRaw), deps);
      expect(touchedIds).toEqual(["tok_throttle_0"]);

      // Within 30_000ms -> suppressed
      fakeNow += 29_999;
      await resolvePrincipalContextFromRequest(makeReq(throttleRaw), deps);
      expect(touchedIds).toEqual(["tok_throttle_0"]);

      // At exact 30_000ms boundary -> re-touched
      fakeNow += 1;
      await resolvePrincipalContextFromRequest(makeReq(throttleRaw), deps);
      expect(touchedIds).toEqual(["tok_throttle_0", "tok_throttle_0"]);

      // Fill map to 1000 distinct tokens, verify existing token does not trigger eviction,
      // then insert one more distinct token to evict the oldest entry.
      const bulkPrefix = `tok_cap_${fakeNow}_`;
      const bulkRaw = (i: number) => `ink_cap_${fakeNow}_${i}`;
      for (let i = 0; i < 1005; i += 1) {
        await registerToken(bulkRaw(i), `${bulkPrefix}${i}`);
      }
      touchedIds.length = 0;
      for (let i = 0; i < 1000; i += 1) {
        await resolvePrincipalContextFromRequest(makeReq(bulkRaw(i)), deps);
      }
      const firstBulkId = `${bulkPrefix}0`;
      expect(touchedIds.filter((id) => id === firstBulkId)).toHaveLength(1);

      // Re-touching an already-cached token within 30s does not evict anything or re-touch
      await resolvePrincipalContextFromRequest(makeReq(bulkRaw(0)), deps);
      expect(touchedIds.filter((id) => id === firstBulkId)).toHaveLength(1);

      // Adding 5 new unique tokens evicts oldest entries (including firstBulkId),
      // so calling firstBulkId again within 30s triggers a fresh touch!
      for (let i = 1000; i < 1005; i += 1) {
        await resolvePrincipalContextFromRequest(makeReq(bulkRaw(i)), deps);
      }
      await resolvePrincipalContextFromRequest(makeReq(bulkRaw(0)), deps);
      expect(touchedIds.filter((id) => id === firstBulkId)).toHaveLength(2);
    } finally {
      Date.now = origDateNow;
    }
  });

  test("unit: capacity eviction clears issued embedSessionId and expired session registry evicts ticket", async () => {
    let fakeNow = 1_800_000_000_000;
    const manager = new EmbedTicketManager({
      ticketTtlMs: 10_000,
      sessionTtlMs: 20_000,
      maxTickets: 1,
      maxSessions: 2,
      now: () => fakeNow,
    });
    const principal = makeOwnerPrincipal({ userId: "usr_embed_evict" });

    const t1 = await manager.issueTicket(principal);
    expect(manager.resolveSessionById(t1.embedSessionId)?.state).toBe("issued");
    // Second issue evicts t1 by capacity -> ticket onEvict deletes issued embedSessionId
    const t2 = await manager.issueTicket(principal);
    expect(manager.resolveSessionById(t1.embedSessionId)).toBeNull();
    expect(manager.activeTicketCount).toBe(1);

    // Expiring t2 inside sessionsById deletes its backing ticket hash as well
    fakeNow += 10_001;
    expect(manager.resolveSessionById(t2.embedSessionId)).toBeNull();
    expect(manager.activeTicketCount).toBe(0);
  });
});

const wsDefault = asWorkspaceId("ws_default");

/**
 * Structural stand-in for the kernel slice principal/embed authorization reads. Tests only need a
 * handful of `workspaceAuth` methods, so each fixture is assembled from a partial store surface.
 */
function testKernel(...stores: readonly Partial<WorkspaceAuthStore>[]): {
  readonly workspaceAuth: WorkspaceAuthStore;
} {
  return { workspaceAuth: Object.assign({}, ...stores) as WorkspaceAuthStore };
}

const emptyPrincipalTokenRepo = {
  findApiTokenByHash: () => Promise.resolve(null),
  getApiTokenById: () => Promise.resolve(null),
  touchApiTokenLastUsed: () => Promise.resolve(),
} as unknown as WorkspaceAuthStore;

function membershipSummary(
  workspaceId: string,
  role: WorkspaceMembershipSummary["role"],
): WorkspaceMembershipSummary {
  return {
    workspaceId: asWorkspaceId(workspaceId),
    slug: workspaceId,
    name: workspaceId,
    role,
    ownerUserId: asUserId("usr_owner"),
    memberCount: 2,
    createdAt: new Date(0).toISOString(),
  };
}

describe("principal resolution session, local-auto-auth, cookie and LRU boundary contracts", () => {
  test("extractRequestedWorkspaceId prefers the header, rejects blank cookies, and separates UNAUTHORIZED from SESSION_EXPIRED", async () => {
    expect(extractRequestedWorkspaceId(new Request("http://localhost/api/v1/whoami"))).toBeNull();
    expect(extractRequestedWorkspaceHeader(new Request("http://localhost/api/v1/whoami"))).toBeNull();
    expect(
      extractRequestedWorkspaceHeader(
        new Request("http://localhost/api/v1/whoami", {
          headers: { cookie: "inkade_workspace_id=ws_cookie_only" },
        }),
      ),
    ).toBeNull();
    expect(
      extractRequestedWorkspaceHeader(
        new Request("http://localhost/api/v1/whoami", {
          headers: { "x-inkade-workspace": " ws_header ", cookie: "inkade_workspace_id=ws_cookie" },
        }),
      ),
    ).toBe("ws_header");
    expect(
      extractRequestedWorkspaceId(
        new Request("http://localhost/api/v1/whoami", {
          headers: { "x-inkade-workspace": " ws_header ", cookie: "inkade_workspace_id=ws_cookie" },
        }),
      ),
    ).toBe("ws_header");
    expect(
      extractRequestedWorkspaceId(
        new Request("http://localhost/api/v1/whoami", {
          headers: { cookie: "other=1; inkade_workspace_id=ws_cookie" },
        }),
      ),
    ).toBe("ws_cookie");
    // Decodes to whitespace only -> treated as absent
    expect(
      extractRequestedWorkspaceId(
        new Request("http://localhost/api/v1/whoami", {
          headers: { cookie: "inkade_workspace_id=%20" },
        }),
      ),
    ).toBeNull();
    // Parts whose "=" is the first character are ignored, later valid parts still win
    expect(
      extractRequestedWorkspaceId(
        new Request("http://localhost/api/v1/whoami", {
          headers: { cookie: "=malformed; inkade_workspace_id=ws_after_malformed" },
        }),
      ),
    ).toBe("ws_after_malformed");

    const fakeAuth = { api: { getSession: () => Promise.resolve(null) } } as unknown as InkadeAuth;
    const deps: PrincipalResolverDeps = {
      kernel: testKernel(emptyPrincipalTokenRepo),
      auth: fakeAuth,
      defaultWorkspaceId: wsDefault,
      localAutoAuth: false,
    };

    const resolveWithCookie = async (cookie: string): Promise<InkadeError> => {
      try {
        await resolvePrincipalContextFromRequest(
          new Request("http://localhost/api/v1/whoami", { headers: { cookie } }),
          deps,
        );
      } catch (error) {
        return error as InkadeError;
      }
      throw new Error("expected resolution to fail");
    };

    // A cookie made only of separators/whitespace carries no usable session -> generic UNAUTHORIZED
    expect((await resolveWithCookie("; ;")).code).toBe("UNAUTHORIZED");
    // Any real cookie value means an expired session -> SESSION_EXPIRED
    expect((await resolveWithCookie("session=abc")).code).toBe("SESSION_EXPIRED");
  });

  test("session principal selects requested workspace, rejects non-members, and never claims or provisions when memberships already exist", async () => {
    const userId = asUserId("usr_session_1");
    const calls = { getWorkspaceById: 0, countRealWorkspaceMembers: 0, claimOwner: 0 };
    const alpha = membershipSummary("ws_alpha", "editor");
    let memberships: WorkspaceMembershipSummary[] = [alpha];
    let realMemberCount = 0;
    let provisioningCalls = 0;

    const workspaceRepo = {
      listWorkspacesForUser: () => Promise.resolve(memberships),
      getWorkspaceById: () => {
        calls.getWorkspaceById += 1;
        return Promise.resolve({
          id: wsDefault,
          slug: "default",
          name: "Default",
          ownerUserId: asUserId("usr_owner"),
          createdAt: new Date(0).toISOString(),
          updatedAt: new Date(0).toISOString(),
        });
      },
      countRealWorkspaceMembers: () => {
        calls.countRealWorkspaceMembers += 1;
        return Promise.resolve(realMemberCount);
      },
      claimWorkspaceOwnerIfUnset: () => {
        calls.claimOwner += 1;
        return Promise.resolve({
          id: wsDefault,
          slug: "default",
          name: "Default",
          ownerUserId: userId,
          createdAt: new Date(0).toISOString(),
          updatedAt: new Date(0).toISOString(),
        });
      },
    } as unknown as WorkspaceAuthStore;

    const sessionAuth = {
      api: {
        getSession: () =>
          Promise.resolve({
            user: { id: userId, name: "Session User", email: "session@example.test" },
            session: { id: "ses_session_1" },
          }),
      },
    } as unknown as InkadeAuth;

    const deps: PrincipalResolverDeps = {
      kernel: testKernel(emptyPrincipalTokenRepo, workspaceRepo),
      auth: sessionAuth,
      defaultWorkspaceId: wsDefault,
      localAutoAuth: false,
    };

    const selected = await resolvePrincipalContextFromRequest(
      new Request("http://localhost/api/v1/whoami", {
        headers: { "x-inkade-workspace": "ws_alpha" },
      }),
      deps,
    );
    expect(selected.principal.kind).toBe("user");
    if (selected.principal.kind === "user") {
      expect(selected.principal.workspaceId).toBe(asWorkspaceId("ws_alpha"));
      expect(selected.principal.workspaceRole).toBe("editor");
    }
    expect(selected.authSessionId).toBe("ses_session_1");
    expect(selected.authUserEmail).toBe("session@example.test");
    expect(calls).toEqual({ getWorkspaceById: 0, countRealWorkspaceMembers: 0, claimOwner: 0 });

    const defaulted = await resolvePrincipalContextFromRequest(
      new Request("http://localhost/api/v1/whoami"),
      deps,
    );
    expect(defaulted.principal.kind === "user" && defaulted.principal.workspaceId).toBe(
      asWorkspaceId("ws_alpha"),
    );
    expect(calls.claimOwner).toBe(0);

    let forbidden: unknown = null;
    try {
      await resolvePrincipalContextFromRequest(
        new Request("http://localhost/api/v1/whoami", {
          headers: { "x-inkade-workspace": "ws_not_a_member" },
        }),
        deps,
      );
    } catch (error) {
      forbidden = error;
    }
    expect(forbidden).toBeInstanceOf(InkadeError);
    expect((forbidden as InkadeError).code).toBe("FORBIDDEN");

    // No memberships: a live default workspace with other real members must not be claimed,
    // and exactly one personal workspace is provisioned when the caller supplies the hook.
    memberships = [];
    realMemberCount = 5;
    const provisionDeps: PrincipalResolverDeps = {
      ...deps,
      provisionPersonalWorkspace: () => {
        provisioningCalls += 1;
        return Promise.resolve(membershipSummary("ws_beta", "owner"));
      },
    };
    const provisioned = await resolvePrincipalContextFromRequest(
      new Request("http://localhost/api/v1/whoami"),
      provisionDeps,
    );
    expect(provisioned.principal.kind === "user" && provisioned.principal.workspaceId).toBe(
      asWorkspaceId("ws_beta"),
    );
    expect(provisioningCalls).toBe(1);
    expect(calls.claimOwner).toBe(0);
  });

  test("local auto-auth honors only valid non-default workspace cookies and header hints", async () => {
    const other = membershipSummary("ws_other", "editor");
    const workspaceRepo = {
      getWorkspaceMembership: (workspaceId: string) =>
        Promise.resolve(workspaceId === "ws_other" ? other : null),
    } as unknown as WorkspaceAuthStore;
    const fakeAuth = { api: { getSession: () => Promise.resolve(null) } } as unknown as InkadeAuth;
    const deps: PrincipalResolverDeps = {
      kernel: testKernel(emptyPrincipalTokenRepo, workspaceRepo),
      auth: fakeAuth,
      defaultWorkspaceId: wsDefault,
      localAutoAuth: true,
    };

    const resolveWithHeader = (workspace: string) =>
      resolvePrincipalContextFromRequest(
        new Request("http://localhost/api/v1/whoami", {
          headers: { "x-inkade-workspace": workspace },
        }),
        deps,
      );

    const otherPrincipal = await resolveWithHeader("ws_other");
    expect(otherPrincipal.principal.kind).toBe("user");
    if (otherPrincipal.principal.kind === "user") {
      expect(otherPrincipal.principal.workspaceId).toBe(asWorkspaceId("ws_other"));
      expect(otherPrincipal.principal.workspaceRole).toBe("editor");
    }

    const defaultResolved = await resolveWithHeader("ws_default");
    expect(defaultResolved.principal.kind).toBe("user");
    if (defaultResolved.principal.kind === "user") {
      expect(defaultResolved.principal.workspaceId).toBe(wsDefault);
      expect(defaultResolved.principal.workspaceRole).toBe("owner");
    }

    for (const pointer of [
      "garbage",
      "doc_01ARZ3NDEKTSV4RRFFQ69G5FAV",
      "ws-evil-not-valid",
      "ws_missing_membership",
      "invalid_ws_id",
    ]) {
      let forbidden: unknown = null;
      try {
        await resolveWithHeader(pointer);
      } catch (error) {
        forbidden = error;
      }
      expect(forbidden).toBeInstanceOf(InkadeError);
      expect((forbidden as InkadeError).code).toBe("FORBIDDEN");
    }
  });

  test("bearer and embed tokens enforce only explicit X-Inkade-Workspace headers and ignore ambient workspace cookies", async () => {
    const workspaceId = asWorkspaceId("ws_token_header_owner");
    const rawToken = "ink_tok_header_contract_123456";
    const record: ApiTokenRecord = {
      id: asApiTokenId("tok_header_contract"),
      workspaceId,
      name: "header-contract",
      tokenPrefix: rawToken.slice(0, 8),
      scope: { permission: "read", spaceIds: "*", includeDescendants: true, denyHardDelete: true },
      createdAt: new Date(0).toISOString(),
      updatedAt: new Date(0).toISOString(),
      lastUsedAt: null,
      expiresAt: null,
      revokedAt: null,
    };
    const hash = await sha256Hex(rawToken);
    const workspaceRepo = {
      findApiTokenByHash: (candidate: string) =>
        Promise.resolve(candidate === hash ? { token: record, workspaceId } : null),
      getApiTokenById: (_wsId: string, id: string) =>
        Promise.resolve(id === record.id ? record : null),
      touchApiTokenLastUsed: () => Promise.resolve(),
    } as unknown as WorkspaceAuthStore;
    const embedTickets = new EmbedTicketManager();
    const deps: PrincipalResolverDeps = {
      kernel: testKernel(workspaceRepo),
      auth: { api: { getSession: () => Promise.resolve(null) } } as unknown as InkadeAuth,
      embedTickets,
      defaultWorkspaceId: wsDefault,
      localAutoAuth: false,
    };
    const resolveBearer = (headers: Record<string, string>) =>
      resolvePrincipalContextFromRequest(
        new Request("http://localhost/api/v1/whoami", {
          headers: { authorization: `Bearer ${rawToken}`, ...headers },
        }),
        deps,
      );

    const wrongHeader = await resolveBearer({ "x-inkade-workspace": "ws_other" }).catch(
      (err: unknown) => err,
    );
    expect(wrongHeader).toBeInstanceOf(InkadeError);
    expect((wrongHeader as InkadeError).code).toBe("FORBIDDEN");
    const goodHeader = await resolveBearer({ "x-inkade-workspace": workspaceId });
    expect(goodHeader.principal.workspaceId).toBe(workspaceId);
    const cookieOnlyWrong = await resolveBearer({
      cookie: "inkade_workspace_id=ws_other",
    });
    expect(cookieOnlyWrong.principal.workspaceId).toBe(workspaceId);
    const conflictingHeader = await resolveBearer({
      "x-inkade-workspace": "ws_other",
      cookie: `inkade_workspace_id=${workspaceId}`,
    }).catch((err: unknown) => err);
    expect((conflictingHeader as InkadeError).code).toBe("FORBIDDEN");

    // ink_emb_ branch shares the same explicit-header contract.
    const embedPrincipal = makeOwnerPrincipal({ workspaceId });
    const ticket = await embedTickets.issueTicket(embedPrincipal);
    const session = await embedTickets.exchangeTicket(ticket.ticket);
    expect(session?.accessToken.startsWith("ink_emb_")).toBe(true);
    const resolveEmbed = (headers: Record<string, string>) =>
      resolvePrincipalContextFromRequest(
        new Request("http://localhost/api/v1/whoami", {
          headers: { authorization: `Bearer ${session!.accessToken}`, ...headers },
        }),
        deps,
      );
    const embedWrong = await resolveEmbed({ "x-inkade-workspace": "ws_other" }).catch(
      (err: unknown) => err,
    );
    expect((embedWrong as InkadeError).code).toBe("FORBIDDEN");
    const embedOk = await resolveEmbed({ "x-inkade-workspace": workspaceId });
    expect(embedOk.principal.workspaceId).toBe(workspaceId);
    const embedCookieWrong = await resolveEmbed({ cookie: "inkade_workspace_id=ws_other" });
    expect(embedCookieWrong.principal.workspaceId).toBe(workspaceId);
  });

  test("HTTP bearer token rejects mismatched workspace header across REST/SSE/MCP while localAutoAuth rejects malformed pointers", async () => {
    const server = await startTestServer({
      prefix: "inkade-workspace-header-contract-",
      inMemory: true,
      localAutoAuth: true,
    });
    try {
      const owner = createInkadeClient({ baseUrl: server.baseUrl });
      const { rawToken } = await owner.tokens.create({
        name: "header-contract-http",
        scope: {
          permission: "read",
          spaceIds: "*",
          includeDescendants: true,
          denyHardDelete: true,
        },
      });
      const authHeaders = { authorization: `Bearer ${rawToken}` };

      for (const path of ["/api/v1/whoami", "/api/v1/documents?limit=5"]) {
        const wrong = await fetch(`${server.baseUrl}${path}`, {
          headers: { ...authHeaders, "x-inkade-workspace": "ws_other" },
        });
        expect(wrong.status).toBe(403);
        expect(((await wrong.json()) as { error: { code: string } }).error.code).toBe("FORBIDDEN");
        const cookieOnly = await fetch(`${server.baseUrl}${path}`, {
          headers: { ...authHeaders, cookie: "inkade_workspace_id=ws_other" },
        });
        expect(cookieOnly.status).toBe(200);
        await cookieOnly.arrayBuffer();
        const matching = await fetch(`${server.baseUrl}${path}`, {
          headers: { ...authHeaders, "x-inkade-workspace": "ws_default" },
        });
        expect(matching.status).toBe(200);
        await matching.arrayBuffer();
      }

      const wrongSse = await fetch(`${server.baseUrl}/api/v1/events`, {
        headers: { ...authHeaders, "x-inkade-workspace": "ws_other" },
      });
      expect(wrongSse.status).toBe(403);
      await wrongSse.arrayBuffer();
      const okSse = await fetch(`${server.baseUrl}/api/v1/events`, { headers: authHeaders });
      expect(okSse.status).toBe(200);
      await okSse.body?.cancel();

      const mcpBody = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} });
      const wrongMcp = await fetch(`${server.baseUrl}/mcp`, {
        method: "POST",
        headers: {
          ...authHeaders,
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          "x-inkade-workspace": "ws_other",
        },
        body: mcpBody,
      });
      expect(wrongMcp.status).toBe(403);
      await wrongMcp.arrayBuffer();
      const okMcp = await fetch(`${server.baseUrl}/mcp`, {
        method: "POST",
        headers: {
          ...authHeaders,
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
        },
        body: mcpBody,
      });
      expect(okMcp.status).toBe(200);
      await okMcp.arrayBuffer();

      const malformed = await fetch(`${server.baseUrl}/api/v1/documents?limit=5`, {
        headers: { "x-inkade-workspace": "invalid_ws_id" },
      });
      expect(malformed.status).toBe(403);
      await malformed.arrayBuffer();
      const missing = await fetch(`${server.baseUrl}/api/v1/documents?limit=5`, {
        headers: { "x-inkade-workspace": "ws_nonexistent_999" },
      });
      expect(missing.status).toBe(403);
      await missing.arrayBuffer();
      const defaultOk = await fetch(`${server.baseUrl}/api/v1/documents?limit=5`, {
        headers: { "x-inkade-workspace": "ws_default" },
      });
      expect(defaultOk.status).toBe(200);
      await defaultOk.arrayBuffer();
    } finally {
      await server.cleanup();
    }
  });

  test("resolveCurrentPrincipalScope refreshes user roles and fails closed for removed members and stale tokens", async () => {
    const owner = {
      kind: "user",
      userId: asUserId("usr_local_owner"),
      workspaceId: wsDefault,
      workspaceRole: "owner",
      scope: resolveScopeForWorkspaceRole("owner"),
      actorType: "human",
      actorId: asUserId("usr_local_owner"),
    } as const;
    const member = {
      kind: "user",
      userId: asUserId("usr_member_scope"),
      workspaceId: asWorkspaceId("ws_scope"),
      workspaceRole: "viewer",
      scope: resolveScopeForWorkspaceRole("viewer"),
      actorType: "human",
      actorId: asUserId("usr_member_scope"),
    } as const;

    const memberRole: { current: WorkspaceMembershipSummary | null } = {
      current: membershipSummary("ws_scope", "editor"),
    };
    const workspaceRepo = {
      getWorkspaceMembership: () => Promise.resolve(memberRole.current),
    } as unknown as WorkspaceAuthStore;

    expect(await resolveCurrentPrincipalScope(owner, testKernel(emptyPrincipalTokenRepo, workspaceRepo))).toEqual(
      resolveScopeForWorkspaceRole("owner"),
    );
    // A member with no live membership record fails closed instead of inheriting its stale scope.
    const noMembershipKernel = testKernel(emptyPrincipalTokenRepo, {
      getWorkspaceMembership: () => Promise.resolve(null),
    });
    expect(await resolveCurrentPrincipalScope(member, noMembershipKernel)).toBeNull();
    expect(await resolveCurrentPrincipalScope(member, testKernel(emptyPrincipalTokenRepo, workspaceRepo))).toEqual(
      resolveScopeForWorkspaceRole("editor"),
    );

    memberRole.current = null;
    expect(await resolveCurrentPrincipalScope(member, testKernel(emptyPrincipalTokenRepo, workspaceRepo))).toBeNull();

    const activeToken = {
      id: asApiTokenId("tok_scope_active"),
      workspaceId: asWorkspaceId("ws_scope"),
      name: "Scope token",
      tokenPrefix: "ink_scop",
      scope: resolveScopeForWorkspaceRole("editor"),
      createdAt: new Date(0).toISOString(),
      updatedAt: new Date(0).toISOString(),
      lastUsedAt: null,
      expiresAt: null,
      revokedAt: null,
    } satisfies ApiTokenRecord;
    const tokenByWorkspace = new Map<string, ApiTokenRecord | null>([["tok_scope_active", activeToken]]);
    const tokenRepo = {
      getApiTokenById: (_workspaceId: string, tokenId: string) =>
        Promise.resolve(tokenByWorkspace.get(tokenId) ?? null),
    } as unknown as WorkspaceAuthStore;
    const tokenPrincipal = {
      kind: "token",
      tokenId: activeToken.id,
      tokenName: activeToken.name,
      workspaceId: activeToken.workspaceId,
      scope: activeToken.scope,
      actorType: "agent",
      actorId: activeToken.id,
    } as const;

    expect(await resolveCurrentPrincipalScope(tokenPrincipal, testKernel(tokenRepo))).toEqual(activeToken.scope);
    tokenByWorkspace.set("tok_scope_active", null);
    expect(await resolveCurrentPrincipalScope(tokenPrincipal, testKernel(tokenRepo))).toBeNull();
    tokenByWorkspace.set("tok_scope_active", {
      ...activeToken,
      revokedAt: new Date(1).toISOString(),
    });
    expect(await resolveCurrentPrincipalScope(tokenPrincipal, testKernel(tokenRepo))).toBeNull();
    tokenByWorkspace.set("tok_scope_active", {
      ...activeToken,
      expiresAt: new Date(1).toISOString(),
    });
    expect(await resolveCurrentPrincipalScope(tokenPrincipal, testKernel(tokenRepo))).toBeNull();
  });

  test("last-used touching evicts the oldest entry only once the tracker is full (>=1000 entries)", async () => {
    const origDateNow = Date.now;
    const fixedNow = 1_950_000_000_000;
    Date.now = () => fixedNow;
    try {
      const workspaceId = asWorkspaceId("ws_lru_boundary");
      const tokenByHash = new Map<string, ApiTokenRecord>();
      const tokenById = new Map<string, ApiTokenRecord>();
      const touched: string[] = [];
      const tracker = new Map<string, number>();

      const register = async (raw: string, id: string): Promise<void> => {
        const record: ApiTokenRecord = {
          id: asApiTokenId(id),
          workspaceId,
          name: id,
          tokenPrefix: raw.slice(0, 8),
          scope: resolveScopeForWorkspaceRole("editor"),
          createdAt: new Date(fixedNow).toISOString(),
          updatedAt: new Date(fixedNow).toISOString(),
          lastUsedAt: null,
          expiresAt: null,
          revokedAt: null,
        };
        tokenByHash.set(await sha256Hex(raw), record);
        tokenById.set(id, record);
      };

      const repo = {
        findApiTokenByHash: (hash: string) => {
          const token = tokenByHash.get(hash);
          return Promise.resolve(token ? { token, workspaceId } : null);
        },
        getApiTokenById: (_wsId: string, id: string) => Promise.resolve(tokenById.get(id) ?? null),
        touchApiTokenLastUsed: (id: string) => {
          touched.push(id);
          return Promise.resolve();
        },
      } as unknown as WorkspaceAuthStore;
      const deps: PrincipalResolverDeps = {
        kernel: testKernel(repo),
        auth: { api: { getSession: () => Promise.resolve(null) } } as unknown as InkadeAuth,
        lastTouchedByTokenId: tracker,
        defaultWorkspaceId: workspaceId,
        localAutoAuth: false,
      };

      for (let i = 0; i < 1000; i += 1) {
        await register(`ink_lru_${i}`, `tok_lru_${i}`);
      }
      const resolveToken = (i: number) =>
        resolvePrincipalContextFromRequest(
          new Request("http://localhost/api/v1/whoami", {
            headers: { authorization: `Bearer ink_lru_${i}` },
          }),
          deps,
        );
      for (let i = 0; i < 1000; i += 1) {
        await resolveToken(i);
      }
      expect(tracker.size).toBe(1000);
      expect(touched.filter((id) => id === "tok_lru_0")).toHaveLength(1);

      // One more distinct token at capacity evicts the oldest (tok_lru_0), so re-touching it is fresh
      await register("ink_lru_1000", "tok_lru_1000");
      await resolveToken(1000);
      expect(tracker.size).toBe(1000);
      await resolveToken(0);
      expect(touched.filter((id) => id === "tok_lru_0")).toHaveLength(2);
    } finally {
      Date.now = origDateNow;
    }
  });
});

describe("embed session guard ownership and target parsing", () => {
  test("assertEmbedPrincipalActive refreshes user membership roles and fails closed when membership is gone", async () => {
    const userPrincipal = {
      kind: "user",
      userId: asUserId("usr_guard_member"),
      workspaceId: asWorkspaceId("ws_guard"),
      workspaceRole: "viewer",
      scope: resolveScopeForWorkspaceRole("viewer"),
      actorType: "human",
      actorId: asUserId("usr_guard_member"),
    } as const;
    const membership: { current: WorkspaceMembershipSummary | null } = {
      current: membershipSummary("ws_guard", "editor"),
    };
    const workspaceRepo = {
      getWorkspaceMembership: () => Promise.resolve(membership.current),
    } as unknown as WorkspaceAuthStore;

    const refreshed = await assertEmbedPrincipalActive(
      userPrincipal,
      testKernel(emptyPrincipalTokenRepo, workspaceRepo),
    );
    expect(refreshed.kind).toBe("user");
    if (refreshed.kind === "user") {
      expect(refreshed.workspaceRole).toBe("editor");
    }
    expect(refreshed.scope.permission).toBe("write");

    membership.current = null;
    let rejected: unknown = null;
    try {
      await assertEmbedPrincipalActive(
        userPrincipal,
        testKernel(emptyPrincipalTokenRepo, workspaceRepo),
      );
    } catch (error) {
      rejected = error;
    }
    expect(rejected).toBeInstanceOf(InkadeError);
    expect((rejected as InkadeError).code).toBe("FORBIDDEN");
  });

  test("resolveAuthorizedEmbedSessionId rejects sessions bound to another token in the same workspace", async () => {
    const workspaceId = asWorkspaceId("ws_guard_tokens");
    const manager = new EmbedTicketManager();
    const makeTokenPrincipal = (tokenId: string) =>
      ({
        kind: "token",
        tokenId: asApiTokenId(tokenId),
        tokenName: tokenId,
        workspaceId,
        scope: resolveScopeForWorkspaceRole("editor"),
        actorType: "agent",
        actorId: asApiTokenId(tokenId),
      }) as const;

    const issued = await manager.issueTicket(makeTokenPrincipal("tok_guard_bound"));
    const exchanged = await manager.exchangeTicket(issued.ticket);
    expect(exchanged).not.toBeNull();

    let mismatch: unknown = null;
    try {
      await resolveAuthorizedEmbedSessionId({
        embedTickets: manager,
        kernel: testKernel(emptyPrincipalTokenRepo),
        principal: makeTokenPrincipal("tok_guard_caller"),
        authenticatedEmbedSessionId: null,
        requestedEmbedSessionId: exchanged!.embedSessionId,
      });
    } catch (error) {
      mismatch = error;
    }
    expect(mismatch).toBeInstanceOf(InkadeError);
    expect((mismatch as Error).message).toContain("another token");

    const makeUserPrincipal = (userId: string) =>
      ({
        kind: "user",
        userId: asUserId(userId),
        workspaceId,
        workspaceRole: "editor",
        scope: resolveScopeForWorkspaceRole("editor"),
        actorType: "human",
        actorId: asUserId(userId),
      }) as const;
    const userIssued = await manager.issueTicket(makeUserPrincipal("usr_bound_owner"));
    const userExchanged = await manager.exchangeTicket(userIssued.ticket);
    expect(userExchanged).not.toBeNull();

    let userMismatch: unknown = null;
    try {
      await resolveAuthorizedEmbedSessionId({
        embedTickets: manager,
        kernel: testKernel(emptyPrincipalTokenRepo),
        principal: makeUserPrincipal("usr_other_caller"),
        authenticatedEmbedSessionId: null,
        requestedEmbedSessionId: userExchanged!.embedSessionId,
      });
    } catch (error) {
      userMismatch = error;
    }
    expect(userMismatch).toBeInstanceOf(InkadeError);
    expect((userMismatch as Error).message).toContain("another user");
  });

  test("extractEmbedMessageTarget ignores non-string place spaceIds and keeps explicit route space hints over path segments", () => {
    expect(
      extractEmbedMessageTarget({
        protocol: INKADE_EMBED_PROTOCOL,
        type: "inkade.place_changed",
        payload: { documentId: "doc_01ARZ3NDEKTSV4RRFFQ69G5FAV", spaceId: 123 },
      } as never),
    ).toEqual({
      documentId: asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5FAV"),
      spaceId: null,
      target: { entityType: "document", entityId: asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5FAV") },
    });

    expect(
      extractEmbedMessageTarget({
        protocol: INKADE_EMBED_PROTOCOL,
        type: "inkade.place_changed",
        payload: { spaceId: DEFAULT_SPACE_IDS.projects },
      } as never),
    ).toEqual({
      documentId: null,
      spaceId: asSpaceId(DEFAULT_SPACE_IDS.projects),
      target: { entityType: "space", entityId: asSpaceId(DEFAULT_SPACE_IDS.projects) },
    });

    // Explicit spaceId wins over a conflicting `/spaces/:id` path segment
    expect(
      extractEmbedMessageTarget({
        protocol: INKADE_EMBED_PROTOCOL,
        type: "inkade.route_changed",
        payload: {
          path: `/spaces/${DEFAULT_SPACE_IDS.inbox}`,
          spaceId: DEFAULT_SPACE_IDS.research,
        },
      } as never),
    ).toEqual({
      documentId: null,
      spaceId: asSpaceId(DEFAULT_SPACE_IDS.research),
      target: { entityType: "space", entityId: asSpaceId(DEFAULT_SPACE_IDS.research) },
    });
  });

  test("extractEmbedMessageTarget and authorizeEmbedMessageTarget resolve and enforce task/project targets and space alignment", async () => {
    const taskId = asTaskId("tsk_01ARZ3NDEKTSV4RRFFQ69G5FAV");
    const projectId = asProjectId("prj_01ARZ3NDEKTSV4RRFFQ69G5FAV");
    const owner = makeOwnerPrincipal();

    // Missing entityId or entityType ignores partial explicit ref cleanly
    expect(
      extractEmbedMessageTarget({
        protocol: INKADE_EMBED_PROTOCOL,
        type: "host.goto_anchor",
        payload: { entityType: "task" },
      } as never),
    ).toEqual({ documentId: null, spaceId: null, target: null });
    expect(
      extractEmbedMessageTarget({
        protocol: INKADE_EMBED_PROTOCOL,
        type: "host.goto_anchor",
        payload: { entityId: taskId },
      } as never),
    ).toEqual({ documentId: null, spaceId: null, target: null });

    // Path extraction resolves task and project targets and ignores unmatched segments
    expect(
      extractEmbedMessageTarget({
        protocol: INKADE_EMBED_PROTOCOL,
        type: "host.navigate",
        payload: { path: `/unknown/segment/tasks/${taskId}?tab=details` },
      } as never),
    ).toEqual({
      documentId: null,
      spaceId: null,
      target: { entityType: "task", entityId: taskId },
    });
    expect(
      extractEmbedMessageTarget({
        protocol: INKADE_EMBED_PROTOCOL,
        type: "host.navigate",
        payload: { path: `/projects/${projectId}#board` },
      } as never),
    ).toEqual({
      documentId: null,
      spaceId: null,
      target: { entityType: "project", entityId: projectId },
    });

    // Explicit target wins over path target; invalid taskId/projectId rejected
    expect(() =>
      extractEmbedMessageTarget({
        protocol: INKADE_EMBED_PROTOCOL,
        type: "host.navigate",
        payload: { path: "/tasks/not-a-valid-task" },
      } as never),
    ).toThrow(InkadeError);
    expect(() =>
      extractEmbedMessageTarget({
        protocol: INKADE_EMBED_PROTOCOL,
        type: "host.navigate",
        payload: { path: "/projects/not-a-valid-project" },
      } as never),
    ).toThrow(InkadeError);

    const stubSpace = { id: DEFAULT_SPACE_IDS.research } as never;
    const stubTask = { id: taskId, spaceId: DEFAULT_SPACE_IDS.projects } as TaskRecord;
    const stubProject = { id: projectId, spaceId: DEFAULT_SPACE_IDS.projects } as ProjectRecord;

    // Missing getTask / getProject handler fails closed with FORBIDDEN
    await expectInkadeError(
      authorizeEmbedMessageTarget(
        {
          getDocument: () => Promise.reject(new Error("unused")),
          getSpace: () => Promise.resolve(stubSpace),
        },
        owner,
        { protocol: INKADE_EMBED_PROTOCOL, type: "host.navigate", payload: { path: `/tasks/${taskId}` } },
      ),
      { code: "FORBIDDEN" },
    );
    await expectInkadeError(
      authorizeEmbedMessageTarget(
        {
          getDocument: () => Promise.reject(new Error("unused")),
          getSpace: () => Promise.resolve(stubSpace),
        },
        owner,
        { protocol: INKADE_EMBED_PROTOCOL, type: "host.navigate", payload: { path: `/projects/${projectId}` } },
      ),
      { code: "FORBIDDEN" },
    );

    // Cross-space mismatch fails closed for both task and project
    await expectInkadeError(
      authorizeEmbedMessageTarget(
        {
          getDocument: () => Promise.reject(new Error("unused")),
          getSpace: () => Promise.resolve(stubSpace),
          getTask: () => Promise.resolve(stubTask),
        },
        owner,
        {
          protocol: INKADE_EMBED_PROTOCOL,
          type: "inkade.place_changed",
          payload: { entityType: "task", entityId: taskId, spaceId: DEFAULT_SPACE_IDS.research },
        } as never,
      ),
      { code: "FORBIDDEN" },
    );
    await expectInkadeError(
      authorizeEmbedMessageTarget(
        {
          getDocument: () => Promise.reject(new Error("unused")),
          getSpace: () => Promise.resolve(stubSpace),
          getProject: () => Promise.resolve(stubProject),
        },
        owner,
        {
          protocol: INKADE_EMBED_PROTOCOL,
          type: "inkade.place_changed",
          payload: { entityType: "project", entityId: projectId, spaceId: DEFAULT_SPACE_IDS.research },
        } as never,
      ),
      { code: "FORBIDDEN" },
    );

    // Matching space succeeds and propagates entity spaceId
    const okTask = await authorizeEmbedMessageTarget(
      {
        getDocument: () => Promise.reject(new Error("unused")),
        getSpace: () => Promise.resolve({ id: DEFAULT_SPACE_IDS.projects } as never),
        getTask: () => Promise.resolve(stubTask),
      },
      owner,
      {
        protocol: INKADE_EMBED_PROTOCOL,
        type: "inkade.place_changed",
        payload: { entityType: "task", entityId: taskId, spaceId: DEFAULT_SPACE_IDS.projects },
      } as never,
    );
    expect(okTask.spaceId).toBe(DEFAULT_SPACE_IDS.projects);
    expect(okTask.target).toEqual({ entityType: "task", entityId: taskId });

    // Invalid taskId inside explicit target fails validation before getTask
    await expectInkadeError(
      authorizeEmbedMessageTarget(
        {
          getDocument: () => Promise.reject(new Error("unused")),
          getSpace: () => Promise.resolve(stubSpace),
          getTask: () => Promise.resolve(stubTask),
        },
        owner,
        {
          protocol: INKADE_EMBED_PROTOCOL,
          type: "inkade.request.spawn_thread",
          payload: { target: { entityType: "task", entityId: "bad_id" } },
        } as never,
      ),
      { code: "VALIDATION_ERROR" },
    );
  });

  test("unit: principal expiry and parent feed-token checks honor injected now without monkey-patching Date.now", async () => {
    let fakeNow = 1_950_000_000_000;
    const workspaceId = asWorkspaceId("ws_principal_clock");
    const tokenByHash = new Map<string, ApiTokenRecord>();
    const tokenById = new Map<string, ApiTokenRecord>();
    const touchedIds: string[] = [];

    const register = async (
      raw: string,
      id: string,
      overrides?: Partial<ApiTokenRecord>,
    ): Promise<ApiTokenRecord> => {
      const record: ApiTokenRecord = {
        id: asApiTokenId(id),
        workspaceId,
        name: `Token ${id}`,
        tokenPrefix: raw.slice(0, 12),
        scope: {
          permission: "admin",
          spaceIds: "*",
          includeDescendants: true,
          denyHardDelete: true,
        },
        createdAt: new Date(fakeNow - 10_000).toISOString(),
        updatedAt: new Date(fakeNow - 10_000).toISOString(),
        lastUsedAt: null,
        expiresAt: null,
        revokedAt: null,
        ...overrides,
      };
      tokenByHash.set(await sha256Hex(raw), record);
      tokenById.set(record.id, record);
      return record;
    };

    const fakeRepo = {
      findApiTokenByHash: (hash: string) => {
        const token = tokenByHash.get(hash);
        return Promise.resolve(token ? { token, workspaceId: token.workspaceId } : null);
      },
      getApiTokenById: (_wsId: string, id: string) => Promise.resolve(tokenById.get(id) ?? null),
      getWorkspaceMembership: () => Promise.resolve(null),
      listSpaces: () => Promise.resolve([]),
      touchApiTokenLastUsed: (id: string) => {
        touchedIds.push(id);
        return Promise.resolve();
      },
    } as unknown as WorkspaceAuthStore;

    const fakeAuth = {
      api: { getSession: () => Promise.resolve(null) },
    } as unknown as InkadeAuth;

    const lastTouchedByTokenId = new Map<string, number>();
    const deps: PrincipalResolverDeps = {
      kernel: testKernel(fakeRepo),
      auth: fakeAuth,
      lastTouchedByTokenId,
      now: () => fakeNow,
      defaultWorkspaceId: workspaceId,
      localAutoAuth: false,
    };

    const boundaryRaw = "ink_boundary_tok";
    const boundaryToken = await register(boundaryRaw, "tok_boundary", {
      expiresAt: new Date(fakeNow + 1).toISOString(),
    });
    const reqBearer = () =>
      new Request("http://localhost/api/v1/whoami", {
        headers: { authorization: `Bearer ${boundaryRaw}` },
      });

    // expiresAt === now + 1 -> allowed
    const allowed = await resolvePrincipalContextFromRequest(reqBearer(), deps);
    expect(allowed.principal.kind).toBe("token");
    expect(await resolveCurrentPrincipalScope(allowed.principal, testKernel(fakeRepo), () => fakeNow)).toEqual(
      boundaryToken.scope,
    );
    expect(touchedIds).toEqual(["tok_boundary"]);

    // Advance 1ms -> expiresAt === now -> rejected
    fakeNow += 1;
    await expectInkadeError(resolvePrincipalContextFromRequest(reqBearer(), deps), {
      code: "UNAUTHORIZED",
    });
    expect(
      await resolveCurrentPrincipalScope(allowed.principal, testKernel(fakeRepo), () => fakeNow),
    ).toBeNull();

    // Parent token expiry rejects derived calendar feed token at exact boundary
    const parent = await register("ink_parent_tok", "tok_parent_feed", {
      scope: {
        permission: "admin",
        spaceIds: "*",
        includeDescendants: true,
        denyHardDelete: true,
        allowGovernanceMutation: true,
      },
      expiresAt: new Date(fakeNow + 1).toISOString(),
    });
    const feedRaw = `${CALENDAR_FEED_TOKEN_PREFIX}derived_1`;
    await register(feedRaw, "tok_feed_child", {
      tokenPrefix: CALENDAR_FEED_TOKEN_PREFIX,
      issuerRef: `token:${parent.id}`,
      expiresAt: new Date(fakeNow + 60_000).toISOString(),
    });
    const reqFeed = () =>
      new Request(`http://localhost/api/v1/calendar/feed.ics?token=${feedRaw}`, {
        method: "GET",
      });

    const feedOk = await resolvePrincipalContextFromRequest(reqFeed(), deps);
    expect(feedOk.principal.kind).toBe("token");
    expect(feedOk.principal.scope.permission).toBe("read");

    // Advance 1ms -> parent expiresAt === now -> derived feed token rejected
    fakeNow += 1;
    await expectInkadeError(resolvePrincipalContextFromRequest(reqFeed(), deps), {
      code: "UNAUTHORIZED",
    });

    // Parent revoked -> derived feed token rejected
    tokenById.set(parent.id, {
      ...parent,
      expiresAt: null,
      revokedAt: new Date(fakeNow - 1).toISOString(),
    });
    await expectInkadeError(resolvePrincipalContextFromRequest(reqFeed(), deps), {
      code: "UNAUTHORIZED",
    });

    // Parent narrowed with tagAllowlist or allowedTrustTiers -> derived feed token rejected (FORBIDDEN)
    tokenById.set(parent.id, {
      ...parent,
      expiresAt: null,
      revokedAt: null,
      scope: { ...parent.scope, tagAllowlist: ["public"] },
    });
    await expectInkadeError(resolvePrincipalContextFromRequest(reqFeed(), deps), {
      code: "FORBIDDEN",
    });
    tokenById.set(parent.id, {
      ...parent,
      expiresAt: null,
      revokedAt: null,
      scope: { ...parent.scope, allowedTrustTiers: ["owner_authored"] },
    });
    await expectInkadeError(resolvePrincipalContextFromRequest(reqFeed(), deps), {
      code: "FORBIDDEN",
    });

    // Non-owner user issuer with missing membership -> derived feed token rejected (FORBIDDEN)
    const userFeedRaw = `${CALENDAR_FEED_TOKEN_PREFIX}user_missing_1`;
    await register(userFeedRaw, "tok_feed_user_missing", {
      tokenPrefix: CALENDAR_FEED_TOKEN_PREFIX,
      issuerRef: "user:usr_removed_member",
      expiresAt: new Date(fakeNow + 60_000).toISOString(),
    });
    await expectInkadeError(
      resolvePrincipalContextFromRequest(
        new Request(`http://localhost/api/v1/calendar/feed.ics?token=${userFeedRaw}`, {
          method: "GET",
        }),
        deps,
      ),
      { code: "FORBIDDEN" },
    );

    // Injected clock drives lastUsed throttle window cleanly
    const throttleRaw = "ink_clock_throttle";
    await register(throttleRaw, "tok_clock_throttle");
    const reqThrottle = () =>
      new Request("http://localhost/api/v1/whoami", {
        headers: { authorization: `Bearer ${throttleRaw}` },
      });
    touchedIds.length = 0;
    await resolvePrincipalContextFromRequest(reqThrottle(), deps);
    expect(touchedIds).toEqual(["tok_clock_throttle"]);
    fakeNow += 29_999;
    await resolvePrincipalContextFromRequest(reqThrottle(), deps);
    expect(touchedIds).toEqual(["tok_clock_throttle"]);
    fakeNow += 1;
    await resolvePrincipalContextFromRequest(reqThrottle(), deps);
    expect(touchedIds).toEqual(["tok_clock_throttle", "tok_clock_throttle"]);
  });
});
