import { describe, expect, test } from "bun:test";
import { asSpaceId, asUserId, asWorkspaceId } from "./ids.ts";
import { ADMIN_USER_SCOPE, resolveScopeForWorkspaceRole } from "./scope.ts";
import { resolveSessionCapabilities } from "./session-capabilities.ts";
import type { TokenScope } from "./types/scope.ts";
import type { WorkspaceMembershipSummary } from "./types/workspace-saas.ts";

const WS_ID = asWorkspaceId("ws_cap_test");
const SPACE_A = asSpaceId("spc_a");
const SPACE_B = asSpaceId("spc_b");

function membership(workspaceId: typeof WS_ID, role: WorkspaceMembershipSummary["role"]): WorkspaceMembershipSummary {
  return {
    workspaceId,
    slug: "cap-test",
    name: "Cap Test",
    role,
    ownerUserId: asUserId("usr_owner"),
    memberCount: 1,
    createdAt: "2026-01-01T00:00:00.000Z",
  };
}

function tokenScope(overrides: Partial<TokenScope> = {}): TokenScope {
  return {
    permission: "write",
    spaceIds: "*",
    includeDescendants: true,
    denyHardDelete: true,
    ...overrides,
  };
}

describe("resolveSessionCapabilities", () => {
  test("human workspace roles map to user-only management and write gates", () => {
    const owner = resolveSessionCapabilities({
      principalKind: "user",
      workspaceId: WS_ID,
      workspaceRole: "owner",
      scope: resolveScopeForWorkspaceRole("owner"),
      workspaces: [membership(WS_ID, "owner"), membership(asWorkspaceId("ws_other"), "owner")],
    });
    expect(owner.isUserPrincipal).toBe(true);
    expect(owner.isTokenPrincipal).toBe(false);
    expect(owner.workspaceRole).toBe("owner");
    expect(owner.effectiveWorkspaceRole).toBe("owner");
    expect(owner.isWorkspaceOwner).toBe(true);
    expect(owner.canManageWorkspaceAsUser).toBe(true);
    expect(owner.canManageMembers).toBe(true);
    expect(owner.canManageInvitations).toBe(true);
    expect(owner.canDeleteWorkspace).toBe(true);
    expect(owner.canCreateWorkspace).toBe(true);
    expect(owner.canAdminTokens).toBe(true);
    expect(owner.canWriteContent).toBe(true);
    expect(owner.isOperatorReadOnly).toBe(false);
    expect(owner.tokenPermission).toBeNull();
    expect(owner.denyHardDelete).toBe(false);
    expect(owner.canHardDelete).toBe(true);

    const singleWorkspaceOwner = resolveSessionCapabilities({
      principalKind: "user",
      workspaceId: WS_ID,
      workspaceRole: "owner",
      scope: resolveScopeForWorkspaceRole("owner"),
      workspaces: [membership(WS_ID, "owner")],
    });
    expect(singleWorkspaceOwner.canDeleteWorkspace).toBe(false);

    const admin = resolveSessionCapabilities({
      principalKind: "user",
      workspaceId: WS_ID,
      workspaceRole: "admin",
      scope: resolveScopeForWorkspaceRole("admin"),
    });
    expect(admin.isWorkspaceAdmin).toBe(true);
    expect(admin.isWorkspaceOwner).toBe(false);
    expect(admin.canManageWorkspaceAsUser).toBe(true);
    expect(admin.canDeleteWorkspace).toBe(false);

    const editor = resolveSessionCapabilities({
      principalKind: "user",
      workspaceId: WS_ID,
      workspaceRole: "editor",
      scope: resolveScopeForWorkspaceRole("editor"),
    });
    expect(editor.isUserPrincipal).toBe(true);
    expect(editor.workspaceRole).toBe("editor");
    expect(editor.canManageWorkspaceAsUser).toBe(false);
    expect(editor.canAdminTokens).toBe(false);
    expect(editor.canWriteContent).toBe(true);
    expect(editor.isOperatorReadOnly).toBe(false);

    const viewer = resolveSessionCapabilities({
      principalKind: "user",
      workspaceId: WS_ID,
      workspaceRole: "viewer",
      scope: resolveScopeForWorkspaceRole("viewer"),
    });
    expect(viewer.isUserPrincipal).toBe(true);
    expect(viewer.canWriteContent).toBe(false);
    expect(viewer.canAppendContent).toBe(false);
    expect(viewer.isOperatorReadOnly).toBe(true);
    expect(viewer.isAdminPrincipal).toBe(false);
  });

  test("API token admin is never promoted to workspace owner or user-only manager", () => {
    const tokenAdmin = resolveSessionCapabilities({
      principalKind: "token",
      workspaceId: WS_ID,
      // Even if a stale/malicious payload carries a workspaceRole, tokens must ignore it.
      workspaceRole: "owner",
      scope: tokenScope({
        permission: "admin",
        allowGovernanceMutation: true,
        denyHardDelete: false,
      }),
      workspaces: [membership(WS_ID, "owner"), membership(asWorkspaceId("ws_other"), "owner")],
    });
    expect(tokenAdmin.isTokenPrincipal).toBe(true);
    expect(tokenAdmin.isUserPrincipal).toBe(false);
    expect(tokenAdmin.workspaceRole).toBeNull();
    expect(tokenAdmin.effectiveWorkspaceRole).toBe("viewer");
    expect(tokenAdmin.isWorkspaceOwner).toBe(false);
    expect(tokenAdmin.isWorkspaceAdmin).toBe(false);
    expect(tokenAdmin.canManageWorkspaceAsUser).toBe(false);
    expect(tokenAdmin.canRenameWorkspace).toBe(false);
    expect(tokenAdmin.canManageMembers).toBe(false);
    expect(tokenAdmin.canManageInvitations).toBe(false);
    expect(tokenAdmin.canCreateWorkspace).toBe(false);
    expect(tokenAdmin.canDeleteWorkspace).toBe(false);
    expect(tokenAdmin.tokenPermission).toBe("admin");
    expect(tokenAdmin.isAdminPrincipal).toBe(true);
    expect(tokenAdmin.canAdminTokens).toBe(true);
    expect(tokenAdmin.canWriteContent).toBe(true);
    expect(tokenAdmin.isOperatorReadOnly).toBe(false);
  });

  test("token admin without governance or with restricted scope cannot administer tokens", () => {
    const noGovernance = resolveSessionCapabilities({
      principalKind: "token",
      scope: tokenScope({ permission: "admin", allowGovernanceMutation: false }),
    });
    expect(noGovernance.isAdminPrincipal).toBe(true);
    expect(noGovernance.canAdminTokens).toBe(false);

    const restrictedSpaces = resolveSessionCapabilities({
      principalKind: "token",
      scope: tokenScope({
        permission: "admin",
        spaceIds: [SPACE_A],
        allowGovernanceMutation: true,
      }),
    });
    expect(restrictedSpaces.allSpaces).toBe(false);
    expect(restrictedSpaces.allowedSpaceCount).toBe(1);
    expect(restrictedSpaces.isUnrestrictedAdmin).toBe(false);
    expect(restrictedSpaces.canAdminTokens).toBe(false);

    const restrictedTypes = resolveSessionCapabilities({
      principalKind: "token",
      scope: tokenScope({
        permission: "admin",
        allowGovernanceMutation: true,
        allowedEntityTypes: ["document"],
        allowedTrustTiers: ["owner_authored"],
        tagAllowlist: ["public/*"],
      }),
    });
    expect(restrictedTypes.isUnrestrictedAdmin).toBe(false);
    expect(restrictedTypes.canAdminTokens).toBe(false);
    expect(restrictedTypes.allowedEntityTypes).toEqual(["document"]);
    expect(restrictedTypes.allowedTrustTiers).toEqual(["owner_authored"]);
  });

  test("read/append tokens and viewer users stay strictly read-only; empty or missing scopes fail closed", () => {
    for (const permission of ["read", "append"] as const) {
      const caps = resolveSessionCapabilities({
        principalKind: "token",
        scope: tokenScope({ permission }),
      });
      expect(caps.tokenPermission).toBe(permission);
      expect(caps.canWriteContent).toBe(false);
      expect(caps.canAppendContent).toBe(permission === "append");
      expect(caps.isOperatorReadOnly).toBe(true);
      expect(caps.canAdminTokens).toBe(false);
    }

    const writeToken = resolveSessionCapabilities({
      principalKind: "token",
      scope: tokenScope({
        permission: "write",
        spaceIds: [SPACE_A, SPACE_B],
        denyHardDelete: true,
        allowedEntityTypes: ["task"],
      }),
    });
    expect(writeToken.canWriteContent).toBe(true);
    expect(writeToken.isOperatorReadOnly).toBe(false);
    expect(writeToken.allowedSpaceCount).toBe(2);
    expect(writeToken.allSpaces).toBe(false);
    expect(writeToken.allowedEntityTypes).toEqual(["task"]);
    expect(writeToken.denyHardDelete).toBe(true);
    expect(writeToken.canHardDelete).toBe(false);

    const emptyScopeToken = resolveSessionCapabilities({
      principalKind: "token",
      scope: tokenScope({ permission: "admin", spaceIds: [] }),
    });
    expect(emptyScopeToken.canReadContent).toBe(false);
    expect(emptyScopeToken.canWriteContent).toBe(false);
    expect(emptyScopeToken.isOperatorReadOnly).toBe(true);

    const missing = resolveSessionCapabilities(null);
    expect(missing.principalKind).toBeNull();
    expect(missing.isUserPrincipal).toBe(false);
    expect(missing.isTokenPrincipal).toBe(false);
    expect(missing.workspaceRole).toBeNull();
    expect(missing.isOperatorReadOnly).toBe(true);
    expect(missing.canWriteContent).toBe(false);
    expect(missing.canAdminTokens).toBe(false);
    expect(missing.canManageWorkspaceAsUser).toBe(false);
    expect(missing.denyHardDelete).toBe(true);

    const missingUser = resolveSessionCapabilities({
      principalKind: "user",
      workspaceId: WS_ID,
      workspaces: [membership(WS_ID, "viewer")],
    });
    expect(missingUser.workspaceRole).toBe("viewer");
    expect(missingUser.isOperatorReadOnly).toBe(true);
    expect(missingUser.canAdminTokens).toBe(false);
  });

  test("effectiveSummary input matches raw TokenScope and ADMIN_USER_SCOPE stays consistent", () => {
    const fromSummary = resolveSessionCapabilities({
      principalKind: "token",
      effectiveSummary: {
        permission: ADMIN_USER_SCOPE.permission,
        allowedSpaceIds: "*",
        includeDescendants: true,
        tagAllowlist: null,
        allowedEntityTypes: null,
        allowedTrustTiers: null,
        denyHardDelete: false,
        allowGovernanceMutation: true,
      },
    });
    const fromScope = resolveSessionCapabilities({
      principalKind: "token",
      scope: ADMIN_USER_SCOPE,
    });
    expect(fromSummary).toEqual(fromScope);
    expect(fromSummary.canAdminTokens).toBe(true);
    expect(fromSummary.isWorkspaceOwner).toBe(false);
  });
});
