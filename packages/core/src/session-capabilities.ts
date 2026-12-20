import { hasEmptyScopeAllowlist } from "./write-access.ts";
import { PERMISSION_RANK } from "./scope.ts";
import type { ContentTrustTier } from "./types/trust.ts";
import type { EntityTypePattern, TokenPermission } from "./types/common.ts";
import type { ScopeEffectiveSummary, TokenScope } from "./types/scope.ts";
import type {
  WorkspaceMembershipSummary,
  WorkspaceRole,
} from "./types/workspace-saas.ts";
import type { WorkspaceId } from "./ids.ts";
import { AUDIT_PRINCIPAL_KINDS } from "./types/common-pure.ts";
import { TOKEN_PERMISSIONS } from "./types/common.ts";
import { WORKSPACE_ROLES } from "./types/workspace-saas.ts";

/**
 * Structural input accepted by `resolveSessionCapabilities`. Matches `WhoAmIResponse` so Web and
 * Mobile can pass the whoami payload directly without adapters.
 */
export interface ResolveSessionCapabilitiesInput {
  readonly principalKind: "user" | "token";
  readonly workspaceId?: WorkspaceId | null | undefined;
  readonly workspaceRole?: WorkspaceRole | null | undefined;
  readonly scope?: TokenScope | ScopeEffectiveSummary | null | undefined;
  readonly effectiveSummary?: ScopeEffectiveSummary | null | undefined;
  readonly workspaces?: readonly WorkspaceMembershipSummary[] | undefined;
}

export interface SessionCapabilities {
  readonly principalKind: "user" | "token" | null;
  readonly isUserPrincipal: boolean;
  readonly isTokenPrincipal: boolean;
  /** Strictly user membership role; always `null` for API token principals. */
  readonly workspaceRole: WorkspaceRole | null;
  /** Fail-closed role for UI display/labels (API tokens render as `viewer`). */
  readonly effectiveWorkspaceRole: WorkspaceRole;
  readonly isWorkspaceOwner: boolean;
  readonly isWorkspaceAdmin: boolean;
  /** True only for human workspace owners/admins; API tokens are never workspace managers. */
  readonly canManageWorkspaceAsUser: boolean;
  readonly canRenameWorkspace: boolean;
  readonly canManageMembers: boolean;
  readonly canManageInvitations: boolean;
  readonly canCreateWorkspace: boolean;
  readonly canDeleteWorkspace: boolean;
  readonly workspaceCount: number | null;
  readonly scopePermission: TokenPermission | null;
  /** API-token permission; `null` for human user principals. */
  readonly tokenPermission: TokenPermission | null;
  readonly isAdminPrincipal: boolean;
  readonly isUnrestrictedAdmin: boolean;
  /** Admin token/workspace capability including governance mutation requirements. */
  readonly canAdminTokens: boolean;
  readonly canReadContent: boolean;
  readonly canAppendContent: boolean;
  readonly canWriteContent: boolean;
  readonly canHardDelete: boolean;
  /** Strict fail-closed operator read-only gate, independent of external agent binding scope. */
  readonly isOperatorReadOnly: boolean;
  readonly allSpaces: boolean;
  readonly allowedSpaceCount: number | null;
  readonly allowedEntityTypes: readonly EntityTypePattern[] | null;
  readonly allowedTrustTiers: readonly ContentTrustTier[] | null;
  readonly denyHardDelete: boolean;
  readonly allowGovernanceMutation: boolean;
  readonly effectiveSummary: ScopeEffectiveSummary | null;
}

function isEffectiveSummary(value: TokenScope | ScopeEffectiveSummary): value is ScopeEffectiveSummary {
  return "allowedSpaceIds" in value;
}

function normalizeEffectiveSummary(
  input: ResolveSessionCapabilitiesInput,
): ScopeEffectiveSummary | null {
  if (input.effectiveSummary) return input.effectiveSummary;
  const scope = input.scope;
  if (!scope) return null;
  if (isEffectiveSummary(scope)) return scope;
  return {
    permission: scope.permission,
    allowedSpaceIds: scope.spaceIds === "*" ? "*" : [...scope.spaceIds],
    includeDescendants: scope.includeDescendants,
    tagAllowlist: scope.tagAllowlist ? [...scope.tagAllowlist] : null,
    allowedEntityTypes: scope.allowedEntityTypes ? [...scope.allowedEntityTypes] : null,
    allowedTrustTiers: scope.allowedTrustTiers ? [...scope.allowedTrustTiers] : null,
    denyHardDelete: scope.denyHardDelete,
    allowGovernanceMutation: scope.allowGovernanceMutation === true,
  };
}

function resolveUserRole(
  input: ResolveSessionCapabilitiesInput,
): WorkspaceRole {
  if (input.workspaceRole) return input.workspaceRole;
  const active = input.workspaces?.find((workspace) => workspace.workspaceId === input.workspaceId);
  return active?.role ?? "viewer";
}

function emptyCapabilities(): SessionCapabilities {
  return {
    principalKind: null,
    isUserPrincipal: false,
    isTokenPrincipal: false,
    workspaceRole: null,
    effectiveWorkspaceRole: "viewer",
    isWorkspaceOwner: false,
    isWorkspaceAdmin: false,
    canManageWorkspaceAsUser: false,
    canRenameWorkspace: false,
    canManageMembers: false,
    canManageInvitations: false,
    canCreateWorkspace: false,
    canDeleteWorkspace: false,
    workspaceCount: null,
    scopePermission: null,
    tokenPermission: null,
    isAdminPrincipal: false,
    isUnrestrictedAdmin: false,
    canAdminTokens: false,
    canReadContent: false,
    canAppendContent: false,
    canWriteContent: false,
    canHardDelete: false,
    isOperatorReadOnly: true,
    allSpaces: false,
    allowedSpaceCount: null,
    allowedEntityTypes: null,
    allowedTrustTiers: null,
    denyHardDelete: true,
    allowGovernanceMutation: false,
    effectiveSummary: null,
  };
}

/**
 * Single cross-platform session capability evaluator. Strictly separates human workspace roles
 * from API token scopes: a token with `scope.permission = "admin"` never becomes `"owner"` and
 * never receives user-only workspace management capabilities.
 */
export function resolveSessionCapabilities(
  input: ResolveSessionCapabilitiesInput | null | undefined,
): SessionCapabilities {
  if (!input) return emptyCapabilities();

  const isUserPrincipal = input.principalKind === AUDIT_PRINCIPAL_KINDS.byKey.User;
  const isTokenPrincipal = input.principalKind === AUDIT_PRINCIPAL_KINDS.byKey.Token;
  const effectiveSummary = normalizeEffectiveSummary(input);
  const scopePermission = effectiveSummary?.permission ?? null;
  const tokenPermission = isTokenPrincipal ? scopePermission : null;
  const workspaceRole = isUserPrincipal ? resolveUserRole(input) : null;
  const effectiveWorkspaceRole = workspaceRole ?? "viewer";
  const isWorkspaceOwner = isUserPrincipal && workspaceRole === WORKSPACE_ROLES.byKey.Owner;
  const isWorkspaceAdmin =
    isUserPrincipal && (workspaceRole === WORKSPACE_ROLES.byKey.Owner || workspaceRole === WORKSPACE_ROLES.byKey.Admin);
  const canManageWorkspaceAsUser = isWorkspaceAdmin;
  const workspaceCount = input.workspaces ? input.workspaces.length : null;
  const canDeleteWorkspace = isWorkspaceOwner && (workspaceCount ?? 0) > 1;

  const hasEmptyScope = effectiveSummary ? hasEmptyScopeAllowlist(effectiveSummary) : true;
  const permission = scopePermission;
  const hasReadableScope = permission !== null && !hasEmptyScope;
  const canReadContent = hasReadableScope;
  const canAppendContent =
    hasReadableScope &&
    permission !== null &&
    PERMISSION_RANK[permission] >= PERMISSION_RANK.append;
  const canWriteContent =
    hasReadableScope &&
    permission !== null &&
    PERMISSION_RANK[permission] >= PERMISSION_RANK.write;
  const isOperatorReadOnly = !canWriteContent;
  const allSpaces = effectiveSummary?.allowedSpaceIds === "*";
  const allowedSpaceCount =
    effectiveSummary && effectiveSummary.allowedSpaceIds !== "*"
      ? effectiveSummary.allowedSpaceIds.length
      : null;
  const denyHardDelete = effectiveSummary?.denyHardDelete ?? true;
  const allowGovernanceMutation = effectiveSummary?.allowGovernanceMutation === true;
  const isAdminPrincipal = permission === TOKEN_PERMISSIONS.byKey.Admin;
  const isUnrestrictedAdmin =
    isAdminPrincipal &&
    allSpaces &&
    !hasEmptyScope &&
    (effectiveSummary?.tagAllowlist ?? null) === null &&
    (effectiveSummary?.allowedEntityTypes ?? null) === null &&
    (effectiveSummary?.allowedTrustTiers ?? null) === null;
  const canAdminTokens = isUnrestrictedAdmin && (isUserPrincipal
    ? canManageWorkspaceAsUser
    : isTokenPrincipal && allowGovernanceMutation);

  return {
    principalKind: input.principalKind,
    isUserPrincipal,
    isTokenPrincipal,
    workspaceRole,
    effectiveWorkspaceRole,
    isWorkspaceOwner,
    isWorkspaceAdmin,
    canManageWorkspaceAsUser,
    canRenameWorkspace: canManageWorkspaceAsUser,
    canManageMembers: canManageWorkspaceAsUser,
    canManageInvitations: canManageWorkspaceAsUser,
    canCreateWorkspace: isUserPrincipal,
    canDeleteWorkspace,
    workspaceCount,
    scopePermission,
    tokenPermission,
    isAdminPrincipal,
    isUnrestrictedAdmin,
    canAdminTokens,
    canReadContent,
    canAppendContent,
    canWriteContent,
    canHardDelete: canWriteContent && !denyHardDelete,
    isOperatorReadOnly,
    allSpaces,
    allowedSpaceCount,
    allowedEntityTypes: effectiveSummary?.allowedEntityTypes ?? null,
    allowedTrustTiers: effectiveSummary?.allowedTrustTiers ?? null,
    denyHardDelete,
    allowGovernanceMutation,
    effectiveSummary,
  };
}
