import { canPerformHardDelete } from "./interaction-contracts.ts";
import { matchesEntityTypePattern } from "./scope.ts";
import type { TokenPermission } from "./types/common.ts";
import type { ScopeEffectiveSummary } from "./types/scope.ts";

export interface ResolveCoreWriteAccessInput {
  readonly isConnected: boolean;
  readonly isOnline: boolean;
  readonly sessionExpired?: boolean | undefined;
  readonly effectiveSummary?: ScopeEffectiveSummary | null | undefined;
  readonly spaceId?: string | null | undefined;
  readonly entityType?: string | undefined;
}

export interface MobileWriteAccess {
  readonly isConnected: boolean;
  readonly isOnline: boolean;
  readonly sessionExpired: boolean;
  readonly permission: TokenPermission | null;
  readonly isReadOnly: boolean;
  readonly canAppend: boolean;
  readonly canWrite: boolean;
  readonly canDelete: boolean;
  readonly canHardDelete: boolean;
  readonly effectiveSummary: ScopeEffectiveSummary | null;
  readonly canAppendInSpace: (spaceId?: string | null) => boolean;
  readonly canWriteInSpace: (spaceId?: string | null) => boolean;
  readonly canHardDeleteInSpace: (spaceId?: string | null) => boolean;
  readonly canAppendEntityType: (entityType: string) => boolean;
  readonly canWriteEntityType: (entityType: string) => boolean;
}

const PERMISSION_ORDER: Readonly<Record<TokenPermission, number>> = {
  read: 0,
  append: 1,
  write: 2,
  admin: 3,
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

/**
 * Evaluates whether `spaceId` is permitted by `summary.allowedSpaceIds`.
 * Fails closed when the allowlist is restricted to explicit IDs and `spaceId` is missing.
 */
export function isSpacePermitted(
  summary: ScopeEffectiveSummary,
  spaceId: string | null | undefined,
): boolean {
  if (summary.allowedSpaceIds === "*") return true;
  if (summary.allowedSpaceIds.length === 0) return false;
  if (!spaceId) return false;
  return (summary.allowedSpaceIds as readonly string[]).includes(spaceId);
}

/**
 * Evaluates whether `entityType` matches `summary.allowedEntityTypes` (null means unrestricted).
 */
export function isEntityTypePermitted(
  summary: ScopeEffectiveSummary,
  entityType: string | undefined,
): boolean {
  if (summary.allowedEntityTypes === null) return true;
  if (summary.allowedEntityTypes.length === 0) return false;
  if (!entityType) return true;
  return summary.allowedEntityTypes.some((pattern) =>
    matchesEntityTypePattern(entityType, pattern),
  );
}

/**
 * Single source of truth for fail-closed client/mobile UI write/append/delete scope evaluation.
 * Mirrors server/core `TokenScope` semantics without replacing server-side enforcement.
 */
export function resolveMobileWriteAccess(
  input: ResolveCoreWriteAccessInput,
): MobileWriteAccess {
  const isConnected = input.isConnected;
  const sessionExpired = Boolean(input.sessionExpired);
  const effectiveSummary = input.effectiveSummary ?? null;
  const permission = effectiveSummary?.permission ?? null;
  const baseEligible =
    isConnected &&
    !sessionExpired &&
    effectiveSummary !== null &&
    !hasEmptyScopeAllowlist(effectiveSummary);
  const rank = effectiveSummary ? PERMISSION_ORDER[effectiveSummary.permission] : -1;

  const checkSpace = (
    requiredRank: number,
    targetSpaceId?: string | null,
  ): boolean => {
    if (!baseEligible || !effectiveSummary) return false;
    if (rank < requiredRank) return false;
    if (!isEntityTypePermitted(effectiveSummary, input.entityType)) return false;
    const resolvedSpaceId = targetSpaceId !== undefined ? targetSpaceId : input.spaceId;
    return isSpacePermitted(effectiveSummary, resolvedSpaceId);
  };

  const checkEntityType = (requiredRank: number, targetEntityType: string): boolean => {
    if (!baseEligible || !effectiveSummary) return false;
    if (rank < requiredRank) return false;
    if (input.spaceId !== undefined && !isSpacePermitted(effectiveSummary, input.spaceId)) {
      return false;
    }
    return isEntityTypePermitted(effectiveSummary, targetEntityType);
  };

  const canAppendInSpace = (targetSpaceId?: string | null): boolean =>
    checkSpace(PERMISSION_ORDER.append, targetSpaceId);
  const canWriteInSpace = (targetSpaceId?: string | null): boolean =>
    checkSpace(PERMISSION_ORDER.write, targetSpaceId);
  const canHardDeleteInSpace = (targetSpaceId?: string | null): boolean =>
    Boolean(
      effectiveSummary &&
        checkSpace(PERMISSION_ORDER.write, targetSpaceId) &&
        canPerformHardDelete(effectiveSummary, {
          isReadOnly: !input.isOnline || !isConnected || sessionExpired,
        }),
    );
  const canAppendEntityType = (targetEntityType: string): boolean =>
    checkEntityType(PERMISSION_ORDER.append, targetEntityType);
  const canWriteEntityType = (targetEntityType: string): boolean =>
    checkEntityType(PERMISSION_ORDER.write, targetEntityType);

  if (
    !baseEligible ||
    !effectiveSummary ||
    !isSpacePermitted(effectiveSummary, input.spaceId) ||
    !isEntityTypePermitted(effectiveSummary, input.entityType)
  ) {
    return {
      isConnected,
      isOnline: input.isOnline,
      sessionExpired,
      permission,
      isReadOnly: true,
      canAppend: false,
      canWrite: false,
      canDelete: false,
      canHardDelete: false,
      effectiveSummary,
      canAppendInSpace,
      canWriteInSpace,
      canHardDeleteInSpace,
      canAppendEntityType,
      canWriteEntityType,
    };
  }

  const canAppend = rank >= PERMISSION_ORDER.append;
  const canWrite = rank >= PERMISSION_ORDER.write;
  const canDelete = canWrite;
  const canHardDelete = canPerformHardDelete(effectiveSummary, {
    isReadOnly: !input.isOnline || !isConnected || sessionExpired,
  });

  return {
    isConnected,
    isOnline: input.isOnline,
    sessionExpired,
    permission: effectiveSummary.permission,
    isReadOnly: !canAppend,
    canAppend,
    canWrite,
    canDelete,
    canHardDelete,
    effectiveSummary,
    canAppendInSpace,
    canWriteInSpace,
    canHardDeleteInSpace,
    canAppendEntityType,
    canWriteEntityType,
  };
}
