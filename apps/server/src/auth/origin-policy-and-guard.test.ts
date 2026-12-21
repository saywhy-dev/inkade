import { asUserId, asWorkspaceId, resolveScopeForWorkspaceRole } from "@inkade/core";
import { describe, expect, test } from "bun:test";
import { createTestApp, registerAutoCleanup } from "../test/harness.ts";
import type { Principal } from "../types.ts";
import {
  assertEmbedPrincipalActive,
  resolveAuthorizedEmbedSessionId,
} from "./embed-session-guard.ts";
import { EmbedTicketManager } from "./embed-ticket.ts";
import {
  buildBetterAuthTrustedOrigins,
  buildCorsOriginAllowlist,
  isAllowedCorsOrigin,
  isLoopbackOrigin,
  isSameWebSocketOrigin,
  isTrustedNativeShellOrigin,
  parseOriginList,
} from "./origin-policy.ts";

registerAutoCleanup();

describe("embed-session-guard SaaS workspace membership & ownership enforcement", () => {
  test("assertEmbedPrincipalActive refreshes live workspace role and rejects removed members fail-closed", async () => {
    const { instance } = await createTestApp({ inMemory: true });
    const ownerUserId = asUserId("usr_owner_1");
    const memberUserId = asUserId("usr_member_1");
    const workspaceAuth = instance.kernel.workspaceAuth;
    const workspace = await workspaceAuth.createWorkspace({
      name: "Embed Guard Team",
      slug: "embed-guard-team",
      ownerUserId,
    });
    await workspaceAuth.upsertWorkspaceMember(workspace.id, memberUserId, "editor");

    const principal: Principal = {
      kind: "user",
      userId: memberUserId,
      workspaceId: workspace.id,
      workspaceRole: "viewer",
      scope: resolveScopeForWorkspaceRole("viewer"),
      actorType: "human",
      actorId: memberUserId,
    };

    const refreshed = await assertEmbedPrincipalActive(principal, instance.kernel);
    expect(refreshed.kind).toBe("user");
    if (refreshed.kind === "user") {
      expect(refreshed.workspaceRole).toBe("editor");
    }
    expect(refreshed.scope.permission).toBe("write");

    await workspaceAuth.removeWorkspaceMember(workspace.id, memberUserId);
    let rejected: unknown = null;
    try {
      await assertEmbedPrincipalActive(principal, instance.kernel);
    } catch (error) {
      rejected = error;
    }
    expect(rejected).toBeInstanceOf(Error);
    expect((rejected as Error).message).toContain("no longer active");
  });

  test("resolveAuthorizedEmbedSessionId enforces bearer mismatch, unknown session, and workspace isolation", async () => {
    const { instance } = await createTestApp({ inMemory: true });
    const tickets = new EmbedTicketManager();
    const wsA = asWorkspaceId("ws_guard_a");
    const wsB = asWorkspaceId("ws_guard_b");
    const userAId = asUserId("usr_a");
    const userA: Principal = {
      kind: "user",
      userId: userAId,
      workspaceId: wsA,
      workspaceRole: "owner",
      scope: resolveScopeForWorkspaceRole("owner"),
      actorType: "human",
      actorId: userAId,
    };
    const issued = await tickets.issueTicket(userA);
    const exchanged = await tickets.exchangeTicket(issued.ticket);
    expect(exchanged).not.toBeNull();
    const sessionId = exchanged!.embedSessionId;

    // Blank requested returns authenticated session directly
    expect(
      await resolveAuthorizedEmbedSessionId({
        embedTickets: tickets,
        kernel: instance.kernel,
        principal: userA,
        authenticatedEmbedSessionId: sessionId,
        requestedEmbedSessionId: "   ",
      }),
    ).toBe(sessionId);

    // Mismatch between bearer session and requested session throws FORBIDDEN
    let mismatchErr: unknown = null;
    try {
      await resolveAuthorizedEmbedSessionId({
        embedTickets: tickets,
        kernel: instance.kernel,
        principal: userA,
        authenticatedEmbedSessionId: "emb_other",
        requestedEmbedSessionId: sessionId,
      });
    } catch (err) {
      mismatchErr = err;
    }
    expect((mismatchErr as Error).message).toContain("mismatch");

    // Missing tickets manager falls back cleanly
    expect(
      await resolveAuthorizedEmbedSessionId({
        kernel: instance.kernel,
        principal: userA,
        authenticatedEmbedSessionId: null,
        requestedEmbedSessionId: sessionId,
      }),
    ).toBe(sessionId);

    // Unknown session id throws UNAUTHORIZED
    let missingErr: unknown = null;
    try {
      await resolveAuthorizedEmbedSessionId({
        embedTickets: tickets,
        kernel: instance.kernel,
        principal: userA,
        authenticatedEmbedSessionId: null,
        requestedEmbedSessionId: "emb_nonexistent",
      });
    } catch (err) {
      missingErr = err;
    }
    expect((missingErr as Error).message).toContain("Invalid or expired");

    // Cross-workspace principal throws FORBIDDEN
    let crossWsErr: unknown = null;
    try {
      await resolveAuthorizedEmbedSessionId({
        embedTickets: tickets,
        kernel: instance.kernel,
        principal: { ...userA, workspaceId: wsB },
        authenticatedEmbedSessionId: null,
        requestedEmbedSessionId: sessionId,
      });
    } catch (err) {
      crossWsErr = err;
    }
    expect((crossWsErr as Error).message).toContain("another workspace");
  });
});

describe("origin-policy native shell & CORS pattern validation", () => {
  test("validates trusted native shell origins, extension wildcards, subdomain wildcards, and rejects malformed origins", () => {
    expect(isTrustedNativeShellOrigin("tauri://localhost")).toBe(true);
    expect(isTrustedNativeShellOrigin("inkade-app://localhost")).toBe(true);
    expect(isTrustedNativeShellOrigin("tauri://evil.example")).toBe(false);
    expect(isTrustedNativeShellOrigin("tauri://localhost:8080")).toBe(false);
    expect(isTrustedNativeShellOrigin("null")).toBe(false);
    expect(isTrustedNativeShellOrigin("not a url")).toBe(false);
    expect(isTrustedNativeShellOrigin("http://user:pass@tauri.localhost")).toBe(false);

    expect(parseOriginList(" https://a.example , , https://b.example ")).toEqual([
      "https://a.example",
      "https://b.example",
    ]);
    const allowlist = buildCorsOriginAllowlist({
      baseURL: "https://app.inkade.test/path",
      appOrigin: "not-a-url",
      trustedOrigins: ["https://trusted.inkade.test"],
      corsOrigins: ["https://*.corp.inkade.test:8443"],
      envCorsOrigins: "chrome-extension://*,moz-extension://*",
    });
    expect(allowlist).toContain("https://app.inkade.test");
    expect(allowlist).toContain("https://trusted.inkade.test");

    expect(isAllowedCorsOrigin("chrome-extension://abcdefghijklmnop", allowlist)).toBe(true);
    expect(isAllowedCorsOrigin("moz-extension://1234-5678", allowlist)).toBe(true);
    expect(isAllowedCorsOrigin("chrome-extension://abc/path", allowlist)).toBe(false);
    expect(isAllowedCorsOrigin("https://docs.corp.inkade.test:8443", allowlist)).toBe(true);
    expect(isAllowedCorsOrigin("https://corp.inkade.test:8443", allowlist)).toBe(false);
    expect(isAllowedCorsOrigin("https://docs.corp.inkade.test:9999", allowlist)).toBe(false);
    expect(
      isAllowedCorsOrigin("https://evil.example", [
        "*",
        "null",
        "badpattern",
        "https://a.com/path",
        "https://:bad",
      ]),
    ).toBe(false);
    expect(isAllowedCorsOrigin("not-a-url", allowlist)).toBe(false);
    expect(isAllowedCorsOrigin("ftp://example.com", allowlist)).toBe(false);
    expect(isAllowedCorsOrigin("null", allowlist)).toBe(false);
    expect(isAllowedCorsOrigin("   ", allowlist)).toBe(false);
    expect(isAllowedCorsOrigin("https://user:pass@app.inkade.test", allowlist)).toBe(false);
    expect(isAllowedCorsOrigin("https://user@app.inkade.test", allowlist)).toBe(false);
    expect(isAllowedCorsOrigin("https://:pass@app.inkade.test", allowlist)).toBe(false);
    expect(isAllowedCorsOrigin("chrome-extension://abcdef:123", allowlist)).toBe(false);
    expect(isAllowedCorsOrigin("chrome-extension://abcdef?x=1", allowlist)).toBe(false);
    expect(isAllowedCorsOrigin("chrome-extension://abcdef#h", allowlist)).toBe(false);
    expect(isAllowedCorsOrigin("chrome-extension://abcdef/", allowlist)).toBe(false);
    expect(isAllowedCorsOrigin("chrome-extension://abcdef/sub", allowlist)).toBe(false);
    expect(isAllowedCorsOrigin("moz-extension://1234-5678", allowlist)).toBe(true);
    expect(isAllowedCorsOrigin("chrome-extension://", allowlist)).toBe(false);
    expect(isAllowedCorsOrigin("tauri://localhost/", allowlist)).toBe(false);
    expect(isAllowedCorsOrigin("tauri://localhost?a=1", allowlist)).toBe(false);
    expect(isAllowedCorsOrigin("tauri://localhost#h", allowlist)).toBe(false);
    expect(isTrustedNativeShellOrigin("tauri://localhost/")).toBe(false);
    expect(isTrustedNativeShellOrigin("tauri://localhost/extra")).toBe(false);
    expect(isTrustedNativeShellOrigin("tauri://localhost?x=1")).toBe(false);
    expect(isTrustedNativeShellOrigin("tauri://localhost#h")).toBe(false);
    expect(isTrustedNativeShellOrigin("inkade-app://localhost/extra")).toBe(false);
    expect(isTrustedNativeShellOrigin("inkade-app://localhost:9000")).toBe(false);
    expect(isTrustedNativeShellOrigin("inkade-app://localhost?x=1")).toBe(false);
    expect(isTrustedNativeShellOrigin("inkade-app://localhost#h")).toBe(false);
    expect(isTrustedNativeShellOrigin("TAURI://LOCALHOST")).toBe(true);
    expect(isTrustedNativeShellOrigin("http://user@tauri.localhost")).toBe(false);
    expect(isTrustedNativeShellOrigin("http://:pass@tauri.localhost")).toBe(false);
    expect(isTrustedNativeShellOrigin("   ")).toBe(false);
    expect(isTrustedNativeShellOrigin("http://tauri.localhost")).toBe(true);
    expect(isTrustedNativeShellOrigin("https://appassets.androidplatform.net")).toBe(true);
    expect(isTrustedNativeShellOrigin("http://tauri.localhost/extra")).toBe(false);
    expect(isTrustedNativeShellOrigin("chrome-extension://abc")).toBe(false);
    expect(isTrustedNativeShellOrigin("ftp://tauri.localhost")).toBe(false);
    expect(parseOriginList()).toEqual([]);
    expect(parseOriginList("")).toEqual([]);

    // Wildcard port, wildcard subdomain without port, query/hash patterns, and empty wildcard domain
    expect(isAllowedCorsOrigin("http://127.0.0.1:4321", ["http://127.0.0.1:*"])).toBe(true);
    expect(isAllowedCorsOrigin("https://sub.example.com", ["https://*.example.com"])).toBe(true);
    expect(isAllowedCorsOrigin("https://sub.example.com:8443", ["https://*.example.com:*"])).toBe(true);
    expect(isAllowedCorsOrigin("https://sub.example.com:8443", ["https://*.example.com"])).toBe(false);
    expect(isAllowedCorsOrigin("https://badexample.com", ["https://*.example.com"])).toBe(false);
    expect(isAllowedCorsOrigin("https://.example.com", ["https://*.example.com"])).toBe(false);
    expect(isAllowedCorsOrigin("https://sub.example.com", ["https://*.example.com:abc"])).toBe(false);
    expect(isAllowedCorsOrigin("https://sub.example.com:8443", ["https://*.example.com:8443"])).toBe(true);
    expect(isAllowedCorsOrigin("https://sub.example.com", ["https://*."])).toBe(false);
    expect(isAllowedCorsOrigin("https://a.com", ["https://a.com?q=1", "https://a.com#h", "https://", "://bad"])).toBe(false);
    expect(isAllowedCorsOrigin("https://a.com:443", ["https://a.com"])).toBe(false);
    expect(isAllowedCorsOrigin("https://a.com:8443", ["https://a.com:9000"])).toBe(false);
    expect(isAllowedCorsOrigin("https://a.com", ["http://a.com"])).toBe(false);
    expect(isAllowedCorsOrigin("https://b.com", ["https://a.com"])).toBe(false);
    expect(isAllowedCorsOrigin("https://a.com/", ["https://a.com"])).toBe(false);
    expect(isAllowedCorsOrigin("chrome-extension://abc/", ["chrome-extension://*"])).toBe(false);
    expect(isAllowedCorsOrigin("moz-extension://abc", ["chrome-extension://*"])).toBe(false);
    expect(isAllowedCorsOrigin("chrome-extension://abc", ["moz-extension://*"])).toBe(false);
    expect(isAllowedCorsOrigin("http://a.com", ["https://*.a.com"])).toBe(false);
    expect(isAllowedCorsOrigin("https://sub.a.com/", ["https://*.a.com"])).toBe(false);
    expect(isAllowedCorsOrigin("https://sub.a.com", ["http://*.a.com"])).toBe(false);
    expect(isAllowedCorsOrigin("https://a.com", ["https://user:pass@a.com"])).toBe(true);
    expect(isAllowedCorsOrigin("https://a.com", ["https://a.com:443"])).toBe(true);
    expect(isAllowedCorsOrigin("http://a.com", ["http://a.com:80"])).toBe(true);
    expect(isAllowedCorsOrigin("https://sub.example.com:8443", ["https://*.example.com:9000"])).toBe(false);
    expect(isAllowedCorsOrigin("https://example.com", ["https://*.example.com"])).toBe(false);
    expect(isAllowedCorsOrigin("https://sub.example.com", ["https://*.example.com/path"])).toBe(false);
    expect(isAllowedCorsOrigin("https://sub.example.com", ["https://*.example.com?q=1"])).toBe(false);
    expect(isAllowedCorsOrigin("https://sub.example.com", ["https://*.example.com#h"])).toBe(false);
    expect(isAllowedCorsOrigin("http://localhost:3000", ["localhost:3000"])).toBe(false);
    expect(isAllowedCorsOrigin("http://localhost:3000", ["://localhost:3000"])).toBe(false);
    expect(isAllowedCorsOrigin("http://localhost:5173", ["http://localhost:*"])).toBe(true);
    expect(isAllowedCorsOrigin("https://localhost:5173", ["http://localhost:*"])).toBe(false);
    expect(isAllowedCorsOrigin("http://localhost:3000", ["http://localhost:3000"])).toBe(true);
    expect(isAllowedCorsOrigin("http://127.0.0.1:3000", ["http://localhost:3000"])).toBe(false);
    expect(isAllowedCorsOrigin("https://a.com", ["https://a.com"])).toBe(true);
    expect(isAllowedCorsOrigin("https://a.com", ["https://a.com:*"])).toBe(true);
    expect(isAllowedCorsOrigin("https://a.com:8443", ["https://a.com:*"])).toBe(true);
    expect(isAllowedCorsOrigin("http://tauri.localhost:80", allowlist)).toBe(false);
    expect(isTrustedNativeShellOrigin("http://tauri.localhost:80")).toBe(false);
    expect(isTrustedNativeShellOrigin("https://appassets.androidplatform.net:443")).toBe(false);
    expect(isAllowedCorsOrigin("http://tauri.localhost", ["http://tauri.localhost"])).toBe(true);
    expect(isAllowedCorsOrigin("https://tauri.localhost", ["http://tauri.localhost"])).toBe(false);
    expect(isAllowedCorsOrigin("chrome-extension://abcdef", ["chrome-extension://*"])).toBe(true);
    expect(isAllowedCorsOrigin("chrome-extension://abcdef", ["moz-extension://*"])).toBe(false);
    expect(isAllowedCorsOrigin("moz-extension://abcdef", ["moz-extension://*"])).toBe(true);
    expect(isAllowedCorsOrigin("https://sub.a.com", ["https://sub.a.com"])).toBe(true);
    expect(isAllowedCorsOrigin("http://[::1]:3000", ["http://[::1]:*"])).toBe(true);
    expect(isAllowedCorsOrigin("https://a.com", ["", "   "])).toBe(false);
    expect(isAllowedCorsOrigin("http://a.com", ["https://a.com:abc"])).toBe(false);
    expect(isSameWebSocketOrigin("http://localhost:3456", new Request("http://127.0.0.1:3456/ws"))).toBe(false);
    expect(isSameWebSocketOrigin("chrome-extension://abcdef", new Request("http://127.0.0.1:3456/ws"))).toBe(false);
    expect(isSameWebSocketOrigin("moz-extension://abcdef", new Request("http://127.0.0.1:3456/ws"))).toBe(false);
    expect(isSameWebSocketOrigin("https://a.com", new Request("https://a.com/ws"))).toBe(true);
    expect(isSameWebSocketOrigin("http://a.com", new Request("https://a.com/ws"))).toBe(false);

    const prevEnvCors = process.env.INKADE_CORS_ORIGINS;
    const prevEnvTrusted = process.env.INKADE_TRUSTED_ORIGINS;
    process.env.INKADE_CORS_ORIGINS = "https://env-cors.example.com";
    process.env.INKADE_TRUSTED_ORIGINS = "https://env-trusted.example.com";
    try {
      const fromEnvCors = buildCorsOriginAllowlist({});
      expect(fromEnvCors).toContain("https://env-cors.example.com");
      const fromEnvAuth = buildBetterAuthTrustedOrigins({});
      expect(fromEnvAuth).toContain("https://env-cors.example.com");
      expect(fromEnvAuth).toContain("https://env-trusted.example.com");
    } finally {
      if (prevEnvCors === undefined) delete process.env.INKADE_CORS_ORIGINS;
      else process.env.INKADE_CORS_ORIGINS = prevEnvCors;
      if (prevEnvTrusted === undefined) delete process.env.INKADE_TRUSTED_ORIGINS;
      else process.env.INKADE_TRUSTED_ORIGINS = prevEnvTrusted;
    }

    // Loopback checks
    expect(isLoopbackOrigin("http://localhost:3000")).toBe(true);
    expect(isLoopbackOrigin("http://127.0.0.1:8080")).toBe(true);
    expect(isLoopbackOrigin("http://[::1]:8080")).toBe(true);
    expect(isLoopbackOrigin("https://example.com")).toBe(false);
    expect(isLoopbackOrigin("not-a-url")).toBe(false);

    // Blank entries & envTrustedOrigins / allowLoopbackOrigins
    const authList = buildBetterAuthTrustedOrigins({
      baseURL: "https://notes.example.com",
      trustedOrigins: ["  ", "https://auth.example.com"],
      envTrustedOrigins: "https://sso.example.com, ",
      envCorsOrigins: "https://web.example.com",
      allowLoopbackOrigins: false,
    });
    expect(authList).toContain("https://auth.example.com");
    expect(authList).toContain("https://sso.example.com");
    expect(authList).toContain("https://web.example.com");
    expect(authList).not.toContain("http://localhost:*");

    const corsWithBlanks = buildCorsOriginAllowlist({
      baseURL: "ftp://ignored.example.com",
      trustedOrigins: ["  "],
      corsOrigins: ["  ", "https://c.example.com"],
      envCorsOrigins: "  ",
    });
    expect(corsWithBlanks).not.toContain("ftp://ignored.example.com");
    expect(corsWithBlanks).toContain("https://c.example.com");

    // WebSocket same-origin checks
    const req = new Request("http://localhost:3456/api/v1/ws");
    expect(isSameWebSocketOrigin("http://localhost:3456", req)).toBe(true);
    expect(isSameWebSocketOrigin("https://localhost:3456", req)).toBe(false);
    expect(isSameWebSocketOrigin("http://localhost:3456/", req)).toBe(false);
    expect(isSameWebSocketOrigin("http://localhost:3456?x=1", req)).toBe(false);
    expect(isSameWebSocketOrigin("http://localhost:3456#h", req)).toBe(false);
    expect(isSameWebSocketOrigin("http://user@localhost:3456", req)).toBe(false);
    expect(isSameWebSocketOrigin("http://:pass@localhost:3456", req)).toBe(false);
    expect(isSameWebSocketOrigin("null", req)).toBe(false);
    expect(isSameWebSocketOrigin("   ", req)).toBe(false);
    expect(isSameWebSocketOrigin("not-a-url", req)).toBe(false);
    expect(isSameWebSocketOrigin("tauri://localhost", req)).toBe(false);
    expect(isSameWebSocketOrigin("https://evil.example", req)).toBe(false);

    const proxiedReq = new Request("http://127.0.0.1:3456/api/v1/ws", {
      headers: {
        "x-forwarded-proto": "https",
        "x-forwarded-host": "app.inkade.test",
      },
    });
    // Without trusted proxy opt-in, x-forwarded-* headers cannot spoof same-origin WebSocket upgrades.
    expect(isSameWebSocketOrigin("https://app.inkade.test", proxiedReq)).toBe(false);
    expect(isSameWebSocketOrigin("https://evil.inkade.test", proxiedReq)).toBe(false);
    expect(isSameWebSocketOrigin("http://127.0.0.1:3456", proxiedReq)).toBe(true);
    expect(isSameWebSocketOrigin("http://127.0.0.1:3456", { url: "bad-url", headers: new Headers() } as Request)).toBe(false);

    // With trust proxy enabled, matching forwarded origin succeeds and mismatched fails.
    const prevTrust = process.env.INKADE_TRUST_PROXY;
    process.env.INKADE_TRUST_PROXY = "true";
    try {
      expect(isSameWebSocketOrigin("https://app.inkade.test", proxiedReq)).toBe(true);
      expect(isSameWebSocketOrigin("https://evil.inkade.test", proxiedReq)).toBe(false);
    } finally {
      if (prevTrust === undefined) delete process.env.INKADE_TRUST_PROXY;
      else process.env.INKADE_TRUST_PROXY = prevTrust;
    }
  });
});
