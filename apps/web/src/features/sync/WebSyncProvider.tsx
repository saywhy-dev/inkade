import { inkadeQueryKeys, type InkadeClient, type WhoAmIScopeResponse } from "@inkade/sdk";
import {
  createActiveEditorRebaseRegistry,
  hydrateQueryClientFromReplica,
  SyncEngineProvider,
  useInkadeWhoami,
  useSyncConflicts,
  useSyncDeadLetters,
  useSyncDiagnostics,
  type ActiveEditorRebaseRegistry,
} from "@inkade/sdk/react";
import type { QueryClient } from "@tanstack/react-query";
import type React from "react";
import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import { createInkadeAttachmentResolver } from "../../lib/attachment-resolver.ts";
import {
  isAuthOfflineFallbackActive,
  subscribeAuthOfflineFallback,
} from "../../lib/auth-reachability.ts";
import { shouldDeferTauriSyncStart } from "../../lib/desktop-runtime.ts";
import { resolveCurrentEmbedConfig } from "../../lib/embed-config.ts";
import {
  applySafePwaUpdate,
  getPwaUpdateSnapshot,
  subscribePwaUpdate,
} from "../../lib/pwa-update.ts";
import { createWebSyncRuntime, type WebSyncRuntime } from "../../lib/sync-runtime.ts";
import type { OfflineSyncControlProps } from "./types.ts";
import { useSyncPermissionRevocationSignal } from "./useSyncPermissionRevocation.ts";
import {
  useOptionalWebSyncContext,
  WebSyncContext,
  type WebSyncContextValue,
} from "./web-sync-context.ts";

export { useOptionalWebSyncContext, type WebSyncContextValue };

export interface WebSyncProviderProps {
  readonly client: InkadeClient;
  readonly queryClient: QueryClient;
  readonly children: React.ReactNode;
}

function resolveSyncPrincipalId(whoami: WhoAmIScopeResponse | undefined): string | undefined {
  if (!whoami) return undefined;
  return whoami.principalKind === "user"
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

function useWebSyncRuntimeLifecycle(
  client: InkadeClient,
  queryClient: QueryClient,
  embed: boolean,
  rebaseRegistry: ActiveEditorRebaseRegistry,
): WebSyncRuntime {
  // Subscribe reactively to the verified `whoami` query populated by AuthGate without
  // issuing any extra network request when mounted standalone in unit tests.
  const cachedWhoamiQuery = useInkadeWhoami({ enabled: false });
  const whoami = cachedWhoamiQuery.data;
  const workspaceId = whoami?.workspaceId;
  const principalId = resolveSyncPrincipalId(whoami);
  const serverInstanceId = whoami?.serverInstanceId ?? null;

  const runtime = useMemo(
    () =>
      createWebSyncRuntime({
        client,
        embed,
        initialOnline:
          (typeof navigator === "undefined" || navigator.onLine !== false) &&
          !isAuthOfflineFallbackActive(),
        ...(workspaceId !== undefined ? { workspaceId } : {}),
        ...(principalId !== undefined ? { principalId } : {}),
        ...(serverInstanceId !== null ? { serverInstanceId } : {}),
        rebaseBridge: rebaseRegistry.bridge,
        onAuthAction: (action) => {
          if (action.kind === "token_revoked") {
            void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.whoami() });
          }
        },
      }),
    [client, embed, principalId, queryClient, rebaseRegistry.bridge, serverInstanceId, workspaceId],
  );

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
        if (!runtime.engine.getState().online) {
          return hydrateQueryClientFromReplica(queryClient, runtime.replicaStore, {
            online: false,
          });
        }
        return undefined;
      })
      .catch(() => {
        // Sync runtime records diagnostics and degrades safely offline or when unauthenticated.
      });
    const syncEffectiveOnline = (): void => {
      const browserOnline = typeof navigator === "undefined" || navigator.onLine !== false;
      runtime.engine.setOnline(!isAuthOfflineFallbackActive() && browserOnline);
    };
    const unsubscribeAuthOffline = subscribeAuthOfflineFallback(syncEffectiveOnline);
    syncEffectiveOnline();
    return () => {
      unsubscribeAuthOffline();
      scheduleRuntimeDispose(runtime);
    };
  }, [deferSyncStart, queryClient, runtime]);

  return runtime;
}

function useWebSyncActions(runtime: WebSyncRuntime, queryClient: QueryClient) {
  const applyPwaUpdateSafely = useCallback(async () => {
    await applySafePwaUpdate({ flushAndCloseStores: () => runtime.flushAndCloseForUpdate() });
  }, [runtime]);
  const triggerSyncNow = useCallback(async () => {
    await runtime.engine.syncNow();
  }, [runtime]);
  const verifyAndRepairReplica = useCallback(async () => {
    await runtime.engine.verifyAndRepairReplica();
    await queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.documentsPrefix() });
  }, [queryClient, runtime]);
  const rebuildReplicaOnly = useCallback(async () => {
    await runtime.engine.rebuildReplicaOnly();
  }, [runtime]);
  const exportEscapeZip = useCallback(async () => {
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

export function WebSyncProvider({
  client,
  queryClient,
  children,
}: WebSyncProviderProps): React.ReactElement {
  const embedConfig = useMemo(() => resolveCurrentEmbedConfig(), []);
  const rebaseRegistry = useMemo<ActiveEditorRebaseRegistry>(
    () => createActiveEditorRebaseRegistry(),
    [],
  );
  const runtime = useWebSyncRuntimeLifecycle(client, queryClient, embedConfig.embed, rebaseRegistry);

  // One resolver per runtime so blob URLs are ref-counted exactly once across the whole app.
  const attachmentResolver = useMemo(
    () => createInkadeAttachmentResolver({ outboxStore: runtime.outboxStore }),
    [runtime.outboxStore],
  );
  useEffect(() => () => attachmentResolver.dispose(), [attachmentResolver]);

  const snapshot = useSyncExternalStore(
    useCallback((listener) => runtime.subscribe(listener), [runtime]),
    useCallback(() => runtime.getSnapshot(), [runtime]),
    useCallback(() => runtime.getSnapshot(), [runtime]),
  );
  const pwaUpdate = useSyncExternalStore(
    subscribePwaUpdate,
    getPwaUpdateSnapshot,
    getPwaUpdateSnapshot,
  );

  const [conflictDrawerOpen, setConflictDrawerOpen] = useState(false);
  const [safariItpDismissed, setSafariItpDismissed] = useState(false);
  const dismissSafariItp = useCallback(() => setSafariItpDismissed(true), []);
  const actions = useWebSyncActions(runtime, queryClient);

  const contextValue = useMemo<WebSyncContextValue>(
    () => ({
      runtime,
      attachmentResolver,
      snapshot,
      pwaUpdate,
      conflictDrawerOpen,
      setConflictDrawerOpen,
      safariItpDismissed,
      dismissSafariItp,
      ...actions,
    }),
    [
      actions,
      attachmentResolver,
      conflictDrawerOpen,
      dismissSafariItp,
      pwaUpdate,
      runtime,
      safariItpDismissed,
      snapshot,
    ],
  );

  return (
    <SyncEngineProvider
      engine={runtime.engine}
      outboxStore={runtime.outboxStore}
      queryClient={queryClient}
      rebaseRegistry={rebaseRegistry}
      replicaStore={runtime.replicaStore}
    >
      <SyncPermissionRevocationWatcher queryClient={queryClient} />
      <WebSyncContext.Provider value={contextValue}>{children}</WebSyncContext.Provider>
    </SyncEngineProvider>
  );
}

export function useOfflineSyncControlProps(): OfflineSyncControlProps | undefined {
  const webSync = useOptionalWebSyncContext();
  const deadLettersState = useSyncDeadLetters();
  const diagnosticsState = useSyncDiagnostics();
  const conflictsState = useSyncConflicts();

  return useMemo<OfflineSyncControlProps | undefined>(() => {
    if (!webSync) return undefined;
    const { runtime, snapshot } = webSync;
    const effectiveState =
      conflictsState.conflicts.length !== snapshot.syncState.conflictCount
        ? { ...snapshot.syncState, conflictCount: conflictsState.conflicts.length }
        : snapshot.syncState;
    return {
      state: effectiveState,
      deadLetters: deadLettersState.deadLetters,
      diagnostics: diagnosticsState.diagnostics,
      onSyncNow: webSync.triggerSyncNow,
      onVerifyAndRepair: webSync.verifyAndRepairReplica,
      onExportEscapeZip: webSync.exportEscapeZip,
      onRetryDeadLetter: async (mutationId) => {
        await runtime.engine.retryDeadLetter(mutationId);
      },
      onDiscardDeadLetter: async (mutationId) => {
        await runtime.engine.discardDeadLetter(mutationId);
      },
      onRebuildReplicaOnly: webSync.rebuildReplicaOnly,
    };
  }, [
    conflictsState.conflicts.length,
    deadLettersState.deadLetters,
    diagnosticsState.diagnostics,
    webSync,
  ]);
}
