/**
 * Facade for the server-authoritative Sync Pull engine. The implementation is split into
 * cohesive stages under `./pull/`; this module preserves the original public import path.
 */
/** Stable facade identifier used by diagnostics and tooling. */
export const SYNC_PULL_SERVICE_FACADE = "sync-pull-service" as const;

export { SyncPullService } from "./pull/service.ts";
export { isZeroSpaceScope } from "./pull/types.ts";
export { isEmptySyncScope, resolveSyncScopeFilter } from "./pull/scope.ts";
export type { SyncPullServiceDeps, SyncOversizeEntityResult } from "./pull/types.ts";
