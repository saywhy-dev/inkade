import {
  AUDIT_PRINCIPAL_KINDS,
  LEGACY_LOCAL_SYNC_STORAGE_VERSION,
  LOCAL_SYNC_STORAGE_VERSION,
  type WorkspaceId,
} from "@inkade/core";
import { t as inkadeT } from "@inkade/i18n";
import { computeSyncNamespace } from "@inkade/sync-engine";
import {
  isStorageMigrationTerminalComplete,
  shouldResumeStorageMigrationForward,
} from "@inkade/core/worker-safe";
import { readPersistedMobileStorageMigrationRecord } from "../storage/mobile-storage-fence.ts";
import {
  rollbackIncompleteMobileStorageMigration,
  runMobileStorageMigration,
} from "../storage/mobile-storage-migration.ts";
import {
  getSharedMobileSyncStores,
  listPersistedMobileNamespaceSnapshots,
  type MobileSharedSyncStores,
} from "../storage/sync-sqlite-store.ts";
import { useAppStore } from "../store/app-store.ts";
import {
  createActiveMobileSyncTransport,
  createConfiguredInkadeClient,
  createDisconnectedInkadeClient,
  createMobileSessionProbeClient,
  DISCONNECTED_MOBILE_BASE_URL,
  getSharedMobileHttpTransport,
  mobileEditorRebaseRegistry,
  mobileQueryClient,
  setMobileProtocolMismatchBlocked,
} from "./mobile-client-factory.ts";
import {
  executeSignOutWithLifecycle,
  getMobileLifecycleGeneration,
  handleMobileAuthLifecycleEvent,
  handleMobileBootstrapAuthError,
  handleMobileOfflineRecoveryAuthError,
  hasMobileUnsyncedLocalWork,
  isMobileLifecycleWriteAllowed,
  purgeMobileSessionLocalDataWithLifecycle,
  reconcileMobileSessionFenceOnStartup,
  registerMobileLifecycleRuntimeHooks,
  resumeMobileSessionAfterRelogin,
  switchMobileWorkspaceWithLifecycle,
  type MobileSignOutExecutionOptions,
} from "./mobile-session-lifecycle.ts";
import {
  createOfflineSyncController,
  type ActiveMobileSyncSession,
  type OfflineSyncController,
} from "./offline-sync-controller.ts";

export { signOutOutcomeMessage, type SignOutOutcome } from "./mobile-sign-out-outcome.ts";

export {
  createActiveMobileSyncTransport,
  createConfiguredInkadeClient,
  createDisconnectedInkadeClient,
  createMobileSessionProbeClient,
  DISCONNECTED_MOBILE_BASE_URL,
  getMobileLifecycleGeneration,
  getSharedMobileHttpTransport,
  handleMobileBootstrapAuthError,
  handleMobileOfflineRecoveryAuthError,
  hasMobileUnsyncedLocalWork,
  mobileEditorRebaseRegistry,
  mobileQueryClient,
  reconcileMobileSessionFenceOnStartup,
  resumeMobileSessionAfterRelogin,
};

export function resolveMobileSyncNamespace(): string {
  const state = useAppStore.getState();
  if (state.connection.status !== "connected") {
    return "default";
  }
  const { baseUrl, whoami } = state.connection;
  const workspaceId = state.activeWorkspaceId ?? whoami.workspaceId;
  const principalId =
    whoami.principalKind === AUDIT_PRINCIPAL_KINDS.byKey.User
      ? `user:${whoami.userId ?? ""}`
      : `token:${whoami.tokenId ?? ""}`;
  return computeSyncNamespace({
    serverOrigin: baseUrl,
    serverInstanceId: whoami.serverInstanceId ?? null,
    workspaceId,
    principalId,
  });
}

async function ensureMobileStorageMigrationForRuntime(): Promise<void> {
  const migration = readPersistedMobileStorageMigrationRecord();
  if (
    migration.status === "ok" &&
    !shouldResumeStorageMigrationForward(migration.record) &&
    !isStorageMigrationTerminalComplete(migration.record)
  ) {
    await rollbackIncompleteMobileStorageMigration();
  }
  if (
    LOCAL_SYNC_STORAGE_VERSION <= LEGACY_LOCAL_SYNC_STORAGE_VERSION &&
    migration.status !== "corrupt" &&
    !(migration.status === "ok" && shouldResumeStorageMigrationForward(migration.record))
  ) {
    return;
  }
  const state = useAppStore.getState();
  if (state.connection.status !== "connected") {
    return;
  }
  const { baseUrl, whoami } = state.connection;
  const workspaceId = state.activeWorkspaceId ?? whoami.workspaceId;
  const principalId =
    whoami.principalKind === AUDIT_PRINCIPAL_KINDS.byKey.User
      ? `user:${typeof whoami.userId === "string" ? whoami.userId : ""}`
      : `token:${typeof whoami.tokenId === "string" ? whoami.tokenId : ""}`;
  await runMobileStorageMigration({
    identity: {
      serverOrigin: baseUrl,
      serverInstanceId: whoami.serverInstanceId ?? null,
      workspaceId,
      principalId,
    },
  });
}

export async function getActiveMobileSyncStores(): Promise<MobileSharedSyncStores> {
  await ensureMobileStorageMigrationForRuntime();
  return getSharedMobileSyncStores(resolveMobileSyncNamespace());
}

let onSyncSuccessHaptic: (() => void) | null = null;

export function registerMobileSyncSuccessHaptic(handler: () => void): void {
  onSyncSuccessHaptic = handler;
}

export const mobileOfflineSyncController: OfflineSyncController = createOfflineSyncController({
  getStores: getActiveMobileSyncStores,
  ensureStorageMigration: ensureMobileStorageMigrationForRuntime,
  getPersistedNamespaces: listPersistedMobileNamespaceSnapshots,
  getConnection: () => useAppStore.getState().connection,
  getIsOnline: () => useAppStore.getState().isOnline,
  createTransport: (baseUrl, authMode, token) =>
    createActiveMobileSyncTransport(baseUrl, authMode, token),
  editorRebaseBridge: mobileEditorRebaseRegistry.bridge,
  invalidationSink: mobileQueryClient,
  isWriteAllowed: (namespace) => isMobileLifecycleWriteAllowed(namespace),
  setSyncState: (syncing, pendingCount, deadLetterCount) => {
    useAppStore.getState().setSyncState(syncing, pendingCount, deadLetterCount);
  },
  onApplied: (_state, { silent, appliedCount }) => {
    useAppStore.getState().bumpWebRefresh();
    if (!silent && appliedCount > 0) {
      onSyncSuccessHaptic?.();
      useAppStore.getState().showToast({
        message: inkadeT("mobile.offline.flushedToast", { applied: appliedCount }),
        tone: "success",
      });
    }
  },
  onConflicts: async (conflictCount) => {
    const active = mobileOfflineSyncController.getActiveSession();
    if (active) {
      await active.replicaController.refreshFromStores();
    }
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
  onProtocolMismatchBlocked: () => {
    useAppStore.getState().showToast({
      message: inkadeT("mobile.offline.protocolBlockedNotice"),
      tone: "error",
    });
  },
  onProtocolMismatchGuardChange: (blocked) => {
    setMobileProtocolMismatchBlocked(blocked);
  },
  onAuthAction: async (action) => {
    const outcome = await handleMobileAuthLifecycleEvent(action);
    if (!outcome.handled) {
      return;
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

export function setMobileSyncOnline(online: boolean): void {
  mobileOfflineSyncController.setOnline(online);
}

export function disposeMobileSyncSession(): Promise<void> {
  return mobileOfflineSyncController.disposeSession();
}

registerMobileLifecycleRuntimeHooks({
  getActiveNamespace: resolveMobileSyncNamespace,
  flushEngineDrafts: async () => {
    const active = getActiveMobileSyncSession();
    if (active) {
      await active.engine.flushLocalDraftsNow();
    }
  },
  interruptAndDisposeSession: async () => {
    mobileOfflineSyncController.interruptSync();
    await mobileOfflineSyncController.disposeSession();
  },
  getSyncController: () => mobileOfflineSyncController,
});

/**
 * Flushes pending offline mutations with a module-level single-flight lock so reconnect events,
 * foreground transitions, and manual sync taps never race against duplicate replays.
 */
export function flushOfflineQueueNow(silent = false): Promise<void> {
  return mobileOfflineSyncController.flushOfflineQueueNow(silent);
}

/**
 * Physically deletes SQLite namespaces and clears user-scoped credentials, KV keys, WebView storage,
 * React Query caches, and shared HTTP transports through `SessionLifecycleController`.
 */
export function purgeMobileLocalSessionData(): Promise<void> {
  return purgeMobileSessionLocalDataWithLifecycle();
}

export interface SwitchMobileWorkspaceOptions {
  readonly clientFactory?: typeof createConfiguredInkadeClient | undefined;
  readonly controller?: OfflineSyncController | undefined;
  readonly triggerPull?: boolean | undefined;
}

/**
 * Switches the active mobile workspace through `SessionLifecycleController.switchWorkspace`, keeping
 * monotonic generation fences and leaving prior session/caches intact on error.
 */
export async function switchMobileWorkspace(
  workspaceId: WorkspaceId,
  options?: SwitchMobileWorkspaceOptions,
): Promise<boolean> {
  const result = await switchMobileWorkspaceWithLifecycle(workspaceId, options);
  return result.switched;
}

export type SignOutMobileSessionOptions = MobileSignOutExecutionOptions;

/**
 * Executes voluntary sign-out through `SessionLifecycleController` (fail-closed pre-check, bounded
 * remote revocation, 5-step physical SQLite wipe, and guaranteed `finally` credential/WebView cleanup).
 */
export function executeSignOutMobileSession(
  onSignedOut: () => void,
  options?: SignOutMobileSessionOptions,
) {
  return executeSignOutWithLifecycle(onSignedOut, options);
}
