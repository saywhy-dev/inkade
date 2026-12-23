import { asWorkspaceId } from "@inkade/core";
import { t as inkadeT } from "@inkade/i18n";
import type { FetchLike, InkadeClient } from "@inkade/sdk";
import type { ObjectReplicaController } from "@inkade/client-runtime/controllers";
import {
  applyInkadeEventToQueryCache,
  asSyncGapSignal,
  hydrateQueryClientFromReplica,
  isReplicaFirstSyncedEntity,
  SyncEngineProvider,
  useOptionalSyncEngine,
  useSyncEngineState,
  type ActiveEditorRebaseRegistry,
  type WorkspaceDataAdapter,
} from "@inkade/client-runtime";
import { InkadeSdkProvider } from "@inkade/sdk/react";
import type { LocalReplicaStore } from "@inkade/sync-engine";
import type { QueryClient } from "@tanstack/react-query";
import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  createLocalVaultSession,
  type CreateLocalVaultSessionInput,
  type LocalVaultSession,
} from "../api/local-vault-session.ts";
import {
  createActiveMobileSseFetch,
  setMobileProtocolMismatchBlocked,
} from "../api/mobile-client-factory.ts";
import { createMobileRealtimeSyncController } from "../api/mobile-realtime-sync.ts";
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
import { hydrateQueryClientFromLocalVault } from "../shell/local-vault-queries.ts";
import type { MobileAuthMode } from "../storage/credentials.ts";
import { createLocalVaultAdapter } from "../storage/local-vault-adapter.ts";
import { useAppStore, type ConnectionState } from "../store/app-store.ts";
import {
  createMobileConnectedAdapter,
  MobileWorkspaceDataAdapterContext,
} from "./workspace-data-adapter-context.ts";

export {
  createMobileConnectedAdapter,
  useMobileWorkspaceDataAdapter,
  useOptionalWorkspaceDataAdapter,
  useWorkspaceAdapterValue,
  useWorkspaceDataAdapter,
} from "./workspace-data-adapter-context.ts";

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

const MobileLocalVaultContext = createContext<LocalVaultSession | null>(null);

export function useOptionalLocalVaultSession(): LocalVaultSession | null {
  return useContext(MobileLocalVaultContext);
}

export type MobileAppStateValue = "active" | "background" | "inactive" | "unknown" | "extension";

export interface MobileAppStateAdapter {
  getCurrentState(): MobileAppStateValue;
  subscribe(listener: (nextState: MobileAppStateValue) => void): () => void;
}

function resolveReactNativeAppState(): MobileAppStateAdapter | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const rn = require("react-native") as {
      readonly AppState?: {
        readonly currentState?: string;
        readonly addEventListener?: (
          type: "change",
          listener: (state: string) => void,
        ) => { remove(): void } | void;
      };
    };
    const appState = rn?.AppState;
    const addEventListener = appState?.addEventListener;
    if (!appState || typeof addEventListener !== "function") {
      return null;
    }
    return {
      getCurrentState: () =>
        (typeof appState.currentState === "string"
          ? appState.currentState
          : "active") as MobileAppStateValue,
      subscribe: (listener) => {
        const sub = addEventListener.call(appState, "change", (next) => {
          listener(next as MobileAppStateValue);
        });
        return () => {
          sub?.remove();
        };
      },
    };
  } catch {
    // intentional-fallback: Non-RN test environment fallback degrades cleanly to active state.
    return null;
  }
}

interface MobileForegroundRealtimeBridgeProps {
  readonly queryClient: QueryClient;
  readonly isOnline: boolean;
  readonly isSessionConnected: boolean;
  readonly sessionExpired: boolean;
  readonly connectionKey: string | null;
  readonly baseUrl: string | null;
  readonly authMode: MobileAuthMode | null;
  readonly token: string | null;
  readonly workspaceId: string | null;
  readonly syncController: OfflineSyncController;
  readonly realtimeFetch?: FetchLike | undefined;
  readonly appStateAdapter?: MobileAppStateAdapter | undefined;
}

/**
 * Isolated internal SSE bridge inside `<SyncEngineProvider>`. Owns `AppState` and the strictly
 * unique foreground SSE subscription without re-rendering the `<MobileSdkSyncProvider>` subtree.
 */
function MobileForegroundRealtimeBridge({
  queryClient,
  isOnline,
  isSessionConnected,
  sessionExpired,
  connectionKey,
  baseUrl,
  authMode,
  token,
  workspaceId,
  syncController,
  realtimeFetch,
  appStateAdapter,
}: MobileForegroundRealtimeBridgeProps): null {
  const resolvedAdapter = useMemo(
    () => appStateAdapter ?? resolveReactNativeAppState(),
    [appStateAdapter],
  );
  const [appState, setAppState] = useState<MobileAppStateValue>(() =>
    resolvedAdapter ? resolvedAdapter.getCurrentState() : "active",
  );
  const syncCtx = useOptionalSyncEngine();
  const syncCtxRef = useRef(syncCtx);
  const syncControllerRef = useRef(syncController);
  useEffect(() => {
    syncCtxRef.current = syncCtx;
    syncControllerRef.current = syncController;
  }, [syncController, syncCtx]);

  useEffect(() => {
    if (!resolvedAdapter) {
      setAppState("active");
      return;
    }
    setAppState(resolvedAdapter.getCurrentState());
    return resolvedAdapter.subscribe((nextState) => {
      setAppState(nextState);
    });
  }, [resolvedAdapter]);

  const effectiveFetch = useMemo<FetchLike>(
    () =>
      realtimeFetch ??
      createActiveMobileSseFetch(
        baseUrl ?? undefined,
        authMode ?? undefined,
        token,
        workspaceId,
      ),
    [authMode, baseUrl, realtimeFetch, token, workspaceId],
  );

  const realtimeController = useMemo(
    () =>
      createMobileRealtimeSyncController({
        fetch: effectiveFetch,
        onStateChange: (nextState) => {
          syncCtxRef.current?.realtimeFreshness?.setRealtimeConnected(nextState === "connected");
        },
        onEvent: (event) => {
          const gap = asSyncGapSignal(event);
          if (gap) {
            syncCtxRef.current?.realtimeFreshness?.markCatchupPending();
            applyInkadeEventToQueryCache(queryClient, event);
            return;
          }
          if (event.type === "entity.changed") {
            const engineState = syncCtxRef.current?.engine?.getState();
            const engineActive = Boolean(
              engineState &&
                engineState.bootstrapComplete &&
                engineState.online &&
                engineState.isLeader &&
                !engineState.protocolMismatchBlocked,
            );
            if (engineActive && isReplicaFirstSyncedEntity(event.payload.entity)) {
              syncCtxRef.current?.realtimeFreshness?.markCatchupPending();
              return;
            }
          }
          if (event.type === "sync.poke") {
            syncCtxRef.current?.realtimeFreshness?.markCatchupPending();
            return;
          }
          applyInkadeEventToQueryCache(queryClient, event);
        },
        onRequestSync: () => {
          const currentCtx = syncCtxRef.current;
          if (currentCtx?.realtimeFreshness) {
            currentCtx.realtimeFreshness.requestCatchupPull();
          } else {
            void syncControllerRef.current.flushOfflineQueueNow(true);
          }
        },
      }),
    [effectiveFetch, queryClient],
  );

  useEffect(() => {
    realtimeController.update({
      sessionKey: connectionKey,
      baseUrl,
      token,
      workspaceId,
      appActive: appState === "active",
      online: isOnline,
      connected: isSessionConnected,
      sessionExpired,
    });
  }, [
    appState,
    baseUrl,
    connectionKey,
    isOnline,
    isSessionConnected,
    realtimeController,
    sessionExpired,
    syncCtx?.engine,
    token,
    workspaceId,
  ]);

  useEffect(() => {
    const freshness = syncCtx?.realtimeFreshness;
    if (!freshness) return;
    freshness.setRealtimeConnected(realtimeController.getState() === "connected");
    return () => {
      freshness.setRealtimeConnected(false);
    };
  }, [realtimeController, syncCtx?.realtimeFreshness]);

  useEffect(
    () => () => {
      syncCtxRef.current?.realtimeFreshness?.setRealtimeConnected(false);
      realtimeController.dispose();
    },
    [realtimeController],
  );

  return null;
}

export interface MobileInteractionManagerLike {
  readonly runAfterInteractions: (task: () => void) => { readonly cancel?: () => void } | void;
}

function resolveReactNativeInteractionManager(): MobileInteractionManagerLike | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const rn = require("react-native") as {
      readonly InteractionManager?: MobileInteractionManagerLike | undefined;
    };
    const manager = rn?.InteractionManager;
    if (!manager || typeof manager.runAfterInteractions !== "function") {
      return null;
    }
    return manager;
  } catch {
    // intentional-fallback: Non-RN test environment degrades cleanly without InteractionManager.
    return null;
  }
}

function createMobileHydrationScheduler(
  interactionManager?: MobileInteractionManagerLike | null,
): (run: () => void) => () => void {
  return (run: () => void): (() => void) => {
    const manager = interactionManager ?? resolveReactNativeInteractionManager();
    let cancelled = false;
    if (typeof manager?.runAfterInteractions === "function") {
      const handle = manager.runAfterInteractions(() => {
        if (!cancelled) run();
      });
      return () => {
        cancelled = true;
        handle?.cancel?.();
      };
    }
    run();
    return () => {
      cancelled = true;
    };
  };
}

function MobileProtocolMismatchGuardBridge(): null {
  const syncState = useSyncEngineState();
  const sessionMode = useAppStore((s) => s.sessionMode);
  const blocked =
    sessionMode !== "local_only" &&
    Boolean(syncState?.protocolMismatchBlocked || syncState?.protocolMismatch?.blocked);
  useEffect(() => {
    setMobileProtocolMismatchBlocked(blocked);
    useAppStore.getState().setProtocolMismatchBlocked(blocked);
  }, [blocked]);
  useEffect(
    () => () => {
      setMobileProtocolMismatchBlocked(false);
    },
    [],
  );
  return null;
}

export interface MobileSdkSyncProviderProps {
  readonly children: React.ReactNode;
  readonly queryClient?: QueryClient | undefined;
  readonly controller?: OfflineSyncController | undefined;
  readonly rebaseRegistry?: ActiveEditorRebaseRegistry | undefined;
  readonly createClient?: MobileClientFactory | undefined;
  readonly createLocalSession?:
    | ((input: CreateLocalVaultSessionInput) => Promise<LocalVaultSession>)
    | undefined;
  readonly localVaultSession?: LocalVaultSession | null | undefined;
  readonly realtimeFetch?: FetchLike | undefined;
  readonly appStateAdapter?: MobileAppStateAdapter | undefined;
  readonly interactionManager?: MobileInteractionManagerLike | undefined;
}

/**
 * Root mobile provider mounting `<InkadeSdkProvider>` and `<SyncEngineProvider>` over the EXACT
 * SINGLE `SyncEngine` instance managed by `offline-sync-controller.ts`, OR over a standalone
 * `LocalVaultSession` (`engine={null}`, zero transport/SSE) when `sessionMode === "local_only"`.
 */
export function MobileSdkSyncProvider({
  children,
  queryClient = mobileQueryClient,
  controller = mobileOfflineSyncController,
  rebaseRegistry = mobileEditorRebaseRegistry,
  createClient = createConfiguredInkadeClient,
  createLocalSession = createLocalVaultSession,
  localVaultSession: injectedLocalSession = null,
  realtimeFetch,
  appStateAdapter,
  interactionManager,
}: MobileSdkSyncProviderProps): React.ReactElement {
  const scheduleHydration = useMemo(
    () => createMobileHydrationScheduler(interactionManager),
    [interactionManager],
  );
  const connection = useAppStore((s) => s.connection);
  const sessionMode = useAppStore((s) => s.sessionMode);
  const activeLocalVaultId = useAppStore((s) => s.activeLocalVaultId);
  const activeWorkspaceId = useAppStore((s) => s.activeWorkspaceId);
  const isOnline = useAppStore((s) => s.isOnline);
  const sessionExpired = useAppStore((s) => s.sessionExpired);
  const isLocalOnly = sessionMode === "local_only" && activeLocalVaultId !== null;
  const connectionKey = isLocalOnly ? null : getMobileConnectionSessionKey(connection);

  const fallbackClient = useMemo(() => createDisconnectedInkadeClient(), []);

  let connected: Extract<ConnectionState, { readonly status: "connected" }> | null = null;
  if (!isLocalOnly && connection.status === "connected") {
    connected = connection;
  }
  const baseUrl = connected?.baseUrl ?? null;
  const authMode = connected?.authMode ?? null;
  const token = connected?.token ?? null;
  const workspaceId = activeWorkspaceId ?? connected?.whoami.workspaceId ?? null;

  const client = useMemo<InkadeClient>(() => {
    if (!baseUrl || !authMode) {
      return fallbackClient;
    }
    return createClient(baseUrl, authMode, token);
  }, [authMode, baseUrl, createClient, fallbackClient, token]);

  const [localSessionState, setLocalSessionState] = useState<LocalVaultSession | null>(null);
  let activeLocalSession: LocalVaultSession | null = null;
  if (isLocalOnly && injectedLocalSession !== null && injectedLocalSession.vaultId === activeLocalVaultId) {
    activeLocalSession = injectedLocalSession;
  } else if (isLocalOnly && localSessionState !== null && localSessionState.vaultId === activeLocalVaultId) {
    activeLocalSession = localSessionState;
  }

  useEffect(() => {
    if (!isLocalOnly || !activeLocalVaultId || injectedLocalSession !== null) {
      setLocalSessionState(null);
      return;
    }
    let cancelled = false;
    let mountedSession: LocalVaultSession | null = null;
    void createLocalSession({
      vaultId: activeLocalVaultId,
      invalidationSink: queryClient,
    })
      .then((session) => {
        if (cancelled) {
          void session.dispose().catch((err) => {
            console.warn("[mobile-sdk-sync] failed disposing cancelled local vault session", err);
          });
          return;
        }
        mountedSession = session;
        setLocalSessionState(session);
      })
      .catch((err) => {
        console.warn("[mobile-sdk-sync] failed opening local vault session", err);
      });
    return () => {
      cancelled = true;
      setLocalSessionState(null);
      if (mountedSession) {
        const toDispose = mountedSession;
        mountedSession = null;
        void toDispose.dispose().catch((err) => {
          console.warn("[mobile-sdk-sync] failed disposing local vault session", err);
        });
      }
    };
  }, [activeLocalVaultId, createLocalSession, injectedLocalSession, isLocalOnly, queryClient]);

  useEffect(() => {
    if (!isLocalOnly || !activeLocalSession) {
      return;
    }
    let cancelled = false;
    const runHydrate = (): void => {
      void hydrateQueryClientFromLocalVault(queryClient, activeLocalSession).catch((err) => {
        if (!cancelled) {
          console.warn("[mobile-sdk-sync] failed hydrating query cache from local vault", err);
        }
      });
    };
    runHydrate();
    const unsub = activeLocalSession.replicaController.subscribe(runHydrate);
    return () => {
      cancelled = true;
      unsub();
    };
  }, [activeLocalSession, isLocalOnly, queryClient]);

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
  let activeSession: ActiveMobileSyncSession | null = null;
  if (
    !isLocalOnly &&
    rawSession !== null &&
    connectionKey !== null &&
    rawSession.connectionKey === connectionKey
  ) {
    activeSession = rawSession;
  }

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

  useEffect(
    () => () => {
      void controller.disposeSession().catch((err) => {
        console.warn("[mobile-sdk-sync] failed to dispose sync session on unmount", err);
      });
    },
    [controller],
  );

  const effectiveOutboxStore = isLocalOnly
    ? (activeLocalSession?.stores.outboxStore ?? null)
    : (activeSession?.stores.outboxStore ?? null);
  const effectiveReplicaStore = isLocalOnly
    ? (activeLocalSession?.observedReplicaStore ?? null)
    : (activeSession?.observedReplicaStore ?? null);
  const effectiveReplicaController = isLocalOnly
    ? (activeLocalSession?.replicaController ?? null)
    : (activeSession?.replicaController ?? null);

  const workspaceDataAdapter = useMemo<WorkspaceDataAdapter | null>(() => {
    if (isLocalOnly) {
      if (!activeLocalSession) return null;
      return createLocalVaultAdapter({
        handle: activeLocalSession.handle,
        writer: activeLocalSession.writer,
        isWriteAllowed: () =>
          activeLocalSession.principal.canWrite &&
          !activeLocalSession.handle.readOnlyDueToSchemaMismatch &&
          !activeLocalSession.handle.isFrozen(),
        getDefaultSpaceName: () => inkadeT("mobile.localVault.defaultSpaceName"),
        subscribeReplica: (listener) => activeLocalSession.replicaController.subscribe(listener),
      });
    }
    return createMobileConnectedAdapter({
      client: connected ? client : null,
      engine: activeSession?.engine ?? null,
      replicaStore: activeSession?.observedReplicaStore ?? null,
      searchIndex: activeSession?.stores.searchIndex ?? null,
      workspaceId: workspaceId ? asWorkspaceId(workspaceId) : undefined,
      subscribeReplica: activeSession
        ? (listener) => activeSession.replicaController.subscribe(listener)
        : undefined,
    });
  }, [activeLocalSession, activeSession, client, connected, isLocalOnly, workspaceId]);

  return (
    <InkadeSdkProvider client={client} queryClient={queryClient}>
      <SyncEngineProvider
        engine={isLocalOnly ? null : (activeSession?.engine ?? null)}
        outboxStore={effectiveOutboxStore}
        queryClient={queryClient}
        rebaseRegistry={rebaseRegistry}
        replicaStore={effectiveReplicaStore}
        scheduleHydration={scheduleHydration}
      >
        <MobileProtocolMismatchGuardBridge />
        <MobileForegroundRealtimeBridge
          appStateAdapter={appStateAdapter}
          authMode={authMode}
          baseUrl={baseUrl}
          connectionKey={connectionKey}
          isOnline={isOnline}
          isSessionConnected={connected !== null}
          queryClient={queryClient}
          realtimeFetch={realtimeFetch}
          sessionExpired={sessionExpired}
          syncController={controller}
          token={token}
          workspaceId={workspaceId}
        />
        <MobileLocalVaultContext.Provider value={activeLocalSession}>
          <MobileObjectReplicaContext.Provider value={effectiveReplicaController}>
            <MobileWorkspaceDataAdapterContext.Provider value={workspaceDataAdapter}>
              {children}
            </MobileWorkspaceDataAdapterContext.Provider>
          </MobileObjectReplicaContext.Provider>
        </MobileLocalVaultContext.Provider>
      </SyncEngineProvider>
    </InkadeSdkProvider>
  );
}
