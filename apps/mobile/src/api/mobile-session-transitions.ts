import { asWorkspaceId, AUDIT_PRINCIPAL_KINDS, normalizeBaseUrl, type WorkspaceId } from "@inkade/core";
import { t as inkadeT } from "@inkade/i18n";
import {
  SessionExitBlockedError,
  type AuthEventOutcome,
  type AuthLifecycleEvent,
  type SessionIdentity,
  type VoluntaryExitAuthorization,
  type WorkspaceSwitchResult,
} from "@inkade/client-runtime/controllers";
import type { SyncAuthAction } from "@inkade/sync-engine";
import { purgeStagedShareIntentsOnSessionChange } from "../lib/staged-share-intent.ts";
import { clearPendingDeepLink } from "../shell/pending-deep-link.ts";
import { clearAllWidgetSnapshots } from "../shell/widget-snapshot.ts";
import type { MobileBootstrapAuthDetails } from "../shell/bootstrap-logic.ts";
import { quiesceMobileDraftSafetyController } from "../storage/draft-safety-store.ts";
import {
  purgeAllMobileSyncStores,
  type MobileUnsyncedDataReport,
} from "../storage/sync-sqlite-store.ts";
import { useAppStore, type ConnectionState } from "../store/app-store.ts";
import { loadCachedWhoami } from "../store/whoami-cache.ts";
import {
  createConfiguredInkadeClient,
  getSharedMobileHttpTransport,
  mobileQueryClient,
  resetSharedMobileHttpTransport,
  restoreSharedMobileHttpTransport,
  snapshotSharedMobileHttpTransport,
  type MobileAuthCallbackContext,
} from "./mobile-client-factory.ts";
import {
  mobileLifecycleFenceState,
  mobileRuntimeHooks,
  mobileSignOutContext,
} from "./mobile-session-adapter.ts";
import {
  getMobileLifecycleGeneration,
  getMobileSessionLifecycleController,
  runControlledTransition,
} from "./mobile-session-controller.ts";
import {
  buildDisconnectedFallbackIdentity,
  buildMobileSessionIdentity,
  cleanupCredentialsKvWebViewAndQueries,
  inspectPersistedFenceSync,
  toMobileUnsyncedReport,
} from "./mobile-session-storage.ts";
import { resolveRemoteStatus, type SignOutOutcome } from "./mobile-sign-out-outcome.ts";
import type { OfflineSyncController } from "./offline-sync-controller.ts";

export interface MobileSignOutExecutionOptions {
  readonly revokeTimeoutMs?: number | undefined;
  readonly clientFactory?: typeof createConfiguredInkadeClient | undefined;
  readonly clearCredentialsFn?: (() => Promise<void>) | undefined;
  readonly forceDiscardUnsynced?: boolean | undefined;
  readonly inspectUnsyncedDataFn?:
    | ((extraNamespaces?: readonly string[]) => Promise<MobileUnsyncedDataReport>)
    | undefined;
}

function toBootstrapIdentity(
  creds: MobileBootstrapAuthDetails["creds"],
  useCachedWhoamiOnColdBoot: boolean,
): SessionIdentity {
  const endpoint = normalizeBaseUrl(creds.baseUrl);
  if (useCachedWhoamiOnColdBoot) {
    const cached = loadCachedWhoami({ baseUrl: creds.baseUrl, authMode: creds.authMode });
    if (cached) {
      const principalId = cached.principalKind === AUDIT_PRINCIPAL_KINDS.byKey.User ? cached.userId : cached.tokenId;
      if (principalId) {
        const accountId =
          cached.principalKind === AUDIT_PRINCIPAL_KINDS.byKey.User ? `user:${principalId}` : `token:${principalId}`;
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
  coldStart = true,
): AuthLifecycleEvent {
  if (details.kind === "token_revoked" && details.code) {
    return {
      kind: "token_revoked",
      status: 401,
      code: details.code,
      message,
      generation,
      identity: activeIdentity,
      ...(coldStart ? { coldStart: true } : {}),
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

export async function handleMobileOfflineRecoveryAuthError(
  message: string,
  details: MobileBootstrapAuthDetails,
): Promise<AuthEventOutcome> {
  const controller = getMobileSessionLifecycleController();
  const snap = controller.getSnapshot();
  const conn = useAppStore.getState().connection;
  const activeIdentity = snap.identity;
  if (
    conn.status !== "connected" ||
    !activeIdentity ||
    normalizeBaseUrl(details.creds.baseUrl) !== activeIdentity.endpoint
  ) {
    return {
      handled: false,
      action: "ignored",
      generation: snap.generation,
      ignoredReason: "identity_mismatch",
      localCleared: false,
      preservedLocalWork: true,
      retryRequired: false,
      failedNamespaces: [],
      isolatedDraftCount: 0,
      isolatedDraftsVerified: false,
      isolatedDraftIds: [],
      rejectedCandidateCount: 0,
    };
  }
  const eventGen = details.generation ?? snap.generation;
  const event = buildBootstrapAuthLifecycleEvent(
    message,
    details,
    activeIdentity,
    eventGen,
    false,
  );

  return runControlledTransition(async () => {
    const outcome = await controller.handleAuthEvent(event);
    if (outcome.handled) {
      resetSharedMobileHttpTransport();
      if (outcome.action === "paused_session_expired") {
        useAppStore.getState().setSessionExpired(true, message);
      } else if (
        outcome.action === "token_revoked" ||
        outcome.action === "token_revoked_cleanup_failed"
      ) {
        clearPendingDeepLink();
        await clearAllWidgetSnapshots();
        await purgeStagedShareIntentsOnSessionChange();
        useAppStore.getState().clearConnection();
        useAppStore.getState().setConnectionError(message);
      } else if (outcome.action === "resource_denied") {
        useAppStore.getState().setConnectionError(message);
      }
    }
    return outcome;
  });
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

  return runControlledTransition(async () => {
    const outcome = await controller.handleAuthEvent(event);
    if (outcome.handled) {
      resetSharedMobileHttpTransport();
      if (outcome.action === "paused_session_expired") {
        useAppStore.getState().setSessionExpired(true, message);
      } else if (
        outcome.action === "token_revoked" ||
        outcome.action === "token_revoked_cleanup_failed"
      ) {
        clearPendingDeepLink();
        await clearAllWidgetSnapshots();
        await purgeStagedShareIntentsOnSessionChange();
        useAppStore.getState().setSessionExpired(false, null);
      }
      useAppStore.getState().setConnectionError(message);
    }
    return outcome;
  });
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

  const eventCode = "code" in eventInput && typeof eventInput.code === "string" ? eventInput.code : undefined;
  const event: AuthLifecycleEvent =
    eventInput.kind === "token_revoked"
      ? {
          kind: "token_revoked",
          status: 401,
          code: eventCode ?? "TOKEN_REVOKED",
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
          ...(eventCode ? { code: eventCode } : {}),
          ...(eventInput.message ? { message: eventInput.message } : {}),
          generation: eventGen,
          ...(eventIdentity ? { identity: eventIdentity } : {}),
        };

  return runControlledTransition(async () => {
    const outcome = await controller.handleAuthEvent(event);
    if (outcome.handled) {
      if (outcome.action === "paused_session_expired") {
        resetSharedMobileHttpTransport();
        useAppStore
          .getState()
          .setSessionExpired(true, eventInput.message ?? inkadeT("sync.authExpiredTitle"));
      } else if (
        outcome.action === "token_revoked" ||
        outcome.action === "token_revoked_cleanup_failed"
      ) {
        resetSharedMobileHttpTransport();
        clearPendingDeepLink();
        await clearAllWidgetSnapshots();
        await purgeStagedShareIntentsOnSessionChange();
        useAppStore.getState().clearConnection();
        useAppStore
          .getState()
          .setConnectionError(
            eventInput.message ?? inkadeT("sync.authRevokedTitle"),
          );
      }
    }
    return outcome;
  });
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
  let cleanTarget = "";
  if (typeof workspaceId === "string") {
    cleanTarget = workspaceId.trim();
  }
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

  return runControlledTransition(() =>
    lifecycle.switchWorkspace({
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
        const activeSyncController = options?.controller ?? mobileRuntimeHooks.getSyncController();
        await activeSyncController.disposeSession();
        await clearAllWidgetSnapshots();
        await purgeStagedShareIntentsOnSessionChange();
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
    }),
  );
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
      const precheck = await options.inspectUnsyncedDataFn([mobileRuntimeHooks.getActiveNamespace()]);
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

  mobileSignOutContext.lastAttempt = "skipped";
  mobileSignOutContext.clearCredentialsFn = options?.clearCredentialsFn;
  mobileSignOutContext.revokeTimeoutMs = options?.revokeTimeoutMs;
  mobileSignOutContext.clientFactory = options?.clientFactory;
  mobileSignOutContext.lastClearedDbNames.clear();

  const hadIdentity = lifecycle.getSnapshot().identity !== null;
  if (!hadIdentity) {
    lifecycle.setActiveIdentity(buildDisconnectedFallbackIdentity());
  }

  let exitOutcome: {
    readonly localCleared: boolean;
    readonly localError?: string | undefined;
  } = { localCleared: false };
  const blockedOrResult = await runControlledTransition(async (): Promise<SignOutOutcome | null> => {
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
        return null;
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
      mobileSignOutContext.clearCredentialsFn = undefined;
      mobileSignOutContext.revokeTimeoutMs = undefined;
      mobileSignOutContext.clientFactory = undefined;
    }
  });
  if (blockedOrResult !== null) {
    return blockedOrResult;
  }

  try {
    clearPendingDeepLink();
    await clearAllWidgetSnapshots();
    await purgeStagedShareIntentsOnSessionChange();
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
    mobileSignOutContext.lastAttempt,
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
  await runControlledTransition(async () => {
    try {
      const errors: string[] = [];
      if (snap.quarantinedNamespaces.length > 0) {
        const retry = await lifecycle.retryPendingRevocationWipe();
        if (retry.localError) {
          errors.push(retry.localError);
        }
      }
      try {
        await purgeAllMobileSyncStores([mobileRuntimeHooks.getActiveNamespace()]);
      } catch (err) {
        errors.push(err instanceof Error ? err.message : String(err));
      }
      if (errors.length > 0) {
        purgeError = new Error(errors.join("; "));
      }
    } finally {
      quiesceMobileDraftSafetyController();
      await cleanupCredentialsKvWebViewAndQueries({
        ...options,
        interruptAndDisposeSession: () => mobileRuntimeHooks.interruptAndDisposeSession(),
      });
    }
  });
  if (purgeError !== undefined) {
    throw purgeError;
  }
}

/**
 * Resumes mobile writes, HTTP transport status, and `SyncEngine` synchronization after
 * re-authenticating from `paused_session_expired` without dropping local SQLite work or drafts.
 */
export async function resumeMobileSessionAfterRelogin(options?: {
  readonly controller?: OfflineSyncController | undefined;
}): Promise<boolean> {
  const controller = getMobileSessionLifecycleController();
  const inspection = inspectPersistedFenceSync();
  if (inspection.status === "corrupt") {
    controller.blockSharedWrites(
      `Shared writes blocked: persisted mobile generation fence is corrupt (${inspection.reason}): ${inspection.detail}`,
    );
    return false;
  }
  const snap = controller.getSnapshot();
  if (
    snap.sharedWritesBlocked ||
    snap.phase === "revoked" ||
    snap.phase === "cleanup_failed" ||
    snap.phase === "signed_out"
  ) {
    return false;
  }
  const resumed = await runControlledTransition(() => controller.resumeAfterRelogin());
  if (!resumed) {
    return false;
  }
  mobileLifecycleFenceState.frozenGeneration = null;
  useAppStore.getState().setSessionExpired(false, null);
  getSharedMobileHttpTransport().resetFetchStatus("idle");
  const syncController = options?.controller ?? mobileRuntimeHooks.getSyncController();
  await syncController.resumeAfterRelogin();
  return true;
}
