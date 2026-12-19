import { t as inkadeT } from "@inkade/i18n";
import type { InkadeClient } from "@inkade/sdk";
import type { SyncEngine } from "@inkade/sync-engine";
import { router } from "expo-router";
import * as Network from "expo-network";
import { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { AppState } from "react-native";
import { triggerOutcomeHaptic } from "../lib/haptics.ts";
import type { MobileSharedSyncStores } from "../storage/sync-sqlite-store.ts";
import {
  getMobileDraftSafetyController,
  registerMobileDraftFlushErrorListener,
} from "../storage/draft-safety-store.ts";
import { useAppStore } from "../store/app-store.ts";
import {
  createConfiguredInkadeClient,
  ensureActiveMobileSyncSession,
  executeSignOutMobileSession,
  flushOfflineQueueNow,
  getActiveMobileSyncSession,
  getActiveMobileSyncStores,
  getMobileLifecycleGeneration,
  handleMobileBootstrapAuthError,
  hasMobileUnsyncedLocalWork,
  mobileQueryClient,
  purgeMobileLocalSessionData,
  reconcileMobileSessionFenceOnStartup,
  registerMobileSyncSuccessHaptic,
  resumeMobileSessionAfterRelogin,
  setMobileSyncOnline,
  signOutOutcomeMessage,
  switchMobileWorkspace,
  type SignOutMobileSessionOptions,
  type SignOutOutcome,
  type SwitchMobileWorkspaceOptions,
} from "./mobile-sync-runtime.ts";
import { countOfflineMutationBuckets } from "./offline-sync-controller.ts";

registerMobileSyncSuccessHaptic(() => {
  void triggerOutcomeHaptic(useAppStore.getState().hapticsEnabled, "success");
});

registerMobileDraftFlushErrorListener(() => {
  useAppStore.getState().showToast({
    message: inkadeT("document.saveFailed"),
    tone: "error",
  });
});

export {
  createConfiguredInkadeClient,
  flushOfflineQueueNow,
  getActiveMobileSyncStores,
  getMobileLifecycleGeneration,
  handleMobileBootstrapAuthError,
  hasMobileUnsyncedLocalWork,
  mobileQueryClient,
  purgeMobileLocalSessionData,
  reconcileMobileSessionFenceOnStartup,
  resumeMobileSessionAfterRelogin,
  switchMobileWorkspace,
  type SignOutMobileSessionOptions,
  type SignOutOutcome,
  type SwitchMobileWorkspaceOptions,
};

export function useInkadeClient(): InkadeClient | null {
  const connection = useAppStore((s) => s.connection);
  const activeWorkspaceId = useAppStore((s) => s.activeWorkspaceId);
  const connected = connection.status === "connected" ? connection : null;
  const baseUrl = connected?.baseUrl ?? null;
  const authMode = connected?.authMode ?? null;
  const token = connected?.token ?? null;
  const workspaceId = activeWorkspaceId ?? connected?.whoami.workspaceId ?? null;

  return useMemo(() => {
    if (!baseUrl || !authMode) return null;
    return createConfiguredInkadeClient(baseUrl, authMode, token, workspaceId);
  }, [baseUrl, authMode, token, workspaceId]);
}

export async function refreshPendingMutationCount(
  storesProvider: () => Promise<MobileSharedSyncStores> = getActiveMobileSyncStores,
): Promise<number> {
  const stores = await storesProvider();
  const [mutations, deadLetters] = await Promise.all([
    stores.outboxStore.listMutations(),
    stores.outboxStore.listDeadLetters(),
  ]);
  const { pendingCount, deadLetterCount } = countOfflineMutationBuckets(mutations, deadLetters);
  useAppStore.getState().setPendingMutationCount(pendingCount);
  useAppStore.getState().setDeadLetterMutationCount(deadLetterCount);
  return pendingCount;
}

export class DeadLetterEngineUnavailableError extends Error {
  readonly code = "DEAD_LETTER_ENGINE_UNAVAILABLE" as const;
  constructor(message: string) {
    super(message);
    this.name = "DeadLetterEngineUnavailableError";
  }
}

async function resolveDeadLetterEngine(
  stores: MobileSharedSyncStores,
  isDefaultStoresProvider: boolean,
): Promise<SyncEngine> {
  const existing = getActiveMobileSyncSession();
  if (
    existing &&
    existing.namespace === stores.namespace &&
    (isDefaultStoresProvider || existing.stores === stores)
  ) {
    return existing.engine;
  }
  if (isDefaultStoresProvider) {
    const ensured = await ensureActiveMobileSyncSession();
    if (ensured && ensured.namespace === stores.namespace) {
      return ensured.engine;
    }
  }
  throw new DeadLetterEngineUnavailableError(
    `No active coordinator-managed SyncEngine available for namespace "${stores.namespace}"`,
  );
}

export async function retryMobileDeadLetterMutation(
  mutationId: string,
  storesProvider: () => Promise<MobileSharedSyncStores> = getActiveMobileSyncStores,
): Promise<boolean> {
  const stores = await storesProvider();
  const deadLetters = await stores.outboxStore.listDeadLetters();
  if (!deadLetters.some((d) => d.mutationId === mutationId)) {
    return false;
  }

  const engine = await resolveDeadLetterEngine(
    stores,
    storesProvider === getActiveMobileSyncStores,
  );
  await engine.retryDeadLetter(mutationId);
  await refreshPendingMutationCount(() => Promise.resolve(stores));

  const { connection, isOnline } = useAppStore.getState();
  if (connection.status === "connected" && isOnline) {
    void flushOfflineQueueNow(false);
  }
  return true;
}

export async function discardMobileDeadLetterMutation(
  mutationId: string,
  storesProvider: () => Promise<MobileSharedSyncStores> = getActiveMobileSyncStores,
): Promise<boolean> {
  const stores = await storesProvider();
  const deadLetters = await stores.outboxStore.listDeadLetters();
  if (!deadLetters.some((d) => d.mutationId === mutationId)) {
    return false;
  }

  const engine = await resolveDeadLetterEngine(
    stores,
    storesProvider === getActiveMobileSyncStores,
  );
  await engine.discardDeadLetter(mutationId);
  await refreshPendingMutationCount(() => Promise.resolve(stores));
  return true;
}

/**
 * Signs out of the current mobile server session: performs bounded server-side revocation, clears
 * stored credentials and all user-scoped KV/SQLite/WebView/query caches, resets store state + toast
 * timers, navigates to `/connect`, and shows a strictly honest remote-state message.
 */
function resolveSignOutToastTone(outcome: SignOutOutcome): "error" | "success" | "warning" {
  if (!outcome.localCleared && outcome.remoteStatus !== "blocked_unsynced") {
    return "error";
  }
  return outcome.remoteStatus === "revoked" ? "success" : "warning";
}

async function signOutMobileSession(
  onSignedOut: () => void = () => router.replace("/connect"),
  options?: SignOutMobileSessionOptions,
): Promise<SignOutOutcome> {
  const outcome = await executeSignOutMobileSession(onSignedOut, options);
  useAppStore.getState().showToast(
    {
      message: signOutOutcomeMessage(outcome),
      tone: resolveSignOutToastTone(outcome),
      ...(outcome.remoteStatus === "blocked_unsynced"
        ? {
            actionLabel: inkadeT("mobile.settings.signOutBlockedUnsyncedSyncNow"),
            onAction: () => {
              void flushOfflineQueueNow(false);
            },
          }
        : {}),
    },
    6_000,
  );
  return outcome;
}

/**
 * Interactive sign-out shared by Settings and shell flows. When unsynced local work blocks the
 * exit, nothing is cleared; a warning toast offers one-tap queue flush and callers may present a
 * `ConfirmActionSheet` to force-discard and sign out anyway.
 */
export async function requestInteractiveMobileSignOut(
  onSignedOut?: () => void,
  options?: SignOutMobileSessionOptions,
): Promise<SignOutOutcome> {
  return signOutMobileSession(onSignedOut, options);
}

/**
 * Mount once at the root app shell (`app/_layout.tsx`) to track OS connectivity transitions and
 * automatically trigger single-flight queue flushes on reconnect or foreground resume.
 */
export function useOfflineSyncController(): void {
  const client = useInkadeClient();
  const clientRef = useRef(client);
  useLayoutEffect(() => {
    clientRef.current = client;
  });

  const networkState = Network.useNetworkState();
  // Self-hosted LAN/Tailscale/CN/emulator networks often have isConnected=true while
  // OS internet validation (Google 204 probe) sets isInternetReachable=false.
  const online = networkState.isConnected !== false;

  useEffect(() => {
    useAppStore.getState().setIsOnline(online);
    setMobileSyncOnline(online);
  }, [online]);

  useEffect(() => {
    void refreshPendingMutationCount().catch((err) => {
      console.warn("[mobile-offline] failed to refresh pending mutation count", err);
    });
  }, []);

  useEffect(() => {
    if (online && client) {
      void flushOfflineQueueNow(true);
    }
  }, [online, client]);

  useEffect(() => {
    const sub = AppState.addEventListener("change", (nextState) => {
      if (nextState === "active" && clientRef.current) {
        void flushOfflineQueueNow(true);
      } else if (nextState === "background" || nextState === "inactive") {
        void getMobileDraftSafetyController().handlePlatformSuspend(
          nextState === "background" ? "app_background" : "app_inactive",
        );
      }
    });
    return () => sub.remove();
  }, []);
}
