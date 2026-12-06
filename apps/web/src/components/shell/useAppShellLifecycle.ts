import {
  asDocumentId,
  asHighlightId,
  asOutlineNodeId,
  safeDecodeUriComponent,
  type InkadeEventPayloadMap,
  type InkadeSaveStateChangedPayload,
} from "@inkade/core";
import {
  detectTauriRuntime,
  parseInkadeDeepLink,
  syncTrayWaitingInputCount,
} from "@inkade/desktop/bridge";
import {
  useInkadeClient,
  useInkadeRealtimeSync,
  useInkadeWorkspaceSummary,
} from "@inkade/sdk/react";
import { inkadeQueryKeys } from "@inkade/sdk";
import { useQueryClient } from "@tanstack/react-query";
import { useBlocker, useNavigate, useRouterState } from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useCopyToClipboard } from "usehooks-ts";
import {
  flushPendingNewDocOfflineQueue,
  resolveNewDocWorkspaceScope,
} from "../../features/shell/new-doc-draft.ts";
import { registerEmbedHostBridge } from "../../features/shell/embed-host-bridge.ts";
import { useThemePreference } from "../../features/shell/preferences-store.ts";
import { resolveRouteStaticData } from "../../features/shell/route-meta.ts";
import {
  consumeDraftMaterializationBypass,
  getUnsavedNavigationBlocker,
  useWorkspaceShellStore,
} from "../../features/shell/workspace-shell-store.ts";
import { getStoredBearerToken } from "../../lib/api.ts";
import { getAppBasePath } from "../../lib/base-path.ts";
import { useEmbedBridge } from "../../lib/embed-bridge.ts";
import type { EmbedConfig } from "../../lib/embed-config.ts";

export function useAppShellLifecycle(embedConfig: EmbedConfig) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const client = useInkadeClient();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const matches = useRouterState({ select: (s) => s.matches });
  const routeMeta = useMemo(() => resolveRouteStaticData(matches), [matches]);
  const tauriRuntime = useMemo(() => detectTauriRuntime(), []);
  const { setPreference: setThemePreference } = useThemePreference();
  const [, copyToClipboard] = useCopyToClipboard();

  const bypassNavBlockerRef = useRef(false);
  const [leavingSavePending, setLeavingSavePending] = useState(false);

  const blocker = useBlocker({
    shouldBlockFn: ({ next }) => {
      if (consumeDraftMaterializationBypass(next.pathname)) {
        return false;
      }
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
    if (blocker.status === "blocked") {
      blocker.reset();
    }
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
          if (blocker.status === "blocked") {
            blocker.reset();
          }
          return;
        }
        bypassNavBlockerRef.current = true;
        blocker.proceed();
        resetBypassFlagOnNextFrame();
      })
      .catch(() => {
        if (blocker.status === "blocked") {
          blocker.reset();
        }
      })
      .finally(() => {
        setLeavingSavePending(false);
      });
  }, [blocker, resetBypassFlagOnNextFrame]);

  useEffect(() => {
    if (embedConfig.themeOverride) {
      setThemePreference(embedConfig.themeOverride);
    }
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
      if (event.type === "embed.shell_event") {
        shellEventHandlerRef.current?.(event.payload);
      }
    },
  });

  useEffect(() => {
    useWorkspaceShellStore.getState().setRealtimeSnapshot({
      state: realtime.state,
      reconnectAttempt: realtime.reconnectAttempt,
      activeTools: realtime.activeTools,
    });
  }, [realtime.activeTools, realtime.reconnectAttempt, realtime.state]);

  const embedBridge = useEmbedBridge({
    enabled: embedConfig.embed,
    currentPath: pathname,
    onNavigatePath: (nextPath) => {
      void navigate({ to: nextPath as never });
    },
    onGotoAnchor: (anchor) => {
      void navigate({
        to: "/docs/$docId",
        params: { docId: asDocumentId(anchor.documentId) },
        search: {
          ...(anchor.headingSlug ? { heading: anchor.headingSlug } : {}),
          ...(anchor.nodeId ? { nodeId: asOutlineNodeId(anchor.nodeId) } : {}),
          ...(anchor.highlightId ? { highlight: asHighlightId(anchor.highlightId) } : {}),
        },
      });
    },
  });

  const {
    connected,
    hostInfo,
    canSpawnThread,
    canOpenThread,
    canCopyClipboard,
    canOpenExternalUrl,
    emitRouteChanged,
    emitStatusChanged,
    emitSaveStateChanged,
    emitPlaceChanged,
    handleServerShellEvent,
    requestCopy,
    requestOpenThread,
    requestOpenUrl,
    requestSpawnThread,
  } = embedBridge;

  shellEventHandlerRef.current = handleServerShellEvent;

  useEffect(() => {
    if (!embedConfig.embed) {
      registerEmbedHostBridge(null);
      return;
    }
    registerEmbedHostBridge({
      connected,
      hostId: hostInfo?.hostId ?? null,
      canSpawnThread,
      canOpenThread,
      canCopyClipboard,
      canOpenExternalUrl,
      requestSpawnThread,
      requestOpenThread,
      requestCopy: async (text) =>
        canCopyClipboard ? requestCopy(text) : copyToClipboard(text),
      requestOpenUrl,
    });
    return () => {
      registerEmbedHostBridge(null);
    };
  }, [
    canCopyClipboard,
    canOpenExternalUrl,
    canOpenThread,
    canSpawnThread,
    connected,
    copyToClipboard,
    embedConfig.embed,
    hostInfo?.hostId,
    requestCopy,
    requestOpenThread,
    requestOpenUrl,
    requestSpawnThread,
  ]);

  const reportedSaveState = useWorkspaceShellStore((s) => s.reportedSaveState);
  const reportedPlace = useWorkspaceShellStore((s) => s.reportedPlace);
  const setReportedSaveState = useWorkspaceShellStore((s) => s.setReportedSaveState);
  const setReportedPlace = useWorkspaceShellStore((s) => s.setReportedPlace);

  useEffect(() => {
    if (embedConfig.embed || typeof window === "undefined") return;
    let cancelled = false;
    const prewarm = (): void => {
      if (cancelled) return;
      void import("../../features/docs/DocumentDetailView.tsx").catch(() => undefined);
      void import("@inkade/editor/composer").catch(() => undefined);
      void import("@inkade/editor/article").catch(() => undefined);
    };
    const win = window as Window & {
      readonly requestIdleCallback?: (cb: () => void, options?: { timeout?: number }) => number;
      readonly cancelIdleCallback?: (id: number) => void;
    };
    if (typeof win.requestIdleCallback === "function" && typeof win.cancelIdleCallback === "function") {
      const idleId = win.requestIdleCallback(prewarm, { timeout: 1500 });
      return () => {
        cancelled = true;
        win.cancelIdleCallback?.(idleId);
      };
    }
    const timer = window.setTimeout(prewarm, 500);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [embedConfig.embed]);

  useEffect(() => {
    if (embedConfig.embed || embedConfig.readonly || typeof window === "undefined") return;
    const scope = resolveNewDocWorkspaceScope(client.getConnectionConfig().baseUrl);
    const runFlush = (): void => {
      if (typeof navigator !== "undefined" && navigator.onLine === false) return;
      void flushPendingNewDocOfflineQueue(scope, client)
        .then((applied) => {
          if (applied > 0) {
            void queryClient.invalidateQueries({ queryKey: [...inkadeQueryKeys.all, "documents"] });
            void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.workspaceSummary() });
          }
        })
        .catch(() => undefined);
    };
    runFlush();
    window.addEventListener("online", runFlush);
    return () => {
      window.removeEventListener("online", runFlush);
    };
  }, [client, embedConfig.embed, embedConfig.readonly, queryClient]);

  useEffect(() => {
    if (routeMeta.tabKind !== "doc" && routeMeta.tabKind !== "doc-new") {
      setReportedSaveState({ state: "saved", leaveLosesWork: false });
      setReportedPlace(null);
    }
  }, [routeMeta.tabKind, setReportedPlace, setReportedSaveState]);

  useEffect(() => {
    if (!embedConfig.embed) return;
    const effectiveSaveState: InkadeSaveStateChangedPayload = embedConfig.readonly
      ? { state: "readonly", leaveLosesWork: false }
      : realtime.state === "reconnecting" || realtime.state === "fatal"
        ? {
            state: "reconnecting",
            leaveLosesWork:
              realtime.state === "fatal" ? true : reportedSaveState.leaveLosesWork,
          }
        : reportedSaveState;
    emitSaveStateChanged(effectiveSaveState);
  }, [
    embedConfig.embed,
    embedConfig.readonly,
    emitSaveStateChanged,
    realtime.state,
    reportedSaveState,
  ]);

  useEffect(() => {
    if (!embedConfig.embed || !reportedPlace) return;
    emitPlaceChanged(reportedPlace);
  }, [embedConfig.embed, emitPlaceChanged, reportedPlace]);

  useEffect(() => {
    if (!embedConfig.embed) return;
    const leafParams = (matches[matches.length - 1]?.params ?? {}) as Record<string, unknown>;
    const docId =
      typeof leafParams["docId"] === "string"
        ? leafParams["docId"]
        : pathname.startsWith("/docs/")
          ? safeDecodeUriComponent(pathname.slice("/docs/".length).split("/")[0] ?? "")
          : undefined;
    const spaceId =
      typeof leafParams["spaceId"] === "string"
        ? leafParams["spaceId"]
        : pathname.startsWith("/spaces/")
          ? safeDecodeUriComponent(pathname.slice("/spaces/".length).split("/")[0] ?? "")
          : undefined;
    const dailyDate =
      typeof leafParams["date"] === "string"
        ? leafParams["date"]
        : routeMeta.tabKind === "daily"
          ? new Date().toISOString().slice(0, 10)
          : undefined;
    emitRouteChanged({
      path: pathname,
      ...(docId ? { documentId: docId } : {}),
      ...(spaceId ? { spaceId } : {}),
      ...(dailyDate ? { dailyDate } : {}),
    });
  }, [emitRouteChanged, embedConfig.embed, matches, pathname, routeMeta.tabKind]);

  const shellSummaryQuery = useInkadeWorkspaceSummary({
    enabled: embedConfig.embed || tauriRuntime !== null,
  });

  const embedUnreadDocsCount = shellSummaryQuery.data?.unreadDigestDocsCount ?? 0;
  const waitingCount = shellSummaryQuery.data?.attentionThreadsCount ?? 0;

  useEffect(() => {
    if (!embedConfig.embed) return;
    emitStatusChanged({
      waitingCount,
      unreadDocsCount: embedUnreadDocsCount,
      activeToolCalls: realtime.activeTools.length,
    });
  }, [
    emitStatusChanged,
    embedConfig.embed,
    embedUnreadDocsCount,
    realtime.activeTools.length,
    waitingCount,
  ]);

  useEffect(() => {
    if (!tauriRuntime) return;
    void syncTrayWaitingInputCount(waitingCount, tauriRuntime);
  }, [tauriRuntime, waitingCount]);

  useEffect(() => {
    if (!tauriRuntime?.listen) return;
    let disposed = false;
    const unlisteners: Array<() => void> = [];

    const register = (maybePromise: Promise<() => void> | (() => void)) => {
      void Promise.resolve(maybePromise)
        .then((unlisten) => {
          if (disposed) {
            unlisten();
          } else {
            unlisteners.push(unlisten);
          }
        })
        .catch(() => {});
    };

    register(
      tauriRuntime.listen("inkade://navigate", (payload) => {
        if (typeof payload !== "string") return;
        const target = payload.trim();
        if (!target.startsWith("/") || target.startsWith("//")) return;
        void navigate({ to: target as never });
      }),
    );

    register(
      tauriRuntime.listen("inkade://deep-link", (payload) => {
        if (typeof payload !== "string") return;
        const parsed = parseInkadeDeepLink(payload);
        if (!parsed) return;
        void navigate({ to: parsed.webPath as never });
      }),
    );

    return () => {
      disposed = true;
      for (const unlisten of unlisteners) {
        unlisten();
      }
    };
  }, [navigate, tauriRuntime]);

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
