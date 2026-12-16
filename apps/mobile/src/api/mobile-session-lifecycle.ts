import { asWorkspaceId, normalizeBaseUrl, type WorkspaceId } from "@inkade/core";
import { t as inkadeT } from "@inkade/i18n";
import {
  SessionExitBlockedError,
  SessionLifecycleController,
  type AuthEventOutcome,
  type AuthLifecycleEvent,
  type FenceReconciliationResult,
  type PersistedGenerationFence,
  type PlatformSessionAdapter,
  type RemoteRevocationResult,
  type SessionExitRiskReport,
  type SessionIdentity,
  type VoluntaryExitAuthorization,
  type WorkspaceSwitchResult,
} from "@inkade/sdk";
import { computeSyncNamespace, type SyncAuthAction } from "@inkade/sync-engine";
import { clearOfflineShellWebViewStorage } from "../../modules/inkade-offline-shell/index.ts";
import { clearCredentials } from "../storage/credentials.ts";
import {
  collectMobileRevocationDraftCandidates,
  flushAllMobileSafetyDrafts,
  getMobileDraftSafetyController,
  readIsolatedOwnerDrafts,
  saveIsolatedOwnerDrafts,
} from "../storage/draft-safety-store.ts";
import { MOBILE_KV_KEYS, MOBILE_KV_PREFIXES } from "../storage/keys.ts";
import { listKvKeys, readKvString, removeKvKey, writeKvStringStrict } from "../storage/kv.ts";
import { purgeMobileUserKvData } from "../storage/session-purge.ts";
import {
  deleteMobileSyncNamespacePhysically,
  inspectSingleMobileSyncNamespace,
  listAccessibleMobileSyncDbNames,
  purgeAllMobileSyncStores,
  type MobileUnsyncedDataReport,
} from "../storage/sync-sqlite-store.ts";
import { mobileZipArchiveCodec } from "../storage/zip-archive-codec.ts";
import { useAppStore, type ConnectionState } from "../store/app-store.ts";
import { clearCachedWhoami, loadCachedWhoami } from "../store/whoami-cache.ts";
import type { MobileBootstrapAuthDetails } from "../shell/bootstrap-logic.ts";
import {
  createConfiguredInkadeClient,
  mobileQueryClient,
  registerMobileLifecycleGenerationProvider,
  registerMobileSessionExpiredHandler,
  registerMobileTokenRevokedHandler,
  resetSharedMobileHttpTransport,
  restoreSharedMobileHttpTransport,
  snapshotSharedMobileHttpTransport,
  type MobileAuthCallbackContext,
} from "./mobile-client-factory.ts";
import {
  attemptRemoteSignOut,
  resolveRemoteStatus,
  type RemoteSignOutAttempt,
  type SignOutOutcome,
} from "./mobile-sign-out-outcome.ts";
import type { OfflineSyncController } from "./offline-sync-controller.ts";

const DEFAULT_SIGN_OUT_REVOKE_TIMEOUT_MS = 3_000;

export interface MobileSignOutExecutionOptions {
  readonly revokeTimeoutMs?: number | undefined;
  readonly clientFactory?: typeof createConfiguredInkadeClient | undefined;
  readonly clearCredentialsFn?: (() => Promise<void>) | undefined;
  readonly forceDiscardUnsynced?: boolean | undefined;
  readonly inspectUnsyncedDataFn?:
    | ((extraNamespaces?: readonly string[]) => Promise<MobileUnsyncedDataReport>)
    | undefined;
}

export interface MobileLifecycleRuntimeHooks {
  readonly getActiveNamespace: () => string;
  readonly flushEngineDrafts: () => Promise<void>;
  readonly interruptAndDisposeSession: () => Promise<void>;
  readonly getSyncController: () => OfflineSyncController;
}

const runtimeHooks: MobileLifecycleRuntimeHooks = {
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
  Object.assign(runtimeHooks, hooks);
}

function buildMobileSessionIdentity(
  conn: Extract<ConnectionState, { readonly status: "connected" }>,
  activeWorkspaceId: WorkspaceId | null,
): SessionIdentity {
  const endpoint = normalizeBaseUrl(conn.baseUrl);
  const accountId =
    conn.whoami.principalKind === "user"
      ? `user:${conn.whoami.userId ?? ""}`
      : `token:${conn.whoami.tokenId ?? ""}`;
  const sessionId = `${conn.authMode}:${conn.whoami.tokenId ?? conn.whoami.userId ?? "session"}`;
  const workspaceId = activeWorkspaceId ?? conn.whoami.workspaceId;
  return {
    endpoint,
    accountId,
    sessionId,
    workspaceId,
    ownerKey: `${endpoint}::${accountId}`,
  };
}

function buildDisconnectedFallbackIdentity(): SessionIdentity {
  return {
    endpoint: "https://disconnected.invalid",
    accountId: "disconnected",
    sessionId: "disconnected",
    ownerKey: "disconnected",
  };
}

function isPersistedGenerationFence(value: unknown): value is PersistedGenerationFence {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const candidate = value as Readonly<Record<string, unknown>>;
  return (
    typeof candidate.generation === "number" &&
    Number.isFinite(candidate.generation) &&
    typeof candidate.endpoint === "string" &&
    typeof candidate.accountId === "string" &&
    typeof candidate.sessionId === "string" &&
    typeof candidate.ownerKey === "string" &&
    typeof candidate.reason === "string" &&
    typeof candidate.retryPending === "boolean" &&
    Array.isArray(candidate.quarantinedNamespaces) &&
    typeof candidate.fencedAt === "string"
  );
}

function readPersistedFenceSync(): PersistedGenerationFence | null {
  const raw = readKvString(MOBILE_KV_KEYS.sessionGenerationFence);
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return isPersistedGenerationFence(parsed) ? parsed : null;
  } catch (error) {
    console.warn("[mobile-lifecycle] ignoring corrupt generation fence", error);
    return null;
  }
}

function writePersistedFenceSync(fence: PersistedGenerationFence): void {
  writeKvStringStrict(MOBILE_KV_KEYS.sessionGenerationFence, JSON.stringify(fence));
}

function resolveCurrentIdentityFromStore(): SessionIdentity | null {
  const state = useAppStore.getState();
  if (state.connection.status !== "connected") return null;
  return buildMobileSessionIdentity(state.connection, state.activeWorkspaceId);
}

async function listTargetMobileDbNames(
  extraNamespaces: readonly string[] = [],
  persistedCache?: Set<string>,
): Promise<readonly string[]> {
  const activeNs = runtimeHooks.getActiveNamespace();
  const { all, persisted } = await listAccessibleMobileSyncDbNames([activeNs, ...extraNamespaces]);
  if (persistedCache) {
    persistedCache.clear();
    for (const db of persisted) persistedCache.add(db);
  }
  return all;
}

async function cleanupCredentialsKvWebViewAndQueries(options?: {
  readonly clearCredentialsFn?: (() => Promise<void>) | undefined;
}): Promise<void> {
  const errors: string[] = [];
  const steps: readonly { readonly label: string; readonly run: () => Promise<void> | void }[] = [
    {
      label: "clearCredentials",
      run: () => (options?.clearCredentialsFn ?? clearCredentials)(),
    },
    {
      label: "clearCachedWhoami",
      run: () => {
        clearCachedWhoami();
      },
    },
    {
      label: "purgeMobileUserKvData",
      run: () => {
        purgeMobileUserKvData();
      },
    },
    {
      label: "clearActiveWorkspace",
      run: () => {
        useAppStore.getState().setActiveWorkspaceId(null);
      },
    },
    {
      label: "resetTransport",
      run: () => {
        resetSharedMobileHttpTransport();
      },
    },
    {
      label: "clearQueryCache",
      run: () => {
        mobileQueryClient.clear();
        mobileQueryClient.getMutationCache().clear();
      },
    },
    {
      label: "clearWebViewStorage",
      run: async () => {
        await clearOfflineShellWebViewStorage();
      },
    },
    {
      label: "disposeSyncSession",
      run: () => runtimeHooks.interruptAndDisposeSession(),
    },
  ];

  for (const step of steps) {
    try {
      await step.run();
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      errors.push(`${step.label}: ${msg}`);
    }
  }
  if (errors.length > 0) {
    throw new Error(errors.join("; "));
  }
}

function mapRemoteAttemptToAdapterResult(attempt: RemoteSignOutAttempt): RemoteRevocationResult {
  switch (attempt) {
    case "succeeded":
      return { status: "revoked" };
    case "owner_required":
      return { status: "owner_required" };
    case "offline":
    case "timeout":
      return { status: "offline_or_timeout" };
    case "failed":
      return { status: "failed" };
    case "skipped":
      return { status: "skipped" };
  }
}

function toMobileUnsyncedReport(report: SessionExitRiskReport): MobileUnsyncedDataReport {
  return {
    blocked: report.blocked,
    pendingCount: report.totals.pending,
    conflictCount: report.totals.conflicts,
    deadLetterCount: report.totals.deadLetters,
    pendingBlobCount: report.totals.attachments,
    mergeReviewCount: report.totals.mergeReviews,
    inspectionErrors: report.totals.inspectionErrors,
    totalCount: report.totals.all,
  };
}

let frozenGeneration: number | null = null;
let lastKnownMaxGeneration = readPersistedFenceSync()?.generation ?? 1;
let isPerformingControlledTransition = false;

interface ActiveRevocationState {
  lastAttempt: RemoteSignOutAttempt;
  clearCredentialsFn?: (() => Promise<void>) | undefined;
  revokeTimeoutMs?: number | undefined;
  clientFactory?: typeof createConfiguredInkadeClient | undefined;
  lastClearedDbNames: Set<string>;
}

const signOutContext: ActiveRevocationState = {
  lastAttempt: "skipped",
  lastClearedDbNames: new Set<string>(),
};

async function invokeRemoteRevocationForCurrentSession(): Promise<RemoteRevocationResult> {
  const state = useAppStore.getState();
  const conn = state.connection;
  if (conn.status !== "connected") {
    signOutContext.lastAttempt = "skipped";
    return { status: "skipped" };
  }
  const workspaceId = state.activeWorkspaceId ?? conn.whoami.workspaceId;
  const makeClient = signOutContext.clientFactory ?? createConfiguredInkadeClient;
  const timeoutMs = signOutContext.revokeTimeoutMs ?? DEFAULT_SIGN_OUT_REVOKE_TIMEOUT_MS;
  const client = makeClient(conn.baseUrl, conn.authMode, conn.token, workspaceId);
  const attempt = await attemptRemoteSignOut(
    () =>
      conn.whoami.principalKind === "token" ? client.tokens.revokeSelf() : client.auth.signOut(),
    timeoutMs,
  );
  signOutContext.lastAttempt = attempt;
  return mapRemoteAttemptToAdapterResult(attempt);
}

function createMobilePlatformSessionAdapter(): PlatformSessionAdapter {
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
      frozenGeneration = generation;
    },
    releaseWrites(generation) {
      if (frozenGeneration === generation) {
        frozenGeneration = null;
      }
    },
    async flushAllDrafts() {
      const summary = await flushAllMobileSafetyDrafts("sign_out");
      if (summary.failed > 0) {
        throw new Error(summary.errors.map((e) => e.error).join("; "));
      }
      await runtimeHooks.flushEngineDrafts();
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
      const controller = runtimeHooks.getSyncController();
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
      await cleanupCredentialsKvWebViewAndQueries({
        clearCredentialsFn: signOutContext.clearCredentialsFn,
      });
    },
    async deleteNamespaceStoragePhysically(dbName) {
      await deleteMobileSyncNamespacePhysically(dbName, {
        persisted: persistedCache.has(dbName) ? true : undefined,
      });
      signOutContext.lastClearedDbNames.add(dbName);
    },
    persistGenerationFence(fence) {
      writePersistedFenceSync(fence);
      lastKnownMaxGeneration = Math.max(lastKnownMaxGeneration, fence.generation);
      return Promise.resolve();
    },
    readPersistedGenerationFence() {
      return Promise.resolve(readPersistedFenceSync());
    },
    broadcastGenerationFence(generation) {
      lastKnownMaxGeneration = Math.max(lastKnownMaxGeneration, generation);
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
      frozenGeneration = activeController.getGeneration();
    },
    recordClosedSetAudit() {
      // Audit trail persisted via generation fence & telemetry hooks.
    },
  };
}

let activeController = new SessionLifecycleController({
  adapter: createMobilePlatformSessionAdapter(),
  initialIdentity: resolveCurrentIdentityFromStore(),
  initialGeneration: lastKnownMaxGeneration,
});

function createNextGenerationController(identity: SessionIdentity | null): SessionLifecycleController {
  lastKnownMaxGeneration = Math.max(
    lastKnownMaxGeneration + 1,
    activeController.getGeneration() + 1,
    (readPersistedFenceSync()?.generation ?? 0) + 1,
  );
  frozenGeneration = null;
  activeController = new SessionLifecycleController({
    adapter: createMobilePlatformSessionAdapter(),
    initialIdentity: identity,
    initialGeneration: lastKnownMaxGeneration,
  });
  return activeController;
}

function getIdentityKey(identity: SessionIdentity | null): string {
  if (!identity) return "";
  return `${identity.endpoint}|${identity.accountId}|${identity.sessionId}`;
}

function syncLifecycleControllerWithStore(): void {
  if (isPerformingControlledTransition) return;
  const nextIdentity = resolveCurrentIdentityFromStore();
  const snap = activeController.getSnapshot();
  const nextKey = getIdentityKey(nextIdentity);
  const currentKey = getIdentityKey(snap.identity);

  if (!nextIdentity) {
    if (snap.identity !== null && snap.phase === "active") {
      createNextGenerationController(null);
    }
    return;
  }

  if (snap.phase === "revoked" || snap.phase === "signed_out" || snap.phase === "cleanup_failed") {
    if (!snap.retryRequired) {
      createNextGenerationController(nextIdentity);
    }
    return;
  }

  if (snap.identity === null || currentKey !== nextKey) {
    createNextGenerationController(nextIdentity);
    return;
  }

  if (snap.identity.workspaceId !== nextIdentity.workspaceId) {
    activeController.setActiveIdentity(nextIdentity);
  }
}

useAppStore.subscribe(() => {
  syncLifecycleControllerWithStore();
});

export function getMobileSessionLifecycleController(): SessionLifecycleController {
  syncLifecycleControllerWithStore();
  return activeController;
}

export function getMobileLifecycleGeneration(): number {
  return getMobileSessionLifecycleController().getGeneration();
}

export function isMobileLifecycleWriteAllowed(namespace?: string): boolean {
  const controller = getMobileSessionLifecycleController();
  const gen = controller.getGeneration();
  if (frozenGeneration !== null && frozenGeneration === gen) return false;
  return controller.canWrite(gen, namespace);
}

export async function reconcileMobileSessionFenceOnStartup(): Promise<FenceReconciliationResult> {
  const controller = getMobileSessionLifecycleController();
  const res = await controller.reconcilePersistedFence();
  lastKnownMaxGeneration = Math.max(lastKnownMaxGeneration, res.generation);
  if (res.retryPending && res.quarantinedNamespaces.length > 0) {
    await controller.retryPendingRevocationWipe();
  }
  return res;
}

function toBootstrapIdentity(
  creds: MobileBootstrapAuthDetails["creds"],
  useCachedWhoamiOnColdBoot: boolean,
): SessionIdentity {
  const endpoint = normalizeBaseUrl(creds.baseUrl);
  if (useCachedWhoamiOnColdBoot) {
    const cached = loadCachedWhoami({ baseUrl: creds.baseUrl, authMode: creds.authMode });
    if (cached) {
      const principalId = cached.principalKind === "user" ? cached.userId : cached.tokenId;
      if (principalId) {
        const accountId =
          cached.principalKind === "user" ? `user:${principalId}` : `token:${principalId}`;
        return {
          endpoint,
          accountId,
          sessionId: `${creds.authMode}:${cached.tokenId ?? cached.userId ?? "bootstrap"}`,
          ...(cached.workspaceId ? { workspaceId: cached.workspaceId } : {}),
          ownerKey: `${endpoint}::${accountId}`,
        };
      }
    }
  }
  const accountId = `${creds.authMode}:bootstrap`;
  return {
    endpoint,
    accountId,
    sessionId: `${creds.authMode}:bootstrap`,
    ownerKey: `${endpoint}::${accountId}`,
  };
}

function buildBootstrapAuthLifecycleEvent(
  message: string,
  details: MobileBootstrapAuthDetails,
  activeIdentity: SessionIdentity,
  generation: number,
): AuthLifecycleEvent {
  if (details.kind === "token_revoked" && details.code) {
    return {
      kind: "token_revoked",
      status: 401,
      code: details.code,
      message,
      generation,
      identity: activeIdentity,
      coldStart: true,
    };
  }
  if (details.kind === "resource_forbidden") {
    return {
      kind: "resource_forbidden",
      status: 403,
      ...(details.code ? { code: details.code } : {}),
      message,
      generation,
      identity: activeIdentity,
    };
  }
  return {
    kind: "session_expired",
    status: 401,
    ...(details.code ? { code: details.code } : {}),
    message,
    generation,
    identity: activeIdentity,
  };
}

export async function handleMobileBootstrapAuthError(
  message: string,
  details: MobileBootstrapAuthDetails,
): Promise<AuthEventOutcome> {
  const controller = getMobileSessionLifecycleController();
  const snap = controller.getSnapshot();
  const isColdBoot = !snap.identity && useAppStore.getState().connection.status !== "connected";
  const incomingIdentity = toBootstrapIdentity(details.creds, isColdBoot);
  if (isColdBoot) {
    controller.setActiveIdentity(incomingIdentity);
  }
  const eventGen = details.generation ?? controller.getGeneration();
  const event = buildBootstrapAuthLifecycleEvent(message, details, incomingIdentity, eventGen);

  isPerformingControlledTransition = true;
  try {
    const outcome = await controller.handleAuthEvent(event);
    if (outcome.handled) {
      useAppStore.getState().setConnectionError(message);
    }
    return outcome;
  } finally {
    isPerformingControlledTransition = false;
  }
}

export async function handleMobileAuthLifecycleEvent(
  eventInput: MobileAuthCallbackContext | SyncAuthAction,
): Promise<AuthEventOutcome> {
  const controller = getMobileSessionLifecycleController();
  const current = controller.getSnapshot();
  const fallbackIdentity = current.identity;
  const eventIdentity =
    "identity" in eventInput && eventInput.identity ? eventInput.identity : fallbackIdentity;
  const eventGen =
    "generation" in eventInput && typeof eventInput.generation === "number"
      ? eventInput.generation
      : current.generation;

  const event: AuthLifecycleEvent =
    eventInput.kind === "token_revoked"
      ? {
          kind: "token_revoked",
          status: 401,
          code: "code" in eventInput && eventInput.code ? eventInput.code : "TOKEN_REVOKED",
          ...(eventInput.message ? { message: eventInput.message } : {}),
          generation: eventGen,
          identity:
            eventIdentity ?? {
              endpoint: "https://unknown.invalid",
              accountId: "unknown",
              sessionId: "unknown",
            },
        }
      : {
          kind: "session_expired",
          status: 401,
          ...("code" in eventInput && eventInput.code ? { code: eventInput.code } : {}),
          ...(eventInput.message ? { message: eventInput.message } : {}),
          generation: eventGen,
          ...(eventIdentity ? { identity: eventIdentity } : {}),
        };

  isPerformingControlledTransition = true;
  try {
    const outcome = await controller.handleAuthEvent(event);
    if (
      outcome.handled &&
      (outcome.action === "token_revoked" || outcome.action === "token_revoked_cleanup_failed")
    ) {
      useAppStore.getState().clearConnection();
      useAppStore
        .getState()
        .setConnectionError(
          eventInput.message ?? inkadeT("sync.authRevokedTitle"),
        );
    }
    return outcome;
  } finally {
    isPerformingControlledTransition = false;
  }
}

export async function switchMobileWorkspaceWithLifecycle(
  workspaceId: WorkspaceId,
  options?: {
    readonly clientFactory?: typeof createConfiguredInkadeClient | undefined;
    readonly controller?: OfflineSyncController | undefined;
    readonly triggerPull?: boolean | undefined;
  },
): Promise<WorkspaceSwitchResult> {
  const state = useAppStore.getState();
  const cleanTarget = typeof workspaceId === "string" ? workspaceId.trim() : "";
  if (state.connection.status !== "connected" || !cleanTarget) {
    return {
      switched: false,
      reason: "invalid_target",
      generation: getMobileLifecycleGeneration(),
      identity: getMobileSessionLifecycleController().getSnapshot().identity,
    };
  }

  const lifecycle = getMobileSessionLifecycleController();
  const prevConnection = state.connection;
  const prevTransportSnapshot = snapshotSharedMobileHttpTransport();
  const makeClient = options?.clientFactory ?? createConfiguredInkadeClient;

  let nextWhoami: Extract<ConnectionState, { readonly status: "connected" }>["whoami"] | null = null;

  isPerformingControlledTransition = true;
  try {
    return await lifecycle.switchWorkspace({
      targetWorkspaceId: cleanTarget,
      expectedGeneration: lifecycle.getGeneration(),
      verifyWorkspace: async (targetId) => {
        try {
          const probeClient = makeClient(
            prevConnection.baseUrl,
            prevConnection.authMode,
            prevConnection.token,
            asWorkspaceId(targetId),
          );
          nextWhoami = await probeClient.auth.whoami();
          return buildMobileSessionIdentity(
            {
              ...prevConnection,
              whoami: nextWhoami,
            },
            nextWhoami.workspaceId,
          );
        } catch (error) {
          restoreSharedMobileHttpTransport(prevTransportSnapshot);
          throw error;
        }
      },
      onActivateWorkspace: async () => {
        if (!nextWhoami) return;
        const activeSyncController = options?.controller ?? runtimeHooks.getSyncController();
        await activeSyncController.disposeSession();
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
          const nextSession = await activeSyncController.ensureActiveSession();
          if (nextSession && options?.triggerPull !== false) {
            await activeSyncController.flushOfflineQueueNow(true);
          }
        } catch (syncErr) {
          console.warn("[mobile-sync] workspace sync re-initialization failed", syncErr);
        }
      },
    });
  } finally {
    isPerformingControlledTransition = false;
  }
}

export async function executeSignOutWithLifecycle(
  onSignedOut: () => void,
  options?: MobileSignOutExecutionOptions,
): Promise<SignOutOutcome> {
  const lifecycle = getMobileSessionLifecycleController();
  const state = useAppStore.getState();
  const conn = state.connection;

  if (!options?.forceDiscardUnsynced && options?.inspectUnsyncedDataFn) {
    try {
      const precheck = await options.inspectUnsyncedDataFn([runtimeHooks.getActiveNamespace()]);
      if (precheck.blocked) {
        return { remoteStatus: "blocked_unsynced", localCleared: false, unsynced: precheck };
      }
    } catch (error) {
      console.warn("[mobile-lifecycle] pre-sign-out inspection failed closed", error);
      return {
        remoteStatus: "blocked_unsynced",
        localCleared: false,
        unsynced: {
          blocked: true,
          pendingCount: 0,
          conflictCount: 0,
          deadLetterCount: 0,
          pendingBlobCount: 0,
          mergeReviewCount: 0,
          inspectionErrors: 1,
          totalCount: 1,
        },
      };
    }
  }

  signOutContext.lastAttempt = "skipped";
  signOutContext.clearCredentialsFn = options?.clearCredentialsFn;
  signOutContext.revokeTimeoutMs = options?.revokeTimeoutMs;
  signOutContext.clientFactory = options?.clientFactory;
  signOutContext.lastClearedDbNames.clear();

  const hadIdentity = lifecycle.getSnapshot().identity !== null;
  if (!hadIdentity) {
    lifecycle.setActiveIdentity(buildDisconnectedFallbackIdentity());
  }

  isPerformingControlledTransition = true;
  let exitOutcome: {
    readonly localCleared: boolean;
    readonly localError?: string | undefined;
  } = { localCleared: false };
  try {
    const report = await lifecycle.beginVoluntaryExit();
    if (report.totals.inspectionErrors > 0 || (!options?.forceDiscardUnsynced && report.blocked)) {
      await lifecycle.cancelVoluntaryExit(report.generation);
      return {
        remoteStatus: "blocked_unsynced",
        localCleared: false,
        unsynced: toMobileUnsyncedReport(report),
      };
    }

    const authorization: VoluntaryExitAuthorization = options?.forceDiscardUnsynced
      ? { kind: "user_confirmed_discard", report, generation: report.generation }
      : { kind: "guard_cleared", report, generation: report.generation };

    try {
      const result = await lifecycle.completeVoluntaryExit(authorization);
      exitOutcome = {
        localCleared: result.localCleared,
        ...(result.localError ? { localError: result.localError } : {}),
      };
    } catch (error) {
      if (!(error instanceof SessionExitBlockedError)) {
        throw error;
      }
      await lifecycle.cancelVoluntaryExit(report.generation);
      return {
        remoteStatus: "blocked_unsynced",
        localCleared: false,
        unsynced: toMobileUnsyncedReport(error.report),
      };
    }
  } finally {
    signOutContext.clearCredentialsFn = undefined;
    signOutContext.revokeTimeoutMs = undefined;
    signOutContext.clientFactory = undefined;
    isPerformingControlledTransition = false;
  }

  try {
    useAppStore.getState().clearConnection();
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    exitOutcome = {
      localCleared: false,
      localError: exitOutcome.localError ? `${exitOutcome.localError}; ${msg}` : msg,
    };
  }
  onSignedOut();

  const remoteStatus = resolveRemoteStatus(
    signOutContext.lastAttempt,
    conn.status === "connected" ? conn.whoami.principalKind : "token",
    conn.status === "connected" && conn.authMode === "local-auto",
  );
  return {
    remoteStatus,
    localCleared: exitOutcome.localCleared,
    ...(exitOutcome.localError ? { localError: exitOutcome.localError } : {}),
  };
}

export async function purgeMobileSessionLocalDataWithLifecycle(options?: {
  readonly clearCredentialsFn?: (() => Promise<void>) | undefined;
}): Promise<void> {
  const lifecycle = getMobileSessionLifecycleController();
  const snap = lifecycle.getSnapshot();
  const identity = snap.identity ?? buildDisconnectedFallbackIdentity();
  if (!snap.identity) {
    lifecycle.setActiveIdentity(identity);
  }
  let purgeError: Error | undefined;
  isPerformingControlledTransition = true;
  try {
    const errors: string[] = [];
    if (snap.quarantinedNamespaces.length > 0) {
      const retry = await lifecycle.retryPendingRevocationWipe();
      if (retry.localError) {
        errors.push(retry.localError);
      }
    }
    try {
      await purgeAllMobileSyncStores([runtimeHooks.getActiveNamespace()]);
    } catch (err) {
      errors.push(err instanceof Error ? err.message : String(err));
    }
    if (errors.length > 0) {
      purgeError = new Error(errors.join("; "));
    }
  } finally {
    await cleanupCredentialsKvWebViewAndQueries(options);
    isPerformingControlledTransition = false;
  }
  if (purgeError !== undefined) {
    throw purgeError;
  }
}

export function resetMobileSessionLifecycleForTesting(options?: {
  readonly preservePersistedFence?: boolean | undefined;
}): void {
  frozenGeneration = null;
  if (!options?.preservePersistedFence) {
    removeKvKey(MOBILE_KV_KEYS.sessionGenerationFence);
  }
  const persistedFence = options?.preservePersistedFence ? readPersistedFenceSync() : null;
  const initialGen = Math.max(1, persistedFence?.generation ?? 1);
  lastKnownMaxGeneration = initialGen;
  activeController = new SessionLifecycleController({
    adapter: createMobilePlatformSessionAdapter(),
    initialIdentity: resolveCurrentIdentityFromStore(),
    initialGeneration: initialGen,
  });
}

registerMobileLifecycleGenerationProvider(() => getMobileLifecycleGeneration());

registerMobileTokenRevokedHandler(async (context) => {
  if (!context) {
    await purgeMobileSessionLocalDataWithLifecycle();
    return true;
  }
  const outcome = await handleMobileAuthLifecycleEvent(context);
  return outcome.handled;
});

registerMobileSessionExpiredHandler(async (context) => {
  if (!context) return;
  await handleMobileAuthLifecycleEvent(context);
});
