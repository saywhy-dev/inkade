import type { TokenScope } from "../types/scope.ts";
import { sha256Hex } from "./hash.ts";

/**
 * Computes a deterministic SHA-256 fingerprint of a principal's effective TokenScope.
 * Used by SyncProtocolV1 to trigger Mode C lightweight root-container CVR reconciliation
 * whenever token permissions or space/kind/tag allowlists change.
 */
export function computeScopeHash(scope: TokenScope): string {
  const canonicalSpaceIds =
    scope.spaceIds === "*" ? "*" : [...new Set(scope.spaceIds)].sort();
  const canonicalTags =
    scope.tagAllowlist === undefined ? null : [...new Set(scope.tagAllowlist)].sort();
  const canonicalKinds =
    scope.allowedKinds === undefined ? null : [...new Set(scope.allowedKinds)].sort();

  const payload = JSON.stringify({
    permission: scope.permission,
    spaceIds: canonicalSpaceIds,
    includeDescendants: Boolean(scope.includeDescendants),
    tagAllowlist: canonicalTags,
    allowedKinds: canonicalKinds,
    denyHardDelete: Boolean(scope.denyHardDelete),
    allowGovernanceMutation: Boolean(scope.allowGovernanceMutation),
  });
  return sha256Hex(payload);
}
