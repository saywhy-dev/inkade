import type { TokenPermission } from "./domain-constants-pure.ts";
import type { ScopeEffectiveSummary } from "./types/scope.ts";

/**
 * Zod-free scope primitives shared across `@inkade/core/pure`, `scope.ts`, `write-access.ts`,
 * and `session-capabilities.ts`.
 */
export const PERMISSION_RANK: Readonly<Record<TokenPermission, number>> = {
  read: 1,
  append: 2,
  write: 3,
  admin: 4,
};

export function hasEmptyScopeAllowlist(summary: ScopeEffectiveSummary): boolean {
  if (Array.isArray(summary.allowedSpaceIds) && summary.allowedSpaceIds.length === 0) {
    return true;
  }
  if (Array.isArray(summary.tagAllowlist) && summary.tagAllowlist.length === 0) {
    return true;
  }
  if (Array.isArray(summary.allowedEntityTypes) && summary.allowedEntityTypes.length === 0) {
    return true;
  }
  if (Array.isArray(summary.allowedTrustTiers) && summary.allowedTrustTiers.length === 0) {
    return true;
  }
  return false;
}
