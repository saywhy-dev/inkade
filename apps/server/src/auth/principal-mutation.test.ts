import { describe, expect, test } from "bun:test";
import {
  ADMIN_USER_SCOPE,
  asApiTokenId,
  asUserId,
  asWorkspaceId,
  DEFAULT_LOCAL_OWNER_ID,
  resolveScopeForWorkspaceRole,
  type ApiTokenRecord,
  type Space,
  type WorkspaceMembershipSummary,
} from "@inkade/core";
import { Hono } from "hono";
import type { InkadeAppEnv } from "../types.ts";
import { expectInkadeError } from "../test/harness.ts";
import type { InkadeAuth } from "./better-auth.ts";
import { EmbedTicketManager } from "./embed-ticket.ts";
import {
  createPrincipalMiddleware,
  extractRequestedWorkspaceHeader,
  extractRequestedWorkspaceId,
  parseBearerHeader,
  resolveCurrentPrincipalScope,
  resolvePrincipalContextFromRequest,
  type PrincipalResolverDeps,
} from "./principal.ts";
import { CALENDAR_FEED_TOKEN_PREFIX, sha256Hex } from "./tokens.ts";

const WS_DEFAULT = asWorkspaceId("ws_default");
const WS_OTHER = asWorkspaceId("ws_other");
const FIXED_NOW = 1_900_000_000_000;

function makeTokenRecord(overrides: Partial<ApiTokenRecord> & { readonly id: ReturnType<typeof asApiTokenId> }): ApiTokenRecord {
  return {
    workspaceId: WS_DEFAULT,
    name: `Token ${overrides.id}`,
    tokenPrefix: "ink_tok",
    scope: resolveScopeForWorkspaceRole("admin"),
    expiresAt: null,
    revokedAt: null,
    lastUsedAt: null,
    createdAt: new Date(FIXED_NOW - 10_000).toISOString(),
    updatedAt: new Date(FIXED_NOW - 10_000).toISOString(),
    ...overrides,
  };
}

function makeMembership(
  workspaceId: ReturnType<typeof asWorkspaceId>,
  name: string,
  role: WorkspaceMembershipSummary["role"],
): WorkspaceMembershipSummary {
  return {
    workspaceId,
    slug: name.toLowerCase(),
    name,
    role,
    ownerUserId: DEFAULT_LOCAL_OWNER_ID,
    memberCount: 1,
    createdAt: new Date(FIXED_NOW - 10_000).toISOString(),
  };
}

function makeDeps(options?: {
  readonly tokensByHash?: ReadonlyMap<string, ApiTokenRecord>;
  readonly tokensById?: ReadonlyMap<string, ApiTokenRecord>;
  readonly memberships?: ReadonlyMap<string, WorkspaceMembershipSummary>;
  readonly userWorkspaces?: ReadonlyMap<string, readonly WorkspaceMembershipSummary[]>;
  readonly spaces?: readonly Space[];
  readonly session?: { readonly user: { readonly id: string; readonly name?: string; readonly email?: string }; readonly session?: { readonly id?: string } } | null;
  readonly provisionPersonalWorkspace?: PrincipalResolverDeps["provisionPersonalWorkspace"];
  readonly embedTickets?: EmbedTicketManager;
  readonly localAutoAuth?: boolean;
  readonly lastTouchedByTokenId?: Map<string, number>;
  readonly now?: () => number;
  readonly onTouch?: (tokenId: string) => Promise<void>;
}) {
  const tokensByHash = options?.tokensByHash ?? new Map<string, ApiTokenRecord>();
  const tokensById = options?.tokensById ?? new Map<string, ApiTokenRecord>();
  const memberships = options?.memberships ?? new Map<string, WorkspaceMembershipSummary>();
  const userWorkspaces = options?.userWorkspaces ?? new Map<string, readonly WorkspaceMembershipSummary[]>();
  const spaces = options?.spaces ?? [];
  const touchCalls: string[] = [];

  const workspaceAuth = {
    findApiTokenByHash: (hash: string) => {
      const token = tokensByHash.get(hash);
      return Promise.resolve(token ? { token } : null);
    },
    getApiTokenById: (_wsId: string, tokenId: string) =>
      Promise.resolve(tokensById.get(tokenId) ?? null),
    listSpaces: () => Promise.resolve(spaces),
    getWorkspaceMembership: (wsId: string, userId: string) =>
      Promise.resolve(memberships.get(`${wsId}:${userId}`) ?? null),
    listWorkspacesForUser: (userId: string) =>
      Promise.resolve(userWorkspaces.get(userId) ?? []),
    touchApiTokenLastUsed: (tokenId: string) => {
      touchCalls.push(tokenId);
      return options?.onTouch ? options.onTouch(tokenId) : Promise.resolve();
    },
  };

  const deps: PrincipalResolverDeps = {
    kernel: { workspaceAuth } as unknown as PrincipalResolverDeps["kernel"],
    auth: {
      api: { getSession: () => Promise.resolve(options?.session ?? null) },
    } as unknown as InkadeAuth,
    embedTickets: options?.embedTickets,
    provisionPersonalWorkspace: options?.provisionPersonalWorkspace,
    lastTouchedByTokenId: options?.lastTouchedByTokenId,
    now: options?.now ?? (() => FIXED_NOW),
    defaultWorkspaceId: WS_DEFAULT,
    localAutoAuth: options?.localAutoAuth ?? false,
  };

  return { deps, touchCalls };
}

describe("principal.ts fast mutation coverage", () => {
  test("parseBearerHeader rejects malformed headers, wrong schemes, and empty credentials (kills L129)", () => {
    expect(parseBearerHeader(null)).toBeNull();
    expect(parseBearerHeader(undefined)).toBeNull();
    expect(parseBearerHeader("   ")).toBeNull();
    expect(parseBearerHeader("Bearer   tok_abc  ")).toBe("tok_abc");

    expect(() => parseBearerHeader("NoSpaceToken")).toThrow(/Malformed Authorization header/);
    expect(() => parseBearerHeader("Basic dXNlcjpwYXNz")).toThrow(/Bearer scheme/);
    expect(() => parseBearerHeader("Bearer   ")).toThrow(/Malformed Authorization header/);
  });

  test("extractRequestedWorkspaceHeader & extractRequestedWorkspaceId prioritize header over cookie", () => {
    expect(extractRequestedWorkspaceHeader(new Request("http://localhost/x"))).toBeNull();
    expect(
      extractRequestedWorkspaceHeader(
        new Request("http://localhost/x", { headers: { "x-inkade-workspace": "   " } }),
      ),
    ).toBeNull();
    expect(
      extractRequestedWorkspaceHeader(
        new Request("http://localhost/x", { headers: { "x-inkade-workspace": " ws_hdr " } }),
      ),
    ).toBe("ws_hdr");
    expect(
      extractRequestedWorkspaceId(
        new Request("http://localhost/x", {
          headers: {
            "x-inkade-workspace": "ws_hdr",
            cookie: "other=1; inkade_workspace_id=ws_ck",
          },
        }),
      ),
    ).toBe("ws_hdr");
    expect(
      extractRequestedWorkspaceId(
        new Request("http://localhost/x", {
          headers: { cookie: "=bad; foo=bar; inkade_workspace_id=ws%5Fck" },
        }),
      ),
    ).toBe("ws_ck");
    expect(
      extractRequestedWorkspaceId(
        new Request("http://localhost/x", {
          headers: { cookie: "inkade_workspace_id=   " },
        }),
      ),
    ).toBeNull();
  });

  test("calendar feed token enforces expiry, issuerRef binding, parent token scope, and exact admin role boundary (kills L200)", async () => {
    const parentId = asApiTokenId("tok_parent_admin");
    const restrictedParentId = asApiTokenId("tok_parent_restricted");
    const expiredParentId = asApiTokenId("tok_parent_expired");
    const feedAdminUserRaw = `${CALENDAR_FEED_TOKEN_PREFIX}admin_user`;
    const feedEditorUserRaw = `${CALENDAR_FEED_TOKEN_PREFIX}editor_user`;
    const feedLocalOwnerRaw = `${CALENDAR_FEED_TOKEN_PREFIX}local_owner`;
    const feedNoExpiryRaw = `${CALENDAR_FEED_TOKEN_PREFIX}no_exp`;
    const feedBadIssuerRaw = `${CALENDAR_FEED_TOKEN_PREFIX}bad_issuer`;
    const feedParentOkRaw = `${CALENDAR_FEED_TOKEN_PREFIX}parent_ok`;
    const feedParentRestrictedRaw = `${CALENDAR_FEED_TOKEN_PREFIX}parent_restricted`;
    const feedParentExpiredRaw = `${CALENDAR_FEED_TOKEN_PREFIX}parent_expired`;
    const futureIso = new Date(FIXED_NOW + 60_000).toISOString();
    const pastIso = new Date(FIXED_NOW - 1).toISOString();

    const makeFeed = (id: string, issuerRef: string | null, expiresAt: string | null = futureIso) =>
      makeTokenRecord({
        id: asApiTokenId(id),
        tokenPrefix: CALENDAR_FEED_TOKEN_PREFIX,
        scope: resolveScopeForWorkspaceRole("admin"),
        issuerRef,
        expiresAt,
      });

    const entries: Array<[string, ApiTokenRecord]> = [
      [await sha256Hex(feedAdminUserRaw), makeFeed("tok_feed_admin_u", "user:usr_admin")],
      [await sha256Hex(feedEditorUserRaw), makeFeed("tok_feed_editor_u", "user:usr_editor")],
      [await sha256Hex(feedLocalOwnerRaw), makeFeed("tok_feed_owner", `user:${DEFAULT_LOCAL_OWNER_ID}`)],
      [await sha256Hex(feedNoExpiryRaw), makeFeed("tok_feed_no_exp", `user:${DEFAULT_LOCAL_OWNER_ID}`, null)],
      [await sha256Hex(feedBadIssuerRaw), makeFeed("tok_feed_bad_iss", "invalid")],
      [await sha256Hex(feedParentOkRaw), makeFeed("tok_feed_p_ok", `token:${parentId}`)],
      [await sha256Hex(feedParentRestrictedRaw), makeFeed("tok_feed_p_res", `token:${restrictedParentId}`)],
      [await sha256Hex(feedParentExpiredRaw), makeFeed("tok_feed_p_exp", `token:${expiredParentId}`)],
    ];
    const tokensByHash = new Map<string, ApiTokenRecord>(entries);
    const tokensById = new Map<string, ApiTokenRecord>([
      [parentId, makeTokenRecord({ id: parentId, scope: ADMIN_USER_SCOPE })],
      [
        restrictedParentId,
        makeTokenRecord({
          id: restrictedParentId,
          scope: { ...ADMIN_USER_SCOPE, tagAllowlist: ["restricted"] },
        }),
      ],
      [
        expiredParentId,
        makeTokenRecord({ id: expiredParentId, scope: ADMIN_USER_SCOPE, expiresAt: pastIso }),
      ],
    ]);
    const memberships = new Map<string, WorkspaceMembershipSummary>([
      [`${WS_DEFAULT}:usr_admin`, makeMembership(WS_DEFAULT, "Default", "admin")],
      [`${WS_DEFAULT}:usr_editor`, makeMembership(WS_DEFAULT, "Default", "editor")],
    ]);

    const { deps } = makeDeps({ tokensByHash, tokensById, memberships });
    const feedUrl = (t: string) => `http://localhost/api/v1/calendar/feed.ics?token=${encodeURIComponent(t)}`;

    // Exact admin role succeeds and downgrades effective scope permission to read
    const adminRes = await resolvePrincipalContextFromRequest(new Request(feedUrl(feedAdminUserRaw)), deps);
    expect(adminRes.principal.scope.permission).toBe("read");

    // Editor role fails closed
    await expectInkadeError(
      resolvePrincipalContextFromRequest(new Request(feedUrl(feedEditorUserRaw)), deps),
      { code: "FORBIDDEN" },
    );

    // Local owner, unrestricted parent token succeed; restricted/expired parent & missing exp/issuer fail closed
    expect(
      (await resolvePrincipalContextFromRequest(new Request(feedUrl(feedLocalOwnerRaw)), deps)).principal.scope.permission,
    ).toBe("read");
    expect(
      (await resolvePrincipalContextFromRequest(new Request(feedUrl(feedParentOkRaw)), deps)).principal.scope.permission,
    ).toBe("read");

    await expectInkadeError(
      resolvePrincipalContextFromRequest(new Request(feedUrl(feedNoExpiryRaw)), deps),
      { code: "UNAUTHORIZED" },
    );
    await expectInkadeError(
      resolvePrincipalContextFromRequest(new Request(feedUrl(feedBadIssuerRaw)), deps),
      { code: "UNAUTHORIZED" },
    );
    await expectInkadeError(
      resolvePrincipalContextFromRequest(new Request(feedUrl(feedParentRestrictedRaw)), deps),
      { code: "FORBIDDEN" },
    );
    await expectInkadeError(
      resolvePrincipalContextFromRequest(new Request(feedUrl(feedParentExpiredRaw)), deps),
      { code: "UNAUTHORIZED" },
    );

    // Feed token rejected via Authorization header; normal token rejected via ?token=
    await expectInkadeError(
      resolvePrincipalContextFromRequest(
        new Request("http://localhost/api/v1/whoami", {
          headers: { authorization: `Bearer ${feedLocalOwnerRaw}` },
        }),
        deps,
      ),
      { code: "UNAUTHORIZED" },
    );
    await expectInkadeError(
      resolvePrincipalContextFromRequest(new Request(feedUrl("ink_regular_token")), deps),
      { code: "UNAUTHORIZED" },
    );
  });

  test("resolves API tokens, throttling, workspace mismatch, embed sessions, auth sessions, localAutoAuth, and middleware", async () => {
    const raw = "ink_tok_active";
    const revokedRaw = "ink_tok_revoked";
    const expiredRaw = "ink_tok_expired";
    const tokId = asApiTokenId("tok_active");
    const tokensByHash = new Map<string, ApiTokenRecord>([
      [await sha256Hex(raw), makeTokenRecord({ id: tokId, expiresAt: new Date(FIXED_NOW + 60_000).toISOString() })],
      [await sha256Hex(revokedRaw), makeTokenRecord({ id: asApiTokenId("tok_rev"), revokedAt: new Date(FIXED_NOW - 1).toISOString() })],
      [await sha256Hex(expiredRaw), makeTokenRecord({ id: asApiTokenId("tok_exp"), expiresAt: new Date(FIXED_NOW).toISOString() })],
    ]);
    const tokensById = new Map<string, ApiTokenRecord>([
      [tokId, makeTokenRecord({ id: tokId, expiresAt: new Date(FIXED_NOW + 1).toISOString() })],
    ]);
    const lastTouched = new Map<string, number>();
    let nowVal = FIXED_NOW;
    const { deps, touchCalls } = makeDeps({
      tokensByHash,
      tokensById,
      lastTouchedByTokenId: lastTouched,
      now: () => nowVal,
    });

    await resolvePrincipalContextFromRequest(
      new Request("http://localhost/api/v1/whoami", { headers: { authorization: `Bearer ${raw}` } }),
      deps,
    );
    nowVal += 29_999;
    await resolvePrincipalContextFromRequest(
      new Request("http://localhost/api/v1/whoami", { headers: { authorization: `Bearer ${raw}` } }),
      deps,
    );
    expect(touchCalls).toHaveLength(1);
    nowVal += 1;
    await resolvePrincipalContextFromRequest(
      new Request("http://localhost/api/v1/whoami", { headers: { authorization: `Bearer ${raw}` } }),
      deps,
    );
    expect(touchCalls).toHaveLength(2);

    await expectInkadeError(
      resolvePrincipalContextFromRequest(
        new Request("http://localhost/api/v1/whoami", {
          headers: { authorization: `Bearer ${raw}`, "x-inkade-workspace": WS_OTHER },
        }),
        deps,
      ),
      { code: "FORBIDDEN" },
    );
    await expectInkadeError(
      resolvePrincipalContextFromRequest(
        new Request("http://localhost/api/v1/whoami", { headers: { authorization: `Bearer ${revokedRaw}` } }),
        deps,
      ),
      { code: "TOKEN_REVOKED" },
    );
    await expectInkadeError(
      resolvePrincipalContextFromRequest(
        new Request("http://localhost/api/v1/whoami", { headers: { authorization: `Bearer ${expiredRaw}` } }),
        deps,
      ),
      { code: "UNAUTHORIZED" },
    );

    // Session cookie vs empty cookie vs localAutoAuth
    await expectInkadeError(
      resolvePrincipalContextFromRequest(
        new Request("http://localhost/api/v1/whoami", { headers: { cookie: "sid=expired" } }),
        deps,
      ),
      { code: "SESSION_EXPIRED" },
    );
    await expectInkadeError(
      resolvePrincipalContextFromRequest(
        new Request("http://localhost/api/v1/whoami", { headers: { cookie: " ; " } }),
        deps,
      ),
      { code: "UNAUTHORIZED" },
    );

    const localDeps = makeDeps({
      localAutoAuth: true,
      memberships: new Map([
        [`${WS_OTHER}:${DEFAULT_LOCAL_OWNER_ID}`, makeMembership(WS_OTHER, "Other", "editor")],
      ]),
    }).deps;
    const localOther = await resolvePrincipalContextFromRequest(
      new Request("http://localhost/api/v1/whoami", { headers: { "x-inkade-workspace": WS_OTHER } }),
      localDeps,
    );
    expect(localOther.principal.workspaceId).toBe(WS_OTHER);
    await expectInkadeError(
      resolvePrincipalContextFromRequest(
        new Request("http://localhost/api/v1/whoami", { headers: { "x-inkade-workspace": "bad_id" } }),
        localDeps,
      ),
      { code: "FORBIDDEN" },
    );

    // Authenticated user session + auto-provision + workspace selection
    const userId = asUserId("usr_session_1");
    const provisioned = await resolvePrincipalContextFromRequest(
      new Request("http://localhost/api/v1/whoami"),
      makeDeps({
        session: { user: { id: userId, name: "Alice", email: "a@example.test" }, session: { id: "ses_1" } },
        provisionPersonalWorkspace: () =>
          Promise.resolve(makeMembership(WS_DEFAULT, "Personal", "owner")),
      }).deps,
    );
    expect(provisioned.authSessionId).toBe("ses_1");
    expect(provisioned.authUserEmail).toBe("a@example.test");

    // Embed session via POST /embed/command and Bearer ink_emb_
    const embedTickets = new EmbedTicketManager({ now: () => FIXED_NOW });
    const issued = await embedTickets.issueTicket({
      kind: "user",
      userId: DEFAULT_LOCAL_OWNER_ID,
      workspaceId: WS_DEFAULT,
      workspaceRole: "owner",
      scope: ADMIN_USER_SCOPE,
      actorType: "human",
      actorId: DEFAULT_LOCAL_OWNER_ID,
    });
    const embedDeps = makeDeps({ embedTickets, now: () => FIXED_NOW }).deps;
    const byBody = await resolvePrincipalContextFromRequest(
      new Request("http://localhost/api/v1/embed/command", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ embedSessionId: issued.embedSessionId }),
      }),
      embedDeps,
    );
    expect(byBody.embedSessionId).toBe(issued.embedSessionId);

    const exchanged = await embedTickets.exchangeTicket(issued.ticket);
    expect(exchanged).not.toBeNull();
    const byBearer = await resolvePrincipalContextFromRequest(
      new Request("http://localhost/api/v1/whoami", {
        headers: { authorization: `Bearer ${exchanged!.accessToken}` },
      }),
      embedDeps,
    );
    expect(byBearer.embedSessionId).toBe(issued.embedSessionId);

    // resolveCurrentPrincipalScope checks local owner, DB member, and token expiry
    expect(await resolveCurrentPrincipalScope(byBearer.principal, embedDeps.kernel, () => FIXED_NOW)).toEqual(
      ADMIN_USER_SCOPE,
    );
    const activeTokenPrincipal = {
      kind: "token" as const,
      tokenId: tokId,
      tokenName: "Active",
      workspaceId: WS_DEFAULT,
      scope: ADMIN_USER_SCOPE,
      actorType: "agent" as const,
      actorId: tokId,
    };
    expect(await resolveCurrentPrincipalScope(activeTokenPrincipal, deps.kernel, () => FIXED_NOW)).toEqual(
      ADMIN_USER_SCOPE,
    );
    expect(await resolveCurrentPrincipalScope(activeTokenPrincipal, deps.kernel, () => FIXED_NOW + 1)).toBeNull();

    // Middleware sets context vars
    const app = new Hono<InkadeAppEnv>();
    app.use("*", createPrincipalMiddleware(localDeps));
    app.get("/check", (c) =>
      c.json({
        workspaceId: c.get("workspaceId"),
        actorId: c.get("principal").actorId,
        embedSessionId: c.get("embedSessionId"),
        authSessionId: c.get("authSessionId"),
        authUserEmail: c.get("authUserEmail"),
      }),
    );
    const res = await app.request("/check");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      workspaceId: WS_DEFAULT,
      actorId: DEFAULT_LOCAL_OWNER_ID,
      embedSessionId: null,
      authSessionId: null,
      authUserEmail: null,
    });
  });
});
