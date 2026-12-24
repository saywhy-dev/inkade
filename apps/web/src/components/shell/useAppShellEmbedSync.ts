import {
  asDocumentId,
  asEntityCommentId,
  asOutlineNodeId,
  asProjectId,
  asSpaceId,
  CORE_ENTITY_TYPES,
} from "@inkade/core";
import { EMBED_SAVE_STATES } from "@inkade/core/pure";
import type { InkadeSaveStateChangedPayload } from "@inkade/core/embed-bridge";
import type { AnyRouter } from "@tanstack/react-router";
import { useEffect } from "react";
import { useCopyToClipboard } from "usehooks-ts";
import { getTodayDailyDate } from "../../features/shell/dates.ts";
import { registerEmbedHostBridge } from "../../features/shell/embed-host-bridge.ts";
import { useWorkspaceShellStore } from "../../features/shell/workspace-shell-store.ts";
import { useEmbedBridge } from "../../lib/embed-bridge.ts";
import type { EmbedConfig } from "../../lib/embed-config.ts";
import { extractRouteEntityIds, navigateWorkspacePath } from "./route-meta-resolver.ts";

function resolveEffectiveSaveState(
  embedConfig: EmbedConfig,
  realtimeState: string,
  reportedSaveState: InkadeSaveStateChangedPayload,
): InkadeSaveStateChangedPayload {
  if (embedConfig.readonly) return { state: EMBED_SAVE_STATES.byKey.Readonly, leaveLosesWork: false };
  if (realtimeState === "reconnecting" || realtimeState === "fatal") {
    return {
      state: EMBED_SAVE_STATES.byKey.Reconnecting,
      leaveLosesWork: realtimeState === "fatal" ? true : reportedSaveState.leaveLosesWork,
    };
  }
  return reportedSaveState;
}

function useEmbedHostBridgeRegistration(
  enabled: boolean,
  embedBridge: ReturnType<typeof useEmbedBridge>,
): void {
  const [, copyToClipboard] = useCopyToClipboard();
  const {
    connected, hostInfo, canSpawnThread, canOpenThread, canCopyClipboard, canOpenExternalUrl,
    requestCopy, requestOpenThread, requestOpenUrl, requestSpawnThread,
  } = embedBridge;

  useEffect(() => {
    if (!enabled) {
      registerEmbedHostBridge(null);
      return;
    }
    registerEmbedHostBridge({
      connected, hostId: hostInfo?.hostId ?? null, canSpawnThread, canOpenThread, canCopyClipboard, canOpenExternalUrl,
      requestSpawnThread, requestOpenThread,
      requestCopy: async (text) => (canCopyClipboard ? requestCopy(text) : copyToClipboard(text)),
      requestOpenUrl,
    });
    return () => registerEmbedHostBridge(null);
  }, [
    canCopyClipboard, canOpenExternalUrl, canOpenThread, canSpawnThread, connected, copyToClipboard,
    enabled, hostInfo?.hostId, requestCopy, requestOpenThread, requestOpenUrl, requestSpawnThread,
  ]);
}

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
  const { embedConfig, router, pathname, matches, tabKind, realtimeState, activeToolsLength, waitingCount, unreadDocsCount } = params;
  const reportedSaveState = useWorkspaceShellStore((s) => s.reportedSaveState);
  const reportedPlace = useWorkspaceShellStore((s) => s.reportedPlace);
  const setReportedSaveState = useWorkspaceShellStore((s) => s.setReportedSaveState);
  const setReportedPlace = useWorkspaceShellStore((s) => s.setReportedPlace);

  const embedBridge = useEmbedBridge({
    enabled: embedConfig.embed,
    currentPath: pathname,
    onNavigatePath: (nextPath) => navigateWorkspacePath(router, nextPath),
    onGotoAnchor: (anchor) => {
      const targetDocId =
        anchor.documentId ??
        (anchor.entityType === CORE_ENTITY_TYPES.byKey.Document && anchor.entityId ? anchor.entityId : undefined);
      if (targetDocId) {
        void router.navigate({
          to: "/docs/$docId",
          params: { docId: asDocumentId(targetDocId) },
          search: {
            ...(anchor.headingSlug ? { heading: anchor.headingSlug } : {}),
            ...(anchor.nodeId ? { nodeId: asOutlineNodeId(anchor.nodeId) } : {}),
            ...(anchor.commentId ? { comment: asEntityCommentId(anchor.commentId) } : {}),
          },
        });
        return;
      }
      if (anchor.entityType === CORE_ENTITY_TYPES.byKey.Project && anchor.entityId) {
        void router.navigate({
          to: "/projects/$projectId",
          params: { projectId: asProjectId(anchor.entityId) },
        });
        return;
      }
      if (anchor.entityType === CORE_ENTITY_TYPES.byKey.Task) {
        void router.navigate({ to: "/tasks" });
        return;
      }
      if (anchor.entityType === CORE_ENTITY_TYPES.byKey.Space && anchor.entityId) {
        void router.navigate({
          to: "/spaces/$spaceId",
          params: { spaceId: asSpaceId(anchor.entityId) },
        });
      }
    },
  });

  useEmbedHostBridgeRegistration(embedConfig.embed, embedBridge);
  const { connected, emitRouteChanged, emitStatusChanged, emitSaveStateChanged, emitPlaceChanged, handleServerShellEvent } = embedBridge;

  useEffect(() => {
    if (tabKind !== "doc" && tabKind !== "doc-new") {
      setReportedSaveState({ state: EMBED_SAVE_STATES.byKey.Saved, leaveLosesWork: false });
      setReportedPlace(null);
    }
  }, [tabKind, setReportedPlace, setReportedSaveState]);

  useEffect(() => {
    if (!embedConfig.embed) return;
    emitSaveStateChanged(resolveEffectiveSaveState(embedConfig, realtimeState, reportedSaveState));
  }, [embedConfig, emitSaveStateChanged, realtimeState, reportedSaveState]);

  useEffect(() => {
    if (!embedConfig.embed || !reportedPlace) return;
    emitPlaceChanged(reportedPlace);
  }, [embedConfig.embed, emitPlaceChanged, reportedPlace]);

  useEffect(() => {
    if (!embedConfig.embed) return;
    const entities = extractRouteEntityIds({ pathname, matches });
    const dailyDate = entities.dailyDate ?? (tabKind === "daily" ? getTodayDailyDate() : undefined);
    emitRouteChanged({
      path: pathname,
      ...(entities.docId ? { documentId: entities.docId } : {}),
      ...(entities.spaceId ? { spaceId: entities.spaceId } : {}),
      ...(dailyDate ? { dailyDate } : {}),
    });
  }, [emitRouteChanged, embedConfig.embed, matches, pathname, tabKind]);

  useEffect(() => {
    if (!embedConfig.embed) return;
    emitStatusChanged({ waitingCount, unreadDocsCount, activeToolCalls: activeToolsLength });
  }, [activeToolsLength, emitStatusChanged, embedConfig.embed, unreadDocsCount, waitingCount]);

  return { connected, handleServerShellEvent };
}
