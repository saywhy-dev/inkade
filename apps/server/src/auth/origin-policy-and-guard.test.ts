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
  buildCorsOriginAllowlist,
  isAllowedCorsOrigin,
  isTrustedNativeShellOrigin,
  parseOriginList,
} from "./origin-policy.ts";

registerAutoCleanup();

describe("embed-session-guard SaaS workspace membership & ownership enforcement", () => {
  test("assertEmbedPrincipalActive refreshes live workspace role and rejects removed members fail-closed", async () => {
    const { instance } = await createTestApp({ inMemory: true });
    const ownerUserId = asUserId("usr_owner_1");
    const memberUserId = asUserId("usr_member_1");
    const workspace = await instance.repos.workspace.createWorkspace({
      name: "Embed Guard Team",
      slug: "embed-guard-team",
      ownerUserId,
    });
    await instance.repos.workspace.upsertWorkspaceMember(workspace.id, memberUserId, "editor");

    const principal: Principal = {
      kind: "user",
      userId: memberUserId,
      workspaceId: workspace.id,
      workspaceRole: "viewer",
      scope: resolveScopeForWorkspaceRole("viewer"),
      actorType: "human",
      actorId: memberUserId,
    };

    const refreshed = await assertEmbedPrincipalActive(
      principal,
      instance.repos.tokenRule,
      instance.repos.workspace,
    );
    expect(refreshed.kind).toBe("user");
    if (refreshed.kind === "user") {
      expect(refreshed.workspaceRole).toBe("editor");
    }
    expect(refreshed.scope.permission).toBe("write");

    await instance.repos.workspace.removeWorkspaceMember(workspace.id, memberUserId);
    let rejected: unknown = null;
    try {
      await assertEmbedPrincipalActive(
        principal,
        instance.repos.tokenRule,
        instance.repos.workspace,
      );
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
        tokenRuleRepo: instance.repos.tokenRule,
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
        tokenRuleRepo: instance.repos.tokenRule,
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
        tokenRuleRepo: instance.repos.tokenRule,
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
        tokenRuleRepo: instance.repos.tokenRule,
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
        tokenRuleRepo: instance.repos.tokenRule,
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
  });
});
