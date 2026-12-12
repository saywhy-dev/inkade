import {
  asWorkspaceId,
  ENTITY_TYPE_MANIFEST_HASH,
  SYNC_SCHEMA_VERSION,
  type WorkspaceId,
} from "@inkade/core";
import { t as inkadeT } from "@inkade/i18n";
import { inkadeQueryKeys, type WhoAmIScopeResponse } from "@inkade/sdk";
import { computeSyncNamespace } from "@inkade/sync-engine";
import { clearOfflineShellWebViewStorage } from "../../modules/inkade-offline-shell/index.ts";
import { clearCredentials } from "../storage/credentials.ts";
import { purgeMobileUserKvData } from "../storage/session-purge.ts";
import {
  getSharedMobileSyncStores,
  purgeAllMobileSyncStores,
  type MobileSharedSyncStores,
} from "../storage/sync-sqlite-store.ts";
import { useAppStore } from "../store/app-store.ts";
import { clearCachedWhoami } from "../store/whoami-cache.ts";
import {
  createActiveMobileSyncTransport,
  createConfiguredInkadeClient,
  createDisconnectedInkadeClient,
  DISCONNECTED_MOBILE_BASE_URL,
  getSharedMobileHttpTransport,
  mobileEditorRebaseRegistry,
  mobileQueryClient,
  registerMobileTokenRevokedHandler,
  resetSharedMobileHttpTransport,
  restoreSharedMobileHttpTransport,
  snapshotSharedMobileHttpTransport,
} from "./mobile-client-factory.ts";
import {
  createOfflineSyncController,
  type ActiveMobileSyncSession,
  type OfflineSyncController,
} from "./offline-sync-controller.ts";
import {
  attemptRemoteSignOut,
  resolveRemoteStatus,
  type RemoteSignOutAttempt,
  type SignOutOutcome,
} from "./mobile-sign-out-outcome.ts";

export { signOutOutcomeMessage, type SignOutOutcome } from "./mobile-sign-out-outcome.ts";

export {
  createActiveMobileSyncTransport,
  createConfiguredInkadeClient,
  createDisconnectedInkadeClient,
  DISCONNECTED_MOBILE_BASE_URL,
  getSharedMobileHttpTransport,
  mobileEditorRebaseRegistry,
  mobileQueryClient,
};

export const MOBILE_SYNC_SCHEMA_CONTRACT = {
  schemaVersion: SYNC_SCHEMA_VERSION,
  manifestHash: ENTITY_TYPE_MANIFEST_HASH,
} as const;

export function resolveMobileSyncNamespace(): string {
  const state = useAppStore.getState();
  if (state.connection.status !== "connected") {
    return "default";
  }
  const { baseUrl, whoami } = state.connection;
  const workspaceId = state.activeWorkspaceId ?? whoami.workspaceId;
  const principalId =
    whoami.principalKind === "user"
      ? `user:${whoami.userId ?? ""}`
      : `token:${whoami.tokenId ?? ""}`;
  return computeSyncNamespace({
    serverOrigin: baseUrl,
    serverInstanceId: whoami.serverInstanceId ?? null,
    workspaceId,
    principalId,
  });
}

export function getActiveMobileSyncStores(): Promise<MobileSharedSyncStores> {
  return getSharedMobileSyncStores(resolveMobileSyncNamespace());
}

let onSyncSuccessHaptic: (() => void) | null = null;

export function registerMobileSyncSuccessHaptic(handler: () => void): void {
  onSyncSuccessHaptic = handler;
}

export const mobileOfflineSyncController: OfflineSyncController = createOfflineSyncController({
  getStores: getActiveMobileSyncStores,
  getConnection: () => useAppStore.getState().connection,
  getIsOnline: () => useAppStore.getState().isOnline,
  createTransport: (baseUrl, authMode, token) =>
    createActiveMobileSyncTransport(baseUrl, authMode, token),
  editorRebaseBridge: mobileEditorRebaseRegistry.bridge,
  setSyncState: (syncing, pendingCount, deadLetterCount) => {
    useAppStore.getState().setSyncState(syncing, pendingCount, deadLetterCount);
  },
  onApplied: async (_state, { silent, appliedCount }) => {
    await mobileQueryClient.invalidateQueries({ queryKey: inkadeQueryKeys.all });
    useAppStore.getState().bumpWebRefresh();
    if (!silent) {
      onSyncSuccessHaptic?.();
      useAppStore.getState().showToast({
        message: inkadeT("mobile.offline.flushedToast", { applied: appliedCount }),
        tone: "success",
      });
    }
  },
  onConflicts: async (conflictCount) => {
    await mobileQueryClient.invalidateQueries({ queryKey: inkadeQueryKeys.all });
    useAppStore.getState().showToast({
      message: inkadeT("mobile.offline.conflictToast", { count: conflictCount }),
      tone: "warning",
    });
  },
  onDeadLetters: (newDeadCount) => {
    useAppStore.getState().showToast({
      message: inkadeT("mobile.offline.deadLetterToast", { count: newDeadCount }),
      tone: "error",
    });
  },
  onDroppedLegacyMutations: (droppedCount) => {
    useAppStore.getState().showToast({
      message: inkadeT("mobile.offline.droppedLegacyToast", { count: droppedCount }),
      tone: "warning",
    });
  },
  onAuthAction: (action) => {
    if (action.kind === "token_revoked") {
      void purgeMobileLocalSessionData();
    }
    useAppStore.getState().showToast({
      message:
        action.kind === "token_revoked"
          ? inkadeT("sync.authRevokedTitle")
          : inkadeT("sync.authExpiredTitle"),
      tone: "error",
    });
  },
  onRetryableFailure: () => {
    useAppStore.getState().showToast({
      message: inkadeT("mobile.offline.bannerOffline"),
      tone: "warning",
    });
  },
});

export function getActiveMobileSyncSession(): ActiveMobileSyncSession | null {
  return mobileOfflineSyncController.getActiveSession();
}

export function ensureActiveMobileSyncSession(): Promise<ActiveMobileSyncSession | null> {
  return mobileOfflineSyncController.ensureActiveSession();
}

export function subscribeMobileSyncSession(listener: () => void): () => void {
  return mobileOfflineSyncController.subscribeSession(listener);
}

export function setMobileSyncOnline(online: boolean): void {
  mobileOfflineSyncController.setOnline(online);
}

export function disposeMobileSyncSession(): Promise<void> {
  return mobileOfflineSyncController.disposeSession();
}

/**
 * Flushes pending offline mutations with a module-level single-flight lock so reconnect events,
 * foreground transitions, and manual sync taps never race against duplicate replays.
 */
export function flushOfflineQueueNow(silent = false): Promise<void> {
  return mobileOfflineSyncController.flushOfflineQueueNow(silent);
}

/**
 * Wipes every local user-scoped persistence layer (active SyncEngine, SQLite replica/outbox/FTS5,
 * reading progress, theme preferences, active workspace ID, crash drafts, cached whoami,
 * WebView WebStorage/cookies, React Query cache, and cached transport) on sign-out, account/server
 * switch, or 401/403 token revocation.
 */
export async function purgeMobileLocalSessionData(): Promise<void> {
  const activeNamespace = resolveMobileSyncNamespace();
  await disposeMobileSyncSession();
  resetSharedMobileHttpTransport();
  clearCachedWhoami();
  purgeMobileUserKvData();
  useAppStore.getState().setActiveWorkspaceId(null);
  mobileQueryClient.clear();
  mobileQueryClient.getMutationCache().clear();
  await Promise.all([
    purgeAllMobileSyncStores([activeNamespace]).catch(() => undefined),
    clearOfflineShellWebViewStorage().catch(() => undefined),
  ]);
}

registerMobileTokenRevokedHandler(() => {
  void purgeMobileLocalSessionData();
});

export interface SwitchMobileWorkspaceOptions {
  readonly clientFactory?: typeof createConfiguredInkadeClient | undefined;
  readonly controller?: OfflineSyncController | undefined;
  readonly triggerPull?: boolean | undefined;
}

/**
 * Switches the active mobile workspace by validating membership via `GET /api/v1/whoami` with
 * `X-Inkade-Workspace`, then rotating transport, disposing the prior `SyncEngine`, clearing
 * React Query caches, initializing the target workspace's `SyncNamespace`, and triggering a pull.
 * On 403 or network error, leaves the previous workspace connection and caches completely intact.
 */
export async function switchMobileWorkspace(
  workspaceId: WorkspaceId,
  options?: SwitchMobileWorkspaceOptions,
): Promise<boolean> {
  const state = useAppStore.getState();
  if (state.connection.status !== "connected") {
    return false;
  }
  const cleanTarget = typeof workspaceId === "string" ? workspaceId.trim() : "";
  if (!cleanTarget) {
    return false;
  }

  const targetWorkspaceId = asWorkspaceId(cleanTarget);
  const prevConnection = state.connection;
  const prevTransportSnapshot = snapshotSharedMobileHttpTransport();
  const makeClient = options?.clientFactory ?? createConfiguredInkadeClient;

  let nextWhoami: WhoAmIScopeResponse;
  try {
    const probeClient = makeClient(
      prevConnection.baseUrl,
      prevConnection.authMode,
      prevConnection.token,
      targetWorkspaceId,
    );
    nextWhoami = await probeClient.auth.whoami();
  } catch {
    restoreSharedMobileHttpTransport(prevTransportSnapshot);
    return false;
  }

  const latestConn = useAppStore.getState().connection;
  if (
    latestConn.status !== "connected" ||
    latestConn.baseUrl !== prevConnection.baseUrl ||
    latestConn.authMode !== prevConnection.authMode ||
    latestConn.token !== prevConnection.token
  ) {
    restoreSharedMobileHttpTransport(prevTransportSnapshot);
    return false;
  }

  const activeController = options?.controller ?? mobileOfflineSyncController;
  await activeController.disposeSession();
  prevTransportSnapshot.transport?.resetFetchStatus("idle");
  resetSharedMobileHttpTransport();
  mobileQueryClient.clear();
  mobileQueryClient.getMutationCache().clear();

  useAppStore.getState().setActiveWorkspaceId(nextWhoami.workspaceId);
  useAppStore.getState().setConnectionReady({
    baseUrl: prevConnection.baseUrl,
    authMode: prevConnection.authMode,
    ...(prevConnection.token ? { token: prevConnection.token } : {}),
    whoami: nextWhoami,
  });

  try {
    const nextSession = await activeController.ensureActiveSession();
    if (nextSession && options?.triggerPull !== false) {
      await activeController.flushOfflineQueueNow(true);
    }
  } catch (syncErr) {
    console.warn("[mobile-sync] workspace sync re-initialization failed", syncErr);
  }

  return true;
}

const DEFAULT_SIGN_OUT_REVOKE_TIMEOUT_MS = 3_000;

export interface SignOutMobileSessionOptions {
  readonly revokeTimeoutMs?: number | undefined;
  readonly clientFactory?: typeof createConfiguredInkadeClient | undefined;
  readonly clearCredentialsFn?: (() => Promise<void>) | undefined;
}

/**
 * Pure runtime implementation for signing out of the active mobile session: performs a bounded
 * server-side revocation attempt (`tokens.revokeSelf` for bearer tokens or `auth.signOut` for a
 * real user session), clears stored credentials and all user-scoped KV/SQLite/WebView/query caches,
 * resets store state, invokes `onSignedOut`, and returns an honest structured outcome. Local cleanup
 * is never reported as remote revocation unless the server positively confirmed it.
 */
export async function executeSignOutMobileSession(
  onSignedOut: () => void,
  options?: SignOutMobileSessionOptions,
): Promise<SignOutOutcome> {
  const state = useAppStore.getState();
  const conn = state.connection;
  let attempt: RemoteSignOutAttempt = "skipped";
  if (conn.status === "connected") {
    const workspaceId = state.activeWorkspaceId ?? conn.whoami.workspaceId;
    const makeClient = options?.clientFactory ?? createConfiguredInkadeClient;
    const timeoutMs = options?.revokeTimeoutMs ?? DEFAULT_SIGN_OUT_REVOKE_TIMEOUT_MS;
    if (conn.whoami.principalKind === "token") {
      attempt = await attemptRemoteSignOut(
        () =>
          makeClient(conn.baseUrl, conn.authMode, conn.token, workspaceId).tokens.revokeSelf(),
        timeoutMs,
      );
    } else {
      attempt = await attemptRemoteSignOut(
        () => makeClient(conn.baseUrl, conn.authMode, conn.token, workspaceId).auth.signOut(),
        timeoutMs,
      );
    }
  }

  let localCleared = true;
  try {
    await (options?.clearCredentialsFn ?? clearCredentials)();
  } catch {
    localCleared = false;
  }
  try {
    await purgeMobileLocalSessionData();
  } catch {
    localCleared = false;
  }
  try {
    useAppStore.getState().clearConnection();
  } catch {
    localCleared = false;
  }
  onSignedOut();

  return {
    remoteStatus: resolveRemoteStatus(
      attempt,
      conn.status === "connected" ? conn.whoami.principalKind : "token",
      conn.status === "connected" && conn.authMode === "local-auto",
    ),
    localCleared,
  };
}
