import { inkadeQueryKeys, type InkadeClient, type WhoAmIScopeResponse } from "@inkade/sdk";
import {
  createActiveEditorRebaseRegistry,
  hydrateQueryClientFromReplica,
  SyncEngineProvider,
  useSyncConflicts,
  useSyncDeadLetters,
  useSyncDiagnostics,
  type ActiveEditorRebaseRegistry,
} from "@inkade/sdk/react";
import { useQuery, type QueryClient } from "@tanstack/react-query";
import type React from "react";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import {
  isAuthOfflineFallbackActive,
  subscribeAuthOfflineFallback,
} from "../../lib/auth-reachability.ts";
import { resolveCurrentEmbedConfig } from "../../lib/embed-config.ts";
import { shouldDeferTauriSyncStart } from "../../lib/desktop-runtime.ts";
import {
  applySafePwaUpdate,
  getPwaUpdateSnapshot,
  subscribePwaUpdate,
  type PwaUpdateSnapshot,
} from "../../lib/pwa-update.ts";
import {
  createWebSyncRuntime,
  type WebSyncRuntime,
  type WebSyncRuntimeSnapshot,
} from "../../lib/sync-runtime.ts";
import {
  createInkadeAttachmentResolver,
  type InkadeAttachmentResolver,
} from "../../lib/attachment-resolver.ts";
import type { OfflineSyncControlProps } from "./types.ts";

export interface WebSyncContextValue {
  readonly runtime: WebSyncRuntime;
  readonly attachmentResolver: InkadeAttachmentResolver;
  readonly snapshot: WebSyncRuntimeSnapshot;
  readonly pwaUpdate: PwaUpdateSnapshot;
  readonly conflictDrawerOpen: boolean;
  readonly setConflictDrawerOpen: (open: boolean) => void;
  readonly safariItpDismissed: boolean;
  readonly dismissSafariItp: () => void;
  readonly applyPwaUpdateSafely: () => Promise<void>;
  readonly triggerSyncNow: () => Promise<void>;
  readonly verifyAndRepairReplica: () => Promise<void>;
  readonly rebuildReplicaOnly: () => Promise<void>;
  readonly exportEscapeZip: () => Promise<void>;
  readonly exportEscapeMarkdown: () => Promise<void>;
  readonly requestPersistentStorage: () => Promise<void>;
}

const WebSyncContext = createContext<WebSyncContextValue | null>(null);

export interface WebSyncProviderProps {
  readonly client: InkadeClient;
  readonly queryClient: QueryClient;
  readonly children: React.ReactNode;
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

  // Subscribe reactively to the verified `whoami` query populated by AuthGate without
  // issuing any extra network request when mounted standalone in unit tests.
  const cachedWhoamiQuery = useQuery<WhoAmIScopeResponse>({
    queryKey: inkadeQueryKeys.whoami(),
    queryFn: () => client.auth.whoami(),
    enabled: false,
  });
  const whoami = cachedWhoamiQuery.data;
  const workspaceId = whoami?.workspaceId;
  const principalId = whoami
    ? whoami.principalKind === "user"
      ? `user:${whoami.userId ?? whoami.tokenName}`
      : `token:${whoami.tokenId ?? whoami.tokenName}`
    : undefined;
  const serverInstanceId = whoami?.serverInstanceId ?? null;

  const runtime = useMemo(
    () =>
      createWebSyncRuntime({
        client,
        embed: embedConfig.embed,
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
    [
      client,
      embedConfig.embed,
      principalId,
      queryClient,
      rebaseRegistry.bridge,
      serverInstanceId,
      workspaceId,
    ],
  );

  const deferSyncStart = shouldDeferTauriSyncStart(client);

  useEffect(() => {
    if (deferSyncStart) {
      return () => {
        void runtime.dispose();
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
    const onNativeBridgeRefresh = (): void => {
      void runtime
        .mirrorFromNativeBridge()
        .then(async (count) => {
          if (count > 0) {
            await hydrateQueryClientFromReplica(queryClient, runtime.replicaStore, {
              online: runtime.engine.getState().online,
            });
          }
        })
        .catch(() => undefined);
    };
    const syncEffectiveOnline = (): void => {
      const browserOnline = typeof navigator === "undefined" || navigator.onLine !== false;
      runtime.engine.setOnline(!isAuthOfflineFallbackActive() && browserOnline);
    };
    const unsubscribeAuthOffline = subscribeAuthOfflineFallback(syncEffectiveOnline);
    syncEffectiveOnline();
    if (typeof window !== "undefined") {
      window.addEventListener("inkade:mobile-shell-refresh", onNativeBridgeRefresh);
    }
    return () => {
      unsubscribeAuthOffline();
      if (typeof window !== "undefined") {
        window.removeEventListener("inkade:mobile-shell-refresh", onNativeBridgeRefresh);
      }
      void runtime.dispose();
    };
  }, [deferSyncStart, queryClient, runtime]);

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

  const dismissSafariItp = useCallback(() => {
    setSafariItpDismissed(true);
  }, []);

  const applyPwaUpdateSafely = useCallback(async () => {
    await applySafePwaUpdate({
      flushAndCloseStores: () => runtime.flushAndCloseForUpdate(),
    });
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
      applyPwaUpdateSafely,
      triggerSyncNow,
      verifyAndRepairReplica,
      rebuildReplicaOnly,
      exportEscapeZip,
      exportEscapeMarkdown,
      requestPersistentStorage,
    }),
    [
      applyPwaUpdateSafely,
      attachmentResolver,
      conflictDrawerOpen,
      dismissSafariItp,
      exportEscapeMarkdown,
      exportEscapeZip,
      pwaUpdate,
      rebuildReplicaOnly,
      requestPersistentStorage,
      runtime,
      safariItpDismissed,
      snapshot,
      triggerSyncNow,
      verifyAndRepairReplica,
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
      <WebSyncContext.Provider value={contextValue}>{children}</WebSyncContext.Provider>
    </SyncEngineProvider>
  );
}

export function useOptionalWebSyncContext(): WebSyncContextValue | null {
  return useContext(WebSyncContext);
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
