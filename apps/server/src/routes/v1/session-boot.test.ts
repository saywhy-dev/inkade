import { afterEach, describe, expect, test } from "bun:test";
import { Hono } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { asSpaceId, InkadeError, isInkadeError, type Space, type WorkspaceSummary } from "@inkade/core";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
import { createInkadeClient } from "@inkade/sdk";
import type { InkadeAppEnv } from "../../types.ts";
import { EmbedTicketManager } from "../../auth/embed-ticket.ts";
import {
  registerAuthenticatedWorkspaceRoutes,
  registerPublicBootstrapRoutes,
  servePublicSiteFeedResponse,
} from "./bootstrap.ts";
import {
  cleanupAllTestServers,
  createCookieFetch,
  createTestApp,
  makeOwnerPrincipal,
  startTestServer,
} from "../../test/harness.ts";

afterEach(cleanupAllTestServers);

function parseSetCookieHeaders(res: Response): readonly string[] {
  const headersObj = res.headers as unknown as { getSetCookie?: () => string[] };
  if (typeof headersObj.getSetCookie === "function") {
    return headersObj.getSetCookie();
  }
  const single = res.headers.get("set-cookie");
  return single ? [single] : [];
}

function assertPrivateNoStoreHeaders(res: Response): void {
  expect(res.headers.get("cache-control")).toBe("no-store, private");
  const varyParts = (res.headers.get("vary") ?? "")
    .split(",")
    .map((part) => part.trim().toLowerCase())
    .filter(Boolean);
  expect(varyParts).toContain("authorization");
  expect(varyParts).toContain("cookie");
  expect(varyParts).toContain("x-inkade-workspace");
}

function assertNoPrivatePayloadLeak(
  parsed: Record<string, unknown>,
  rawText: string,
  secretMarkers: readonly string[],
): void {
  expect("whoami" in parsed && parsed.whoami !== undefined && parsed.whoami !== null).toBe(false);
  expect("spaces" in parsed && parsed.spaces !== undefined && parsed.spaces !== null).toBe(false);
  expect(
    "workspaceSummary" in parsed &&
      parsed.workspaceSummary !== undefined &&
      parsed.workspaceSummary !== null,
  ).toBe(false);
  for (const marker of secretMarkers) {
    expect(rawText).not.toContain(marker);
  }
}

describe("GET /api/v1/session/boot (single-RTT 6-state contract)", () => {
  test("enforces all 6 authStatus states, cache headers, hint cookie, serverInstanceId parity, and zero leakage", async () => {
    const { baseUrl, instance } = await startTestServer({
      prefix: "inkade-session-boot-",
      localAutoAuth: false,
      allowSignup: true,
      trustProxy: true,
    });

    // Sign up Alice (owner + personal workspace) and Bob (separate workspace)
    const aliceCookies = new Map<string, string>();
    const aliceFetch = createCookieFetch(aliceCookies);
    const aliceSignUp = await aliceFetch(`${baseUrl}/api/auth/sign-up/email`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "Alice Boot",
        email: "alice-boot@example.test",
        password: "Password123!",
      }),
    });
    expect(aliceSignUp.status).toBe(200);

    const aliceBootInitial = await aliceFetch(`${baseUrl}/api/v1/session/boot`);
    expect(aliceBootInitial.status).toBe(200);
    const aliceBootJsonInitial = (await aliceBootInitial.json()) as {
      readonly authenticated: boolean;
      readonly whoami: { readonly workspaceId: string };
      readonly spaces: readonly Space[];
    };
    expect(aliceBootJsonInitial.authenticated).toBe(true);
    const aliceSpaceId = aliceBootJsonInitial.spaces[0]!.id;

    const aliceSecretTitle = "ALICE_PRIVATE_MANUSCRIPT_CANARY";
    const aliceDocRes = await aliceFetch(`${baseUrl}/api/v1/documents`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        spaceId: aliceSpaceId,
        kind: "article",
        title: aliceSecretTitle,
        contentMarkdown: "Confidential Alice draft",
      }),
    });
    expect(aliceDocRes.status).toBe(201);

    const bobCookies = new Map<string, string>();
    const bobFetch = createCookieFetch(bobCookies);
    const bobSignUp = await bobFetch(`${baseUrl}/api/auth/sign-up/email`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "Bob Boot",
        email: "bob-boot@example.test",
        password: "Password123!",
      }),
    });
    expect(bobSignUp.status).toBe(200);
    const bobWsRes = await bobFetch(`${baseUrl}/api/v1/workspaces`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Bob Secret Vault" }),
    });
    expect(bobWsRes.status).toBe(201);
    const bobWsBody = (await bobWsRes.json()) as { readonly workspace: { readonly workspaceId: string } };
    const bobWorkspaceId = bobWsBody.workspace.workspaceId;
    const bobSpaceSecretName = "BOB_RESTRICTED_SPACE_CANARY";
    const bobSpaceRes = await bobFetch(`${baseUrl}/api/v1/spaces`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-inkade-workspace": bobWorkspaceId,
      },
      body: JSON.stringify({ name: bobSpaceSecretName, slug: "bob-restricted-canary" }),
    });
    expect(bobSpaceRes.status).toBe(201);
    const bobSpaceBody = (await bobSpaceRes.json()) as { readonly space: Space };
    const bobSecretTitle = "BOB_SECRET_DOC_CANARY";
    const bobDocRes = await bobFetch(`${baseUrl}/api/v1/documents`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-inkade-workspace": bobWorkspaceId,
      },
      body: JSON.stringify({
        spaceId: bobSpaceBody.space.id,
        kind: "article",
        title: bobSecretTitle,
        contentMarkdown: "Confidential Bob content",
      }),
    });
    expect(bobDocRes.status).toBe(201);

    const secretMarkers = [
      aliceSecretTitle,
      bobSpaceSecretName,
      bobSecretTitle,
      bobWorkspaceId,
      "alice-boot@example.test",
      "bob-boot@example.test",
    ];

    const bootstrapRefRes = await fetch(`${baseUrl}/api/v1/bootstrap`);
    expect(bootstrapRefRes.status).toBe(200);
    const bootstrapRef = (await bootstrapRefRes.json()) as Record<string, unknown>;
    expect(bootstrapRef.serverInstanceId).toBe(instance.services.serverInstanceId);

    // 1. No credentials -> authenticated: false, authStatus: "unauthenticated", zero private fields
    const unauthRes = await fetch(`${baseUrl}/api/v1/session/boot`);
    expect(unauthRes.status).toBe(200);
    assertPrivateNoStoreHeaders(unauthRes);
    expect(parseSetCookieHeaders(unauthRes)).toEqual([]);
    const unauthRaw = await unauthRes.text();
    const unauthParsed = JSON.parse(unauthRaw) as Record<string, unknown>;
    expect(unauthParsed.authenticated).toBe(false);
    expect(unauthParsed.authStatus).toBe("unauthenticated");
    expect(unauthParsed.bootstrap).toEqual(bootstrapRef);
    assertNoPrivatePayloadLeak(unauthParsed, unauthRaw, secretMarkers);

    // 2. Expired cookie (both stale token & real expired row in `sessions` table) -> "session_expired"
    const expiredCookies = new Map<string, string>();
    const expiredFetch = createCookieFetch(expiredCookies);
    const expiredSignUp = await expiredFetch(`${baseUrl}/api/auth/sign-up/email`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "Expired Cookie User",
        email: "expired-cookie@example.test",
        password: "Password123!",
      }),
    });
    expect(expiredSignUp.status).toBe(200);
    const expiredCookieStr = [...expiredCookies.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
    instance.sqlite.run(
      "UPDATE sessions SET expires_at = ? WHERE user_id IN (SELECT id FROM users WHERE email = ?)",
      [0, "expired-cookie@example.test"],
    );

    for (const cookieHeader of [
      expiredCookieStr,
      "better-auth.session_token=expired_bogus_session_cookie",
    ]) {
      const expRes = await fetch(`${baseUrl}/api/v1/session/boot`, {
        headers: { cookie: cookieHeader },
      });
      expect(expRes.status).toBe(200);
      assertPrivateNoStoreHeaders(expRes);
      const expRaw = await expRes.text();
      const expParsed = JSON.parse(expRaw) as Record<string, unknown>;
      expect(expParsed.authenticated).toBe(false);
      expect(expParsed.authStatus).toBe("session_expired");
      expect(expParsed.bootstrap).toEqual(bootstrapRef);
      assertNoPrivatePayloadLeak(expParsed, expRaw, secretMarkers);
    }

    // 3. Invalid Bearer Token -> "invalid_token", zero private fields
    const invalidRes = await fetch(`${baseUrl}/api/v1/session/boot`, {
      headers: { authorization: "Bearer ink_invalid_nonexistent_token" },
    });
    expect(invalidRes.status).toBe(200);
    assertPrivateNoStoreHeaders(invalidRes);
    const invalidRaw = await invalidRes.text();
    const invalidParsed = JSON.parse(invalidRaw) as Record<string, unknown>;
    expect(invalidParsed.authenticated).toBe(false);
    expect(invalidParsed.authStatus).toBe("invalid_token");
    assertNoPrivatePayloadLeak(invalidParsed, invalidRaw, secretMarkers);

    // 4. Revoked Bearer Token -> "token_revoked" (never bypassed even if accompanied by valid Cookie)
    const tokenCreateRes = await aliceFetch(`${baseUrl}/api/v1/tokens`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "revocable-boot-token",
        scope: {
          permission: "write",
          spaceIds: "*",
          includeDescendants: true,
          denyHardDelete: false,
        },
      }),
    });
    expect(tokenCreateRes.status).toBe(201);
    const createdToken = (await tokenCreateRes.json()) as {
      readonly token: { readonly id: string };
      readonly rawToken: string;
    };
    const revokeRes = await aliceFetch(`${baseUrl}/api/v1/tokens/${createdToken.token.id}/revoke`, {
      method: "POST",
    });
    expect(revokeRes.status).toBe(200);

    const aliceCookieHeader = [...aliceCookies.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
    const revokedRes = await fetch(`${baseUrl}/api/v1/session/boot`, {
      headers: {
        authorization: `Bearer ${createdToken.rawToken}`,
        cookie: aliceCookieHeader,
      },
    });
    expect(revokedRes.status).toBe(200);
    assertPrivateNoStoreHeaders(revokedRes);
    const revokedRaw = await revokedRes.text();
    const revokedParsed = JSON.parse(revokedRaw) as Record<string, unknown>;
    expect(revokedParsed.authenticated).toBe(false);
    expect(revokedParsed.authStatus).toBe("token_revoked");
    assertNoPrivatePayloadLeak(revokedParsed, revokedRaw, secretMarkers);

    // 5. Unauthorized X-Inkade-Workspace header -> "forbidden", zero private fields or cross-workspace leak
    const forbiddenRes = await aliceFetch(`${baseUrl}/api/v1/session/boot`, {
      headers: { "x-inkade-workspace": bobWorkspaceId },
    });
    expect(forbiddenRes.status).toBe(200);
    assertPrivateNoStoreHeaders(forbiddenRes);
    const forbiddenRaw = await forbiddenRes.text();
    const forbiddenParsed = JSON.parse(forbiddenRaw) as Record<string, unknown>;
    expect(forbiddenParsed.authenticated).toBe(false);
    expect(forbiddenParsed.authStatus).toBe("forbidden");
    assertNoPrivatePayloadLeak(forbiddenParsed, forbiddenRaw, secretMarkers);

    // 6. Authenticated Cookie Session -> exact parity with /bootstrap, /whoami, /spaces, /workspace/summary + inkade_session_hint
    const [bootAuthRes, whoamiRefRes, spacesRefRes, summaryRefRes] = await Promise.all([
      aliceFetch(`${baseUrl}/api/v1/session/boot`, {
        headers: { "x-forwarded-proto": "https" },
      }),
      aliceFetch(`${baseUrl}/api/v1/whoami`, {
        headers: { "x-forwarded-proto": "https" },
      }),
      aliceFetch(`${baseUrl}/api/v1/spaces`),
      aliceFetch(`${baseUrl}/api/v1/workspace/summary`),
    ]);
    expect(bootAuthRes.status).toBe(200);
    assertPrivateNoStoreHeaders(bootAuthRes);
    const bootHintCookies = parseSetCookieHeaders(bootAuthRes).filter((c) =>
      c.startsWith("inkade_session_hint="),
    );
    const whoamiHintCookies = parseSetCookieHeaders(whoamiRefRes).filter((c) =>
      c.startsWith("inkade_session_hint="),
    );
    expect(bootHintCookies.length).toBe(1);
    expect(bootHintCookies).toEqual(whoamiHintCookies);
    expect(bootHintCookies[0]).toContain("; Secure");

    const bootAuthBody = (await bootAuthRes.json()) as {
      readonly bootstrap: { readonly serverInstanceId?: string };
      readonly authenticated: boolean;
      readonly authStatus: string;
      readonly whoami: Record<string, unknown>;
      readonly spaces: readonly Space[];
      readonly workspaceSummary: WorkspaceSummary;
    };
    const whoamiRefBody = (await whoamiRefRes.json()) as Record<string, unknown>;
    const spacesRefBody = (await spacesRefRes.json()) as { readonly spaces: readonly Space[] };
    const summaryRefBody = (await summaryRefRes.json()) as WorkspaceSummary;

    expect(bootAuthBody.authenticated).toBe(true);
    expect(bootAuthBody.authStatus).toBe("authenticated");
    expect(bootAuthBody.bootstrap).toEqual(bootstrapRef);
    expect(bootAuthBody.bootstrap.serverInstanceId).toBe(instance.services.serverInstanceId);
    expect(bootAuthBody.whoami).toEqual(whoamiRefBody);
    expect(bootAuthBody.whoami.serverInstanceId).toBe(instance.services.serverInstanceId);
    expect(bootAuthBody.spaces).toEqual(spacesRefBody.spaces);
    expect(bootAuthBody.workspaceSummary).toEqual(summaryRefBody);

    // 7. Scoped Bearer Token with empty space intersection -> spaces: [] and zeroed workspaceSummary matching /spaces & /workspace/summary
    const emptyIntersectionTokenRes = await aliceFetch(`${baseUrl}/api/v1/tokens`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "empty-space-intersection",
        scope: {
          permission: "read",
          spaceIds: [asSpaceId("spc_nonexistent_intersection")],
          includeDescendants: true,
          denyHardDelete: true,
        },
      }),
    });
    expect(emptyIntersectionTokenRes.status).toBe(201);
    const emptyToken = (await emptyIntersectionTokenRes.json()) as { readonly rawToken: string };
    const emptyHeaders = { authorization: `Bearer ${emptyToken.rawToken}` };

    const [emptyBootRes, emptySpacesRes, emptySummaryRes] = await Promise.all([
      fetch(`${baseUrl}/api/v1/session/boot`, { headers: emptyHeaders }),
      fetch(`${baseUrl}/api/v1/spaces`, { headers: emptyHeaders }),
      fetch(`${baseUrl}/api/v1/workspace/summary`, { headers: emptyHeaders }),
    ]);
    expect(emptyBootRes.status).toBe(200);
    expect(emptySpacesRes.status).toBe(200);
    expect(emptySummaryRes.status).toBe(200);
    assertPrivateNoStoreHeaders(emptyBootRes);
    expect(parseSetCookieHeaders(emptyBootRes)).toEqual([]);

    const emptyBootRaw = await emptyBootRes.text();
    expect(emptyBootRaw).not.toContain(aliceSecretTitle);
    const emptyBoot = JSON.parse(emptyBootRaw) as {
      readonly authenticated: boolean;
      readonly authStatus: string;
      readonly spaces: readonly Space[];
      readonly workspaceSummary: WorkspaceSummary;
    };
    const emptySpacesRef = (await emptySpacesRes.json()) as { readonly spaces: readonly Space[] };
    const emptySummaryRef = (await emptySummaryRes.json()) as WorkspaceSummary;

    expect(emptyBoot.authenticated).toBe(true);
    expect(emptyBoot.authStatus).toBe("authenticated");
    expect(emptyBoot.spaces).toEqual([]);
    expect(emptyBoot.spaces).toEqual(emptySpacesRef.spaces);
    expect(emptyBoot.workspaceSummary.spaces).toEqual([]);
    expect(emptyBoot.workspaceSummary.inboxCount).toBe(0);
    expect(emptyBoot.workspaceSummary.openTaskCount ?? 0).toBe(0);
    expect(emptyBoot.workspaceSummary.unreadDigestDocsCount).toBe(0);
    expect(emptyBoot.workspaceSummary.pinnedDocuments ?? []).toEqual([]);
    expect(emptyBoot.workspaceSummary).toEqual(emptySummaryRef);
  });

  test("SDK sessionBoot requestContract preserves server cache headers and cookie side effects", async () => {
    const { baseUrl } = await startTestServer({
      prefix: "inkade-session-boot-sdk-",
      localAutoAuth: true,
    });
    const capturedHeaders: Headers[] = [];
    const client = createInkadeClient({
      baseUrl: "http://inkade.test",
      fetch: async (input: string | URL | Request, init?: RequestInit) => {
        const req = input instanceof Request ? input : new Request(input, init);
        const response = await fetch(`${baseUrl}${new URL(req.url).pathname}`);
        capturedHeaders.push(response.headers);
        return response;
      },
    });

    const boot = await client.bootstrap.sessionBoot();
    expect(boot.authenticated).toBe(true);
    expect(boot.authStatus).toBe("authenticated");
    expect(capturedHeaders[0]?.get("cache-control")).toBe("no-store, private");
    expect(capturedHeaders[0]?.get("vary")?.toLowerCase()).toContain("authorization");
    expect(capturedHeaders[0]?.get("vary")?.toLowerCase()).toContain("cookie");
  });

  test("localAutoAuth authenticates by default and fails closed with forbidden on non-member workspace header", async () => {
    const { baseUrl, instance } = await startTestServer({
      prefix: "inkade-session-boot-local-",
      localAutoAuth: true,
    });

    const bootOk = await fetch(`${baseUrl}/api/v1/session/boot`);
    expect(bootOk.status).toBe(200);
    assertPrivateNoStoreHeaders(bootOk);
    const okBody = (await bootOk.json()) as {
      readonly authenticated: boolean;
      readonly authStatus: string;
      readonly bootstrap: { readonly authMode: string; readonly serverInstanceId?: string };
      readonly whoami: { readonly serverInstanceId?: string };
    };
    expect(okBody.authenticated).toBe(true);
    expect(okBody.authStatus).toBe("authenticated");
    expect(okBody.bootstrap.authMode).toBe("local-auto");
    expect(okBody.bootstrap.serverInstanceId).toBe(instance.services.serverInstanceId);
    expect(okBody.whoami.serverInstanceId).toBe(instance.services.serverInstanceId);

    const bootForbidden = await fetch(`${baseUrl}/api/v1/session/boot`, {
      headers: { "x-inkade-workspace": "ws_nonexistent_target" },
    });
    expect(bootForbidden.status).toBe(200);
    assertPrivateNoStoreHeaders(bootForbidden);
    const forbiddenRaw = await bootForbidden.text();
    const forbiddenBody = JSON.parse(forbiddenRaw) as Record<string, unknown>;
    expect(forbiddenBody.authenticated).toBe(false);
    expect(forbiddenBody.authStatus).toBe("forbidden");
    assertNoPrivatePayloadLeak(forbiddenBody, forbiddenRaw, []);
  });

  test("EXT-32 allows creating/updating tokens with allowedTrustTiers: [] and enforces fail-closed deny-all", async () => {
    const { baseUrl } = await startTestServer({
      prefix: "inkade-ext32-trust-empty-",
      localAutoAuth: true,
    });
    const docCreateRes = await fetch(`${baseUrl}/api/v1/documents`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        spaceId: DEFAULT_SPACE_IDS.research,
        kind: "article",
        title: "EXT32 Visible Owner Doc",
        contentMarkdown: "Must be hidden from allowedTrustTiers: [] token.",
      }),
    });
    expect(docCreateRes.status).toBe(201);

    const createRes = await fetch(`${baseUrl}/api/v1/tokens`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "ext32-deny-all",
        scope: {
          permission: "read",
          spaceIds: "*",
          includeDescendants: true,
          allowedTrustTiers: [],
          denyHardDelete: true,
        },
      }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as {
      readonly token: { readonly id: string; readonly scope: { readonly allowedTrustTiers?: readonly string[] } };
      readonly rawToken: string;
    };
    expect(created.token.scope.allowedTrustTiers).toEqual([]);

    const updateRes = await fetch(`${baseUrl}/api/v1/tokens/${created.token.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        scope: {
          permission: "write",
          spaceIds: "*",
          includeDescendants: true,
          allowedTrustTiers: [],
          denyHardDelete: true,
        },
      }),
    });
    expect(updateRes.status).toBe(200);
    const updated = (await updateRes.json()) as {
      readonly token: { readonly scope: { readonly allowedTrustTiers?: readonly string[] } };
    };
    expect(updated.token.scope.allowedTrustTiers).toEqual([]);

    const listRes = await fetch(`${baseUrl}/api/v1/documents`, {
      headers: { authorization: `Bearer ${created.rawToken}` },
    });
    expect(listRes.status).toBe(200);
    const listBody = (await listRes.json()) as { readonly documents: readonly unknown[] };
    expect(listBody.documents).toEqual([]);
  });

  test("covers session hint cookie Secure/header gating, Vary merging, unconfigured/non-auth errors, ETag matching, feed format, and embed-ticket exchange rejection", async () => {
    const harness = await createTestApp({ prefix: "inkade-bootstrap-branches-", inMemory: true });
    try {
      const { instance } = harness;
      const owner = makeOwnerPrincipal();
      const doc = await instance.services.document.createDocument(owner, {
        spaceId: DEFAULT_SPACE_IDS.research,
        kind: "article",
        title: "Public Site Doc",
        slug: "pub-doc",
        contentMarkdown: "# Public",
      });
      const site = await instance.services.publicSite.createPublicSite(owner, {
        sourceType: "space",
        sourceId: DEFAULT_SPACE_IDS.research,
        slug: "boot-pub-site",
        title: "Boot Site",
        enableRss: true,
      });
      expect(site.slug).toBe("boot-pub-site");
      expect(doc.slug).toBe("pub-doc");

      // Public site ETag: 200 on missing/whitespace/mismatched; 304 on *, weak W/<etag>, and comma list.
      const siteRes = await instance.app.request("/api/v1/public/sites/boot-pub-site");
      expect(siteRes.status).toBe(200);
      const etag = siteRes.headers.get("etag") ?? "";
      expect(etag.length).toBeGreaterThan(0);

      expect(
        (await instance.app.request("/api/v1/public/sites/boot-pub-site", { headers: { "if-none-match": "   " } })).status,
      ).toBe(200);
      expect(
        (await instance.app.request("/api/v1/public/sites/boot-pub-site", { headers: { "if-none-match": '"mismatch"' } })).status,
      ).toBe(200);
      expect(
        (await instance.app.request("/api/v1/public/sites/boot-pub-site", { headers: { "if-none-match": "*" } })).status,
      ).toBe(304);
      expect(
        (await instance.app.request("/api/v1/public/sites/boot-pub-site", { headers: { "if-none-match": `W/${etag}` } })).status,
      ).toBe(304);
      expect(
        (await instance.app.request("/api/v1/public/sites/boot-pub-site", { headers: { "if-none-match": `"other", ${etag}` } })).status,
      ).toBe(304);

      // RSS vs Atom feed content types.
      const rssRes = await servePublicSiteFeedResponse(
        instance.services,
        "boot-pub-site",
        new Request("http://localhost/feed.xml"),
      );
      expect(rssRes.status).toBe(200);
      expect(rssRes.headers.get("content-type")).toBe("application/rss+xml; charset=utf-8");
      const atomRes = await servePublicSiteFeedResponse(
        instance.services,
        "boot-pub-site",
        new Request("http://localhost/feed.xml?format=atom"),
      );
      expect(atomRes.status).toBe(200);
      expect(atomRes.headers.get("content-type")).toBe("application/atom+xml; charset=utf-8");

      // Invalid embed ticket exchange fails with 401; valid ticket succeeds with 200.
      const badExchange = await instance.app.request("/api/v1/auth/embed-ticket/exchange", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ticket: "invalid_ticket_value" }),
      });
      expect(badExchange.status).toBe(401);
      const issuedRes = await instance.app.request("/api/v1/auth/embed-ticket", {
        method: "POST",
      });
      expect(issuedRes.status).toBe(201);
      const issuedTicket = (await issuedRes.json()) as { ticket: string };
      const okExchange = await instance.app.request("/api/v1/auth/embed-ticket/exchange", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ticket: issuedTicket.ticket }),
      });
      expect(okExchange.status).toBe(200);

      // Unconfigured resolvePrincipal throws 500; non-Inkade / non-auth Inkade errors rethrow as 500.
      const embedTickets = new EmbedTicketManager();
      const makeRouter = (
        resolvePrincipal?: () => Promise<never>,
        trustProxy?: boolean,
      ) => {
        const router = new Hono<InkadeAppEnv>();
        router.onError((err, c) => {
          if (isInkadeError(err)) {
            return c.json({ error: { code: err.code } }, err.httpStatus as ContentfulStatusCode);
          }
          return c.json({ error: { code: "UNEXPECTED" } }, 500);
        });
        router.use("*", async (c, next) => {
          c.set("principal", owner);
          const seedVary = c.req.header("x-seed-vary");
          if (seedVary) c.header("Vary", seedVary);
          await next();
        });
        registerPublicBootstrapRoutes(router, {
          services: instance.services,
          embedTickets,
          ...(resolvePrincipal ? { resolvePrincipal } : {}),
          trustProxy,
        });
        registerAuthenticatedWorkspaceRoutes(router, {
          services: instance.services,
          embedTickets,
          trustProxy,
        });
        return router;
      };

      expect((await makeRouter().request("http://localhost/session/boot")).status).toBe(500);
      expect(
        (await makeRouter(() => Promise.reject(new Error("db exploded"))).request("http://localhost/session/boot")).status,
      ).toBe(500);
      expect(
        (await makeRouter(() => Promise.reject(new InkadeError("INTERNAL_ERROR", "boom"))).request("http://localhost/session/boot")).status,
      ).toBe(500);

      // Existing Vary header merges without dropping Origin or duplicating Authorization.
      const unauthRouter = makeRouter(() => Promise.reject(new InkadeError("UNAUTHORIZED", "nope")));
      const varyRes = await unauthRouter.request("http://localhost/session/boot", {
        headers: { "x-seed-vary": "Origin, Authorization" },
      });
      expect(varyRes.status).toBe(200);
      const varyVal = varyRes.headers.get("vary") ?? "";
      expect(varyVal).toContain("Origin");
      expect(varyVal).toContain("Cookie");
      expect(varyVal).toContain("X-Inkade-Workspace");
      expect(varyVal.toLowerCase().split("authorization").length - 1).toBe(1);

      // Session hint cookie gating: Authorization suppresses cookie, missing session cookie suppresses cookie,
      // trustProxy:false ignores x-forwarded-proto:https, and http:// without https omits Secure.
      const untrusted = makeRouter(undefined, false);
      const noCookieRes = await untrusted.request("http://localhost/whoami");
      expect(parseSetCookieHeaders(noCookieRes)).toEqual([]);
      const withAuthRes = await untrusted.request("http://localhost/whoami", {
        headers: {
          authorization: "Bearer something",
          cookie: "better-auth.session_token=tok123",
        },
      });
      expect(parseSetCookieHeaders(withAuthRes)).toEqual([]);
      const untrustedHttpsHeader = await untrusted.request("http://localhost/whoami", {
        headers: {
          cookie: "better-auth.session_token=tok123",
          "x-forwarded-proto": "https",
        },
      });
      const untrustedCookie = parseSetCookieHeaders(untrustedHttpsHeader)[0] ?? "";
      expect(untrustedCookie).toContain("inkade_session_hint=");
      expect(untrustedCookie).not.toContain("; Secure");

      const trusted = makeRouter(undefined, true);
      const trustedHttpRes = await trusted.request("http://localhost/whoami", {
        headers: {
          cookie: "better-auth.session_token=tok123",
          "x-forwarded-proto": "http",
        },
      });
      const trustedHttpCookie = parseSetCookieHeaders(trustedHttpRes)[0] ?? "";
      expect(trustedHttpCookie).toContain("inkade_session_hint=");
      expect(trustedHttpCookie).not.toContain("; Secure");
    } finally {
      await harness.cleanup();
    }
  });
});
