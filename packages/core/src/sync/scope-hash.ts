import type { TokenScope } from "../types/scope.ts";
import { sha256Hex } from "./hash.ts";

/**
 * Computes a deterministic SHA-256 fingerprint of a principal's effective TokenScope.
 * Used by SyncProtocolV2 to trigger Mode C lightweight root-container CVR reconciliation
 * whenever token permissions or space/entityType/tag allowlists change.
 */
export function computeScopeHash(scope: TokenScope): string {
  const canonicalSpaceIds =
    scope.spaceIds === "*" ? "*" : [...new Set(scope.spaceIds)].sort();
  const canonicalTags =
    scope.tagAllowlist === undefined ? null : [...new Set(scope.tagAllowlist)].sort();
  const canonicalEntityTypes =
    scope.allowedEntityTypes === undefined
      ? null
      : [...new Set(scope.allowedEntityTypes)].sort();

  const payload = JSON.stringify({
    permission: scope.permission,
    spaceIds: canonicalSpaceIds,
    includeDescendants: Boolean(scope.includeDescendants),
    tagAllowlist: canonicalTags,
    allowedEntityTypes: canonicalEntityTypes,
    denyHardDelete: Boolean(scope.denyHardDelete),
    allowGovernanceMutation: Boolean(scope.allowGovernanceMutation),
  });
  return sha256Hex(payload);
}
