import { TOKEN_PERMISSIONS, type TokenScope } from "@inkade/core";

export const DEFAULT_TOKEN_SCOPE: TokenScope = {
  permission: TOKEN_PERMISSIONS.byKey.Write,
  spaceIds: [],
  includeDescendants: true,
  denyHardDelete: true,
};

export function toMutableTokenScope(scope: TokenScope) {
  return {
    permission: scope.permission,
    spaceIds: scope.spaceIds === "*" ? ("*" as const) : [...scope.spaceIds],
    includeDescendants: scope.includeDescendants,
    denyHardDelete: scope.denyHardDelete,
    ...(scope.tagAllowlist !== undefined
      ? { tagAllowlist: [...scope.tagAllowlist] }
      : {}),
    ...(scope.allowedEntityTypes !== undefined
      ? { allowedEntityTypes: [...scope.allowedEntityTypes] }
      : {}),
    ...(scope.allowedTrustTiers !== undefined
      ? { allowedTrustTiers: [...scope.allowedTrustTiers] }
      : {}),
    ...(scope.allowGovernanceMutation !== undefined
      ? { allowGovernanceMutation: scope.allowGovernanceMutation }
      : {}),
  };
}

function isAllWorkspaceWriteScope(scope: TokenScope): boolean {
  return scope.spaceIds === "*" && scope.permission !== TOKEN_PERMISSIONS.byKey.Read;
}

export function getScopeConfirmationTransition(
  next: TokenScope,
  startedAsAllWorkspaceWrite: boolean,
): { readonly requiresConfirmation: boolean; readonly markLeftAllWorkspace: boolean } {
  const requiresConfirmation = isAllWorkspaceWriteScope(next);
  return {
    requiresConfirmation,
    markLeftAllWorkspace: startedAsAllWorkspaceWrite && !requiresConfirmation,
  };
}
