import type { SyncEngineContextValue } from "@inkade/client-runtime";
import type { QueryClient } from "@tanstack/react-query";

export type WebRouterSyncContext = SyncEngineContextValue;
export type WebRouterReplicaStore = NonNullable<SyncEngineContextValue["replicaStore"]>;

export interface WebRouterSyncSnapshot {
  readonly syncCtx: WebRouterSyncContext | null;
  readonly replicaStore: WebRouterReplicaStore | null;
}

export interface WebRouterContext {
  readonly queryClient: QueryClient | null;
  readonly getSyncContext: () => WebRouterSyncContext | null;
  readonly getReplicaStore: () => WebRouterReplicaStore | null;
}

let activeSyncSnapshot: WebRouterSyncSnapshot | null = null;

export function setActiveWebRouterSyncSnapshot(snapshot: WebRouterSyncSnapshot | null): void {
  activeSyncSnapshot = snapshot;
}

export function clearActiveWebRouterSyncSnapshotIfMatch(
  expected: WebRouterSyncSnapshot,
): void {
  if (activeSyncSnapshot === expected) {
    activeSyncSnapshot = null;
  }
}

function getActiveWebRouterSyncContext(): WebRouterSyncContext | null {
  return activeSyncSnapshot?.syncCtx ?? null;
}

function getActiveWebRouterReplicaStore(): WebRouterReplicaStore | null {
  return activeSyncSnapshot?.replicaStore ?? activeSyncSnapshot?.syncCtx?.replicaStore ?? null;
}

export const DEFAULT_WEB_ROUTER_CONTEXT: WebRouterContext = {
  queryClient: null,
  getSyncContext: getActiveWebRouterSyncContext,
  getReplicaStore: getActiveWebRouterReplicaStore,
};

export function createWebRouterContext(queryClient: QueryClient): WebRouterContext {
  return {
    queryClient,
    getSyncContext: getActiveWebRouterSyncContext,
    getReplicaStore: getActiveWebRouterReplicaStore,
  };
}
