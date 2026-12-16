import type { InkadeClient, ObjectReplicaController } from "@inkade/sdk";
import {
  hydrateQueryClientFromReplica,
  InkadeSdkProvider,
  SyncEngineProvider,
  type ActiveEditorRebaseRegistry,
} from "@inkade/sdk/react";
import type { LocalReplicaStore } from "@inkade/sync-engine";
import type { QueryClient } from "@tanstack/react-query";
import React, { createContext, useCallback, useContext, useEffect, useMemo, useSyncExternalStore } from "react";
import {
  createConfiguredInkadeClient,
  createDisconnectedInkadeClient,
  mobileEditorRebaseRegistry,
  mobileOfflineSyncController,
  mobileQueryClient,
} from "../api/mobile-sync-runtime.ts";
import {
  getMobileConnectionSessionKey,
  type ActiveMobileSyncSession,
  type OfflineSyncController,
} from "../api/offline-sync-controller.ts";
import type { MobileAuthMode } from "../storage/credentials.ts";
import { useAppStore, type ConnectionState } from "../store/app-store.ts";

export type MobileReplicaHydrator = (
  queryClient: QueryClient,
  replicaStore: LocalReplicaStore,
  options: { readonly online: boolean },
) => Promise<void>;

export type MobileClientFactory = (
  baseUrl: string,
  authMode: MobileAuthMode,
  token?: string | null,
) => InkadeClient;

export interface ResolvedMobileSdkClient {
  readonly client: InkadeClient;
  readonly isConnected: boolean;
  readonly connectionKey: string | null;
}

/**
 * Pure helper resolving the active `InkadeClient` from `ConnectionState`, falling back to a safe
 * disconnected client when unconfigured/booting/connecting/error so SDK hooks never throw.
 */
export function resolveMobileSdkClient(
  connection: ConnectionState,
  fallbackClient: InkadeClient,
  createClient: MobileClientFactory = createConfiguredInkadeClient,
): ResolvedMobileSdkClient {
  if (connection.status !== "connected") {
    return {
      client: fallbackClient,
      isConnected: false,
      connectionKey: null,
    };
  }
  return {
    client: createClient(connection.baseUrl, connection.authMode, connection.token),
    isConnected: true,
    connectionKey: getMobileConnectionSessionKey(connection),
  };
}

/**
 * Hydrates the mobile TanStack `QueryClient` directly from the active session's SQLite replica so
 * native screens render immediately offline (and cached-first online) without blank flashes.
 */
export async function hydrateMobileQueryClientFromSession(
  queryClient: QueryClient,
  session: ActiveMobileSyncSession,
  online: boolean,
  hydrateReplica: MobileReplicaHydrator = hydrateQueryClientFromReplica,
): Promise<void> {
  await hydrateReplica(queryClient, session.stores.replicaStore, { online });
}

const MobileObjectReplicaContext = createContext<ObjectReplicaController | null>(null);

export function useOptionalMobileObjectReplicaController(): ObjectReplicaController | null {
  return useContext(MobileObjectReplicaContext);
}

export interface MobileSdkSyncProviderProps {
  readonly children: React.ReactNode;
  readonly queryClient?: QueryClient | undefined;
  readonly controller?: OfflineSyncController | undefined;
  readonly rebaseRegistry?: ActiveEditorRebaseRegistry | undefined;
  readonly createClient?: MobileClientFactory | undefined;
  readonly hydrateReplica?: MobileReplicaHydrator | undefined;
}

/**
 * Root mobile provider mounting `<InkadeSdkProvider>` and `<SyncEngineProvider>` over the EXACT
 * SINGLE `SyncEngine` instance managed by `offline-sync-controller.ts`, hydrating `mobileQueryClient`
 * from SQLite as soon as the session engine is ready, and tearing down cleanly on disconnect/switch.
 */
export function MobileSdkSyncProvider({
  children,
  queryClient = mobileQueryClient,
  controller = mobileOfflineSyncController,
  rebaseRegistry = mobileEditorRebaseRegistry,
  createClient = createConfiguredInkadeClient,
  hydrateReplica = hydrateQueryClientFromReplica,
}: MobileSdkSyncProviderProps): React.ReactElement {
  const connection = useAppStore((s) => s.connection);
  const isOnline = useAppStore((s) => s.isOnline);
  const connectionKey = getMobileConnectionSessionKey(connection);

  const fallbackClient = useMemo(() => createDisconnectedInkadeClient(), []);

  const connected = connection.status === "connected" ? connection : null;
  const baseUrl = connected?.baseUrl ?? null;
  const authMode = connected?.authMode ?? null;
  const token = connected?.token ?? null;

  const client = useMemo<InkadeClient>(() => {
    if (!baseUrl || !authMode) {
      return fallbackClient;
    }
    return createClient(baseUrl, authMode, token);
  }, [authMode, baseUrl, createClient, fallbackClient, token]);

  const subscribeSession = useCallback(
    (listener: () => void) => controller.subscribeSession(listener),
    [controller],
  );
  const getSessionSnapshot = useCallback(
    () => controller.getActiveSession(),
    [controller],
  );

  const rawSession = useSyncExternalStore(
    subscribeSession,
    getSessionSnapshot,
    getSessionSnapshot,
  );

  // Immediately hide any stale session from a previous server/account on the very first render
  // frame after disconnect or switch, before the async stop/reopen effect completes.
  const activeSession =
    rawSession !== null && connectionKey !== null && rawSession.connectionKey === connectionKey
      ? rawSession
      : null;

  useEffect(() => {
    if (connectionKey === null) {
      void controller.disposeSession().catch((err) => {
        console.warn("[mobile-sdk-sync] failed to dispose sync session", err);
      });
      return;
    }
    void controller.ensureActiveSession().catch((err) => {
      console.warn("[mobile-sdk-sync] failed to initialize sync session", err);
    });
  }, [connectionKey, controller]);

  useEffect(() => {
    if (!activeSession) {
      return;
    }
    controller.setOnline(isOnline);
  }, [activeSession, controller, isOnline]);

  useEffect(() => {
    if (!activeSession) {
      return;
    }
    let cancelled = false;
    const online = activeSession.engine.getState().online;
    void hydrateMobileQueryClientFromSession(queryClient, activeSession, online, hydrateReplica).catch(
      (err) => {
        if (!cancelled) {
          console.warn("[mobile-sdk-sync] failed to hydrate query client from SQLite replica", err);
        }
      },
    );
    return () => {
      cancelled = true;
    };
  }, [activeSession, hydrateReplica, queryClient]);

  useEffect(
    () => () => {
      void controller.disposeSession().catch((err) => {
        console.warn("[mobile-sdk-sync] failed to dispose sync session on unmount", err);
      });
    },
    [controller],
  );

  return (
    <InkadeSdkProvider client={client} queryClient={queryClient}>
      <SyncEngineProvider
        engine={activeSession?.engine ?? null}
        outboxStore={activeSession?.stores.outboxStore ?? null}
        queryClient={queryClient}
        rebaseRegistry={rebaseRegistry}
        replicaStore={activeSession?.observedReplicaStore ?? null}
      >
        <MobileObjectReplicaContext.Provider value={activeSession?.replicaController ?? null}>
          {children}
        </MobileObjectReplicaContext.Provider>
      </SyncEngineProvider>
    </InkadeSdkProvider>
  );
}
