import type { TokenScope } from "./types/scope.ts";
import type { ThreadTokenScopeSummary } from "./types/thread.ts";
import { TOKEN_PERMISSIONS } from "./types/common.ts";

/**
 * Projects a `TokenScope` into the redacted, client-safe summary stored on thread bindings.
 * Never includes concrete hidden space IDs, tag allowlists, token secrets, or token hashes.
 */
export function summarizeThreadTokenScope(scope: TokenScope): ThreadTokenScopeSummary {
  const allSpaces = scope.spaceIds === "*";
  return {
    permission: scope.permission,
    readOnly: scope.permission === TOKEN_PERMISSIONS.byKey.Read || scope.permission === TOKEN_PERMISSIONS.byKey.Append,
    allSpaces,
    spaceCount: allSpaces ? null : scope.spaceIds.length,
    includeDescendants: scope.includeDescendants,
    tagAllowlistCount: scope.tagAllowlist ? scope.tagAllowlist.length : null,
    allowedEntityTypes: scope.allowedEntityTypes ? [...scope.allowedEntityTypes] : null,
    allowedTrustTiers: scope.allowedTrustTiers ? [...scope.allowedTrustTiers] : null,
    denyHardDelete: scope.denyHardDelete,
    allowGovernanceMutation: scope.allowGovernanceMutation === true,
  };
}
