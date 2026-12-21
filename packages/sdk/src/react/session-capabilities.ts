import type { SessionCapabilities } from "@inkade/core";
import { resolveSessionCapabilities } from "@inkade/core/pure";
import type { UseQueryResult } from "@tanstack/react-query";
import { useMemo } from "react";
import type { WhoAmIScopeResponse } from "../client.ts";
import type { BaseQueryOptions } from "./queries/query-helpers.ts";
import { useInkadeWhoami } from "./queries/workspace.ts";

export interface UseSessionCapabilitiesOptions extends BaseQueryOptions {
  /**
   * Optional offline/cached whoami snapshot (e.g. Mobile connected snapshot). When provided the
   * live network query is disabled and the snapshot is evaluated instead.
   */
  readonly whoami?: WhoAmIScopeResponse | null | undefined;
}

export interface UseSessionCapabilitiesResult extends SessionCapabilities {
  readonly capabilities: SessionCapabilities;
  readonly whoami: WhoAmIScopeResponse | null;
  readonly whoamiQuery: UseQueryResult<WhoAmIScopeResponse>;
  readonly isPending: boolean;
  readonly isError: boolean;
}

/**
 * Cross-platform React hook resolving operator capabilities from the single core
 * `resolveSessionCapabilities` contract. Zero DOM dependencies; safe for Web, Mobile, and hosts.
 */
export function useSessionCapabilities(
  options?: UseSessionCapabilitiesOptions,
): UseSessionCapabilitiesResult {
  const { whoami: whoamiOverride, ...queryOptions } = options ?? {};
  const hasOverride = whoamiOverride !== undefined;
  const whoamiQuery = useInkadeWhoami(
    hasOverride ? { ...queryOptions, enabled: false } : queryOptions,
  );
  const whoami = hasOverride ? (whoamiOverride ?? null) : (whoamiQuery.data ?? null);
  const capabilities = useMemo(() => resolveSessionCapabilities(whoami), [whoami]);
  return {
    ...capabilities,
    capabilities,
    whoami,
    whoamiQuery,
    isPending: hasOverride ? false : whoamiQuery.isPending,
    isError: hasOverride ? false : whoamiQuery.isError,
  };
}
