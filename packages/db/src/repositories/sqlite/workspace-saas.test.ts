import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { asUserId, asWorkspaceId, InkadeError } from "@inkade/core";
import {
  createSqliteDatabase,
  createSqliteRepositories,
  DEFAULT_LOCAL_OWNER_ID,
  DEFAULT_WORKSPACE_ID,
  INLINE_MIGRATION_JOURNAL,
  INLINE_MIGRATIONS,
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

describe("0006_multi_workspace_saas migration, WorkspaceRepo SaaS RBAC, invitations & sessions", () => {
  test("migrating a pre-0006 database idempotently backfills existing workspace owners into workspace_members", () => {
    const dir = mkdtempSync(join(tmpdir(), "inkade-0006-backfill-"));
    try {
      const legacyDir = join(dir, "pre-0006");
      mkdirSync(join(legacyDir, "meta"), { recursive: true });
      const preSaasEntries = INLINE_MIGRATIONS.slice(0, 6);
      for (const m of preSaasEntries) {
        writeFileSync(join(legacyDir, `${m.tag}.sql`), m.sql, "utf8");
      }
      writeFileSync(
        join(legacyDir, "meta/_journal.json"),
        JSON.stringify({
          ...INLINE_MIGRATION_JOURNAL,
          entries: INLINE_MIGRATION_JOURNAL.entries.slice(0, 6),
        }),
        "utf8",
      );

      const dbPath = join(dir, "inkade.db");
      const legacy = createSqliteDatabase(dbPath, { migrationsFolder: legacyDir });
      legacy.sqlite.exec(`
        INSERT INTO workspaces (id, slug, name, owner_user_id, created_at, updated_at) VALUES
          ('ws_alpha', 'alpha', 'Alpha Hub', 'usr_alice', '2026-11-01T00:00:00.000Z', '2026-11-01T00:00:00.000Z'),
          ('ws_empty_owner', 'orphan', 'Orphan WS', '', '2026-11-02T00:00:00.000Z', '2026-11-02T00:00:00.000Z');
      `);
      legacy.sqlite.close();

      const upgraded = createSqliteDatabase(dbPath, { useInlineMigrations: true });
      try {
        const rows = upgraded.sqlite
          .query<{ workspace_id: string; user_id: string; role: string }, []>(
            "SELECT workspace_id, user_id, role FROM workspace_members ORDER BY workspace_id ASC",
          )
          .all();
        expect(rows).toEqual([
          { workspace_id: "ws_alpha", user_id: "usr_alice", role: "owner" },
        ]);
      } finally {
        upgraded.sqlite.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("supports workspace CRUD, member RBAC CRUD, multi-workspace user listing, and owner claiming", async () => {
    await withTestDb(async ({ db, sqlite, repos }) => {
      insertTestUser(db, { id: "usr_alice", name: "Alice", email: "alice@example.com" });
      insertTestUser(db, { id: "usr_bob", name: "Bob", email: "bob@example.com" });
      insertTestUser(db, { id: "usr_carol", name: "Carol", email: "carol@example.com" });

      // Seeded default workspace starts with synthetic local owner (0 real members)
      expect(await repos.workspace.countWorkspaceOwners(DEFAULT_WORKSPACE_ID)).toBe(1);
      expect(await repos.workspace.countRealWorkspaceMembers(DEFAULT_WORKSPACE_ID)).toBe(0);

      // Re-running seedDefaultWorkspace is idempotent
      await seedDefaultWorkspace(repos, { dailyDate: "2026-12-08" });
      expect(await repos.workspace.countWorkspaceOwners(DEFAULT_WORKSPACE_ID)).toBe(1);

      // Claiming default workspace replaces usr_local_owner with real owner
      await repos.workspace.claimWorkspaceOwnerIfUnset(DEFAULT_WORKSPACE_ID, asUserId("usr_alice"));
      expect(await repos.workspace.countRealWorkspaceMembers(DEFAULT_WORKSPACE_ID)).toBe(1);
      expect(
        await repos.workspace.getWorkspaceMembership(DEFAULT_WORKSPACE_ID, DEFAULT_LOCAL_OWNER_ID),
      ).toBeNull();
      const aliceDefault = await repos.workspace.getWorkspaceMembership(
        DEFAULT_WORKSPACE_ID,
        asUserId("usr_alice"),
      );
      expect(aliceDefault?.role).toBe("owner");
      expect(aliceDefault?.email).toBe("alice@example.com");

      // Create second workspace & verify slug conflict guard
      const teamWs = await repos.workspace.createWorkspace({
        id: asWorkspaceId("ws_team"),
        slug: "acme-team",
        name: "Acme Team",
        ownerUserId: asUserId("usr_bob"),
      });
      expect(teamWs.name).toBe("Acme Team");

      await expectInkadeError(
        repos.workspace.createWorkspace({
          slug: "acme-team",
          name: "Duplicate",
          ownerUserId: asUserId("usr_carol"),
        }),
        "CONFLICT",
      );

      // Rename workspace
      const renamed = await repos.workspace.updateWorkspace(teamWs.id, { name: "Acme Product" });
      expect(renamed.name).toBe("Acme Product");

      // Add members with distinct roles & verify joined user metadata + role ordering
      await repos.workspace.upsertWorkspaceMember(teamWs.id, asUserId("usr_carol"), "viewer");
      await repos.workspace.upsertWorkspaceMember(teamWs.id, asUserId("usr_alice"), "editor");
      const members = await repos.workspace.listWorkspaceMembers(teamWs.id);
      expect(members.map((m) => [m.userId, m.role, m.email, m.name])).toEqual([
        [asUserId("usr_bob"), "owner", "bob@example.com", "Bob"],
        [asUserId("usr_alice"), "editor", "alice@example.com", "Alice"],
        [asUserId("usr_carol"), "viewer", "carol@example.com", "Carol"],
      ]);

      // Update member role & verify owner counts
      const promoted = await repos.workspace.updateWorkspaceMemberRole(
        teamWs.id,
        asUserId("usr_alice"),
        "admin",
      );
      expect(promoted.role).toBe("admin");
      expect(await repos.workspace.countWorkspaceOwners(teamWs.id)).toBe(1);
      expect(await repos.workspace.countRealWorkspaceMembers(teamWs.id)).toBe(3);

      // Multi-workspace listing for Alice orders owned workspaces first with exact memberCount
      const aliceWorkspaces = await repos.workspace.listWorkspacesForUser(asUserId("usr_alice"));
      expect(aliceWorkspaces).toHaveLength(2);
      expect(aliceWorkspaces[0]?.workspaceId).toBe(DEFAULT_WORKSPACE_ID);
      expect(aliceWorkspaces[0]?.role).toBe("owner");
      expect(aliceWorkspaces[0]?.memberCount).toBe(1);
      expect(aliceWorkspaces[1]?.workspaceId).toBe(teamWs.id);
      expect(aliceWorkspaces[1]?.role).toBe("admin");
      expect(aliceWorkspaces[1]?.memberCount).toBe(3);

      // Remove Carol
      await repos.workspace.removeWorkspaceMember(teamWs.id, asUserId("usr_carol"));
      expect(await repos.workspace.getWorkspaceMembership(teamWs.id, asUserId("usr_carol"))).toBeNull();
      await expectInkadeError(
        repos.workspace.removeWorkspaceMember(teamWs.id, asUserId("usr_carol")),
        "NOT_FOUND",
      );

      // Cascade delete removes members, invitations, spaces, docs, and search_fts rows
      const teamSpace = await repos.space.createSpace(teamWs.id, { name: "Docs", slug: "docs" });
      await repos.document.createDocument(teamWs.id, {
        spaceId: teamSpace.id,
        kind: "article",
        title: "Cascade Target",
        contentMarkdown: "Cascade verification body",
      });
      await repos.workspace.createWorkspaceInvitation({
        workspaceId: teamWs.id,
        email: "dave@example.com",
        role: "editor",
        tokenHash: "hash_cascade_1",
        tokenPrefix: "winv_cas",
        invitedByUserId: asUserId("usr_bob"),
        expiresAt: "2027-01-01T00:00:00.000Z",
      });

      await repos.workspace.deleteWorkspace(teamWs.id);
      expect(await repos.workspace.getWorkspaceById(teamWs.id)).toBeNull();
      expect(await repos.workspace.listWorkspaceMembers(teamWs.id)).toEqual([]);
      expect(await repos.workspace.listWorkspaceInvitations(teamWs.id)).toEqual([]);
      const ftsCount = sqlite
        .query<{ count: number }, [string]>(
          "SELECT COUNT(*) AS count FROM search_fts WHERE workspace_id = ?",
        )
        .get(teamWs.id)?.count;
      expect(ftsCount).toBe(0);
    });
  });

  test("enforces atomic single-use anti-replay invitation acceptance, expiration, revocation, and no owner demotion", async () => {
    await withTestDb(async ({ db, repos }) => {
      insertTestUser(db, { id: "usr_owner", name: "Owner", email: "owner@example.com" });
      insertTestUser(db, { id: "usr_invitee_1", name: "Invitee 1", email: "one@example.com" });
      insertTestUser(db, { id: "usr_invitee_2", name: "Invitee 2", email: "two@example.com" });

      const ws = await repos.workspace.createWorkspace({
        id: asWorkspaceId("ws_inv"),
        slug: "invite-ws",
        name: "Invite WS",
        ownerUserId: asUserId("usr_owner"),
      });

      const inv = await repos.workspace.createWorkspaceInvitation({
        workspaceId: ws.id,
        email: "one@example.com",
        role: "editor",
        tokenHash: "sha256_token_race",
        tokenPrefix: "ink_inv_race",
        invitedByUserId: asUserId("usr_owner"),
        expiresAt: "2026-12-20T00:00:00.000Z",
      });
      expect(inv.id.startsWith("winv_")).toBe(true);
      expect((await repos.workspace.findWorkspaceInvitationByHash("sha256_token_race"))?.id).toBe(
        inv.id,
      );

      // Concurrent double-accept race: strictly one winner, loser gets null and is NOT added to workspace_members
      const now = "2026-12-08T12:00:00.000Z";
      const [r1, r2] = await Promise.all([
        repos.workspace.acceptWorkspaceInvitation(inv.id, asUserId("usr_invitee_1"), now),
        repos.workspace.acceptWorkspaceInvitation(inv.id, asUserId("usr_invitee_2"), now),
      ]);
      const winners = [r1, r2].filter((r) => r !== null);
      expect(winners).toHaveLength(1);
      const winnerUserId = winners[0]!.acceptedByUserId!;
      const loserUserId =
        winnerUserId === asUserId("usr_invitee_1")
          ? asUserId("usr_invitee_2")
          : asUserId("usr_invitee_1");
      expect((await repos.workspace.getWorkspaceMembership(ws.id, winnerUserId))?.role).toBe(
        "editor",
      );
      expect(await repos.workspace.getWorkspaceMembership(ws.id, loserUserId)).toBeNull();

      // Revoking an already accepted invitation must fail with CONFLICT
      await expectInkadeError(
        repos.workspace.revokeWorkspaceInvitation(ws.id, inv.id, now),
        "CONFLICT",
      );

      // Expired invitation cannot be accepted
      const expiredInv = await repos.workspace.createWorkspaceInvitation({
        workspaceId: ws.id,
        email: "late@example.com",
        role: "viewer",
        tokenHash: "sha256_expired",
        tokenPrefix: "ink_inv_exp",
        invitedByUserId: asUserId("usr_owner"),
        expiresAt: "2026-12-07T00:00:00.000Z",
      });
      expect(
        await repos.workspace.acceptWorkspaceInvitation(
          expiredInv.id,
          asUserId("usr_invitee_2"),
          now,
        ),
      ).toBeNull();

      // Revoked invitation cannot be accepted
      const revocableInv = await repos.workspace.createWorkspaceInvitation({
        workspaceId: ws.id,
        email: "revoked@example.com",
        role: "editor",
        tokenHash: "sha256_revoked",
        tokenPrefix: "ink_inv_rev",
        invitedByUserId: asUserId("usr_owner"),
        expiresAt: "2026-12-20T00:00:00.000Z",
      });
      const revoked = await repos.workspace.revokeWorkspaceInvitation(ws.id, revocableInv.id, now);
      expect(revoked.revokedAt).toBe(now);
      expect(
        await repos.workspace.acceptWorkspaceInvitation(
          revocableInv.id,
          asUserId("usr_invitee_2"),
          now,
        ),
      ).toBeNull();

      // Owner accepting a viewer invite must NOT be demoted
      const ownerInvite = await repos.workspace.createWorkspaceInvitation({
        workspaceId: ws.id,
        email: "owner@example.com",
        role: "viewer",
        tokenHash: "sha256_owner_nodemote",
        tokenPrefix: "ink_inv_own",
        invitedByUserId: asUserId("usr_owner"),
        expiresAt: "2026-12-20T00:00:00.000Z",
      });
      const acceptedByOwner = await repos.workspace.acceptWorkspaceInvitation(
        ownerInvite.id,
        asUserId("usr_owner"),
        now,
      );
      expect(acceptedByOwner?.acceptedByUserId).toBe(asUserId("usr_owner"));
      expect((await repos.workspace.getWorkspaceMembership(ws.id, asUserId("usr_owner")))?.role).toBe(
        "owner",
      );
    });
  });

  test("lists and revokes user sessions strictly scoped to the owning userId", async () => {
    const bundle = createSqliteDatabase(":memory:", { useInlineMigrations: true });
    try {
      const repos = createSqliteRepositories(bundle.sqlite, bundle.db);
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

      const aSessions = await repos.workspace.listUserSessions(asUserId("usr_a"), "ses_a_curr");
      expect(aSessions.map((s) => [s.id, s.isCurrent])).toEqual([
        ["ses_a_curr", true],
        ["ses_a_old", false],
      ]);
      expect(aSessions[0]?.ipAddress).toBe("10.0.0.2");
      expect(aSessions[0]?.userAgent).toBe("Mobile/2.0");

      // Cross-user revocation MUST fail closed (returns false and leaves B's session intact)
      expect(await repos.workspace.revokeUserSession(asUserId("usr_a"), "ses_b_only")).toBe(false);
      expect(await repos.workspace.listUserSessions(asUserId("usr_b"))).toHaveLength(1);

      // Own-session revocation succeeds once, idempotently false on repeat
      expect(await repos.workspace.revokeUserSession(asUserId("usr_a"), "ses_a_old")).toBe(true);
      expect(await repos.workspace.revokeUserSession(asUserId("usr_a"), "ses_a_old")).toBe(false);
      expect(
        (await repos.workspace.listUserSessions(asUserId("usr_a"), "ses_a_curr")).map((s) => s.id),
      ).toEqual(["ses_a_curr"]);
    } finally {
      bundle.sqlite.close();
    }
  });
});
