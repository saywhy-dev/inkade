import { normalizeBaseUrl } from "@inkade/core";
import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useSyncExternalStore,
} from "react";
import { AppState, type AppStateStatus } from "react-native";
import { useAppStore, type MobileAppState } from "../store/app-store.ts";

export type EditorCanvasPoolDestroyReason =
  | "background"
  | "workspace_switch"
  | "sign_out"
  | "token_revoked"
  | "manual";

export interface EditorCanvasPoolContextValue {
  readonly isProviderMounted: boolean;
  readonly isPrewarmed: boolean;
  readonly prewarmedOrigin: string | null;
  readonly isBundledOffline: boolean;
  readonly poolEpoch: number;
  readonly activeScopeKey: string | null;
  readonly isReusableInStack: boolean;
  readonly activeDocId: string | null;
  readonly reusedSwitchCount: number;
  readonly lastDestroyReason: EditorCanvasPoolDestroyReason | null;
  readonly markPrewarmed: (origin: string) => void;
  readonly registerActiveDoc: (docId: string) => void;
  readonly recordDocReuse: (fromDocId: string, toDocId: string) => void;
  readonly invalidatePool: (reason?: EditorCanvasPoolDestroyReason) => void;
}

export interface EditorCanvasPoolState {
  readonly poolEpoch: number;
  readonly activeScopeKey: string | null;
  readonly isAppActive: boolean;
  readonly prewarmedOrigin: string | null;
  readonly activeDocId: string | null;
  readonly reusedSwitchCount: number;
  readonly lastDestroyReason: EditorCanvasPoolDestroyReason | null;
}

const EditorCanvasPoolContext = createContext<{ readonly isProviderMounted: boolean }>({
  isProviderMounted: false,
});

export function resolveEditorCanvasPoolScopeKey(
  state: Pick<
    MobileAppState,
    "connection" | "activeWorkspaceId" | "sessionExpired" | "fetchStatus" | "bundledShellOrigin"
  >,
): string | null {
  if (state.connection.status !== "connected") return null;
  if (state.sessionExpired || state.fetchStatus === "revoked") return null;
  const conn = state.connection;
  const baseUrl = normalizeBaseUrl(conn.baseUrl);
  const principalKey =
    conn.whoami.principalKind === "user"
      ? `user:${conn.whoami.userId ?? ""}`
      : `token:${conn.whoami.tokenId ?? ""}`;
  const workspaceId = state.activeWorkspaceId ?? conn.whoami.workspaceId;
  return `${baseUrl}|${conn.authMode}|${principalKey}|${workspaceId}|${state.bundledShellOrigin ?? "remote"}`;
}

function classifyInvalidationReason(
  prevState: MobileAppState | null,
  nextState: MobileAppState,
): EditorCanvasPoolDestroyReason {
  if (nextState.fetchStatus === "revoked" || nextState.sessionExpired) {
    return "token_revoked";
  }
  if (nextState.connection.status !== "connected") {
    return "sign_out";
  }
  if (prevState && prevState.connection.status === "connected") {
    const prevBase = normalizeBaseUrl(prevState.connection.baseUrl);
    const nextBase = normalizeBaseUrl(nextState.connection.baseUrl);
    const prevPrincipal = prevState.connection.whoami.userId ?? prevState.connection.whoami.tokenId;
    const nextPrincipal = nextState.connection.whoami.userId ?? nextState.connection.whoami.tokenId;
    if (prevBase !== nextBase || prevPrincipal !== nextPrincipal) {
      return "sign_out";
    }
  }
  return "workspace_switch";
}

function createInitialPoolState(): EditorCanvasPoolState {
  const storeState = useAppStore.getState();
  return {
    poolEpoch: 1,
    activeScopeKey: resolveEditorCanvasPoolScopeKey(storeState),
    isAppActive: AppState.currentState === "active",
    prewarmedOrigin: null,
    activeDocId: null,
    reusedSwitchCount: 0,
    lastDestroyReason: null,
  };
}

let poolState: EditorCanvasPoolState = createInitialPoolState();
const poolListeners = new Set<() => void>();

function emitPoolState(): void {
  for (const listener of [...poolListeners]) {
    listener();
  }
}

export function invalidateEditorCanvasPool(
  reason: EditorCanvasPoolDestroyReason = "manual",
): void {
  const nextScope = resolveEditorCanvasPoolScopeKey(useAppStore.getState());
  const nextAppActive = reason === "background" ? false : AppState.currentState === "active";
  poolState = {
    poolEpoch: poolState.poolEpoch + 1,
    activeScopeKey: nextScope,
    isAppActive: nextAppActive,
    prewarmedOrigin: null,
    activeDocId: null,
    reusedSwitchCount: 0,
    lastDestroyReason: reason,
  };
  emitPoolState();
}

function syncPoolWithStoreChange(
  nextStore: MobileAppState,
  prevStore: MobileAppState,
): void {
  const nextScope = resolveEditorCanvasPoolScopeKey(nextStore);
  if (nextScope === poolState.activeScopeKey) return;
  const hadActiveSession =
    poolState.activeScopeKey !== null ||
    poolState.activeDocId !== null ||
    poolState.prewarmedOrigin !== null;
  if (!hadActiveSession && nextScope !== null) {
    poolState = {
      ...poolState,
      activeScopeKey: nextScope,
    };
    emitPoolState();
    return;
  }
  const reason = classifyInvalidationReason(prevStore, nextStore);
  poolState = {
    poolEpoch: poolState.poolEpoch + 1,
    activeScopeKey: nextScope,
    isAppActive: AppState.currentState === "active",
    prewarmedOrigin: null,
    activeDocId: null,
    reusedSwitchCount: 0,
    lastDestroyReason: hadActiveSession || nextScope === null ? reason : poolState.lastDestroyReason,
  };
  emitPoolState();
}

function syncPoolWithAppState(nextAppState: AppStateStatus): void {
  const nextActive = nextAppState === "active";
  if (nextActive === poolState.isAppActive) return;
  if (!nextActive) {
    poolState = {
      poolEpoch: poolState.poolEpoch + 1,
      activeScopeKey: resolveEditorCanvasPoolScopeKey(useAppStore.getState()),
      isAppActive: false,
      prewarmedOrigin: null,
      activeDocId: null,
      reusedSwitchCount: 0,
      lastDestroyReason: "background",
    };
  } else {
    poolState = {
      ...poolState,
      poolEpoch: poolState.poolEpoch + 1,
      activeScopeKey: resolveEditorCanvasPoolScopeKey(useAppStore.getState()),
      isAppActive: true,
    };
  }
  emitPoolState();
}

let observerMountCount = 0;
let unsubscribeStore: (() => void) | null = null;
let appStateSub: { remove: () => void } | null = null;

function retainPoolObservers(): () => void {
  observerMountCount += 1;
  if (!unsubscribeStore) {
    unsubscribeStore = useAppStore.subscribe(syncPoolWithStoreChange);
  }
  if (!appStateSub) {
    appStateSub = AppState.addEventListener("change", syncPoolWithAppState);
  }
  // Reconcile immediately on mount in case store or AppState mutated before effect ran.
  const currentScope = resolveEditorCanvasPoolScopeKey(useAppStore.getState());
  const currentActive = AppState.currentState === "active";
  if (currentScope !== poolState.activeScopeKey || currentActive !== poolState.isAppActive) {
    poolState = {
      ...poolState,
      activeScopeKey: currentScope,
      isAppActive: currentActive,
    };
    emitPoolState();
  }
  return () => {
    observerMountCount = Math.max(0, observerMountCount - 1);
    if (observerMountCount === 0) {
      unsubscribeStore?.();
      unsubscribeStore = null;
      appStateSub?.remove();
      appStateSub = null;
    }
  };
}

export function markEditorCanvasPoolPrewarmed(origin: string): void {
  if (!poolState.isAppActive || poolState.activeScopeKey === null) return;
  if (poolState.prewarmedOrigin === origin) return;
  poolState = { ...poolState, prewarmedOrigin: origin };
  emitPoolState();
}

export function registerEditorCanvasPoolActiveDoc(docId: string): void {
  const scopeKey = resolveEditorCanvasPoolScopeKey(useAppStore.getState());
  if (!scopeKey || AppState.currentState !== "active") return;
  if (poolState.activeDocId === docId && poolState.activeScopeKey === scopeKey) return;
  poolState = {
    ...poolState,
    activeScopeKey: scopeKey,
    isAppActive: true,
    activeDocId: docId,
  };
  emitPoolState();
}

export function recordEditorCanvasPoolReuse(fromDocId: string, toDocId: string): void {
  const scopeKey = resolveEditorCanvasPoolScopeKey(useAppStore.getState());
  if (!scopeKey || AppState.currentState !== "active") return;
  if (fromDocId === toDocId) return;
  poolState = {
    ...poolState,
    activeScopeKey: scopeKey,
    isAppActive: true,
    activeDocId: toDocId,
    reusedSwitchCount: poolState.reusedSwitchCount + 1,
  };
  emitPoolState();
}

export function getEditorCanvasPoolSnapshot(): EditorCanvasPoolState {
  return poolState;
}

export function resetEditorCanvasPoolForTesting(): void {
  unsubscribeStore?.();
  unsubscribeStore = null;
  appStateSub?.remove();
  appStateSub = null;
  observerMountCount = 0;
  poolState = createInitialPoolState();
  emitPoolState();
}

export interface EditorCanvasPreloadProviderProps {
  readonly children: React.ReactNode;
  readonly enabled?: boolean | undefined;
}

/**
 * Coordinates the controlled in-detail-stack WebView pool without floating any cross-route overlay
 * above `router.back()`. Immediately tears down & increments `poolEpoch` on app background,
 * workspace switch, sign-out, or `401 TOKEN_REVOKED` so zero WebView state leaks across accounts.
 */
export function EditorCanvasPreloadProvider({
  children,
}: EditorCanvasPreloadProviderProps): React.ReactElement {
  useEffect(() => retainPoolObservers(), []);

  const contextValue = useMemo(() => ({ isProviderMounted: true }), []);

  return (
    <EditorCanvasPoolContext.Provider value={contextValue}>
      {children}
    </EditorCanvasPoolContext.Provider>
  );
}

/**
 * Reads live controlled in-stack editor canvas pool state and binds lifecycle teardown fences
 * even when an isolated screen renders without `EditorCanvasPreloadProvider`.
 */
export function useEditorCanvasPool(): EditorCanvasPoolContextValue {
  const provider = useContext(EditorCanvasPoolContext);
  const bundledShellOrigin = useAppStore((s) => s.bundledShellOrigin);
  const liveScopeKey = useAppStore((s) => resolveEditorCanvasPoolScopeKey(s));

  useEffect(() => retainPoolObservers(), []);

  const snapshot = useSyncExternalStore(
    useCallback((listener: () => void) => {
      poolListeners.add(listener);
      return () => {
        poolListeners.delete(listener);
      };
    }, []),
    getEditorCanvasPoolSnapshot,
    getEditorCanvasPoolSnapshot,
  );

  const appActiveNow = AppState.currentState === "active" && snapshot.isAppActive;
  const isReusableInStack = liveScopeKey !== null && appActiveNow;

  const markPrewarmed = useCallback((origin: string) => {
    markEditorCanvasPoolPrewarmed(origin);
  }, []);
  const registerActiveDoc = useCallback((docId: string) => {
    registerEditorCanvasPoolActiveDoc(docId);
  }, []);
  const recordDocReuse = useCallback((fromDocId: string, toDocId: string) => {
    recordEditorCanvasPoolReuse(fromDocId, toDocId);
  }, []);
  const invalidatePool = useCallback((reason?: EditorCanvasPoolDestroyReason) => {
    invalidateEditorCanvasPool(reason);
  }, []);

  return useMemo<EditorCanvasPoolContextValue>(
    () => ({
      isProviderMounted: provider.isProviderMounted,
      isPrewarmed: isReusableInStack && snapshot.prewarmedOrigin !== null,
      prewarmedOrigin: isReusableInStack ? snapshot.prewarmedOrigin : null,
      isBundledOffline: Boolean(bundledShellOrigin),
      poolEpoch: snapshot.poolEpoch,
      activeScopeKey: liveScopeKey,
      isReusableInStack,
      activeDocId: isReusableInStack ? snapshot.activeDocId : null,
      reusedSwitchCount: snapshot.reusedSwitchCount,
      lastDestroyReason: snapshot.lastDestroyReason,
      markPrewarmed,
      registerActiveDoc,
      recordDocReuse,
      invalidatePool,
    }),
    [
      bundledShellOrigin,
      invalidatePool,
      isReusableInStack,
      liveScopeKey,
      markPrewarmed,
      provider.isProviderMounted,
      recordDocReuse,
      registerActiveDoc,
      snapshot.activeDocId,
      snapshot.lastDestroyReason,
      snapshot.poolEpoch,
      snapshot.prewarmedOrigin,
      snapshot.reusedSwitchCount,
    ],
  );
}
