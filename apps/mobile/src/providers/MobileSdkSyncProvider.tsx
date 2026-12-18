import type { FetchLike, InkadeClient, ObjectReplicaController } from "@inkade/sdk";
import {
  hydrateQueryClientFromReplica,
  InkadeSdkProvider,
  SyncEngineProvider,
  useInkadeRealtimeSync,
  useOptionalSyncEngine,
  useSyncEngineState,
  type ActiveEditorRebaseRegistry,
} from "@inkade/sdk/react";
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
import { setMobileProtocolMismatchBlocked } from "../api/mobile-client-factory.ts";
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
  readonly realtimeFetch?: FetchLike | undefined;
  readonly appStateAdapter?: MobileAppStateAdapter | undefined;
}

/**
 * Isolated internal SSE bridge inside `<SyncEngineProvider>`. Owns `AppState` and realtime
 * subscription state without re-rendering the `<MobileSdkSyncProvider>` subtree.
 */
function MobileForegroundRealtimeBridge({
  queryClient,
  isOnline,
  isSessionConnected,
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

  const sseEnabled = appState === "active" && isOnline && isSessionConnected;
  const realtime = useInkadeRealtimeSync(queryClient, {
    enabled: sseEnabled,
    ...(realtimeFetch ? { fetch: realtimeFetch } : {}),
  });

  const prevAppStateRef = useRef<MobileAppStateValue>(appState);
  const prevOnlineRef = useRef<boolean>(isOnline);
  const prevEngineRef = useRef(syncCtx?.engine ?? null);
  const catchupTriggeredOnResumeRef = useRef(false);
  const sawRealtimeDropRef = useRef(false);

  useEffect(() => {
    const currentEngine = syncCtx?.engine ?? null;
    if (prevEngineRef.current !== currentEngine) {
      prevEngineRef.current = currentEngine;
      prevAppStateRef.current = appState;
      prevOnlineRef.current = isOnline;
      catchupTriggeredOnResumeRef.current = false;
      sawRealtimeDropRef.current = false;
      return;
    }

    const prevAppState = prevAppStateRef.current;
    const prevOnline = prevOnlineRef.current;
    prevAppStateRef.current = appState;
    prevOnlineRef.current = isOnline;

    const resumedForeground = prevAppState !== "active" && appState === "active";
    const recoveredOnline = !prevOnline && isOnline && appState === "active";

    if (sseEnabled && currentEngine && (resumedForeground || recoveredOnline)) {
      catchupTriggeredOnResumeRef.current = true;
      sawRealtimeDropRef.current = false;
      syncCtx?.realtimeFreshness?.requestCatchupPull();
      return;
    }

    if (!sseEnabled) {
      catchupTriggeredOnResumeRef.current = false;
    }
  }, [appState, isOnline, sseEnabled, syncCtx]);

  useEffect(() => {
    if (!sseEnabled) {
      sawRealtimeDropRef.current = false;
      return;
    }
    if (realtime.state === "reconnecting" || realtime.state === "fatal") {
      sawRealtimeDropRef.current = true;
      return;
    }
    if (realtime.state === "connected") {
      const shouldCatchupOnReconnect =
        sawRealtimeDropRef.current && !catchupTriggeredOnResumeRef.current;
      sawRealtimeDropRef.current = false;
      catchupTriggeredOnResumeRef.current = false;
      if (shouldCatchupOnReconnect) {
        syncCtx?.realtimeFreshness?.requestCatchupPull();
      }
    }
  }, [realtime.state, sseEnabled, syncCtx]);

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
    return manager && typeof manager.runAfterInteractions === "function" ? manager : null;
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
  const blocked = Boolean(
    syncState?.protocolMismatchBlocked || syncState?.protocolMismatch?.blocked,
  );
  useEffect(() => {
    setMobileProtocolMismatchBlocked(blocked);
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
  readonly realtimeFetch?: FetchLike | undefined;
  readonly appStateAdapter?: MobileAppStateAdapter | undefined;
  readonly interactionManager?: MobileInteractionManagerLike | undefined;
}

/**
 * Root mobile provider mounting `<InkadeSdkProvider>` and `<SyncEngineProvider>` over the EXACT
 * SINGLE `SyncEngine` instance managed by `offline-sync-controller.ts`, letting the inner
 * `<SyncEngineProvider>` own SQLite replica hydration in a single coalesced pass, and tearing down
 * cleanly on disconnect/switch.
 */
export function MobileSdkSyncProvider({
  children,
  queryClient = mobileQueryClient,
  controller = mobileOfflineSyncController,
  rebaseRegistry = mobileEditorRebaseRegistry,
  createClient = createConfiguredInkadeClient,
  realtimeFetch,
  appStateAdapter,
  interactionManager,
}: MobileSdkSyncProviderProps): React.ReactElement {
  const scheduleHydration = useMemo(
    () => createMobileHydrationScheduler(interactionManager),
    [interactionManager],
  );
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
        scheduleHydration={scheduleHydration}
      >
        <MobileProtocolMismatchGuardBridge />
        <MobileForegroundRealtimeBridge
          appStateAdapter={appStateAdapter}
          isOnline={isOnline}
          isSessionConnected={connected !== null}
          queryClient={queryClient}
          realtimeFetch={realtimeFetch}
        />
        <MobileObjectReplicaContext.Provider value={activeSession?.replicaController ?? null}>
          {children}
        </MobileObjectReplicaContext.Provider>
      </SyncEngineProvider>
    </InkadeSdkProvider>
  );
}
