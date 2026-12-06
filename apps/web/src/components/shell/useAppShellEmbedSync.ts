import {
  asDocumentId,
  asHighlightId,
  asOutlineNodeId,
  type InkadeSaveStateChangedPayload,
} from "@inkade/core";
import type { AnyRouter } from "@tanstack/react-router";
import { useEffect } from "react";
import { useCopyToClipboard } from "usehooks-ts";
import { getTodayDailyDate } from "../../features/shell/dates.ts";
import { registerEmbedHostBridge } from "../../features/shell/embed-host-bridge.ts";
import { useWorkspaceShellStore } from "../../features/shell/workspace-shell-store.ts";
import { useEmbedBridge } from "../../lib/embed-bridge.ts";
import type { EmbedConfig } from "../../lib/embed-config.ts";
import { extractRouteEntityIds, navigateWorkspacePath } from "./route-meta-resolver.ts";

export function useAppShellEmbedSync(params: {
  readonly embedConfig: EmbedConfig;
  readonly router: AnyRouter;
  readonly pathname: string;
  readonly matches: NonNullable<Parameters<typeof extractRouteEntityIds>[0]["matches"]>;
  readonly tabKind: string | undefined;
  readonly realtimeState: string;
  readonly activeToolsLength: number;
  readonly waitingCount: number;
  readonly unreadDocsCount: number;
}) {
  const {
    embedConfig,
    router,
    pathname,
    matches,
    tabKind,
    realtimeState,
    activeToolsLength,
    waitingCount,
    unreadDocsCount,
  } = params;
  const [, copyToClipboard] = useCopyToClipboard();
  const reportedSaveState = useWorkspaceShellStore((s) => s.reportedSaveState);
  const reportedPlace = useWorkspaceShellStore((s) => s.reportedPlace);
  const setReportedSaveState = useWorkspaceShellStore((s) => s.setReportedSaveState);
  const setReportedPlace = useWorkspaceShellStore((s) => s.setReportedPlace);

  const embedBridge = useEmbedBridge({
    enabled: embedConfig.embed,
    currentPath: pathname,
    onNavigatePath: (nextPath) => navigateWorkspacePath(router, nextPath),
    onGotoAnchor: (anchor) => {
      void router.navigate({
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

  useEffect(() => {
    if (tabKind !== "doc" && tabKind !== "doc-new") {
      setReportedSaveState({ state: "saved", leaveLosesWork: false });
      setReportedPlace(null);
    }
  }, [tabKind, setReportedPlace, setReportedSaveState]);

  useEffect(() => {
    if (!embedConfig.embed) return;
    let effectiveSaveState: InkadeSaveStateChangedPayload = reportedSaveState;
    if (embedConfig.readonly) {
      effectiveSaveState = { state: "readonly", leaveLosesWork: false };
    } else if (realtimeState === "reconnecting" || realtimeState === "fatal") {
      effectiveSaveState = {
        state: "reconnecting",
        leaveLosesWork: realtimeState === "fatal" ? true : reportedSaveState.leaveLosesWork,
      };
    }
    emitSaveStateChanged(effectiveSaveState);
  }, [embedConfig.embed, embedConfig.readonly, emitSaveStateChanged, realtimeState, reportedSaveState]);

  useEffect(() => {
    if (!embedConfig.embed || !reportedPlace) return;
    emitPlaceChanged(reportedPlace);
  }, [embedConfig.embed, emitPlaceChanged, reportedPlace]);

  useEffect(() => {
    if (!embedConfig.embed) return;
    const entities = extractRouteEntityIds({ pathname, matches });
    const dailyDate =
      entities.dailyDate ?? (tabKind === "daily" ? getTodayDailyDate() : undefined);
    emitRouteChanged({
      path: pathname,
      ...(entities.docId ? { documentId: entities.docId } : {}),
      ...(entities.spaceId ? { spaceId: entities.spaceId } : {}),
      ...(dailyDate ? { dailyDate } : {}),
    });
  }, [emitRouteChanged, embedConfig.embed, matches, pathname, tabKind]);

  useEffect(() => {
    if (!embedConfig.embed) return;
    emitStatusChanged({
      waitingCount,
      unreadDocsCount,
      activeToolCalls: activeToolsLength,
    });
  }, [activeToolsLength, emitStatusChanged, embedConfig.embed, unreadDocsCount, waitingCount]);

  return {
    connected,
    handleServerShellEvent,
  };
}
