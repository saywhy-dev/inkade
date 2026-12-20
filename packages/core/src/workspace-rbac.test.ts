import { describe, expect, test } from "bun:test";
import fc from "fast-check";
import { InkadeError } from "./errors.ts";
import { asSpaceId, asUserId, asWorkspaceId } from "./ids.ts";
import {
  ADMIN_USER_SCOPE,
  assertWorkspaceRole,
  evaluateScopeAccess,
  intersectTokenScopes,
  PERMISSION_RANK,
  resolveScopeForWorkspaceRole,
  summarizeEffectiveScope,
  WORKSPACE_ROLE_RANK,
} from "./scope.ts";
import {
  changePasswordInputSchema,
  createWorkspaceInvitationInputSchema,
  createWorkspaceRequestSchema,
  SCOPE_ACTIONS,
  updateWorkspaceMemberRoleInputSchema,
  updateWorkspaceRequestSchema,
  WORKSPACE_INVITATION_STATUSES,
  WORKSPACE_ROLES,
  workspaceInvitationStatusSchema,
  workspaceRoleSchema,
  type ScopeAction,
  type Space,
  type WhoAmIResponse,
  type WorkspaceRole,
} from "./types/index.ts";

const TEST_SPACES: readonly Pick<Space, "id" | "parentId">[] = [
  { id: asSpaceId("spc_root"), parentId: null },
  { id: asSpaceId("spc_child"), parentId: asSpaceId("spc_root") },
];

describe("Workspace RBAC domain model & scope mapping", () => {
  test("WORKSPACE_ROLE_RANK defines a strict total order viewer < editor < admin < owner", () => {
    expect(WORKSPACE_ROLES.values).toEqual(["owner", "admin", "editor", "viewer"]);
    expect(WORKSPACE_ROLE_RANK.viewer).toBeLessThan(WORKSPACE_ROLE_RANK.editor);
    expect(WORKSPACE_ROLE_RANK.editor).toBeLessThan(WORKSPACE_ROLE_RANK.admin);
    expect(WORKSPACE_ROLE_RANK.admin).toBeLessThan(WORKSPACE_ROLE_RANK.owner);

    for (const role of WORKSPACE_ROLES.values) {
      expect(workspaceRoleSchema.parse(role)).toBe(role);
    }
    expect(workspaceRoleSchema.safeParse("superadmin").success).toBe(false);
    expect(workspaceRoleSchema.safeParse("").success).toBe(false);

    for (const status of WORKSPACE_INVITATION_STATUSES.values) {
      expect(workspaceInvitationStatusSchema.parse(status)).toBe(status);
    }
    expect(workspaceInvitationStatusSchema.safeParse("unknown").success).toBe(false);
  });

  test("resolveScopeForWorkspaceRole maps every role to exact fail-closed TokenScope boundaries", () => {
    expect(resolveScopeForWorkspaceRole("owner")).toEqual(ADMIN_USER_SCOPE);
    expect(resolveScopeForWorkspaceRole("admin")).toEqual(ADMIN_USER_SCOPE);

    const editorScope = resolveScopeForWorkspaceRole("editor");
    expect(editorScope).toEqual({
      permission: "write",
      spaceIds: "*",
      includeDescendants: true,
      denyHardDelete: true,
      allowGovernanceMutation: false,
    });

    const viewerScope = resolveScopeForWorkspaceRole("viewer");
    expect(viewerScope).toEqual({
      permission: "read",
      spaceIds: "*",
      includeDescendants: true,
      denyHardDelete: true,
      allowGovernanceMutation: false,
    });

    const target = { spaceId: asSpaceId("spc_child"), entityType: "document" as const };
    expect(evaluateScopeAccess(editorScope, "read", target, TEST_SPACES).allowed).toBe(true);
    expect(evaluateScopeAccess(editorScope, "write", target, TEST_SPACES).allowed).toBe(true);
    expect(evaluateScopeAccess(editorScope, "soft_delete", target, TEST_SPACES).allowed).toBe(true);
    expect(evaluateScopeAccess(editorScope, "hard_delete", target, TEST_SPACES).allowed).toBe(false);
    expect(evaluateScopeAccess(editorScope, "admin", target, TEST_SPACES).allowed).toBe(false);

    expect(evaluateScopeAccess(viewerScope, "read", target, TEST_SPACES).allowed).toBe(true);
    expect(evaluateScopeAccess(viewerScope, "append", target, TEST_SPACES).allowed).toBe(false);
    expect(evaluateScopeAccess(viewerScope, "write", target, TEST_SPACES).allowed).toBe(false);
    expect(evaluateScopeAccess(viewerScope, "soft_delete", target, TEST_SPACES).allowed).toBe(false);
    expect(evaluateScopeAccess(viewerScope, "hard_delete", target, TEST_SPACES).allowed).toBe(false);
    expect(evaluateScopeAccess(viewerScope, "admin", target, TEST_SPACES).allowed).toBe(false);
  });

  test("assertWorkspaceRole enforces all 16 (role, minRole) pairs and throws FORBIDDEN on privilege escalation", () => {
    for (const role of WORKSPACE_ROLES.values) {
      for (const minRole of WORKSPACE_ROLES.values) {
        const shouldAllow = WORKSPACE_ROLE_RANK[role] >= WORKSPACE_ROLE_RANK[minRole];
        if (shouldAllow) {
          expect(() => assertWorkspaceRole(role, minRole, "workspace.manage")).not.toThrow();
        } else {
          let caught: unknown = null;
          try {
            assertWorkspaceRole(role, minRole, "workspace.manage");
          } catch (err) {
            caught = err;
          }
          expect(caught).toBeInstanceOf(InkadeError);
          const inkadeErr = caught as InkadeError;
          expect(inkadeErr.code).toBe("FORBIDDEN");
          expect(inkadeErr.message).toContain(role);
          expect(inkadeErr.message).toContain(minRole);
          expect(inkadeErr.message).toContain("workspace.manage");
        }
      }
    }
  });

  test("property: higher workspace roles monotonically subsume lower role permissions and scope intersections stay bounded", () => {
    const arbRole = fc.constantFrom<WorkspaceRole>(...WORKSPACE_ROLES.values);
    const arbAction = fc.constantFrom<ScopeAction>(...SCOPE_ACTIONS.values);

    fc.assert(
      fc.property(arbRole, arbRole, arbAction, (lowRole, highRole, action) => {
        if (WORKSPACE_ROLE_RANK[lowRole] > WORKSPACE_ROLE_RANK[highRole]) {
          return;
        }
        const lowScope = resolveScopeForWorkspaceRole(lowRole);
        const highScope = resolveScopeForWorkspaceRole(highRole);

        expect(PERMISSION_RANK[lowScope.permission]).toBeLessThanOrEqual(
          PERMISSION_RANK[highScope.permission],
        );

        const target = { spaceId: asSpaceId("spc_root"), entityType: "outline_node" as const };
        const lowAllowed = evaluateScopeAccess(lowScope, action, target, TEST_SPACES).allowed;
        const highAllowed = evaluateScopeAccess(highScope, action, target, TEST_SPACES).allowed;
        if (lowAllowed) {
          expect(highAllowed).toBe(true);
        }

        const intersected = intersectTokenScopes(lowScope, highScope, TEST_SPACES);
        expect(PERMISSION_RANK[intersected.permission]).toBe(PERMISSION_RANK[lowScope.permission]);
        if (lowScope.denyHardDelete) {
          expect(intersected.denyHardDelete).toBe(true);
        }
      }),
      { seed: 73, numRuns: 100 },
    );
  });

  test("WhoAmIResponse remains backward compatible and accepts optional multi-workspace fields", () => {
    const legacy: WhoAmIResponse = {
      workspaceId: asWorkspaceId("ws_default"),
      principalKind: "user",
      tokenId: null,
      tokenName: "Owner Session",
      userId: asUserId("usr_1"),
      scope: ADMIN_USER_SCOPE,
      visibleSpaces: [],
      effectiveSummary: summarizeEffectiveScope(ADMIN_USER_SCOPE, TEST_SPACES),
    };
    expect(legacy.workspaceRole).toBeUndefined();
    expect(legacy.workspaces).toBeUndefined();

    const multiTenant: WhoAmIResponse = {
      ...legacy,
      workspaceRole: "editor",
      workspaces: [
        {
          workspaceId: asWorkspaceId("ws_team"),
          slug: "team",
          name: "Team Hub",
          role: "editor",
          ownerUserId: asUserId("usr_owner"),
          memberCount: 3,
          createdAt: "2026-12-08T00:00:00.000Z",
        },
      ],
    };
    expect(multiTenant.workspaceRole).toBe("editor");
    expect(multiTenant.workspaces).toHaveLength(1);
  });

  test("SaaS boundary Zod input schemas validate and reject edge inputs cleanly", () => {
    expect(createWorkspaceRequestSchema.parse({ name: "  Product Team  " })).toEqual({
      name: "Product Team",
    });
    expect(createWorkspaceRequestSchema.safeParse({ name: "   " }).success).toBe(false);

    expect(updateWorkspaceRequestSchema.parse({ name: "Renamed" })).toEqual({ name: "Renamed" });
    expect(updateWorkspaceMemberRoleInputSchema.parse({ role: "admin" })).toEqual({
      role: "admin",
    });

    const inv = createWorkspaceInvitationInputSchema.parse({ email: "alice@example.com" });
    expect(inv).toEqual({ email: "alice@example.com", role: "editor" });
    expect(createWorkspaceInvitationInputSchema.safeParse({ email: "not-an-email" }).success).toBe(
      false,
    );
    expect(
      createWorkspaceInvitationInputSchema.safeParse({
        email: "alice@example.com",
        expiresInDays: 99,
      }).success,
    ).toBe(false);

    expect(
      changePasswordInputSchema.safeParse({
        currentPassword: "old",
        newPassword: "short",
      }).success,
    ).toBe(false);
    expect(
      changePasswordInputSchema.parse({
        currentPassword: "old-password",
        newPassword: "new-secure-password",
      }).newPassword,
    ).toBe("new-secure-password");
  });
});
