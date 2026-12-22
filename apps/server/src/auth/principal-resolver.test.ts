import { describe, expect, test } from "bun:test";
import {
  asApiTokenId,
  asUserId,
  asWorkspaceId,
  DEFAULT_LOCAL_OWNER_ID,
  InkadeError,
  resolveScopeForWorkspaceRole,
  type ApiTokenRecord,
  type WorkspaceMember,
} from "@inkade/core";
import type { WorkspaceAuthStore } from "@inkade/db";
import type { InkadeAuth } from "./better-auth.ts";
import { PrincipalResolver } from "./principal-resolver.ts";

const WS_ID = asWorkspaceId("ws_resolver_unit");

function makeResolver(options?: {
  readonly auth?: InkadeAuth | undefined;
  readonly defaultWorkspaceId?: typeof WS_ID | undefined;
  readonly tokens?: ReadonlyMap<string, ApiTokenRecord>;
  readonly members?: ReadonlyMap<string, WorkspaceMember>;
}) {
  const tokens = options?.tokens ?? new Map<string, ApiTokenRecord>();
  const members = options?.members ?? new Map<string, WorkspaceMember>();
  const workspaceAuth = {
    getApiTokenById: (_wsId: string, tokenId: string) =>
      Promise.resolve(tokens.get(tokenId) ?? null),
    getWorkspaceMembership: (_wsId: string, userId: string) =>
      Promise.resolve(members.get(userId) ?? null),
  } as unknown as WorkspaceAuthStore;
  return new PrincipalResolver({
    kernel: { workspaceAuth },
    auth: options?.auth,
    defaultWorkspaceId: options?.defaultWorkspaceId,
  });
}

describe("PrincipalResolver", () => {
  test("resolveFromRequest fails closed when auth or defaultWorkspaceId is missing", () => {
    const fakeAuth = { api: { getSession: () => Promise.resolve(null) } } as unknown as InkadeAuth;
    const req = new Request("http://localhost/api/v1/whoami");

    expect(() => makeResolver({ auth: undefined, defaultWorkspaceId: WS_ID }).resolveFromRequest(req)).toThrow(
      InkadeError,
    );
    expect(() => makeResolver({ auth: fakeAuth, defaultWorkspaceId: undefined }).resolveFromRequest(req)).toThrow(
      InkadeError,
    );
    expect(() => makeResolver({ auth: undefined, defaultWorkspaceId: undefined }).resolveFromRequest(req)).toThrow(
      InkadeError,
    );
  });

  test("resolveStoredPrincipal validates token revocation, exact expiry, and active token records", async () => {
    const origNow = Date.now;
    const fixedNow = 1_900_000_000_000;
    Date.now = () => fixedNow;
    try {
      const baseScope = resolveScopeForWorkspaceRole("editor");
      const activeId = asApiTokenId("tok_active_1");
      const revokedId = asApiTokenId("tok_revoked_1");
      const exactExpId = asApiTokenId("tok_exact_exp_1");
      const futureExpId = asApiTokenId("tok_future_exp_1");
      const baseRow = (id: typeof activeId, overrides?: Partial<ApiTokenRecord>): ApiTokenRecord => ({
        id,
        workspaceId: WS_ID,
        name: `Token ${id}`,
        tokenPrefix: "ink_tok",
        scope: baseScope,
        expiresAt: null,
        revokedAt: null,
        lastUsedAt: null,
        createdAt: new Date(fixedNow - 10_000).toISOString(),
        updatedAt: new Date(fixedNow - 10_000).toISOString(),
        ...overrides,
      });

      const tokens = new Map<string, ApiTokenRecord>([
        [activeId, baseRow(activeId)],
        [revokedId, baseRow(revokedId, { revokedAt: new Date(fixedNow - 1000).toISOString() })],
        [exactExpId, baseRow(exactExpId, { expiresAt: new Date(fixedNow).toISOString() })],
        [futureExpId, baseRow(futureExpId, { expiresAt: new Date(fixedNow + 1000).toISOString() })],
      ]);
      const resolver = makeResolver({ tokens });

      // Raw token id, token: prefix, and createdByTokenId
      expect((await resolver.resolveStoredPrincipal(WS_ID, { createdByTokenId: activeId }))?.kind).toBe(
        "token",
      );
      expect(
        (await resolver.resolveStoredPrincipal(WS_ID, { creatorPrincipalId: `token:${futureExpId}` }))
          ?.actorId,
      ).toBe(futureExpId);
      expect(
        (await resolver.resolveStoredPrincipal(WS_ID, { creatorPrincipalId: activeId }))?.actorId,
      ).toBe(activeId);

      // Invalid / missing / revoked / exact-expired fail closed to null
      expect(
        await resolver.resolveStoredPrincipal(WS_ID, { creatorPrincipalId: "token:not_a_token" }),
      ).toBeNull();
      expect(
        await resolver.resolveStoredPrincipal(WS_ID, { creatorPrincipalId: "token:tok_missing_1" }),
      ).toBeNull();
      expect(
        await resolver.resolveStoredPrincipal(WS_ID, { creatorPrincipalId: `token:${revokedId}` }),
      ).toBeNull();
      expect(
        await resolver.resolveStoredPrincipal(WS_ID, { creatorPrincipalId: `token:${exactExpId}` }),
      ).toBeNull();
    } finally {
      Date.now = origNow;
    }
  });

  test("resolveStoredPrincipal validates user candidates, length limit, disallowed characters, local owner, and membership", async () => {
    const memberId = asUserId("usr_member_1");
    const maxLenId = asUserId("u".repeat(128));
    const members = new Map<string, WorkspaceMember>([
      [
        memberId,
        {
          workspaceId: WS_ID,
          userId: memberId,
          role: "editor",
          email: "m@example.test",
          name: "Member",
          joinedAt: new Date(0).toISOString(),
          updatedAt: new Date(0).toISOString(),
        },
      ],
      [
        maxLenId,
        {
          workspaceId: WS_ID,
          userId: maxLenId,
          role: "viewer",
          email: "max@example.test",
          name: "Max",
          joinedAt: new Date(0).toISOString(),
          updatedAt: new Date(0).toISOString(),
        },
      ],
    ]);
    const resolver = makeResolver({ members });

    // Local owner
    const localOwner = await resolver.resolveStoredPrincipal(WS_ID, {
      creatorPrincipalId: `user:${DEFAULT_LOCAL_OWNER_ID}`,
    });
    expect(localOwner?.kind === "user" && localOwner.workspaceRole).toBe("owner");

    // Active member and exact 128-char boundary
    const member = await resolver.resolveStoredPrincipal(WS_ID, {
      creatorPrincipalId: memberId,
    });
    expect(member?.kind === "user" && member.workspaceRole).toBe("editor");
    expect(
      (await resolver.resolveStoredPrincipal(WS_ID, { creatorPrincipalId: maxLenId }))?.actorId,
    ).toBe(maxLenId);

    // Non-member, empty/whitespace, 129 chars, and path/control chars fail closed to null
    for (const bad of [
      null,
      "",
      "   ",
      "user:   ",
      "usr_non_member",
      "u".repeat(129),
      "usr/bad",
      "usr\\bad",
      "usr\rbad",
      "usr\nbad",
      "usr\0bad",
    ]) {
      expect(await resolver.resolveStoredPrincipal(WS_ID, { creatorPrincipalId: bad })).toBeNull();
    }
  });
});
