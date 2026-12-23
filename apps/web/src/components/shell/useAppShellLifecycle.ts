import type { InkadeEventPayloadMap } from "@inkade/core";
import { detectTauriRuntime } from "@inkade/desktop/bridge";
import {
  useInkadeRealtimeSync,
  useInkadeWorkspaceSummary,
  useOptionalSyncEngine,
  type RealtimeConnectionState,
} from "@inkade/client-runtime";
import { useQueryClient } from "@tanstack/react-query";
import { useBlocker, useRouter, useRouterState } from "@tanstack/react-router";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  getAppHistoryService,
} from "../../features/shell/app-history.ts";
import { useThemePreference } from "../../features/shell/preferences-store.ts";
import { resolveRouteStaticData } from "../../features/shell/route-meta.ts";
import {
  consumeDraftMaterializationBypass,
  getUnsavedNavigationBlocker,
  resolveUnsavedBlockerForTransition,
  type UnsavedBlockerOwner,
  useWorkspaceShellStore,
} from "../../features/shell/workspace-shell-store.ts";
import type { EmbedConfig } from "../../lib/embed-config.ts";
import {
  sessionConnectivityStore,
  useSessionConnectivity,
  type RealtimeConnectivityState,
} from "../../lib/session-connectivity-store.ts";
import { useAppShellEmbedSync } from "./useAppShellEmbedSync.ts";
import { useAppShellPlatformSync } from "./useAppShellPlatformSync.ts";

function toConnectivityRealtimeState(state: RealtimeConnectionState): RealtimeConnectivityState {
  return state === "idle" ? "disconnected" : state;
}

function scheduleClearBypassFlag(flagRef: React.MutableRefObject<boolean>): void {
  const clear = (): void => { flagRef.current = false; };
  if (typeof window !== "undefined" && typeof window.requestAnimationFrame === "function") {
    window.requestAnimationFrame(clear);
  } else if (typeof queueMicrotask === "function") {
    queueMicrotask(clear);
  } else {
    setTimeout(clear, 0);
  }
}

function useUnsavedBlockerController() {
  const bypassNavBlockerRef = useRef(false);
  const blockedOwnerRef = useRef<UnsavedBlockerOwner | null>(null);
  const [leavingSavePending, setLeavingSavePending] = useState(false);

  const blocker = useBlocker({
    shouldBlockFn: ({ current, next }) => {
      if (consumeDraftMaterializationBypass(next.pathname)) {
        blockedOwnerRef.current = null;
        return false;
      }
      if (bypassNavBlockerRef.current) {
        return false;
      }
      const resolved = resolveUnsavedBlockerForTransition({
        currentPathname: current.pathname,
        nextPathname: next.pathname,
        currentSearch: current.search,
        nextSearch: next.search,
      });
      blockedOwnerRef.current = resolved.shouldBlock ? resolved.owner : null;
      return resolved.shouldBlock;
    },
    withResolver: true,
    enableBeforeUnload: false,
  });

  const handleUnsavedKeepEditing = useCallback(() => {
    blockedOwnerRef.current = null;
    useWorkspaceShellStore.getState().setPendingPeekSplitDocId(null);
    if (blocker.status === "blocked") blocker.reset();
  }, [blocker]);

  const handleUnsavedDiscardAndLeave = useCallback(() => {
    if (blocker.status !== "blocked") return;
    const activeOwner = blockedOwnerRef.current ?? undefined;
    blockedOwnerRef.current = null;
    const promoteDocId =
      activeOwner === "peek-doc"
        ? useWorkspaceShellStore.getState().consumePendingPeekSplitDocId()
        : null;
    getUnsavedNavigationBlocker(activeOwner).options?.onDiscardAndLeave?.();
    bypassNavBlockerRef.current = true;
    blocker.proceed();
    if (promoteDocId) {
      useWorkspaceShellStore.getState().clearPeekStack();
      useWorkspaceShellStore.getState().openSplitDocument(promoteDocId);
    }
    scheduleClearBypassFlag(bypassNavBlockerRef);
  }, [blocker]);

  const handleUnsavedSaveAndLeave = useCallback(() => {
    const activeOwner = blockedOwnerRef.current ?? undefined;
    const saveAndLeave = getUnsavedNavigationBlocker(activeOwner).options?.onSaveAndLeave;
    if (!saveAndLeave || blocker.status !== "blocked") return;
    setLeavingSavePending(true);
    void Promise.resolve(saveAndLeave())
      .then((ok) => {
        if (!ok) {
          useWorkspaceShellStore.getState().setPendingPeekSplitDocId(null);
          if (blocker.status === "blocked") blocker.reset();
          return;
        }
        const promoteDocId =
          activeOwner === "peek-doc"
            ? useWorkspaceShellStore.getState().consumePendingPeekSplitDocId()
            : null;
        blockedOwnerRef.current = null;
        bypassNavBlockerRef.current = true;
        blocker.proceed();
        if (promoteDocId) {
          useWorkspaceShellStore.getState().clearPeekStack();
          useWorkspaceShellStore.getState().openSplitDocument(promoteDocId);
        }
        scheduleClearBypassFlag(bypassNavBlockerRef);
      })
      .catch(() => {
        useWorkspaceShellStore.getState().setPendingPeekSplitDocId(null);
        if (blocker.status === "blocked") blocker.reset();
      })
      .finally(() => setLeavingSavePending(false));
  }, [blocker]);

  const unsavedBlockers = useWorkspaceShellStore((state) => state.unsavedBlockers);
  const resolvedBlocker = useMemo(() => {
    const blockedOwner = blocker.status === "blocked" ? blockedOwnerRef.current : null;
    const blockedOwnerEntry = blockedOwner ? unsavedBlockers[blockedOwner] : undefined;
    if (blockedOwnerEntry) {
      return { owner: blockedOwner, ...blockedOwnerEntry };
    }
    return getUnsavedNavigationBlocker();
  }, [blocker.status, unsavedBlockers]);
  return {
    blockerBlocked: blocker.status === "blocked",
    leavingSavePending,
    unsavedConfirmMessage: resolvedBlocker.confirmMessage,
    hasSaveAndLeave: Boolean(resolvedBlocker.options?.onSaveAndLeave),
    handleUnsavedKeepEditing,
    handleUnsavedDiscardAndLeave,
    handleUnsavedSaveAndLeave,
  };
}

export function useAppShellLifecycle(embedConfig: EmbedConfig) {
  const router = useRouter();
  getAppHistoryService(router);
  const queryClient = useQueryClient();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const matches = useRouterState({ select: (s) => s.matches });
  const routeMeta = useMemo(() => resolveRouteStaticData(matches), [matches]);
  const tauriRuntime = useMemo(() => detectTauriRuntime(), []);
  const { setPreference: setThemePreference } = useThemePreference();
  const unsaved = useUnsavedBlockerController();

  useEffect(() => {
    if (embedConfig.themeOverride) setThemePreference(embedConfig.themeOverride);
  }, [embedConfig.themeOverride, setThemePreference]);

  const syncCtx = useOptionalSyncEngine();
  const connectivity = useSessionConnectivity();
  const sseSyncAuthBlocked = connectivity.syncAuthAction !== null;
  const [sseRestarting, setSseRestarting] = useState(false);

  const shellEventHandlerRef = useRef<((payload: InkadeEventPayloadMap["embed.shell_event"]) => void) | null>(null);
  const realtime = useInkadeRealtimeSync(queryClient, {
    enabled: !sseSyncAuthBlocked && !sseRestarting,
    onEvent: (event) => {
      if (event.type === "embed.shell_event") shellEventHandlerRef.current?.(event.payload);
    },
  });

  const sawRealtimeDisconnectRef = useRef(false);
  const prevEngineRef = useRef(syncCtx?.engine ?? null);
  useEffect(() => {
    const currentEngine = syncCtx?.engine ?? null;
    if (prevEngineRef.current !== currentEngine) {
      prevEngineRef.current = currentEngine;
      sawRealtimeDisconnectRef.current = false;
    }
    if (sseSyncAuthBlocked || sseRestarting || realtime.state === "reconnecting" || realtime.state === "fatal") {
      sawRealtimeDisconnectRef.current = true;
      return;
    }
    if (realtime.state === "connected" && sawRealtimeDisconnectRef.current) {
      sawRealtimeDisconnectRef.current = false;
      syncCtx?.realtimeFreshness?.requestCatchupPull();
    }
  }, [realtime.state, sseRestarting, sseSyncAuthBlocked, syncCtx]);

  const prevStoreRealtimeRef = useRef<RealtimeConnectivityState>(connectivity.realtimeState);
  useEffect(() => {
    const prevStoreRealtime = prevStoreRealtimeRef.current;
    prevStoreRealtimeRef.current = connectivity.realtimeState;
    if (sseRestarting) {
      setSseRestarting(false);
      return;
    }
    const storeResetFromFailure =
      (prevStoreRealtime === "fatal" || prevStoreRealtime === "reconnecting") &&
      connectivity.realtimeState === "connecting";
    if (
      storeResetFromFailure &&
      (realtime.state === "fatal" || realtime.state === "reconnecting") &&
      !sseSyncAuthBlocked
    ) {
      setSseRestarting(true);
    }
  }, [connectivity.realtimeState, realtime.state, sseRestarting, sseSyncAuthBlocked]);

  const setRealtimeSnapshot = useWorkspaceShellStore((s) => s.setRealtimeSnapshot);
  useEffect(() => {
    setRealtimeSnapshot({
      state: realtime.state,
      reconnectAttempt: realtime.reconnectAttempt,
      activeTools: realtime.activeTools,
      recentToolFailures: realtime.recentToolFailures,
    });
    if (!sseRestarting) {
      sessionConnectivityStore.setRealtimeState(
        toConnectivityRealtimeState(realtime.state),
        realtime.reconnectAttempt,
      );
    }
  }, [
    realtime.activeTools,
    realtime.recentToolFailures,
    realtime.reconnectAttempt,
    realtime.state,
    setRealtimeSnapshot,
    sseRestarting,
  ]);

  useEffect(
    () => () => {
      sessionConnectivityStore.setRealtimeState("disconnected", 0);
    },
    [],
  );

  const retryRealtime = useCallback(() => {
    sawRealtimeDisconnectRef.current = true;
    setSseRestarting(true);
  }, []);

  const shellSummaryQuery = useInkadeWorkspaceSummary({ enabled: embedConfig.embed || tauriRuntime !== null });
  const unreadDocsCount = shellSummaryQuery.data?.unreadDigestDocsCount ?? 0;
  const waitingCount = shellSummaryQuery.data?.attentionThreadsCount ?? 0;

  const { connected, handleServerShellEvent } = useAppShellEmbedSync({
    embedConfig, router, pathname, matches, tabKind: routeMeta.tabKind,
    realtimeState: realtime.state, activeToolsLength: realtime.activeTools.length,
    waitingCount, unreadDocsCount,
  });
  useLayoutEffect(() => { shellEventHandlerRef.current = handleServerShellEvent; });
  useAppShellPlatformSync({ embedConfig, router, tauriRuntime, waitingCount });

  return { routeMeta, realtime, retryRealtime, embedBridgeConnected: connected, ...unsaved };
}
