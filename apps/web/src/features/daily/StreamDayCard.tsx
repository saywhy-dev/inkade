import {
  asOutlineNodeId,
  isPlainRecord,
  type AdeThreadBinding,
  type BatchOutlineNodesResult,
  type DocumentId,
  type OutlineBatchOperation,
  type OutlineNode,
  type OutlineNodeId,
  type ThreadBindingId,
} from "@inkade/core";
import {
  type OutlineDeferTarget,
  ProseMirrorOutlineEditor,
  type ProseMirrorWorkspaceDocSummary,
} from "@inkade/editor/outline";
import { useInkadeLocale, useInkadeTranslation } from "@inkade/i18n";
import { type DailyOutlineResponse, inkadeQueryKeys } from "@inkade/sdk";
import {
  isOfflineOrNetworkFailure,
  useInkadeClient,
  useInkadeDailyOutline,
  useInkadeThreadBindings,
  useLocalFirstOutlineBatch,
  useOptionalSyncEngine,
} from "@inkade/sdk/react";
import { Badge, Button } from "@inkade/ui";
import { ArrowRightIcon } from "@inkade/ui/icons";
import { useQueryClient } from "@tanstack/react-query";
import type React from "react";
import { useCallback, useMemo } from "react";
import type { DispatchAdeTarget } from "../shell/DispatchAdeDialog.tsx";
import { OutlineTreeSkeleton } from "../shell/ViewSkeletons.tsx";
import { runDailyOutlineBatchWithRecovery } from "../shell/daily-studio.ts";
import { formatDailyHeading, getRelativeDailyBadge } from "../shell/dates.ts";
import { resolveNewDocWorkspaceScope } from "../shell/new-doc-draft.ts";
import { inkadeNotifier } from "../shell/notifier.ts";
import {
  executeOutlineBatchWithUnloadSupport,
  useOutlineEmergencyRecovery,
  usePageUnloadingRef,
} from "../shell/unload-draft-persistence.ts";
import type { PromoteOutlineNodeTarget } from "../shell/useDocumentSplitAndPromote.tsx";
import { useOutlineMirrorActions } from "../shell/useOutlineMirrorActions.ts";
import { omitLeadingGhostEmptyRootNodes } from "./daily-outline-helpers.ts";

export interface StreamDayCardProps {
  readonly dayDate: string;
  readonly todayStr: string;
  readonly allDocs: readonly ProseMirrorWorkspaceDocSummary[];
  readonly workspaceTags: readonly string[];
  readonly rolloverDocDatesById: ReadonlyMap<DocumentId, string>;
  readonly readOnly?: boolean | undefined;
  readonly onFocusDay: (date: string) => void;
  readonly onOpenDocument: (target: string) => void;
  readonly onOpenDate: (date: string) => void;
  readonly onClickTag: (tag: string) => void;
  readonly onDispatch: (target: DispatchAdeTarget) => void;
  readonly onPromote: (target: PromoteOutlineNodeTarget) => void;
  readonly onDeferNode: (
    sourceDocumentId: DocumentId,
    sourceDate: string,
    sourceNodes: readonly OutlineNode[],
    node: OutlineNode,
    target: OutlineDeferTarget,
  ) => Promise<{ readonly targetDocId: DocumentId; readonly targetDate: string } | void>;
  readonly onOpenBinding: (binding: AdeThreadBinding) => void;
  readonly onMarkBindingRead: (bindingId: ThreadBindingId) => void;
  readonly onUnbindBinding: (bindingId: ThreadBindingId) => void;
}

function resolveBindingOutlineNodeId(binding: AdeThreadBinding): OutlineNodeId | null {
  if (binding.target.entityType === "outline_node") return asOutlineNodeId(binding.target.entityId);
  if (isPlainRecord(binding.anchor) && typeof binding.anchor.nodeId === "string" && binding.anchor.nodeId.trim()) {
    return asOutlineNodeId(binding.anchor.nodeId);
  }
  return null;
}

function useStreamDayBatchHandler(params: {
  readonly dayDate: string;
  readonly docId: DocumentId | undefined;
  readonly nodes: readonly OutlineNode[];
  readonly readOnly: boolean;
  readonly isFetching: boolean;
  readonly loadedNodes: readonly OutlineNode[] | undefined;
}) {
  const { t } = useInkadeTranslation();
  const client = useInkadeClient();
  const syncCtx = useOptionalSyncEngine();
  const localOutlineBatch = useLocalFirstOutlineBatch();
  const queryClient = useQueryClient();
  const workspaceScope = resolveNewDocWorkspaceScope(client.getConnectionConfig().baseUrl);
  const isUnloadingRef = usePageUnloadingRef();
  const dayQueryKey = inkadeQueryKeys.dailyOutline(params.dayDate);

  const applyStreamNodesToCache = useCallback(
    (nextNodes: readonly OutlineNode[]) => {
      queryClient.setQueryData<DailyOutlineResponse>(inkadeQueryKeys.dailyOutline(params.dayDate), (prev) =>
        prev ? { ...prev, nodes: nextNodes } : prev,
      );
    },
    [params.dayDate, queryClient],
  );
  const handleStreamRecoverySuccess = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.workspaceSummary() });
  }, [queryClient]);

  useOutlineEmergencyRecovery({
    documentId: !params.readOnly ? params.docId : undefined,
    loadedNodes: params.docId ? params.loadedNodes : undefined,
    isFetching: params.isFetching,
    applyNodesToCache: applyStreamNodesToCache,
    onReplaySuccess: handleStreamRecoverySuccess,
  });

  return async (operations: readonly OutlineBatchOperation[]): Promise<BatchOutlineNodesResult | void> => {
    if (!params.docId) return;
    const docId = params.docId;
    const isOffline =
      (typeof navigator !== "undefined" && navigator.onLine === false) ||
      Boolean(syncCtx?.engine && syncCtx.engine.getState().online === false);
    const runOfflineBatch = async (): Promise<BatchOutlineNodesResult> => {
      const res = await localOutlineBatch.mutateAsync({ documentId: docId, operations });
      applyStreamNodesToCache(res.nodes);
      return { documentId: docId, tempIdMap: res.tempIdMap, created: [], updated: [], moved: [], deletedIds: [], nodes: res.nodes };
    };
    return executeOutlineBatchWithUnloadSupport({
      client,
      documentId: docId,
      operations,
      isUnloading: isUnloadingRef.current,
      isOffline,
      workspaceScope,
      currentNodes: params.nodes,
      applyNodesToCache: applyStreamNodesToCache,
      executeOnlineBatch: () =>
        runDailyOutlineBatchWithRecovery({
          execute: () => client.outlineNodes.batch({ documentId: docId, operations: [...operations] }),
          applyNodesToCache: applyStreamNodesToCache,
          onPartialOrSuccessInvalidate: handleStreamRecoverySuccess,
          onFullFailureInvalidate: () => void queryClient.invalidateQueries({ queryKey: dayQueryKey }),
          onErrorToast: (message, err) => inkadeNotifier.error(message, err),
          t,
        }),
      runOfflineBatch: syncCtx?.engine ? runOfflineBatch : undefined,
      flushLocalDrafts: syncCtx?.engine ? () => syncCtx.engine!.flushLocalDraftsNow() : undefined,
      isNetworkFailure: (err) => Boolean(syncCtx?.engine && isOfflineOrNetworkFailure(err, syncCtx.engine)),
    });
  };
}

export function StreamDayCard({
  dayDate,
  todayStr,
  allDocs,
  workspaceTags,
  rolloverDocDatesById,
  readOnly = false,
  onFocusDay,
  onOpenDocument,
  onOpenDate,
  onClickTag,
  onDispatch,
  onPromote,
  onDeferNode,
  onOpenBinding,
  onMarkBindingRead,
  onUnbindBinding,
}: StreamDayCardProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { locale } = useInkadeLocale();
  const dayQuery = useInkadeDailyOutline(dayDate);
  const doc = dayQuery.data?.document ?? null;
  const rawNodes = dayQuery.data?.nodes;
  const nodes = useMemo(() => rawNodes ?? [], [rawNodes]);
  const mirrorActions = useOutlineMirrorActions({ documentId: doc?.id });
  const bindingsQuery = useInkadeThreadBindings(
    doc?.id ? { targetType: "document", targetId: doc.id } : {},
    { enabled: Boolean(doc?.id) },
  );
  const displayNodes = useMemo(() => {
    const map = new Map<OutlineNodeId, AdeThreadBinding[]>();
    for (const binding of bindingsQuery.data ?? []) {
      const nodeId = resolveBindingOutlineNodeId(binding);
      if (!nodeId) continue;
      const list = map.get(nodeId);
      if (list) list.push(binding);
      else map.set(nodeId, [binding]);
    }
    return omitLeadingGhostEmptyRootNodes(nodes, map);
  }, [bindingsQuery.data, nodes]);
  const handleBatchMutate = useStreamDayBatchHandler({
    dayDate,
    docId: doc?.id,
    nodes,
    readOnly,
    isFetching: dayQuery.isFetching,
    loadedNodes: dayQuery.data?.nodes,
  });
  const relBadge = getRelativeDailyBadge(dayDate, todayStr);

  return (
    <section className="flex flex-col gap-3 rounded-lg border border-border bg-background p-4">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/70 pb-2.5">
        <div className="flex items-center gap-2">
          <h2 className="text-base font-semibold text-foreground">{formatDailyHeading(dayDate, locale)}</h2>
          {relBadge && <Badge size="sm" variant="outline">{relBadge}</Badge>}
        </div>
        <Button onClick={() => onFocusDay(dayDate)} size="xs" variant="ghost">
          <span>{t("daily.openThisDay")}</span>
          <ArrowRightIcon className="size-3.5" />
        </Button>
      </div>

      {dayQuery.isPending || !doc ? (
        <OutlineTreeSkeleton compact rows={3} />
      ) : (
        <ProseMirrorOutlineEditor
          bindings={bindingsQuery.data ?? []}
          deferBaseDate={dayDate}
          documentId={doc.id}
          nodes={displayNodes}
          onBatchMutate={handleBatchMutate}
          onClickTag={onClickTag}
          onCopyBlockLink={mirrorActions.handleCopyBlockLink}
          onCreateMirror={mirrorActions.handleCreateOutlineMirror}
          onDeferNode={(node, target) => onDeferNode(doc.id, dayDate, nodes, node, target)}
          onDispatchToAde={(node) =>
            onDispatch({
              target: { entityType: "document", entityId: doc.id },
              spaceId: doc.spaceId,
              title: doc.title,
              nodeId: node.id,
              excerpt: node.contentText || node.contentMarkdown,
            })
          }
          onMarkBindingRead={(b) => onMarkBindingRead(b.id)}
          onOpenBinding={onOpenBinding}
          onOpenBlockDeepLink={mirrorActions.handleOpenBlockDeepLink}
          onOpenDate={onOpenDate}
          onOpenDocument={onOpenDocument}
          onOpenMirroredSource={(mirrorId) => void mirrorActions.handleOpenMirroredSource(mirrorId)}
          onPromoteToArticle={(rootNode, subtree) => onPromote({ documentId: doc.id, rootNode, subtree })}
          onSearchWorkspaceNodes={mirrorActions.handleSearchWorkspaceNodes}
          onUnbindBinding={(b) => onUnbindBinding(b.id)}
          readOnly={readOnly}
          rolloverDocDatesById={rolloverDocDatesById}
          rootTitle={dayDate}
          workspaceDocs={allDocs}
          workspaceTags={workspaceTags}
        />
      )}
    </section>
  );
}
