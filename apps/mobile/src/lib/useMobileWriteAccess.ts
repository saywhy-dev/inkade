import {
  resolveMobileWriteAccess as resolveCoreMobileWriteAccess,
  type MobileWriteAccess,
  type ScopeEffectiveSummary,
} from "@inkade/core";
import { useInkadeWhoami } from "@inkade/sdk/react";
import { useMemo } from "react";
import { useAppStore, type ConnectionState } from "../store/app-store.ts";

export { isEntityTypePermitted, isSpacePermitted } from "@inkade/core";
export type { MobileWriteAccess };

export interface ResolveMobileWriteAccessInput {
  readonly connection: ConnectionState;
  readonly isOnline: boolean;
  readonly sessionExpired?: boolean | undefined;
  readonly effectiveSummaryOverride?: ScopeEffectiveSummary | null | undefined;
  readonly spaceId?: string | null | undefined;
  readonly entityType?: string | undefined;
}

/**
 * Pure fail-closed scope evaluator adapter mapping mobile `ConnectionState` into `@inkade/core`'s
 * single-source `resolveMobileWriteAccess` predicate evaluator.
 */
export function resolveMobileWriteAccess(
  input: ResolveMobileWriteAccessInput,
): MobileWriteAccess {
  const isConnected = input.connection.status === "connected";
  const cachedSummary = isConnected ? input.connection.whoami.effectiveSummary : null;
  return resolveCoreMobileWriteAccess({
    isConnected,
    isOnline: input.isOnline,
    sessionExpired: input.sessionExpired,
    effectiveSummary: input.effectiveSummaryOverride ?? cachedSummary,
    spaceId: input.spaceId,
    entityType: input.entityType,
  });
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
