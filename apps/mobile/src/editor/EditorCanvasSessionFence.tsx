import { AUDIT_PRINCIPAL_KINDS, normalizeBaseUrl } from "@inkade/core";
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

export type EditorCanvasSessionFenceDestroyReason =
  | "background"
  | "workspace_switch"
  | "sign_out"
  | "token_revoked"
  | "manual";

export interface EditorCanvasSessionFenceContextValue {
  readonly isProviderMounted: boolean;
  readonly isPrewarmed: boolean;
  readonly prewarmedOrigin: string | null;
  readonly isBundledOffline: boolean;
  readonly fenceEpoch: number;
  readonly activeScopeKey: string | null;
  readonly isReusableInStack: boolean;
  readonly activeDocId: string | null;
  readonly reusedSwitchCount: number;
  readonly lastDestroyReason: EditorCanvasSessionFenceDestroyReason | null;
  readonly markPrewarmed: (origin: string) => void;
  readonly registerActiveDoc: (docId: string) => void;
  readonly recordDocReuse: (fromDocId: string, toDocId: string) => void;
  readonly invalidateFence: (reason?: EditorCanvasSessionFenceDestroyReason) => void;
}

export interface EditorCanvasSessionFenceState {
  readonly fenceEpoch: number;
  readonly activeScopeKey: string | null;
  readonly isAppActive: boolean;
  readonly prewarmedOrigin: string | null;
  readonly activeDocId: string | null;
  readonly reusedSwitchCount: number;
  readonly lastDestroyReason: EditorCanvasSessionFenceDestroyReason | null;
}

const EditorCanvasSessionFenceContext = createContext<{ readonly isProviderMounted: boolean }>({
  isProviderMounted: false,
});

export function resolveEditorCanvasSessionFenceScopeKey(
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
    conn.whoami.principalKind === AUDIT_PRINCIPAL_KINDS.byKey.User
      ? `user:${conn.whoami.userId ?? ""}`
      : `token:${conn.whoami.tokenId ?? ""}`;
  const workspaceId = state.activeWorkspaceId ?? conn.whoami.workspaceId;
  return `${baseUrl}|${conn.authMode}|${principalKey}|${workspaceId}|${state.bundledShellOrigin ?? "remote"}`;
}

function classifyInvalidationReason(
  prevState: MobileAppState | null,
  nextState: MobileAppState,
): EditorCanvasSessionFenceDestroyReason {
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

function createInitialSessionFenceState(): EditorCanvasSessionFenceState {
  const storeState = useAppStore.getState();
  return {
    fenceEpoch: 1,
    activeScopeKey: resolveEditorCanvasSessionFenceScopeKey(storeState),
    isAppActive: AppState.currentState === "active",
    prewarmedOrigin: null,
    activeDocId: null,
    reusedSwitchCount: 0,
    lastDestroyReason: null,
  };
}

let sessionFenceState: EditorCanvasSessionFenceState = createInitialSessionFenceState();
const sessionFenceListeners = new Set<() => void>();

function emitSessionFenceState(): void {
  for (const listener of [...sessionFenceListeners]) {
    listener();
  }
}

export function invalidateEditorCanvasSessionFence(
  reason: EditorCanvasSessionFenceDestroyReason = "manual",
): void {
  const nextScope = resolveEditorCanvasSessionFenceScopeKey(useAppStore.getState());
  const nextAppActive = reason === "background" ? false : AppState.currentState === "active";
  sessionFenceState = {
    fenceEpoch: sessionFenceState.fenceEpoch + 1,
    activeScopeKey: nextScope,
    isAppActive: nextAppActive,
    prewarmedOrigin: null,
    activeDocId: null,
    reusedSwitchCount: 0,
    lastDestroyReason: reason,
  };
  emitSessionFenceState();
}

function syncSessionFenceWithStoreChange(
  nextStore: MobileAppState,
  prevStore: MobileAppState,
): void {
  const nextScope = resolveEditorCanvasSessionFenceScopeKey(nextStore);
  if (nextScope === sessionFenceState.activeScopeKey) return;
  const hadActiveSession =
    sessionFenceState.activeScopeKey !== null ||
    sessionFenceState.activeDocId !== null ||
    sessionFenceState.prewarmedOrigin !== null;
  if (!hadActiveSession && nextScope !== null) {
    sessionFenceState = {
      ...sessionFenceState,
      activeScopeKey: nextScope,
    };
    emitSessionFenceState();
    return;
  }
  const reason = classifyInvalidationReason(prevStore, nextStore);
  sessionFenceState = {
    fenceEpoch: sessionFenceState.fenceEpoch + 1,
    activeScopeKey: nextScope,
    isAppActive: AppState.currentState === "active",
    prewarmedOrigin: null,
    activeDocId: null,
    reusedSwitchCount: 0,
    lastDestroyReason:
      hadActiveSession || nextScope === null ? reason : sessionFenceState.lastDestroyReason,
  };
  emitSessionFenceState();
}

function syncSessionFenceWithAppState(nextAppState: AppStateStatus): void {
  const nextActive = nextAppState === "active";
  if (nextActive === sessionFenceState.isAppActive) return;
  if (!nextActive) {
    sessionFenceState = {
      fenceEpoch: sessionFenceState.fenceEpoch + 1,
      activeScopeKey: resolveEditorCanvasSessionFenceScopeKey(useAppStore.getState()),
      isAppActive: false,
      prewarmedOrigin: null,
      activeDocId: null,
      reusedSwitchCount: 0,
      lastDestroyReason: "background",
    };
  } else {
    sessionFenceState = {
      ...sessionFenceState,
      fenceEpoch: sessionFenceState.fenceEpoch + 1,
      activeScopeKey: resolveEditorCanvasSessionFenceScopeKey(useAppStore.getState()),
      isAppActive: true,
    };
  }
  emitSessionFenceState();
}

let observerMountCount = 0;
let unsubscribeStore: (() => void) | null = null;
let appStateSub: { remove: () => void } | null = null;

function retainSessionFenceObservers(): () => void {
  observerMountCount += 1;
  if (!unsubscribeStore) {
    unsubscribeStore = useAppStore.subscribe(syncSessionFenceWithStoreChange);
  }
  if (!appStateSub) {
    appStateSub = AppState.addEventListener("change", syncSessionFenceWithAppState);
  }
  // Reconcile immediately on mount in case store or AppState mutated before effect ran.
  const currentScope = resolveEditorCanvasSessionFenceScopeKey(useAppStore.getState());
  const currentActive = AppState.currentState === "active";
  if (
    currentScope !== sessionFenceState.activeScopeKey ||
    currentActive !== sessionFenceState.isAppActive
  ) {
    sessionFenceState = {
      ...sessionFenceState,
      activeScopeKey: currentScope,
      isAppActive: currentActive,
    };
    emitSessionFenceState();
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

export function markEditorCanvasSessionFencePrewarmed(origin: string): void {
  if (!sessionFenceState.isAppActive || sessionFenceState.activeScopeKey === null) return;
  if (sessionFenceState.prewarmedOrigin === origin) return;
  sessionFenceState = { ...sessionFenceState, prewarmedOrigin: origin };
  emitSessionFenceState();
}

export function registerEditorCanvasSessionFenceActiveDoc(docId: string): void {
  const scopeKey = resolveEditorCanvasSessionFenceScopeKey(useAppStore.getState());
  if (!scopeKey || AppState.currentState !== "active") return;
  if (sessionFenceState.activeDocId === docId && sessionFenceState.activeScopeKey === scopeKey) {
    return;
  }
  sessionFenceState = {
    ...sessionFenceState,
    activeScopeKey: scopeKey,
    isAppActive: true,
    activeDocId: docId,
  };
  emitSessionFenceState();
}

export function recordEditorCanvasSessionFenceReuse(fromDocId: string, toDocId: string): void {
  const scopeKey = resolveEditorCanvasSessionFenceScopeKey(useAppStore.getState());
  if (!scopeKey || AppState.currentState !== "active") return;
  if (fromDocId === toDocId) return;
  sessionFenceState = {
    ...sessionFenceState,
    activeScopeKey: scopeKey,
    isAppActive: true,
    activeDocId: toDocId,
    reusedSwitchCount: sessionFenceState.reusedSwitchCount + 1,
  };
  emitSessionFenceState();
}

export function getEditorCanvasSessionFenceSnapshot(): EditorCanvasSessionFenceState {
  return sessionFenceState;
}

export function resetEditorCanvasSessionFenceForTesting(): void {
  unsubscribeStore?.();
  unsubscribeStore = null;
  appStateSub?.remove();
  appStateSub = null;
  observerMountCount = 0;
  sessionFenceState = createInitialSessionFenceState();
  emitSessionFenceState();
}

export interface EditorCanvasSessionFenceProviderProps {
  readonly children: React.ReactNode;
}

/**
 * Coordinates the controlled in-detail-stack WebView session fence without floating any
 * cross-route overlay above `router.back()`. Immediately tears down & increments `fenceEpoch`
 * on app background, workspace switch, sign-out, or `401 TOKEN_REVOKED` so zero WebView state
 * leaks across accounts.
 */
export function EditorCanvasSessionFenceProvider({
  children,
}: EditorCanvasSessionFenceProviderProps): React.ReactElement {
  useEffect(() => retainSessionFenceObservers(), []);

  const contextValue = useMemo(() => ({ isProviderMounted: true }), []);

  return (
    <EditorCanvasSessionFenceContext.Provider value={contextValue}>
      {children}
    </EditorCanvasSessionFenceContext.Provider>
  );
}

/**
 * Reads live controlled in-stack editor canvas session fence state and binds lifecycle teardown
 * fences even when an isolated screen renders without `EditorCanvasSessionFenceProvider`.
 */
export function useEditorCanvasSessionFence(): EditorCanvasSessionFenceContextValue {
  const provider = useContext(EditorCanvasSessionFenceContext);
  const bundledShellOrigin = useAppStore((s) => s.bundledShellOrigin);
  const liveScopeKey = useAppStore((s) => resolveEditorCanvasSessionFenceScopeKey(s));

  useEffect(() => retainSessionFenceObservers(), []);

  const snapshot = useSyncExternalStore(
    useCallback((listener: () => void) => {
      sessionFenceListeners.add(listener);
      return () => {
        sessionFenceListeners.delete(listener);
      };
    }, []),
    getEditorCanvasSessionFenceSnapshot,
    getEditorCanvasSessionFenceSnapshot,
  );

  const appActiveNow = AppState.currentState === "active" && snapshot.isAppActive;
  const isReusableInStack = liveScopeKey !== null && appActiveNow;

  const markPrewarmed = useCallback((origin: string) => {
    markEditorCanvasSessionFencePrewarmed(origin);
  }, []);
  const registerActiveDoc = useCallback((docId: string) => {
    registerEditorCanvasSessionFenceActiveDoc(docId);
  }, []);
  const recordDocReuse = useCallback((fromDocId: string, toDocId: string) => {
    recordEditorCanvasSessionFenceReuse(fromDocId, toDocId);
  }, []);
  const invalidateFence = useCallback((reason?: EditorCanvasSessionFenceDestroyReason) => {
    invalidateEditorCanvasSessionFence(reason);
  }, []);

  return useMemo<EditorCanvasSessionFenceContextValue>(
    () => ({
      isProviderMounted: provider.isProviderMounted,
      isPrewarmed: isReusableInStack && snapshot.prewarmedOrigin !== null,
      prewarmedOrigin: isReusableInStack ? snapshot.prewarmedOrigin : null,
      isBundledOffline: Boolean(bundledShellOrigin),
      fenceEpoch: snapshot.fenceEpoch,
      activeScopeKey: liveScopeKey,
      isReusableInStack,
      activeDocId: isReusableInStack ? snapshot.activeDocId : null,
      reusedSwitchCount: snapshot.reusedSwitchCount,
      lastDestroyReason: snapshot.lastDestroyReason,
      markPrewarmed,
      registerActiveDoc,
      recordDocReuse,
      invalidateFence,
    }),
    [
      bundledShellOrigin,
      invalidateFence,
      isReusableInStack,
      liveScopeKey,
      markPrewarmed,
      provider.isProviderMounted,
      recordDocReuse,
      registerActiveDoc,
      snapshot.activeDocId,
      snapshot.fenceEpoch,
      snapshot.lastDestroyReason,
      snapshot.prewarmedOrigin,
      snapshot.reusedSwitchCount,
    ],
  );
}
