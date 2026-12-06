import type { InkadeEventPayloadMap } from "@inkade/core";
import { detectTauriRuntime } from "@inkade/desktop/bridge";
import { useInkadeRealtimeSync, useInkadeWorkspaceSummary } from "@inkade/sdk/react";
import { useQueryClient } from "@tanstack/react-query";
import { useBlocker, useRouter, useRouterState } from "@tanstack/react-router";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useThemePreference } from "../../features/shell/preferences-store.ts";
import { resolveRouteStaticData } from "../../features/shell/route-meta.ts";
import {
  consumeDraftMaterializationBypass,
  getUnsavedNavigationBlocker,
  useWorkspaceShellStore,
} from "../../features/shell/workspace-shell-store.ts";
import { getStoredBearerToken } from "../../lib/api.ts";
import { getAppBasePath } from "../../lib/base-path.ts";
import type { EmbedConfig } from "../../lib/embed-config.ts";
import { useAppShellEmbedSync } from "./useAppShellEmbedSync.ts";
import { useAppShellPlatformSync } from "./useAppShellPlatformSync.ts";

export function useAppShellLifecycle(embedConfig: EmbedConfig) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const matches = useRouterState({ select: (s) => s.matches });
  const routeMeta = useMemo(() => resolveRouteStaticData(matches), [matches]);
  const tauriRuntime = useMemo(() => detectTauriRuntime(), []);
  const { setPreference: setThemePreference } = useThemePreference();

  const bypassNavBlockerRef = useRef(false);
  const [leavingSavePending, setLeavingSavePending] = useState(false);

  const blocker = useBlocker({
    shouldBlockFn: ({ next }) => {
      if (consumeDraftMaterializationBypass(next.pathname)) return false;
      return getUnsavedNavigationBlocker().shouldBlock && !bypassNavBlockerRef.current;
    },
    withResolver: true,
    enableBeforeUnload: false,
  });

  const resetBypassFlagOnNextFrame = useCallback(() => {
    const clear = (): void => {
      bypassNavBlockerRef.current = false;
    };
    if (typeof window !== "undefined" && typeof window.requestAnimationFrame === "function") {
      window.requestAnimationFrame(clear);
    } else if (typeof queueMicrotask === "function") {
      queueMicrotask(clear);
    } else {
      setTimeout(clear, 0);
    }
  }, []);

  const handleUnsavedKeepEditing = useCallback(() => {
    if (blocker.status === "blocked") blocker.reset();
  }, [blocker]);

  const handleUnsavedDiscardAndLeave = useCallback(() => {
    if (blocker.status !== "blocked") return;
    getUnsavedNavigationBlocker().options?.onDiscardAndLeave?.();
    bypassNavBlockerRef.current = true;
    blocker.proceed();
    resetBypassFlagOnNextFrame();
  }, [blocker, resetBypassFlagOnNextFrame]);

  const handleUnsavedSaveAndLeave = useCallback(() => {
    const saveAndLeave = getUnsavedNavigationBlocker().options?.onSaveAndLeave;
    if (!saveAndLeave || blocker.status !== "blocked") return;
    setLeavingSavePending(true);
    void Promise.resolve(saveAndLeave())
      .then((ok) => {
        if (!ok) {
          if (blocker.status === "blocked") blocker.reset();
          return;
        }
        bypassNavBlockerRef.current = true;
        blocker.proceed();
        resetBypassFlagOnNextFrame();
      })
      .catch(() => {
        if (blocker.status === "blocked") blocker.reset();
      })
      .finally(() => setLeavingSavePending(false));
  }, [blocker, resetBypassFlagOnNextFrame]);

  useEffect(() => {
    if (embedConfig.themeOverride) setThemePreference(embedConfig.themeOverride);
  }, [embedConfig.themeOverride, setThemePreference]);

  const realtimeToken = getStoredBearerToken();
  const shellEventHandlerRef = useRef<
    ((payload: InkadeEventPayloadMap["embed.shell_event"]) => void) | null
  >(null);

  const realtime = useInkadeRealtimeSync(queryClient, {
    enabled: true,
    baseUrl: getAppBasePath(),
    credentials: "include",
    ...(realtimeToken ? { token: realtimeToken } : {}),
    onEvent: (event) => {
      if (event.type === "embed.shell_event") shellEventHandlerRef.current?.(event.payload);
    },
  });

  const setRealtimeSnapshot = useWorkspaceShellStore((s) => s.setRealtimeSnapshot);
  useEffect(() => {
    setRealtimeSnapshot({
      state: realtime.state,
      reconnectAttempt: realtime.reconnectAttempt,
      activeTools: realtime.activeTools,
    });
  }, [realtime.activeTools, realtime.reconnectAttempt, realtime.state, setRealtimeSnapshot]);

  const shellSummaryQuery = useInkadeWorkspaceSummary({
    enabled: embedConfig.embed || tauriRuntime !== null,
  });
  const unreadDocsCount = shellSummaryQuery.data?.unreadDigestDocsCount ?? 0;
  const waitingCount = shellSummaryQuery.data?.attentionThreadsCount ?? 0;

  const { connected, handleServerShellEvent } = useAppShellEmbedSync({
    embedConfig,
    router,
    pathname,
    matches,
    tabKind: routeMeta.tabKind,
    realtimeState: realtime.state,
    activeToolsLength: realtime.activeTools.length,
    waitingCount,
    unreadDocsCount,
  });
  useLayoutEffect(() => {
    shellEventHandlerRef.current = handleServerShellEvent;
  });

  useAppShellPlatformSync({
    embedConfig,
    router,
    tauriRuntime,
    waitingCount,
  });

  const activeBlocker = getUnsavedNavigationBlocker();

  return {
    routeMeta,
    realtime,
    embedBridgeConnected: connected,
    blockerBlocked: blocker.status === "blocked",
    leavingSavePending,
    unsavedConfirmMessage: activeBlocker.confirmMessage,
    hasSaveAndLeave: Boolean(activeBlocker.options?.onSaveAndLeave),
    handleUnsavedKeepEditing,
    handleUnsavedDiscardAndLeave,
    handleUnsavedSaveAndLeave,
  };
}
