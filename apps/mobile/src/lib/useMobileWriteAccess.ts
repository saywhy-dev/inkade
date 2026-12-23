import {
  resolveMobileWriteAccess as resolveCoreMobileWriteAccess,
  type MobileWriteAccess,
  type ScopeEffectiveSummary,
  TOKEN_PERMISSIONS,
} from "@inkade/core";
import { useInkadeWhoami } from "@inkade/client-runtime";
import { useMemo } from "react";
import type { MobileSessionMode } from "../api/local-vault-session.ts";
import { useOptionalLocalVaultSession } from "../providers/MobileSdkSyncProvider.tsx";
import { useAppStore, type ConnectionState } from "../store/app-store.ts";

export { isEntityTypePermitted, isSpacePermitted } from "@inkade/core";
export type { MobileWriteAccess };

export interface ResolveMobileWriteAccessInput {
  readonly connection: ConnectionState;
  readonly isOnline: boolean;
  readonly sessionMode?: MobileSessionMode | null | undefined;
  readonly localVaultWritable?: boolean | undefined;
  readonly sessionExpired?: boolean | undefined;
  readonly effectiveSummaryOverride?: ScopeEffectiveSummary | null | undefined;
  readonly spaceId?: string | null | undefined;
  readonly entityType?: string | undefined;
}

const allowAllLocal = (): boolean => true;
const denyAllLocal = (): boolean => false;

function buildLocalVaultWriteAccess(writable: boolean): MobileWriteAccess {
  if (!writable) {
    return {
      isConnected: false,
      isOnline: false,
      sessionExpired: false,
      permission: TOKEN_PERMISSIONS.byKey.Read,
      isReadOnly: true,
      canAppend: false,
      canWrite: false,
      canDelete: false,
      canHardDelete: false,
      effectiveSummary: null,
      canAppendInSpace: denyAllLocal,
      canWriteInSpace: denyAllLocal,
      canHardDeleteInSpace: denyAllLocal,
      canAppendEntityType: denyAllLocal,
      canWriteEntityType: denyAllLocal,
    };
  }
  return {
    isConnected: false,
    isOnline: false,
    sessionExpired: false,
    permission: TOKEN_PERMISSIONS.byKey.Admin,
    isReadOnly: false,
    canAppend: true,
    canWrite: true,
    canDelete: true,
    canHardDelete: true,
    effectiveSummary: null,
    canAppendInSpace: allowAllLocal,
    canWriteInSpace: allowAllLocal,
    canHardDeleteInSpace: allowAllLocal,
    canAppendEntityType: allowAllLocal,
    canWriteEntityType: allowAllLocal,
  };
}

/**
 * Pure fail-closed scope evaluator adapter mapping mobile `ConnectionState` (or standalone
 * `local_only` vault writability) into `@inkade/core`'s single-source `MobileWriteAccess` shape.
 */
export function resolveMobileWriteAccess(
  input: ResolveMobileWriteAccessInput,
): MobileWriteAccess {
  if (input.sessionMode === "local_only") {
    return buildLocalVaultWriteAccess(input.localVaultWritable === true);
  }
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
 * fallback offline), standalone `local_only` vault health/freeze guards, connectivity, and
 * `sessionExpired` lock state.
 */
export function useMobileWriteAccess(
  options?: UseMobileWriteAccessOptions,
): MobileWriteAccess {
  const connection = useAppStore((s) => s.connection);
  const sessionMode = useAppStore((s) => s.sessionMode);
  const isOnline = useAppStore((s) => s.isOnline);
  const sessionExpired = useAppStore((s) => s.sessionExpired);
  const localVaultSession = useOptionalLocalVaultSession();
  const isStandaloneLocal = sessionMode === "local_only";
  const isConnected = connection.status === "connected";
  const whoamiQuery = useInkadeWhoami({ enabled: !isStandaloneLocal && isConnected && isOnline });
  const effectiveSummaryOverride = whoamiQuery.data?.effectiveSummary ?? null;
  const localVaultWritable = isStandaloneLocal
    ? Boolean(
        localVaultSession &&
          localVaultSession.principal.canWrite &&
          !localVaultSession.handle.readOnlyDueToSchemaMismatch &&
          !localVaultSession.handle.isFrozen(),
      )
    : undefined;
  const spaceId = options?.spaceId;
  const entityType = options?.entityType;

  return useMemo(
    () =>
      resolveMobileWriteAccess({
        connection,
        isOnline,
        sessionMode,
        localVaultWritable,
        sessionExpired,
        effectiveSummaryOverride,
        spaceId,
        entityType,
      }),
    [
      connection,
      effectiveSummaryOverride,
      entityType,
      isOnline,
      localVaultWritable,
      sessionExpired,
      sessionMode,
      spaceId,
    ],
  );
}
