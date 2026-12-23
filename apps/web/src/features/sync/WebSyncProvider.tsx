import { invalidateQueryKey, invalidateSessionCaches } from "../../lib/query-invalidation.ts";
import {
  inkadeQueryKeys,
  invalidateQueryKeyPreservingActiveFetchMore,
  InkadeApiError,
  type InkadeClient,
  type WhoAmIScopeResponse,
} from "@inkade/sdk";
import {
  createActiveEditorRebaseRegistry,
  hydrateQueryClientFromReplica,
  SyncEngineProvider,
  useInkadeWhoami,
  useOptionalSyncEngine,
  useSyncBlockedMutations,
  useSyncConflicts,
  useSyncDeadLetterRecovery,
  useSyncDeadLetters,
  useSyncDiagnostics,
  type ActiveEditorRebaseRegistry,
} from "@inkade/client-runtime";
import type { ProtocolMismatchBlockedReason } from "@inkade/sync-engine";
import type { QueryClient } from "@tanstack/react-query";
import type React from "react";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { createInkadeAttachmentResolver } from "../../lib/attachment-resolver.ts";
import { shouldDeferTauriSyncStart } from "../../lib/desktop-runtime.ts";
import { resolveCurrentEmbedConfig } from "../../lib/embed-config.ts";
import { buildEscapeZipBytes, triggerBrowserDownload } from "../../lib/escape-export.ts";
import {
  readProtocolMismatchFlag,
  writeProtocolMismatchFlag,
} from "../../lib/protocol-mismatch-storage.ts";
import { applySafePwaUpdate, getPwaUpdateSnapshot, subscribePwaUpdate, type PwaUpdateSnapshot } from "../../lib/pwa-update.ts";
import { sessionConnectivityStore } from "../../lib/session-connectivity-store.ts";
import { createWebSyncRuntime, type WebSyncRuntime, type WebSyncRuntimeSnapshot } from "../../lib/sync-runtime.ts";
import {
  consumePrewarmedSyncSqliteWorker,
  type PrewarmedSyncSqliteWorkerHandle,
} from "../../lib/sync-runtime/worker-prewarm.ts";
import { resolveCurrentWebSessionIdentity } from "../../lib/sync-runtime/web-session-fence.ts";
import {
  ensureWebSessionController,
  handleWebAuthLifecycleEvent,
  setWebSessionQueryClient,
  syncWebSessionIdentity,
} from "../../lib/sync-runtime/web-session-lifecycle.ts";
import type { OfflineSyncControlProps } from "./types.ts";
import { useConflictDrawerControl } from "./useConflictDrawerControl.ts";
import { useSyncPermissionRevocationSignal } from "./useSyncPermissionRevocation.ts";
import {
  clearActiveWebRouterSyncSnapshotIfMatch,
  setActiveWebRouterSyncSnapshot,
} from "../../router/router-context.ts";
import {
  useWebSyncActions,
  useWebSyncSnapshot,
  WebSyncActionsContext,
  WebSyncSnapshotContext,
  type WebSyncActionsValue,
  type WebSyncSnapshotValue,
} from "./web-sync-context.ts";
import { AUDIT_PRINCIPAL_KINDS } from "@inkade/core";

export {
  useWebSyncActions,
  useWebSyncSnapshot,
  type WebSyncActionsValue,
  type WebSyncSnapshotValue,
};

export interface WebSyncProviderProps {
  readonly client: InkadeClient;
  readonly queryClient: QueryClient;
  readonly syncProtocolMismatchFlag?: boolean | undefined;
  readonly prewarmedWorker?: PrewarmedSyncSqliteWorkerHandle | null | undefined;
  readonly children: React.ReactNode;
}

function resolveSyncPrincipalId(whoami: WhoAmIScopeResponse | undefined): string | undefined {
  if (!whoami) return undefined;
  return whoami.principalKind === AUDIT_PRINCIPAL_KINDS.byKey.User
    ? `user:${whoami.userId ?? whoami.tokenName}`
    : `token:${whoami.tokenId ?? whoami.tokenName}`;
}

export interface DisposableRuntime {
  dispose(): Promise<void> | void;
}

const scheduledRuntimeDisposals = new Map<DisposableRuntime, number>();

/**
 * Defers `runtime.dispose()` by one macrotask so React StrictMode's mount → cleanup → mount cycle
 * (and any other same-tick remount) never leaves the sync engine permanently disposed in dev.
 * A real unmount still disposes; the next mount of the same runtime simply cancels the timer.
 */
export function scheduleRuntimeDispose(runtime: DisposableRuntime): void {
  const existing = scheduledRuntimeDisposals.get(runtime);
  if (existing !== undefined) window.clearTimeout(existing);
  const timer = window.setTimeout(() => {
    scheduledRuntimeDisposals.delete(runtime);
    void runtime.dispose();
  }, 0);
  scheduledRuntimeDisposals.set(runtime, timer);
}

export function cancelScheduledRuntimeDispose(runtime: DisposableRuntime): void {
  const existing = scheduledRuntimeDisposals.get(runtime);
  if (existing === undefined) return;
  window.clearTimeout(existing);
  scheduledRuntimeDisposals.delete(runtime);
}

function throwProtocolMismatchBlocked(): never {
  throw new InkadeApiError(
    409,
    "PROTOCOL_MISMATCH_BLOCKED",
    "Sync protocol version mismatch blocked this write; export an escape bundle or resolve protocol recovery before retrying.",
  );
}

function useWebSyncRuntimeLifecycle(
  client: InkadeClient,
  queryClient: QueryClient,
  embed: boolean,
  rebaseRegistry: ActiveEditorRebaseRegistry,
  syncProtocolMismatchFlag: boolean,
  prewarmedWorker: PrewarmedSyncSqliteWorkerHandle | null | undefined,
): WebSyncRuntime {
  // Subscribe reactively to the verified `whoami` query populated by AuthGate without
  // issuing any extra network request when mounted standalone in unit tests.
  const cachedWhoamiQuery = useInkadeWhoami({ enabled: false });
  const whoami = cachedWhoamiQuery.data;
  const whoamiRef = useRef(whoami);
  const workspaceId = whoami?.workspaceId;
  const principalId = resolveSyncPrincipalId(whoami);
  const serverInstanceId = whoami?.serverInstanceId ?? null;

  const runtime = useMemo(() => {
    const boundGeneration = ensureWebSessionController().getGeneration();
    let handedOffPropWorker = prewarmedWorker ?? null;
    const consumePrewarmedWorker = (): PrewarmedSyncSqliteWorkerHandle | null => {
      if (handedOffPropWorker) {
        const handle = handedOffPropWorker;
        handedOffPropWorker = null;
        return handle;
      }
      return consumePrewarmedSyncSqliteWorker();
    };
    return createWebSyncRuntime({
      client,
      embed,
      deferGlobalRegistrationUntilStart: true,
      consumePrewarmedWorker,
      initialOnline:
        (typeof navigator === "undefined" || navigator.onLine !== false) &&
        !sessionConnectivityStore.getState().authOfflineFallback,
      ...(workspaceId !== undefined ? { workspaceId } : {}),
      ...(principalId !== undefined ? { principalId } : {}),
      ...(serverInstanceId !== null ? { serverInstanceId } : {}),
      rebaseBridge: rebaseRegistry.bridge,
      onAuthAction: (action) => {
        const controller = ensureWebSessionController();
        if (boundGeneration !== controller.getGeneration()) {
          return;
        }
        const currentWhoami = whoamiRef.current;
        sessionConnectivityStore.setSyncAuthAction({
          kind: action.kind,
          ...(action.message ? { reason: action.message } : {}),
        });
        if (action.kind === "session_expired") {
          const identity = resolveCurrentWebSessionIdentity({ client, whoami: currentWhoami });
          void handleWebAuthLifecycleEvent({
            kind: "session_expired",
            message: action.message,
            identity,
            generation: boundGeneration,
          }).catch((error: unknown) => {
            console.warn("[WebSyncProvider] failed recording session_expired lifecycle event", error);
          });
        } else if (action.kind === "token_revoked") {
          const identity = currentWhoami
            ? resolveCurrentWebSessionIdentity({ client, whoami: currentWhoami })
            : controller.getSnapshot().identity ?? resolveCurrentWebSessionIdentity({ client });
          void invalidateSessionCaches(queryClient, { whoami: true });
          void handleWebAuthLifecycleEvent({
            kind: "token_revoked",
            status: 401,
            code: "TOKEN_REVOKED",
            ...(action.message ? { message: action.message } : {}),
            identity,
            generation: boundGeneration,
          }).catch((error: unknown) => {
            console.warn("[WebSyncProvider] failed enforcing token_revoked lifecycle event", error);
          });
        }
      },
    });
  }, [client, embed, prewarmedWorker, principalId, queryClient, rebaseRegistry.bridge, serverInstanceId, workspaceId]);

  useEffect(() => {
    whoamiRef.current = whoami;
    setWebSessionQueryClient(queryClient);
    if (whoami) {
      syncWebSessionIdentity(resolveCurrentWebSessionIdentity({ client, whoami }));
    }
  }, [client, queryClient, whoami]);

  useEffect(() => {
    return runtime.objectReplica.attachInvalidationSink({
      invalidateQueries: (opts) =>
        invalidateQueryKeyPreservingActiveFetchMore(queryClient, [...opts.queryKey]),
    });
  }, [queryClient, runtime.objectReplica]);

  useEffect(() => {
    const serverBaseUrl = client.getConnectionConfig().baseUrl;
    client.setMutationGuard(() => {
      const syncState = runtime.engine.getState();
      if (
        syncState.protocolMismatchBlocked ||
        syncState.protocolMismatch?.blocked ||
        readProtocolMismatchFlag(serverBaseUrl)
      ) {
        throwProtocolMismatchBlocked();
      }
    });
    return () => {
      client.setMutationGuard(() => {
        if (
          sessionConnectivityStore.getState().protocolMismatch.blocked ||
          readProtocolMismatchFlag(serverBaseUrl)
        ) {
          throwProtocolMismatchBlocked();
        }
      });
    };
  }, [client, runtime]);

  const deferSyncStart = shouldDeferTauriSyncStart(client);

  useEffect(() => {
    // A remount in the same commit (StrictMode) re-enters this effect before the deferred dispose
    // fires, so the runtime keeps its engine/leader election instead of staying disposed forever.
    cancelScheduledRuntimeDispose(runtime);
    if (deferSyncStart) {
      return () => {
        scheduleRuntimeDispose(runtime);
      };
    }
    void runtime
      .start()
      .then(() => {
        if (syncProtocolMismatchFlag) {
          writeProtocolMismatchFlag(
            client.getConnectionConfig().baseUrl,
            resolveProtocolMismatchSignal(runtime.getSnapshot()),
          );
        }
        if (!runtime.engine.getState().online) {
          return hydrateQueryClientFromReplica(queryClient, runtime.replicaStore, {
            online: false,
          });
        }
        return undefined;
      })
      .catch((error: unknown) => {
        console.warn("[WebSyncProvider] Sync runtime startup degraded to online direct mode:", error);
      });
    const syncEffectiveOnline = (): void => {
      const { navigatorOnline, authOfflineFallback } = sessionConnectivityStore.getState();
      const effectiveNavigatorOnline = embed
        ? typeof navigator === "undefined" || navigator.onLine !== false
        : navigatorOnline;
      runtime.engine.setOnline(effectiveNavigatorOnline && !authOfflineFallback);
    };
    if (!embed) {
      sessionConnectivityStore.setNavigatorOnline(
        typeof navigator === "undefined" || navigator.onLine !== false,
      );
    }
    let lastNavigatorOnline = sessionConnectivityStore.getState().navigatorOnline;
    let lastAuthOfflineFallback = sessionConnectivityStore.getState().authOfflineFallback;
    const unsubscribeConnectivity = sessionConnectivityStore.subscribe(() => {
      const { navigatorOnline, authOfflineFallback } = sessionConnectivityStore.getState();
      if (
        navigatorOnline === lastNavigatorOnline &&
        authOfflineFallback === lastAuthOfflineFallback
      ) {
        return;
      }
      lastNavigatorOnline = navigatorOnline;
      lastAuthOfflineFallback = authOfflineFallback;
      syncEffectiveOnline();
    });
    syncEffectiveOnline();
    return () => {
      unsubscribeConnectivity();
      scheduleRuntimeDispose(runtime);
    };
  }, [client, deferSyncStart, embed, queryClient, runtime, syncProtocolMismatchFlag]);

  return runtime;
}

function useWebSyncActionHandlers(runtime: WebSyncRuntime, queryClient: QueryClient) {
  const applyPwaUpdateSafely = useCallback(async () => {
    await applySafePwaUpdate({ flushAndCloseStores: () => runtime.flushAndCloseForUpdate() });
  }, [runtime]);
  const retryStart = useCallback(async () => {
    await runtime.start();
    if (!runtime.engine.getState().online) {
      await hydrateQueryClientFromReplica(queryClient, runtime.replicaStore, {
        online: false,
      });
    }
  }, [queryClient, runtime]);
  const triggerSyncNow = useCallback(async () => {
    if (runtime.getSnapshot().degradedState.degraded) {
      await retryStart();
    }
    await runtime.engine.syncNow();
  }, [retryStart, runtime]);
  const verifyAndRepairReplica = useCallback(async () => {
    await runtime.engine.verifyAndRepairReplica();
    await invalidateQueryKey(queryClient, inkadeQueryKeys.documentsPrefix());
  }, [queryClient, runtime]);
  const rebuildReplicaOnly = useCallback(async () => {
    await runtime.engine.rebuildReplicaOnly();
  }, [runtime]);
  const exportEscapeZip = useCallback(async () => {
    const syncState = runtime.engine.getState();
    if (syncState.protocolMismatchBlocked) {
      const bundles = await runtime.engine.exportAllNamespaceEscapeBundles();
      const supplementalDrafts = runtime.exportSupplementalEscapeDrafts();
      if (bundles.length > 1) {
        for (const bundle of bundles) {
          const bytes = buildEscapeZipBytes(bundle, supplementalDrafts);
          triggerBrowserDownload(bytes, `inkade-escape-${bundle.namespace}.zip`, "application/zip");
        }
        return;
      }
    }
    await runtime.exportEscapeZip({ download: true });
  }, [runtime]);
  const exportEscapeMarkdown = useCallback(async () => {
    await runtime.exportEscapeMarkdown({ download: true });
  }, [runtime]);
  const requestPersistentStorage = useCallback(async () => {
    await runtime.requestPersistentStorage();
  }, [runtime]);

  return {
    applyPwaUpdateSafely,
    retryStart,
    triggerSyncNow,
    verifyAndRepairReplica,
    rebuildReplicaOnly,
    exportEscapeZip,
    exportEscapeMarkdown,
    requestPersistentStorage,
  };
}

function SyncPermissionRevocationWatcher({ queryClient }: { readonly queryClient: QueryClient }): null {
  const deadLettersState = useSyncDeadLetters();
  const diagnosticsState = useSyncDiagnostics();
  useSyncPermissionRevocationSignal({
    deadLetters: deadLettersState.deadLetters,
    diagnostics: diagnosticsState.diagnostics,
    queryClient,
  });
  return null;
}

interface ConnectivitySyncState {
  engineOnline: boolean | null;
  authAction: WebSyncRuntimeSnapshot["authAction"];
  quota: 0 | 1 | 2 | 3;
  degraded: { kind: "opfs_locked" | "storage_init_failed"; message: string } | null;
  protocolMismatch: {
    blocked: boolean;
    reason: ProtocolMismatchBlockedReason | null;
    totalCount: number;
  };
  pwa: { available: boolean; hasPendingOrDirty: boolean; updating: boolean };
  safari: { risk: boolean; hasPendingOutbox: boolean; dismissed: boolean };
  migration: { previousOrigin: string; nextOrigin: string } | null;
}

function resolveProtocolMismatchSignal(snapshot: WebSyncRuntimeSnapshot) {
  const blocked = Boolean(snapshot.syncState.protocolMismatchBlocked);
  const reason = snapshot.syncState.blockedReason ?? null;
  const report = snapshot.syncState.protocolMismatch ?? null;
  const totalCount = report
    ? report.totalIncompatibleMutations +
      report.totalIncompatibleConflicts +
      report.totalUncommittedDrafts +
      report.totalPendingBlobs
    : 0;
  return { blocked, reason, totalCount };
}

function syncOnlineAndAuthSignals(
  prev: ConnectivitySyncState,
  snapshot: WebSyncRuntimeSnapshot,
  embed: boolean,
): void {
  if (prev.engineOnline === null) {
    prev.engineOnline = snapshot.syncState.online;
  } else if (prev.engineOnline !== snapshot.syncState.online) {
    prev.engineOnline = snapshot.syncState.online;
    if (
      !embed &&
      !snapshot.degradedState.degraded &&
      !sessionConnectivityStore.getState().authOfflineFallback
    ) {
      sessionConnectivityStore.setNavigatorOnline(snapshot.syncState.online);
    }
  }

  if (snapshot.authAction !== null) {
    sessionConnectivityStore.setSyncAuthAction({
      kind: snapshot.authAction.kind,
      ...(snapshot.authAction.message ? { reason: snapshot.authAction.message } : {}),
    });
  } else if (prev.authAction !== null) {
    sessionConnectivityStore.setSyncAuthAction(null);
  }
  prev.authAction = snapshot.authAction;

  if (prev.quota !== snapshot.quotaDegradedLevel) {
    prev.quota = snapshot.quotaDegradedLevel;
    sessionConnectivityStore.setQuotaDegradedLevel(snapshot.quotaDegradedLevel);
  }
}

function syncDegradedAndMismatchSignals(
  prev: ConnectivitySyncState,
  snapshot: WebSyncRuntimeSnapshot,
  embed: boolean,
  serverBaseUrl: string,
  syncProtocolMismatchFlag: boolean,
): void {
  const nextDegraded =
    !embed && snapshot.degradedState.degraded && snapshot.degradedState.kind
      ? {
          kind: snapshot.degradedState.kind,
          message: snapshot.degradedState.errorMessage ?? "",
        }
      : null;
  if (
    prev.degraded?.kind !== nextDegraded?.kind ||
    prev.degraded?.message !== nextDegraded?.message
  ) {
    prev.degraded = nextDegraded;
    sessionConnectivityStore.setSyncRuntimeDegraded(nextDegraded);
  }

  const nextMismatch = resolveProtocolMismatchSignal(snapshot);
  if (
    prev.protocolMismatch.blocked !== nextMismatch.blocked ||
    prev.protocolMismatch.reason !== nextMismatch.reason ||
    prev.protocolMismatch.totalCount !== nextMismatch.totalCount
  ) {
    prev.protocolMismatch = nextMismatch;
    sessionConnectivityStore.setProtocolMismatch(nextMismatch);
    if (syncProtocolMismatchFlag) {
      writeProtocolMismatchFlag(serverBaseUrl, nextMismatch);
    }
  }
}

function syncPwaSafariAndMigrationSignals(
  prev: ConnectivitySyncState,
  snapshot: WebSyncRuntimeSnapshot,
  pwaUpdate: PwaUpdateSnapshot,
  safariItpDismissed: boolean,
  embed: boolean,
): void {
  const hasPending = snapshot.syncState.pendingCount > 0 || snapshot.syncState.inFlightCount > 0;
  const pwaAvail = !embed && (pwaUpdate.updateAvailable || pwaUpdate.preloadErrorDetected);
  const nextPwa = { available: pwaAvail, hasPendingOrDirty: pwaAvail && hasPending, updating: !embed && pwaUpdate.updating };
  if (prev.pwa.available !== nextPwa.available || prev.pwa.hasPendingOrDirty !== nextPwa.hasPendingOrDirty || prev.pwa.updating !== nextPwa.updating) {
    prev.pwa = nextPwa;
    sessionConnectivityStore.setPwaUpdate(nextPwa);
  }

  const safariRisk = snapshot.safariItpRisk && !embed;
  const safariOutbox = safariRisk && hasPending;
  if (prev.safari.risk !== safariRisk || prev.safari.hasPendingOutbox !== safariOutbox || (safariItpDismissed && !prev.safari.dismissed)) {
    prev.safari = { risk: safariRisk, hasPendingOutbox: safariOutbox, dismissed: safariItpDismissed || prev.safari.dismissed };
    sessionConnectivityStore.setSafariItp({ risk: safariRisk, hasPendingOutbox: safariOutbox, ...(safariItpDismissed ? { dismissed: true } : {}) });
  }

  const mig = snapshot.domainMigration;
  if (mig && (prev.migration?.previousOrigin !== mig.previousOrigin || prev.migration?.nextOrigin !== mig.nextOrigin)) {
    const cur = sessionConnectivityStore.getState().domainMigration;
    const ignored = Boolean(cur && cur.previousOrigin === mig.previousOrigin && cur.nextOrigin === mig.nextOrigin && cur.ignored);
    prev.migration = { previousOrigin: mig.previousOrigin, nextOrigin: mig.nextOrigin };
    sessionConnectivityStore.setDomainMigration({ previousOrigin: mig.previousOrigin, nextOrigin: mig.nextOrigin, ignored });
  } else if (!mig && prev.migration) {
    prev.migration = null;
    sessionConnectivityStore.setDomainMigration(null);
  }
}

function syncConnectivitySignals(
  prev: ConnectivitySyncState,
  snapshot: WebSyncRuntimeSnapshot,
  pwaUpdate: PwaUpdateSnapshot,
  safariItpDismissed: boolean,
  embed: boolean,
  serverBaseUrl: string,
  syncProtocolMismatchFlag: boolean,
): void {
  syncOnlineAndAuthSignals(prev, snapshot, embed);
  syncDegradedAndMismatchSignals(prev, snapshot, embed, serverBaseUrl, syncProtocolMismatchFlag);
  syncPwaSafariAndMigrationSignals(prev, snapshot, pwaUpdate, safariItpDismissed, embed);
}

function useConnectivityStoreSync(
  snapshot: WebSyncRuntimeSnapshot,
  pwaUpdate: PwaUpdateSnapshot,
  safariItpDismissed: boolean,
  embed: boolean,
  serverBaseUrl: string,
  syncProtocolMismatchFlag: boolean,
): void {
  const prevRef = useRef<ConnectivitySyncState>({
    engineOnline: null,
    authAction: null,
    quota: 0,
    degraded: null,
    protocolMismatch: { blocked: false, reason: null, totalCount: 0 },
    pwa: { available: false, hasPendingOrDirty: false, updating: false },
    safari: { risk: false, hasPendingOutbox: false, dismissed: false },
    migration: null,
  });

  useEffect(() => {
    syncConnectivitySignals(
      prevRef.current,
      snapshot,
      pwaUpdate,
      safariItpDismissed,
      embed,
      serverBaseUrl,
      syncProtocolMismatchFlag,
    );
  }, [embed, pwaUpdate, safariItpDismissed, serverBaseUrl, snapshot, syncProtocolMismatchFlag]);

  useEffect(() => () => sessionConnectivityStore.setSyncRuntimeDegraded(null), []);
}

function WebSyncVolatileStateProvider({
  runtime,
  embed,
  conflictDrawerOpen,
  focusedConflictMutationId,
  safariItpDismissed,
  serverBaseUrl,
  syncProtocolMismatchFlag,
  children,
}: {
  readonly runtime: WebSyncRuntime;
  readonly embed: boolean;
  readonly conflictDrawerOpen: boolean;
  readonly focusedConflictMutationId: string | null;
  readonly safariItpDismissed: boolean;
  readonly serverBaseUrl: string;
  readonly syncProtocolMismatchFlag: boolean;
  readonly children: React.ReactNode;
}): React.ReactElement {
  const snapshot = useSyncExternalStore(
    useCallback((listener) => runtime.subscribe(listener), [runtime]),
    useCallback(() => runtime.getSnapshot(), [runtime]),
    useCallback(() => runtime.getSnapshot(), [runtime]),
  );

  const replicaStoreAdapter = useMemo(() => {
    let cached = runtime.objectReplica.getSnapshot();
    return {
      subscribe: (listener: () => void) => {
        cached = runtime.objectReplica.getSnapshot();
        return runtime.objectReplica.subscribe((next) => {
          const uiStateChanged =
            cached.syncState !== next.syncState ||
            cached.conflictCount !== next.conflictCount ||
            Object.keys(cached.canonicalRedirects).length !== Object.keys(next.canonicalRedirects).length;
          if (!uiStateChanged) {
            return;
          }
          cached = next;
          listener();
        });
      },
      getSnapshot: () => cached,
    };
  }, [runtime.objectReplica]);
  const replicaSnapshot = useSyncExternalStore(
    replicaStoreAdapter.subscribe,
    replicaStoreAdapter.getSnapshot,
    replicaStoreAdapter.getSnapshot,
  );
  const pwaUpdate = useSyncExternalStore(
    subscribePwaUpdate,
    getPwaUpdateSnapshot,
    getPwaUpdateSnapshot,
  );

  useConnectivityStoreSync(
    snapshot,
    pwaUpdate,
    safariItpDismissed,
    embed,
    serverBaseUrl,
    syncProtocolMismatchFlag,
  );

  const snapshotValue = useMemo<WebSyncSnapshotValue>(
    () => ({
      replicaSnapshot,
      snapshot,
      pwaUpdate,
      conflictDrawerOpen,
      focusedConflictMutationId,
      safariItpDismissed,
    }),
    [
      conflictDrawerOpen,
      focusedConflictMutationId,
      pwaUpdate,
      replicaSnapshot,
      safariItpDismissed,
      snapshot,
    ],
  );

  return (
    <WebSyncSnapshotContext.Provider value={snapshotValue}>
      {children}
    </WebSyncSnapshotContext.Provider>
  );
}

export function WebSyncProvider({
  client,
  queryClient,
  syncProtocolMismatchFlag = true,
  prewarmedWorker,
  children,
}: WebSyncProviderProps): React.ReactElement {
  const embedConfig = useMemo(() => resolveCurrentEmbedConfig(), []);
  const rebaseRegistry = useMemo<ActiveEditorRebaseRegistry>(
    () => createActiveEditorRebaseRegistry(),
    [],
  );
  const runtime = useWebSyncRuntimeLifecycle(
    client,
    queryClient,
    embedConfig.embed,
    rebaseRegistry,
    syncProtocolMismatchFlag,
    prewarmedWorker,
  );

  const isLocalStorageDegraded = useSyncExternalStore(
    useCallback((listener) => runtime.subscribe(listener), [runtime]),
    useCallback(() => runtime.getSnapshot().degradedState.degraded, [runtime]),
    useCallback(() => runtime.getSnapshot().degradedState.degraded, [runtime]),
  );

  // One resolver per runtime so blob URLs are ref-counted exactly once across the whole app.
  const attachmentResolver = useMemo(
    () =>
      createInkadeAttachmentResolver({
        outboxStore: isLocalStorageDegraded ? null : runtime.outboxStore,
      }),
    [isLocalStorageDegraded, runtime.outboxStore],
  );
  useEffect(() => () => attachmentResolver.dispose(), [attachmentResolver]);

  const { conflictDrawerOpen, focusedConflictMutationId, setConflictDrawerOpen, openConflictMutation } =
    useConflictDrawerControl();
  const [safariItpDismissed, setSafariItpDismissed] = useState(false);
  const dismissSafariItp = useCallback(() => {
    setSafariItpDismissed(true);
    sessionConnectivityStore.setSafariItp({ dismissed: true });
  }, []);
  const actions = useWebSyncActionHandlers(runtime, queryClient);

  const actionsValue = useMemo<WebSyncActionsValue>(
    () => ({
      runtime,
      objectReplica: runtime.objectReplica,
      attachmentResolver,
      isLocalStorageDegraded,
      setConflictDrawerOpen,
      openConflictMutation,
      dismissSafariItp,
      ...actions,
    }),
    [
      actions,
      attachmentResolver,
      dismissSafariItp,
      isLocalStorageDegraded,
      openConflictMutation,
      runtime,
      setConflictDrawerOpen,
    ],
  );

  return (
    <SyncEngineProvider
      engine={isLocalStorageDegraded ? null : runtime.engine}
      outboxStore={isLocalStorageDegraded ? null : runtime.outboxStore}
      queryClient={queryClient}
      rebaseRegistry={rebaseRegistry}
      replicaStore={isLocalStorageDegraded ? null : runtime.replicaStore}
    >
      <WebSyncRouterContextRegistrar />
      {!isLocalStorageDegraded ? <SyncPermissionRevocationWatcher queryClient={queryClient} /> : null}
      <WebSyncActionsContext.Provider value={actionsValue}>
        <WebSyncVolatileStateProvider
          conflictDrawerOpen={conflictDrawerOpen}
          embed={embedConfig.embed}
          focusedConflictMutationId={focusedConflictMutationId}
          runtime={runtime}
          safariItpDismissed={safariItpDismissed}
          serverBaseUrl={client.getConnectionConfig().baseUrl}
          syncProtocolMismatchFlag={syncProtocolMismatchFlag}
        >
          {children}
        </WebSyncVolatileStateProvider>
      </WebSyncActionsContext.Provider>
    </SyncEngineProvider>
  );
}

function WebSyncRouterContextRegistrar(): null {
  const syncCtx = useOptionalSyncEngine();
  useEffect(() => {
    const snapshot = {
      syncCtx,
      replicaStore: syncCtx?.replicaStore ?? null,
    };
    setActiveWebRouterSyncSnapshot(snapshot);
    return () => {
      clearActiveWebRouterSyncSnapshotIfMatch(snapshot);
    };
  }, [syncCtx]);
  return null;
}

export function useOfflineSyncControlProps(): OfflineSyncControlProps | undefined {
  const webSyncActions = useWebSyncActions();
  const webSyncSnapshot = useWebSyncSnapshot();
  const deadLettersState = useSyncDeadLetters();
  const blockedState = useSyncBlockedMutations();
  const recovery = useSyncDeadLetterRecovery();
  const diagnosticsState = useSyncDiagnostics();
  const conflictsState = useSyncConflicts();

  return useMemo<OfflineSyncControlProps | undefined>(() => {
    if (!webSyncActions || !webSyncSnapshot) return undefined;
    const { runtime } = webSyncActions;
    const { snapshot } = webSyncSnapshot;
    const effectiveState =
      conflictsState.conflicts.length !== snapshot.syncState.conflictCount
        ? { ...snapshot.syncState, conflictCount: conflictsState.conflicts.length }
        : snapshot.syncState;
    return {
      state: effectiveState,
      degraded: snapshot.degradedState,
      deadLetters: deadLettersState.deadLetters,
      blockedMutations: blockedState.blockedMutations,
      diagnostics: diagnosticsState.diagnostics,
      onSyncNow: webSyncActions.triggerSyncNow,
      onRetryStart: webSyncActions.retryStart,
      onVerifyAndRepair: webSyncActions.verifyAndRepairReplica,
      onExportEscapeZip: webSyncActions.exportEscapeZip,
      onRetryDeadLetter: async (mutationId) => {
        if (recovery.available) {
          await recovery.retryDeadLetter(mutationId);
          return;
        }
        await runtime.engine.retryDeadLetter(mutationId);
      },
      onExportDeadLetter: (mutationId) =>
        recovery.available
          ? recovery.exportDeadLetterPayload(mutationId)
          : runtime.engine.exportDeadLetterPayload(mutationId),
      onPreviewDiscardDeadLetter: (mutationId) =>
        recovery.available
          ? recovery.previewDiscardDeadLetter(mutationId)
          : runtime.engine.previewDiscardDeadLetter(mutationId),
      onDiscardDeadLetter: async (mutationId, options) => {
        if (recovery.available) {
          await recovery.discardDeadLetter(mutationId, options);
          return;
        }
        await runtime.engine.discardDeadLetter(mutationId, options);
      },
      onPreviewDiscardBlockedMutation: (mutationId) =>
        recovery.available
          ? recovery.previewDiscardBlockedMutation(mutationId)
          : runtime.engine.previewDiscardBlockedMutation(mutationId),
      onDiscardBlockedMutation: async (mutationId, options) => {
        if (recovery.available) {
          await recovery.discardBlockedMutation(mutationId, options);
          return;
        }
        await runtime.engine.discardBlockedMutation(mutationId, options);
      },
      onRetryBlockedMutation: async (mutationId) => {
        if (recovery.available) {
          await recovery.retryBlockedMutation(mutationId);
          return;
        }
        await runtime.engine.retryBlockedMutation(mutationId);
      },
      onRebuildReplicaOnly: webSyncActions.rebuildReplicaOnly,
      onRecheckProtocolCompatibility: async () => {
        await runtime.engine.recheckProtocolCompatibility();
      },
      onConfirmDiscardProtocolMismatchAndResetReplica: async () => {
        await runtime.engine.confirmDiscardProtocolMismatchAndResetReplica({ confirmDiscard: true });
      },
      onExportAllEscapeBundles: webSyncActions.exportEscapeZip,
    };
  }, [
    blockedState.blockedMutations,
    conflictsState.conflicts.length,
    deadLettersState.deadLetters,
    diagnosticsState.diagnostics,
    recovery,
    webSyncActions,
    webSyncSnapshot,
  ]);
}
