import { normalizeTagKey } from "../normalizers-pure.ts";
import { canonicalizeEntityTypePatterns } from "../scope.ts";
import type { TokenScope } from "../types/scope.ts";
import { sha256Hex } from "./hash.ts";

/**
 * Computes a deterministic SHA-256 fingerprint of a principal's effective TokenScope.
 * Used by SyncProtocolV2 to trigger Mode C lightweight root-container CVR reconciliation
 * whenever token permissions or space/entityType/trust-tier/tag allowlists change.
 */
export function computeScopeHash(scope: TokenScope): string {
  const canonicalSpaceIds =
    scope.spaceIds === "*" ? "*" : [...new Set(scope.spaceIds)].sort();
  const canonicalTags =
    scope.tagAllowlist === undefined
      ? null
      : [
          ...new Set(
            scope.tagAllowlist.map(normalizeTagKey).filter((tag) => tag.length > 0),
          ),
        ].sort();
  const canonicalEntityTypes =
    scope.allowedEntityTypes === undefined
      ? null
      : canonicalizeEntityTypePatterns(scope.allowedEntityTypes);
  const canonicalTrustTiers =
    scope.allowedTrustTiers === undefined
      ? null
      : [...new Set(scope.allowedTrustTiers)].sort();

  const payload = JSON.stringify({
    permission: scope.permission,
    spaceIds: canonicalSpaceIds,
    includeDescendants: Boolean(scope.includeDescendants),
    tagAllowlist: canonicalTags,
    allowedEntityTypes: canonicalEntityTypes,
    allowedTrustTiers: canonicalTrustTiers,
    denyHardDelete: Boolean(scope.denyHardDelete),
    allowGovernanceMutation: Boolean(scope.allowGovernanceMutation),
  });
  return sha256Hex(payload);
}
