import {
  canPerformHardDelete,
  matchesEntityTypePattern,
  type ScopeEffectiveSummary,
  type TokenPermission,
} from "@inkade/core";
import { useInkadeWhoami } from "@inkade/sdk/react";
import { useMemo } from "react";
import { useAppStore, type ConnectionState } from "../store/app-store.ts";

export interface ResolveMobileWriteAccessInput {
  readonly connection: ConnectionState;
  readonly isOnline: boolean;
  readonly sessionExpired?: boolean | undefined;
  readonly effectiveSummaryOverride?: ScopeEffectiveSummary | null | undefined;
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
  readonly canWriteInSpace: (spaceId?: string | null) => boolean;
  readonly canWriteEntityType: (entityType: string) => boolean;
}

const PERMISSION_ORDER: Readonly<Record<TokenPermission, number>> = {
  read: 0,
  append: 1,
  write: 2,
  admin: 3,
};

function hasNonEmptyAllowlistFailure(summary: ScopeEffectiveSummary): boolean {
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

function isSpacePermitted(
  summary: ScopeEffectiveSummary,
  spaceId: string | null | undefined,
): boolean {
  if (summary.allowedSpaceIds === "*") return true;
  if (summary.allowedSpaceIds.length === 0) return false;
  if (!spaceId) return true;
  return (summary.allowedSpaceIds as readonly string[]).includes(spaceId);
}

function isEntityTypePermitted(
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
 * Pure fail-closed scope evaluator for mobile UI write/delete affordances.
 * Mirrors server/core `TokenScope` semantics without replacing server-side enforcement.
 */
export function resolveMobileWriteAccess(
  input: ResolveMobileWriteAccessInput,
): MobileWriteAccess {
  const isConnected = input.connection.status === "connected";
  const sessionExpired = Boolean(input.sessionExpired);
  const cachedSummary = isConnected ? input.connection.whoami.effectiveSummary : null;
  const effectiveSummary = input.effectiveSummaryOverride ?? cachedSummary;
  const permission = effectiveSummary?.permission ?? null;

  const canWriteInSpace = (targetSpaceId?: string | null): boolean => {
    if (!isConnected || sessionExpired || !effectiveSummary) return false;
    if (PERMISSION_ORDER[effectiveSummary.permission] < PERMISSION_ORDER.append) return false;
    if (hasNonEmptyAllowlistFailure(effectiveSummary)) return false;
    return isSpacePermitted(effectiveSummary, targetSpaceId);
  };

  const canWriteEntityType = (targetEntityType: string): boolean => {
    if (!isConnected || sessionExpired || !effectiveSummary) return false;
    if (PERMISSION_ORDER[effectiveSummary.permission] < PERMISSION_ORDER.append) return false;
    if (hasNonEmptyAllowlistFailure(effectiveSummary)) return false;
    return isEntityTypePermitted(effectiveSummary, targetEntityType);
  };

  if (
    !isConnected ||
    sessionExpired ||
    !effectiveSummary ||
    hasNonEmptyAllowlistFailure(effectiveSummary) ||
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
      canWriteInSpace,
      canWriteEntityType,
    };
  }

  const rank = PERMISSION_ORDER[effectiveSummary.permission];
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
    canWriteInSpace,
    canWriteEntityType,
  };
}

export interface UseMobileWriteAccessOptions {
  readonly spaceId?: string | null | undefined;
  readonly entityType?: string | undefined;
}

/**
 * Shared mobile write/delete capability hook reading live `whoami` scope (with connected snapshot
 * fallback offline), connectivity, and `sessionExpired` lock state.
 */
export function useMobileWriteAccess(
  options?: UseMobileWriteAccessOptions,
): MobileWriteAccess {
  const connection = useAppStore((s) => s.connection);
  const isOnline = useAppStore((s) => s.isOnline);
  const sessionExpired = useAppStore((s) => s.sessionExpired);
  const isConnected = connection.status === "connected";
  const whoamiQuery = useInkadeWhoami({ enabled: isConnected && isOnline });
  const effectiveSummaryOverride = whoamiQuery.data?.effectiveSummary ?? null;
  const spaceId = options?.spaceId;
  const entityType = options?.entityType;

  return useMemo(
    () =>
      resolveMobileWriteAccess({
        connection,
        isOnline,
        sessionExpired,
        effectiveSummaryOverride,
        spaceId,
        entityType,
      }),
    [connection, effectiveSummaryOverride, entityType, isOnline, sessionExpired, spaceId],
  );
}
