import type { TokenScope } from "@inkade/core";

export const DEFAULT_TOKEN_SCOPE: TokenScope = {
  permission: "write",
  spaceIds: "*",
  includeDescendants: true,
  denyHardDelete: true,
};

export function toMutableTokenScope(scope: TokenScope) {
  return {
    permission: scope.permission,
    spaceIds: scope.spaceIds === "*" ? ("*" as const) : [...scope.spaceIds],
    includeDescendants: scope.includeDescendants,
    denyHardDelete: scope.denyHardDelete,
    ...(scope.tagAllowlist && scope.tagAllowlist.length > 0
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
