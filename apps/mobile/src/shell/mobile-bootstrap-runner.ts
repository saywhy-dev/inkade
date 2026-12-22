import * as Network from "expo-network";
import {
  createMobileSessionProbeClient,
  handleMobileBootstrapAuthError,
  getMobileLifecycleGeneration,
  mobileQueryClient,
  reconcileMobileSessionFenceOnStartup,
  setMobileSyncOnline,
} from "../api/client.ts";
import { loadCredentials } from "../storage/credentials.ts";
import { useAppStore } from "../store/app-store.ts";
import {
  createOfflineFallbackWhoami,
  loadCachedWhoami,
} from "../store/whoami-cache.ts";
import { withBootstrapTimeout } from "./app-bootstrap-helpers.ts";
import { runMobileAppBootstrap, type MobileBootstrapOutcome } from "./bootstrap-logic.ts";
import { ensureOrCreateActiveLocalVaultId } from "./local-vault-bootstrap.ts";
import { isMobileLocalVaultEnabled } from "./local-vault-flag.ts";

const BOOTSTRAP_SESSION_TIMEOUT_MS = 6_000;

/**
 * Executes the root cold-start bootstrap extracted from `app/_layout.tsx` so
 * the route shell stays compact (`<= 220` lines) and handles both remote sessions
 * and fresh-install standalone local vaults cleanly.
 */
export async function runRootMobileBootstrap(options: {
  readonly fallbackErrorMessage: string;
  readonly isActive: () => boolean;
}): Promise<MobileBootstrapOutcome> {
  await reconcileMobileSessionFenceOnStartup();
  return runMobileAppBootstrap({
    loadCredentials,
    loadCachedWhoami: (creds) =>
      loadCachedWhoami({ baseUrl: creds.baseUrl, authMode: creds.authMode }),
    queryClient: mobileQueryClient,
    isLocalVaultEnabled: isMobileLocalVaultEnabled,
    ensureLocalVault: () => ensureOrCreateActiveLocalVaultId(),
    onLocalVaultReady: (vaultId) => {
      useAppStore.getState().setLocalVaultSession(vaultId);
    },
    fetchSessionBoot: async (creds) => {
      const net = await Network.getNetworkStateAsync().catch(() => null);
      if (net && net.isConnected === false) {
        throw new TypeError("Device is offline");
      }
      return withBootstrapTimeout(
        createMobileSessionProbeClient(
          creds.baseUrl,
          creds.authMode,
          creds.token,
          undefined,
          BOOTSTRAP_SESSION_TIMEOUT_MS,
        ).bootstrap.sessionBoot(),
        BOOTSTRAP_SESSION_TIMEOUT_MS,
      );
    },
    onUnconfigured: () => {
      useAppStore.getState().setConnectionUnconfigured();
    },
    onConnecting: (creds) => {
      useAppStore
        .getState()
        .setConnectionConnecting(creds.baseUrl, creds.authMode, creds.token);
    },
    onConnected: (creds, whoami) => {
      const store = useAppStore.getState();
      store.setConnectionReady({
        baseUrl: creds.baseUrl,
        authMode: creds.authMode,
        token: creds.token,
        whoami,
      });
      store.setIsOnline(true);
      setMobileSyncOnline(true);
    },
    onAuthError: async (message, details) => {
      await handleMobileBootstrapAuthError(message, details);
    },
    getLifecycleGeneration: getMobileLifecycleGeneration,
    onOfflineFallback: (cachedWhoami, creds) => {
      const offlineWhoami =
        cachedWhoami ??
        createOfflineFallbackWhoami(creds.authMode, useAppStore.getState().activeWorkspaceId);
      useAppStore.getState().setConnectionOfflineReady({
        baseUrl: creds.baseUrl,
        authMode: creds.authMode,
        token: creds.token,
        whoami: offlineWhoami,
      });
    },
    fallbackErrorMessage: options.fallbackErrorMessage,
    isActive: options.isActive,
  });
}
