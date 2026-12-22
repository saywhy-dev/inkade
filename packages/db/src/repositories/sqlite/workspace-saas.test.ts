import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { asUserId, asWorkspaceId, InkadeError } from "@inkade/core";
import {
  createSqliteDatabase,
  createInkadeDbKernel,
  DEFAULT_LOCAL_OWNER_ID,
  DEFAULT_WORKSPACE_ID,
  seedDefaultWorkspace,
  sessions,
  users,
} from "../../index.ts";
import { withTestDb } from "../../test-helpers/sqlite-harness.ts";

async function expectInkadeError(
  promise: Promise<unknown>,
  expectedCode: InkadeError["code"],
): Promise<void> {
  try {
    await promise;
    throw new Error(`Expected InkadeError(${expectedCode})`);
  } catch (err) {
    expect(err).toBeInstanceOf(InkadeError);
    expect((err as InkadeError).code).toBe(expectedCode);
  }
}

function insertTestUser(
  db: ReturnType<typeof createSqliteDatabase>["db"],
  input: { readonly id: string; readonly name: string; readonly email: string },
): void {
  const now = new Date("2026-12-08T00:00:00.000Z");
  db.insert(users)
    .values({
      id: input.id,
      name: input.name,
      email: input.email,
      emailVerified: true,
      image: null,
      createdAt: now,
      updatedAt: now,
    })
    .run();
}

describe("Single-baseline WorkspaceRepo SaaS RBAC, invitations & sessions", () => {
  test("ensureWorkspace idempotently provisions owner membership in workspace_members and skips empty owner ids", async () => {
    const dir = mkdtempSync(join(tmpdir(), "inkade-ws-owner-"));
    try {
      const dbPath = join(dir, "inkade.db");
      const { sqlite, db } = createSqliteDatabase(dbPath, { useInlineMigrations: true });
      try {
        const kernel = createInkadeDbKernel(sqlite, db);
        await kernel.workspaceAuth.ensureWorkspace({
          id: asWorkspaceId("ws_alpha"),
          slug: "alpha",
          name: "Alpha Hub",
          ownerUserId: asUserId("usr_alice"),
        });
        await kernel.workspaceAuth.ensureWorkspace({
          id: asWorkspaceId("ws_local"),
          slug: "local-hub",
          name: "Local Hub",
          ownerUserId: DEFAULT_LOCAL_OWNER_ID,
        });
        // Re-running ensureWorkspace is idempotent
        await kernel.workspaceAuth.ensureWorkspace({
          id: asWorkspaceId("ws_alpha"),
          slug: "alpha",
          name: "Alpha Hub",
          ownerUserId: asUserId("usr_alice"),
        });
        const rows = sqlite
          .query<{ workspace_id: string; user_id: string; role: string }, []>(
            "SELECT workspace_id, user_id, role FROM workspace_members ORDER BY workspace_id ASC",
          )
          .all();
        expect(rows).toEqual([
          { workspace_id: "ws_alpha", user_id: "usr_alice", role: "owner" },
          { workspace_id: "ws_local", user_id: DEFAULT_LOCAL_OWNER_ID, role: "owner" },
        ]);
      } finally {
        sqlite.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("supports workspace CRUD, member RBAC CRUD, multi-workspace user listing, and owner claiming", async () => {
    await withTestDb(async ({ db, sqlite, kernel }) => {
      expect(await kernel.workspaceAuth.hasRegisteredUsers()).toBe(false);
      insertTestUser(db, { id: "usr_alice", name: "Alice", email: "alice@example.com" });
      expect(await kernel.workspaceAuth.hasRegisteredUsers()).toBe(true);
      insertTestUser(db, { id: "usr_bob", name: "Bob", email: "bob@example.com" });
      insertTestUser(db, { id: "usr_carol", name: "Carol", email: "carol@example.com" });

      // Seeded default workspace starts with synthetic local owner (0 real members)
      expect(await kernel.workspaceAuth.countWorkspaceOwners(DEFAULT_WORKSPACE_ID)).toBe(1);
      expect(await kernel.workspaceAuth.countRealWorkspaceMembers(DEFAULT_WORKSPACE_ID)).toBe(0);

      // Re-running seedDefaultWorkspace is idempotent
      await seedDefaultWorkspace(kernel, { dailyDate: "2026-12-08" });
      expect(await kernel.workspaceAuth.countWorkspaceOwners(DEFAULT_WORKSPACE_ID)).toBe(1);

      // Claiming default workspace replaces usr_local_owner with real owner
      await kernel.workspaceAuth.claimWorkspaceOwnerIfUnset(DEFAULT_WORKSPACE_ID, asUserId("usr_alice"));
      expect(await kernel.workspaceAuth.countRealWorkspaceMembers(DEFAULT_WORKSPACE_ID)).toBe(1);
      expect(
        await kernel.workspaceAuth.getWorkspaceMembership(DEFAULT_WORKSPACE_ID, DEFAULT_LOCAL_OWNER_ID),
      ).toBeNull();
      const aliceDefault = await kernel.workspaceAuth.getWorkspaceMembership(
        DEFAULT_WORKSPACE_ID,
        asUserId("usr_alice"),
      );
      expect(aliceDefault?.role).toBe("owner");
      expect(aliceDefault?.email).toBe("alice@example.com");

      // Create second workspace & verify slug conflict guard
      const teamWs = await kernel.workspaceAuth.createWorkspace({
        id: asWorkspaceId("ws_team"),
        slug: "acme-team",
        name: "Acme Team",
        ownerUserId: asUserId("usr_bob"),
      });
      expect(teamWs.name).toBe("Acme Team");

      await expectInkadeError(
        kernel.workspaceAuth.createWorkspace({
          slug: "acme-team",
          name: "Duplicate",
          ownerUserId: asUserId("usr_carol"),
        }),
        "CONFLICT",
      );

      // Rename workspace
      const renamed = await kernel.workspaceAuth.updateWorkspace(teamWs.id, { name: "Acme Product" });
      expect(renamed.name).toBe("Acme Product");

      // Add members with distinct roles & verify joined user metadata + role ordering
      await kernel.workspaceAuth.upsertWorkspaceMember(teamWs.id, asUserId("usr_carol"), "viewer");
      await kernel.workspaceAuth.upsertWorkspaceMember(teamWs.id, asUserId("usr_alice"), "editor");
      const members = await kernel.workspaceAuth.listWorkspaceMembers(teamWs.id);
      expect(members.map((m) => [m.userId, m.role, m.email, m.name])).toEqual([
        [asUserId("usr_bob"), "owner", "bob@example.com", "Bob"],
        [asUserId("usr_alice"), "editor", "alice@example.com", "Alice"],
        [asUserId("usr_carol"), "viewer", "carol@example.com", "Carol"],
      ]);

      // Update member role & verify owner counts
      const promoted = await kernel.workspaceAuth.updateWorkspaceMemberRole(
        teamWs.id,
        asUserId("usr_alice"),
        "admin",
      );
      expect(promoted.role).toBe("admin");
      expect(await kernel.workspaceAuth.countWorkspaceOwners(teamWs.id)).toBe(1);
      expect(await kernel.workspaceAuth.countRealWorkspaceMembers(teamWs.id)).toBe(3);

      // Multi-workspace listing for Alice orders owned workspaces first with exact memberCount
      const aliceWorkspaces = await kernel.workspaceAuth.listWorkspacesForUser(asUserId("usr_alice"));
      expect(aliceWorkspaces).toHaveLength(2);
      expect(aliceWorkspaces[0]?.workspaceId).toBe(DEFAULT_WORKSPACE_ID);
      expect(aliceWorkspaces[0]?.role).toBe("owner");
      expect(aliceWorkspaces[0]?.memberCount).toBe(1);
      expect(aliceWorkspaces[1]?.workspaceId).toBe(teamWs.id);
      expect(aliceWorkspaces[1]?.role).toBe("admin");
      expect(aliceWorkspaces[1]?.memberCount).toBe(3);

      // Remove Carol
      await kernel.workspaceAuth.removeWorkspaceMember(teamWs.id, asUserId("usr_carol"));
      expect(await kernel.workspaceAuth.getWorkspaceMembership(teamWs.id, asUserId("usr_carol"))).toBeNull();
      await expectInkadeError(
        kernel.workspaceAuth.removeWorkspaceMember(teamWs.id, asUserId("usr_carol")),
        "NOT_FOUND",
      );

      // Cascade delete removes members, invitations, spaces, docs, and search_fts rows
      const teamSpace = await kernel.workspaceAuth.createSpace(teamWs.id, { name: "Docs", slug: "docs" });
      await kernel.proseTree.createDocument(teamWs.id, {
        spaceId: teamSpace.id,
        kind: "article",
        title: "Cascade Target",
        contentMarkdown: "Cascade verification body",
      });
      await kernel.workspaceAuth.createWorkspaceInvitation({
        workspaceId: teamWs.id,
        email: "dave@example.com",
        role: "editor",
        tokenHash: "hash_cascade_1",
        tokenPrefix: "winv_cas",
        invitedByUserId: asUserId("usr_bob"),
        expiresAt: "2027-01-01T00:00:00.000Z",
      });

      await kernel.workspaceAuth.deleteWorkspace(teamWs.id);
      expect(await kernel.workspaceAuth.getWorkspaceById(teamWs.id)).toBeNull();
      expect(await kernel.workspaceAuth.listWorkspaceMembers(teamWs.id)).toEqual([]);
      expect(await kernel.workspaceAuth.listWorkspaceInvitations(teamWs.id)).toEqual([]);
      const ftsCount = sqlite
        .query<{ count: number }, [string]>(
          "SELECT COUNT(*) AS count FROM search_fts WHERE workspace_id = ?",
        )
        .get(teamWs.id)?.count;
      expect(ftsCount).toBe(0);
    });
  });

  test("enforces atomic single-use anti-replay invitation acceptance, expiration, revocation, and no owner demotion", async () => {
    await withTestDb(async ({ db, kernel }) => {
      insertTestUser(db, { id: "usr_owner", name: "Owner", email: "owner@example.com" });
      insertTestUser(db, { id: "usr_invitee_1", name: "Invitee 1", email: "one@example.com" });
      insertTestUser(db, { id: "usr_invitee_2", name: "Invitee 2", email: "two@example.com" });

      const ws = await kernel.workspaceAuth.createWorkspace({
        id: asWorkspaceId("ws_inv"),
        slug: "invite-ws",
        name: "Invite WS",
        ownerUserId: asUserId("usr_owner"),
      });

      const inv = await kernel.workspaceAuth.createWorkspaceInvitation({
        workspaceId: ws.id,
        email: "one@example.com",
        role: "editor",
        tokenHash: "sha256_token_race",
        tokenPrefix: "ink_inv_race",
        invitedByUserId: asUserId("usr_owner"),
        expiresAt: "2026-12-20T00:00:00.000Z",
      });
      expect(inv.id.startsWith("winv_")).toBe(true);
      expect((await kernel.workspaceAuth.findWorkspaceInvitationByHash("sha256_token_race"))?.id).toBe(
        inv.id,
      );

      // Concurrent double-accept race: strictly one winner, loser gets null and is NOT added to workspace_members
      const now = "2026-12-08T12:00:00.000Z";
      const [r1, r2] = await Promise.all([
        kernel.workspaceAuth.acceptWorkspaceInvitation(inv.id, asUserId("usr_invitee_1"), now),
        kernel.workspaceAuth.acceptWorkspaceInvitation(inv.id, asUserId("usr_invitee_2"), now),
      ]);
      const winners = [r1, r2].filter((r) => r !== null);
      expect(winners).toHaveLength(1);
      const winnerUserId = winners[0]!.acceptedByUserId!;
      const loserUserId =
        winnerUserId === asUserId("usr_invitee_1")
          ? asUserId("usr_invitee_2")
          : asUserId("usr_invitee_1");
      expect((await kernel.workspaceAuth.getWorkspaceMembership(ws.id, winnerUserId))?.role).toBe(
        "editor",
      );
      expect(await kernel.workspaceAuth.getWorkspaceMembership(ws.id, loserUserId)).toBeNull();

      // Revoking an already accepted invitation must fail with CONFLICT
      await expectInkadeError(
        kernel.workspaceAuth.revokeWorkspaceInvitation(ws.id, inv.id, now),
        "CONFLICT",
      );

      // Expired invitation cannot be accepted
      const expiredInv = await kernel.workspaceAuth.createWorkspaceInvitation({
        workspaceId: ws.id,
        email: "late@example.com",
        role: "viewer",
        tokenHash: "sha256_expired",
        tokenPrefix: "ink_inv_exp",
        invitedByUserId: asUserId("usr_owner"),
        expiresAt: "2026-12-07T00:00:00.000Z",
      });
      expect(
        await kernel.workspaceAuth.acceptWorkspaceInvitation(
          expiredInv.id,
          asUserId("usr_invitee_2"),
          now,
        ),
      ).toBeNull();

      // Revoked invitation cannot be accepted
      const revocableInv = await kernel.workspaceAuth.createWorkspaceInvitation({
        workspaceId: ws.id,
        email: "revoked@example.com",
        role: "editor",
        tokenHash: "sha256_revoked",
        tokenPrefix: "ink_inv_rev",
        invitedByUserId: asUserId("usr_owner"),
        expiresAt: "2026-12-20T00:00:00.000Z",
      });
      const revoked = await kernel.workspaceAuth.revokeWorkspaceInvitation(ws.id, revocableInv.id, now);
      expect(revoked.revokedAt).toBe(now);
      expect(
        await kernel.workspaceAuth.acceptWorkspaceInvitation(
          revocableInv.id,
          asUserId("usr_invitee_2"),
          now,
        ),
      ).toBeNull();

      // Owner accepting a viewer invite must NOT be demoted
      const ownerInvite = await kernel.workspaceAuth.createWorkspaceInvitation({
        workspaceId: ws.id,
        email: "owner@example.com",
        role: "viewer",
        tokenHash: "sha256_owner_nodemote",
        tokenPrefix: "ink_inv_own",
        invitedByUserId: asUserId("usr_owner"),
        expiresAt: "2026-12-20T00:00:00.000Z",
      });
      const acceptedByOwner = await kernel.workspaceAuth.acceptWorkspaceInvitation(
        ownerInvite.id,
        asUserId("usr_owner"),
        now,
      );
      expect(acceptedByOwner?.acceptedByUserId).toBe(asUserId("usr_owner"));
      expect((await kernel.workspaceAuth.getWorkspaceMembership(ws.id, asUserId("usr_owner")))?.role).toBe(
        "owner",
      );
    });
  });

  test("lists and revokes user sessions strictly scoped to the owning userId", async () => {
    const bundle = createSqliteDatabase(":memory:", { useInlineMigrations: true });
    
    try {
      const kernel = createInkadeDbKernel(bundle.sqlite, bundle.db);
      insertTestUser(bundle.db, { id: "usr_a", name: "User A", email: "a@example.com" });
      insertTestUser(bundle.db, { id: "usr_b", name: "User B", email: "b@example.com" });

      bundle.db
        .insert(sessions)
        .values([
          {
            id: "ses_a_old",
            token: "tok_a_1",
            userId: "usr_a",
            ipAddress: "10.0.0.1",
            userAgent: "Desktop/1.0",
            createdAt: new Date("2026-12-01T00:00:00.000Z"),
            updatedAt: new Date("2026-12-05T00:00:00.000Z"),
            expiresAt: new Date("2027-01-01T00:00:00.000Z"),
          },
          {
            id: "ses_a_curr",
            token: "tok_a_2",
            userId: "usr_a",
            ipAddress: "10.0.0.2",
            userAgent: "Mobile/2.0",
            createdAt: new Date("2026-12-06T00:00:00.000Z"),
            updatedAt: new Date("2026-12-08T00:00:00.000Z"),
            expiresAt: new Date("2027-01-08T00:00:00.000Z"),
          },
          {
            id: "ses_b_only",
            token: "tok_b_1",
            userId: "usr_b",
            ipAddress: "10.0.0.3",
            userAgent: "Browser/3.0",
            createdAt: new Date("2026-12-07T00:00:00.000Z"),
            updatedAt: new Date("2026-12-07T00:00:00.000Z"),
            expiresAt: new Date("2027-01-07T00:00:00.000Z"),
          },
        ])
        .run();

      const aSessions = await kernel.workspaceAuth.listUserSessions(asUserId("usr_a"), "ses_a_curr");
      expect(aSessions.map((s) => [s.id, s.isCurrent])).toEqual([
        ["ses_a_curr", true],
        ["ses_a_old", false],
      ]);
      expect(aSessions[0]?.ipAddress).toBe("10.0.0.2");
      expect(aSessions[0]?.userAgent).toBe("Mobile/2.0");

      // Cross-user revocation MUST fail closed (returns false and leaves B's session intact)
      expect(await kernel.workspaceAuth.revokeUserSession(asUserId("usr_a"), "ses_b_only")).toBe(false);
      expect(await kernel.workspaceAuth.listUserSessions(asUserId("usr_b"))).toHaveLength(1);

      // Own-session revocation succeeds once, idempotently false on repeat
      expect(await kernel.workspaceAuth.revokeUserSession(asUserId("usr_a"), "ses_a_old")).toBe(true);
      expect(await kernel.workspaceAuth.revokeUserSession(asUserId("usr_a"), "ses_a_old")).toBe(false);
      expect(
        (await kernel.workspaceAuth.listUserSessions(asUserId("usr_a"), "ses_a_curr")).map((s) => s.id),
      ).toEqual(["ses_a_curr"]);
    } finally {
      bundle.sqlite.close();
    }
  });
});
