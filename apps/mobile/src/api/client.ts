import type { InkadeClient } from "@inkade/sdk";
import { SingleTabLeaderElector, SyncEngine } from "@inkade/sync-engine";
import { router } from "expo-router";
import * as Network from "expo-network";
import { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { AppState } from "react-native";
import { triggerOutcomeHaptic } from "../lib/haptics.ts";
import { clearCredentials } from "../storage/credentials.ts";
import {
  captureOfflineNoteToSharedOutbox,
  type CaptureOfflineNoteInput,
  type CaptureOfflineNoteResult,
  type MobileSharedSyncStores,
} from "../storage/sync-sqlite-store.ts";
import { useAppStore } from "../store/app-store.ts";
import {
  createActiveMobileNativeTransport,
  createConfiguredInkadeClient,
  createDisconnectedInkadeClient,
  DISCONNECTED_MOBILE_BASE_URL,
  disposeMobileSyncSession,
  ensureActiveMobileSyncSession,
  flushOfflineQueueNow,
  getActiveMobileSyncSession,
  getActiveMobileSyncStores,
  getSharedMobileNativeTransport,
  mobileEditorRebaseRegistry,
  mobileOfflineSyncController,
  mobileQueryClient,
  purgeMobileLocalSessionData,
  registerMobileSyncSuccessHaptic,
  resolveMobileSyncNamespace,
  setMobileSyncOnline,
  subscribeMobileSyncSession,
} from "./mobile-sync-runtime.ts";
import { countOfflineMutationBuckets } from "./offline-sync-controller.ts";

registerMobileSyncSuccessHaptic(() => {
  void triggerOutcomeHaptic(useAppStore.getState().hapticsEnabled, "success");
});

export {
  createActiveMobileNativeTransport,
  createConfiguredInkadeClient,
  createDisconnectedInkadeClient,
  DISCONNECTED_MOBILE_BASE_URL,
  disposeMobileSyncSession,
  ensureActiveMobileSyncSession,
  flushOfflineQueueNow,
  getActiveMobileSyncSession,
  getActiveMobileSyncStores,
  getSharedMobileNativeTransport,
  mobileEditorRebaseRegistry,
  mobileOfflineSyncController,
  mobileQueryClient,
  purgeMobileLocalSessionData,
  resolveMobileSyncNamespace,
  setMobileSyncOnline,
  subscribeMobileSyncSession,
};

export function useInkadeClient(): InkadeClient | null {
  const connection = useAppStore((s) => s.connection);
  const connected = connection.status === "connected" ? connection : null;
  const baseUrl = connected?.baseUrl ?? null;
  const authMode = connected?.authMode ?? null;
  const token = connected?.token ?? null;

  return useMemo(() => {
    if (!baseUrl || !authMode) return null;
    return createConfiguredInkadeClient(baseUrl, authMode, token);
  }, [baseUrl, authMode, token]);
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

export async function captureOfflineNote(
  input: CaptureOfflineNoteInput,
  storesProvider: () => Promise<MobileSharedSyncStores> = getActiveMobileSyncStores,
): Promise<CaptureOfflineNoteResult> {
  const stores = await storesProvider();
  const result = await captureOfflineNoteToSharedOutbox(stores, input);
  await refreshPendingMutationCount(() => Promise.resolve(stores));
  return result;
}

async function resolveDeadLetterEngine(
  stores: MobileSharedSyncStores,
  useSharedSession: boolean,
): Promise<SyncEngine> {
  if (useSharedSession) {
    const existing = getActiveMobileSyncSession();
    if (existing && existing.namespace === stores.namespace) {
      return existing.engine;
    }
    const ensured = await ensureActiveMobileSyncSession();
    if (ensured && ensured.namespace === stores.namespace) {
      return ensured.engine;
    }
  }
  return new SyncEngine({
    namespace: stores.namespace,
    replicaStore: stores.replicaStore,
    outboxStore: stores.outboxStore,
    searchIndex: stores.searchIndex,
    transport: createActiveMobileNativeTransport(),
    leaderElector: new SingleTabLeaderElector(),
    initialOnline: useAppStore.getState().isOnline,
    fallbackPullIntervalMs: 0,
  });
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
 * Signs out of the current mobile server session, clears stored credentials and query cache,
 * resets store state + toast timers, and navigates back to `/connect`.
 */
export async function signOutMobileSession(
  onSignedOut: () => void = () => router.replace("/connect"),
): Promise<void> {
  try {
    await clearCredentials();
  } catch {
    // Proceed clearing session even if credential cleanup fails.
  }
  await purgeMobileLocalSessionData();
  useAppStore.getState().clearConnection();
  onSignedOut();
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
      }
    });
    return () => sub.remove();
  }, []);
}
