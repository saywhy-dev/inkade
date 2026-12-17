import { asWorkspaceId } from "@inkade/core";
import type {
  PlatformSessionAdapter,
  RemoteRevocationResult,
  SessionIdentity,
} from "@inkade/sdk";
import { computeSyncNamespace } from "@inkade/sync-engine";
import {
  collectMobileRevocationDraftCandidates,
  flushAllMobileSafetyDrafts,
  getMobileDraftSafetyController,
  quiesceMobileDraftSafetyController,
  readIsolatedOwnerDrafts,
  saveIsolatedOwnerDrafts,
} from "../storage/draft-safety-store.ts";
import { MOBILE_KV_PREFIXES } from "../storage/keys.ts";
import { listKvKeys, readKvString } from "../storage/kv.ts";
import {
  deleteMobileSyncNamespacePhysically,
  inspectSingleMobileSyncNamespace,
  listAccessibleMobileSyncDbNames,
} from "../storage/sync-sqlite-store.ts";
import { mobileZipArchiveCodec } from "../storage/zip-archive-codec.ts";
import { useAppStore } from "../store/app-store.ts";
import { createConfiguredInkadeClient } from "./mobile-client-factory.ts";
import {
  buildMobileSessionIdentity,
  cleanupCredentialsKvWebViewAndQueries,
  mapRemoteAttemptToAdapterResult,
  readPersistedFenceSync,
  writePersistedFenceSync,
} from "./mobile-session-storage.ts";
import {
  attemptRemoteSignOut,
  type RemoteSignOutAttempt,
} from "./mobile-sign-out-outcome.ts";
import type { OfflineSyncController } from "./offline-sync-controller.ts";

const DEFAULT_SIGN_OUT_REVOKE_TIMEOUT_MS = 3_000;

export interface MobileLifecycleRuntimeHooks {
  readonly getActiveNamespace: () => string;
  readonly flushEngineDrafts: () => Promise<void>;
  readonly interruptAndDisposeSession: () => Promise<void>;
  readonly getSyncController: () => OfflineSyncController;
}

export const mobileRuntimeHooks: MobileLifecycleRuntimeHooks = {
  getActiveNamespace: () => "default",
  flushEngineDrafts: () => Promise.resolve(),
  interruptAndDisposeSession: () => Promise.resolve(),
  getSyncController: () => {
    throw new Error("Mobile sync controller hooks have not been initialized");
  },
};

export function registerMobileLifecycleRuntimeHooks(
  hooks: Partial<MobileLifecycleRuntimeHooks>,
): void {
  Object.assign(mobileRuntimeHooks, hooks);
}

export interface MobileSignOutContext {
  lastAttempt: RemoteSignOutAttempt;
  clearCredentialsFn?: (() => Promise<void>) | undefined;
  revokeTimeoutMs?: number | undefined;
  clientFactory?: typeof createConfiguredInkadeClient | undefined;
  lastClearedDbNames: Set<string>;
}

export const mobileSignOutContext: MobileSignOutContext = {
  lastAttempt: "skipped",
  lastClearedDbNames: new Set<string>(),
};

export const mobileLifecycleFenceState: {
  frozenGeneration: number | null;
  lastKnownMaxGeneration: number;
  controlledTransitionDepth: number;
} = {
  frozenGeneration: null,
  lastKnownMaxGeneration: readPersistedFenceSync()?.generation ?? 1,
  controlledTransitionDepth: 0,
};

export function resolveCurrentIdentityFromStore(): SessionIdentity | null {
  const state = useAppStore.getState();
  if (state.connection.status !== "connected") return null;
  return buildMobileSessionIdentity(state.connection, state.activeWorkspaceId);
}

export async function listTargetMobileDbNames(
  extraNamespaces: readonly string[] = [],
  persistedCache?: Set<string>,
): Promise<readonly string[]> {
  const activeNs = mobileRuntimeHooks.getActiveNamespace();
  const { all, persisted } = await listAccessibleMobileSyncDbNames([activeNs, ...extraNamespaces]);
  if (persistedCache) {
    persistedCache.clear();
    for (const db of persisted) persistedCache.add(db);
  }
  return all;
}

async function invokeRemoteRevocationForCurrentSession(): Promise<RemoteRevocationResult> {
  const state = useAppStore.getState();
  const conn = state.connection;
  if (conn.status !== "connected") {
    mobileSignOutContext.lastAttempt = "skipped";
    return { status: "skipped" };
  }
  const workspaceId = state.activeWorkspaceId ?? conn.whoami.workspaceId;
  const makeClient = mobileSignOutContext.clientFactory ?? createConfiguredInkadeClient;
  const timeoutMs = mobileSignOutContext.revokeTimeoutMs ?? DEFAULT_SIGN_OUT_REVOKE_TIMEOUT_MS;
  const client = makeClient(conn.baseUrl, conn.authMode, conn.token, workspaceId);
  const attempt = await attemptRemoteSignOut(
    () =>
      conn.whoami.principalKind === "token" ? client.tokens.revokeSelf() : client.auth.signOut(),
    timeoutMs,
  );
  mobileSignOutContext.lastAttempt = attempt;
  return mapRemoteAttemptToAdapterResult(attempt);
}

export function createMobilePlatformSessionAdapter(
  getCurrentGeneration: () => number,
): PlatformSessionAdapter {
  const persistedCache = new Set<string>();
  return {
    ephemeralIsolated: false,
    archiveCodec: mobileZipArchiveCodec,
    listNamespaces() {
      return listTargetMobileDbNames([], persistedCache);
    },
    listNamespacesForIdentity(identity) {
      const computed = computeSyncNamespace({
        serverOrigin: identity.endpoint,
        serverInstanceId: null,
        workspaceId: asWorkspaceId(identity.workspaceId ?? "default"),
        principalId: identity.accountId,
      });
      return listTargetMobileDbNames([computed], persistedCache);
    },
    freezeWrites(generation) {
      mobileLifecycleFenceState.frozenGeneration = generation;
    },
    releaseWrites(generation) {
      if (
        mobileLifecycleFenceState.frozenGeneration !== null &&
        mobileLifecycleFenceState.frozenGeneration <= generation
      ) {
        mobileLifecycleFenceState.frozenGeneration = null;
      }
    },
    async flushAllDrafts() {
      const summary = await flushAllMobileSafetyDrafts("sign_out");
      if (summary.failed > 0) {
        throw new Error(summary.errors.map((e) => e.error).join("; "));
      }
      await mobileRuntimeHooks.flushEngineDrafts();
    },
    async inspectNamespace(dbName) {
      const counts = await inspectSingleMobileSyncNamespace(dbName);
      return counts;
    },
    inspectSupplementalDraftsAndCreateQueues() {
      const entityIds = new Set<string>();
      const snap = getMobileDraftSafetyController().getSnapshot();
      for (const entry of Object.values(snap.entities)) {
        if (entry.dirty) {
          entityIds.add(entry.entityId);
        }
      }
      for (const key of listKvKeys()) {
        if (!key.startsWith(MOBILE_KV_PREFIXES.crashDraft)) continue;
        if (readKvString(key) === null) continue;
        const suffix = key.slice(MOBILE_KV_PREFIXES.crashDraft.length).trim();
        entityIds.add(suffix || key);
      }
      return Promise.resolve({ localDrafts: entityIds.size, createQueueItems: 0 });
    },
    async syncActive() {
      const controller = mobileRuntimeHooks.getSyncController();
      await controller.flushOfflineQueueNow(false);
    },
    async exportEscapeBundle(dbName) {
      const { getSharedMobileSyncStores } = await import("../storage/sync-sqlite-store.ts");
      const stores = await getSharedMobileSyncStores(dbName, dbName);
      return stores.outboxStore.exportEscapeBundle();
    },
    deliverBackup() {
      // Mobile backup delivery happens on explicit export trigger.
    },
    revokeRemoteSession() {
      return invokeRemoteRevocationForCurrentSession();
    },
    async clearCredentialsAndCaches() {
      quiesceMobileDraftSafetyController();
      await cleanupCredentialsKvWebViewAndQueries({
        clearCredentialsFn: mobileSignOutContext.clearCredentialsFn,
        interruptAndDisposeSession: () => mobileRuntimeHooks.interruptAndDisposeSession(),
      });
    },
    async deleteNamespaceStoragePhysically(dbName) {
      await deleteMobileSyncNamespacePhysically(dbName, {
        persisted: persistedCache.has(dbName) ? true : undefined,
      });
      mobileSignOutContext.lastClearedDbNames.add(dbName);
    },
    persistGenerationFence(fence) {
      writePersistedFenceSync(fence);
      mobileLifecycleFenceState.lastKnownMaxGeneration = Math.max(
        mobileLifecycleFenceState.lastKnownMaxGeneration,
        fence.generation,
      );
      return Promise.resolve();
    },
    readPersistedGenerationFence() {
      return Promise.resolve(readPersistedFenceSync());
    },
    broadcastGenerationFence(generation) {
      mobileLifecycleFenceState.lastKnownMaxGeneration = Math.max(
        mobileLifecycleFenceState.lastKnownMaxGeneration,
        generation,
      );
      return Promise.resolve();
    },
    collectRevocationDraftCandidates(identity) {
      return collectMobileRevocationDraftCandidates(identity);
    },
    isolateOwnerPersonalDrafts(input) {
      saveIsolatedOwnerDrafts(input);
      return Promise.resolve();
    },
    readOwnerIsolatedDrafts(ownerKey) {
      return Promise.resolve(readIsolatedOwnerDrafts(ownerKey));
    },
    pauseTransport() {
      mobileLifecycleFenceState.frozenGeneration = getCurrentGeneration();
    },
    recordClosedSetAudit() {
      // Audit trail persisted via generation fence & telemetry hooks.
    },
  };
}
