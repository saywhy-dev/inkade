import { describe, expect, test } from "bun:test";
import {
  asApiTokenId,
  asSpaceId,
  asWorkspaceId,
  INKADE_EMBED_PROTOCOL,
  InkadeError,
  type ApiTokenRecord,
} from "@inkade/core";
import { DEFAULT_SPACE_IDS, type TokenRuleRepo } from "@inkade/db";
import { createInkadeClient } from "@inkade/sdk";
import type { InkadeAuth } from "./better-auth.ts";
import { EmbedTicketManager } from "./embed-ticket.ts";
import {
  resolveCurrentPrincipalScope,
  resolvePrincipalContextFromRequest,
  type PrincipalResolverDeps,
} from "./principal.ts";
import { sha256Hex } from "./tokens.ts";
import {
  createCookieFetch,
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
      } as unknown as TokenRuleRepo;

      const fakeAuth = {
        api: {
          getSession: () => Promise.resolve(null),
        },
      } as unknown as InkadeAuth;

      const embedTickets = new EmbedTicketManager({ now: () => fakeNow });
      const deps: PrincipalResolverDeps = {
        tokenRuleRepo: fakeRepo,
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
      expect(await resolveCurrentPrincipalScope(resolvedFuture.principal, fakeRepo)).toBeNull();

      // Restore future expiry -> resolveCurrentPrincipalScope returns active scope
      tokenById.set(futureToken.id, { ...futureToken, expiresAt: futureIso });
      expect(await resolveCurrentPrincipalScope(resolvedFuture.principal, fakeRepo)).toEqual(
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
          fakeRepo,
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
