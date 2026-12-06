import { inkadeQueryKeys, type InkadeClient } from "@inkade/sdk";
import {
  createActiveEditorRebaseRegistry,
  SyncEngineProvider,
  useSyncConflicts,
  useSyncDeadLetters,
  useSyncDiagnostics,
  type ActiveEditorRebaseRegistry,
} from "@inkade/sdk/react";
import type { QueryClient } from "@tanstack/react-query";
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
import { resolveCurrentEmbedConfig } from "../../lib/embed-config.ts";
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
import type { OfflineSyncControlProps } from "./types.ts";

export interface WebSyncContextValue {
  readonly runtime: WebSyncRuntime;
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

  const runtime = useMemo(
    () =>
      createWebSyncRuntime({
        client,
        embed: embedConfig.embed,
        rebaseBridge: rebaseRegistry.bridge,
        onAuthAction: (action) => {
          if (action.kind === "token_revoked") {
            void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.whoami() });
          }
        },
      }),
    [client, embedConfig.embed, queryClient, rebaseRegistry.bridge],
  );

  useEffect(() => {
    void runtime.start().catch(() => {
      // Sync runtime records diagnostics and degrades safely offline or when unauthenticated.
    });
    return () => {
      void runtime.dispose();
    };
  }, [runtime]);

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
    await runtime.engine.syncNow();
  }, [runtime]);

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
