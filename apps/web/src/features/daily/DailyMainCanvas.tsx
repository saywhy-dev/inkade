import { invalidateQueryKey } from "../../lib/query-invalidation.ts";
import { DAILY_VIEW_MODES, type DocumentRecord, type OutlineNode, CORE_ENTITY_TYPES } from "@inkade/core";
import { DocumentFindBar } from "@inkade/editor/core";
import {
  type ProseMirrorOutlineEditorHandle,
  ProseMirrorOutlineEditor,
} from "@inkade/editor/outline";
import { type DailyOutlineResponse, inkadeQueryKeys } from "@inkade/sdk";
import { cn, ScrollArea } from "@inkade/ui";
import { ArrowRightIcon, CheckSquareIcon } from "@inkade/ui/icons";
import { useQueryClient } from "@tanstack/react-query";
import type React from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSaveFlushHandler } from "../../lib/shortcuts.ts";
import { useOutlineEmergencyRecovery } from "../shell/unload-draft-persistence.ts";
import { useOutlineMirrorActions } from "../shell/useOutlineMirrorActions.ts";
import { useScopedFindShortcut } from "../shell/useScopedFindShortcut.ts";
import {
  buildCurrentRouteRestoreKey,
  consumeRouteContextSnapshot,
  peekRouteContextSnapshot,
  useRegisterRouteSnapshotCapturer,
} from "../shell/useWorkspaceListReturnRestore.ts";
import { omitLeadingGhostEmptyRootNodes } from "./daily-outline-helpers.ts";
import { DailyFocusTasksList } from "./DailyFocusTasksList.tsx";
import { DailyNodeContextMenu } from "./DailyNodeContextMenu.tsx";
import { DailyTodayFocusStrip } from "./DailyTodayFocusStrip.tsx";
import type { DailyWorkspaceState } from "./useDailyWorkspace.ts";

function DailyOutlineScrollCanvas({
  state,
  dailyDoc,
  findOpen,
  setFindOpen,
  containerRef,
  scrollViewportRef,
  editorRef,
  mirrorActions,
  displayNodes,
}: {
  readonly state: DailyWorkspaceState;
  readonly dailyDoc: DocumentRecord;
  readonly findOpen: boolean;
  readonly setFindOpen: (open: boolean) => void;
  readonly containerRef: React.RefObject<HTMLDivElement | null>;
  readonly scrollViewportRef: React.RefObject<HTMLDivElement | null>;
  readonly editorRef: React.RefObject<ProseMirrorOutlineEditorHandle | null>;
  readonly mirrorActions: ReturnType<typeof useOutlineMirrorActions>;
  readonly displayNodes: readonly OutlineNode[];
}): React.ReactElement {
  return (
    <ScrollArea
      className="min-h-0 flex-1"
      lockAxis="x"
      opticalFade
      viewportRef={scrollViewportRef}
    >
      <div
        className={cn(
          "relative flex flex-col gap-6 pb-8 transition-opacity duration-[var(--duration-quick)]",
          state.dailyQuery.isPlaceholderData && "pointer-events-none opacity-70",
        )}
        ref={containerRef}
      >
        <div className="flex items-center justify-between md:hidden" data-testid="daily-mobile-all-tasks-bar">
          <button
            className="inline-flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg border border-border/70 bg-muted/25 px-3 py-2 text-xs font-medium text-foreground transition-colors hover:bg-muted/50"
            data-testid="daily-mobile-all-tasks-entry"
            onClick={() => state.navigation.openTasks()}
            type="button"
          >
            <span className="inline-flex items-center gap-1.5">
              <CheckSquareIcon className="size-3.5 text-primary" />
              <span>{state.t("daily.allTasksEntry")}</span>
            </span>
            <ArrowRightIcon className="size-3.5 text-muted-foreground" />
          </button>
        </div>
        {state.viewMode === DAILY_VIEW_MODES.byKey.Tasks ? (
          <>
            <DocumentFindBar canReplace={false} containerRef={containerRef} onClose={() => setFindOpen(false)} open={findOpen} />
            <DailyFocusTasksList state={state} />
          </>
        ) : (
          <>
            <DailyTodayFocusStrip state={state} />
            <ProseMirrorOutlineEditor
              bindings={state.bindingsQuery.data ?? []}
              borderless={!state.focusRootId}
              deferBaseDate={state.activeDate}
              documentId={dailyDoc.id}
              findOpen={findOpen}
              hideRootBreadcrumbTitle={!state.focusRootId}
              highlightedNodeId={state.highlightedNodeId}
              initialFocusRootId={state.focusRootId}
              nodes={displayNodes}
              ref={editorRef}
              viewMode={state.viewMode === DAILY_VIEW_MODES.byKey.Document ? "document" : "outline"}
              onBatchCollapseChange={(collapsed, ids) => void state.handleBatchCollapseChange(collapsed, ids)}
              onBatchMutate={state.handleBatchMutate}
              onClickTag={state.handleClickTag}
              onCopyBlockLink={mirrorActions.handleCopyBlockLink}
              onCreateMirror={mirrorActions.handleCreateOutlineMirror}
              onDeferNode={(node, target) => state.handleDeferNode(dailyDoc.id, state.activeDate, state.nodes, node, target)}
              onDismissRollover={state.dismissRollover}
              onDispatchToAde={(node) =>
                state.openDispatch({
                  target: { entityType: CORE_ENTITY_TYPES.byKey.Document, entityId: dailyDoc.id },
                  spaceId: dailyDoc.spaceId,
                  title: dailyDoc.title,
                  nodeId: node.id,
                  excerpt: node.contentText || node.contentMarkdown,
                })
              }
              onFindOpenChange={setFindOpen}
              onFocusRootChange={state.setFocusRootId}
              onMarkBindingRead={
                state.isReadOnly
                  ? undefined
                  : (binding) => state.markBindingReadMutation.mutate(binding.id)
              }
              onOpenBinding={state.openBindingTarget}
              onOpenBlockDeepLink={mirrorActions.handleOpenBlockDeepLink}
              onOpenDate={state.goDate}
              onOpenDocument={state.handleOpenDocument}
              onOpenMirroredSource={(mirrorId) => void mirrorActions.handleOpenMirroredSource(mirrorId)}
              onPromoteToArticle={
                state.isReadOnly
                  ? undefined
                  : (rootNode, subtree) =>
                      void state.promoteOutlineNode({ documentId: dailyDoc.id, rootNode, subtree })
              }
              onRolloverAll={() => state.rolloverAllMutation.mutate()}
              onRolloverSelected={(ids) => state.rolloverSelectedMutation.mutate(ids)}
              onSearchWorkspaceNodes={mirrorActions.handleSearchWorkspaceNodes}
              onUnbindBinding={
                state.isReadOnly ? undefined : (binding) => state.unbindMutation.mutate(binding.id)
              }
              readOnly={state.isReadOnly || state.dailyQuery.isPlaceholderData}
              rolloverDocDatesById={state.rolloverDocDatesById}
              rolloverTodos={state.showManualTemplateOffer ? [] : state.rolloverTodos}
              rootTitle={state.activeDate}
              sectionTitle={state.t("daily.todayNotesSectionTitle")}
              workspaceDocs={state.allDocsQuery.data ?? []}
              workspaceTags={state.workspaceTags}
            />
          </>
        )}
      </div>
    </ScrollArea>
  );
}

export function DailyMainCanvas({
  state,
  embedded,
}: {
  readonly state: DailyWorkspaceState;
  readonly embedded: boolean;
}): React.ReactElement | null {
  const { isReadOnly, activeDate, dailyQuery, dailyDoc, nodes } = state;
  const [findOpenState, setFindOpenState] = useState<{ readonly forDate: string; readonly open: boolean }>({
    forDate: activeDate,
    open: false,
  });
  const findOpen = findOpenState.forDate === activeDate ? findOpenState.open : false;
  const setFindOpen = (next: boolean) => setFindOpenState({ forDate: activeDate, open: next });
  const dailyFindContainerRef = useRef<HTMLDivElement>(null);
  const scrollViewportRef = useRef<HTMLDivElement | null>(null);
  const outlineEditorRef = useRef<ProseMirrorOutlineEditorHandle>(null);
  const restoreKey = !embedded && dailyDoc ? buildCurrentRouteRestoreKey() : "";

  useRegisterRouteSnapshotCapturer(restoreKey, () => {
    if (!dailyDoc) return null;
    return {
      kind: "doc",
      scrollTop: scrollViewportRef.current?.scrollTop ?? 0,
      ...(state.focusRootId ? { focusRootId: state.focusRootId } : {}),
    };
  });

  const restoredDailyKeyRef = useRef<string | null>(null);
  const { setFocusRootId } = state;
  useEffect(() => {
    if (
      embedded ||
      !dailyDoc ||
      dailyQuery.isPending ||
      state.hasExplicitFocusTarget ||
      !restoreKey
    ) {
      return;
    }
    const instanceKey = `${dailyDoc.id}:${restoreKey}`;
    if (restoredDailyKeyRef.current === instanceKey) return;
    const saved = peekRouteContextSnapshot(restoreKey);
    if (!saved || saved.kind !== "doc") return;

    let cancelled = false;
    const frame = window.requestAnimationFrame(() => {
      if (cancelled) return;
      const consumed = consumeRouteContextSnapshot(restoreKey);
      if (!consumed || consumed.kind !== "doc") return;
      restoredDailyKeyRef.current = instanceKey;
      if (consumed.focusRootId && nodes.some((n) => n.id === consumed.focusRootId)) {
        setFocusRootId(consumed.focusRootId);
      }
      if (scrollViewportRef.current && consumed.scrollTop > 0) {
        scrollViewportRef.current.scrollTop = consumed.scrollTop;
      }
    });
    return () => {
      cancelled = true;
      window.cancelAnimationFrame(frame);
    };
  }, [dailyDoc, dailyQuery.isPending, embedded, nodes, restoreKey, setFocusRootId, state.hasExplicitFocusTarget]);
  const mirrorActions = useOutlineMirrorActions({
    documentId: dailyDoc?.id,
    onHighlightLocalNode: state.setHighlightedNodeId,
  });
  const displayNodes = useMemo(
    () => omitLeadingGhostEmptyRootNodes(nodes, state.bindingsByNode, state.focusRootId),
    [nodes, state.bindingsByNode, state.focusRootId],
  );

  useSaveFlushHandler(() => outlineEditorRef.current?.flushPendingChanges(), !isReadOnly);

  useScopedFindShortcut({
    scope: "primary",
    enabled: !embedded,
    onOpen: () => setFindOpenState({ forDate: activeDate, open: true }),
  });

  const queryClient = useQueryClient();
  const recoverableDate = dailyDoc?.dailyDate ?? activeDate;
  const applyRecoveredDailyNodes = useCallback(
    (nextNodes: readonly OutlineNode[]) => {
      queryClient.setQueryData<DailyOutlineResponse>(inkadeQueryKeys.dailyOutline(recoverableDate), (prev) =>
        prev ? { ...prev, nodes: nextNodes } : prev,
      );
    },
    [queryClient, recoverableDate],
  );
  const handleDailyRecoverySuccess = useCallback(() => {
    void invalidateQueryKey(queryClient, inkadeQueryKeys.workspaceSummary());
  }, [queryClient]);
  useOutlineEmergencyRecovery({
    documentId: !isReadOnly ? dailyDoc?.id : undefined,
    loadedNodes: dailyDoc ? nodes : undefined,
    isFetching: dailyQuery.isFetching,
    applyNodesToCache: applyRecoveredDailyNodes,
    onReplaySuccess: handleDailyRecoverySuccess,
  });

  if (!dailyDoc) return null;
  return (
    <DailyNodeContextMenu
      editorRef={outlineEditorRef}
      onCopyBlockLink={mirrorActions.handleCopyBlockLink}
      state={state}
    >
      <DailyOutlineScrollCanvas
        containerRef={dailyFindContainerRef}
        dailyDoc={dailyDoc}
        displayNodes={displayNodes}
        editorRef={outlineEditorRef}
        findOpen={findOpen}
        mirrorActions={mirrorActions}
        scrollViewportRef={scrollViewportRef}
        setFindOpen={setFindOpen}
        state={state}
      />
    </DailyNodeContextMenu>
  );
}
