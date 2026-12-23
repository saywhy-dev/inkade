"use client";

import { asOutlineNodeId, buildOutlineBlockDeepLink, collectSubtreeIds } from "@inkade/core/pure";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeNotifier } from "@inkade/ui";
import type {
  AdeThreadBinding,
  DocumentId,
  OutlineNode,
  OutlineNodeId,
} from "@inkade/core";
import type { EditorView } from "@tiptap/pm/view";
import type React from "react";
import type { TagColorResolver } from "../../core/editor-surface-context.tsx";
import { OutlineHoverPreviewCard } from "./OutlineHoverPreviewCard.tsx";
import { OutlineMetaPortals } from "./OutlineMetaPortals.tsx";
import { OutlineMirrorDialog, type OutlineMirrorDialogState } from "./OutlineMirrorDialog.tsx";
import { OutlineNodeActionMenu } from "./OutlineNodeActionMenu.tsx";
import { OutlineRolloverAndDeleteDialogs } from "./OutlineRolloverBannerAndDialogs.tsx";
import { OutlineTriggerPopover } from "./OutlineTriggerPopover.tsx";
import { indentOutlineItemAtPos, outdentOutlineItemAtPos } from "./outline-tree-commands.ts";
import { getOutlineItemAttrs } from "../outline-schema.ts";
import { isClientTempNodeId } from "../outline-diff-ops.ts";
import type {
  ActiveTrigger,
  HoverPreviewState,
  NodeActionMenuState,
  OutlineDeferTarget,
  OutlineKindLabels,
  OutlineLatestState,
  OutlineTriggerItem,
  PendingDeleteGuard,
  ProseMirrorWorkspaceDocSummary,
  WorkspaceOutlineSearchMatch,
} from "./types.ts";

export interface OutlineOverlaysProps {
  readonly documentId: DocumentId;
  readonly focusRootId: OutlineNodeId | null;
  readonly activeNodes: readonly OutlineNode[];
  readonly activeById: ReadonlyMap<OutlineNodeId, OutlineNode>;
  readonly bindingsByNode: ReadonlyMap<OutlineNodeId, readonly AdeThreadBinding[]>;
  readonly docsByKey: ReadonlyMap<string, ProseMirrorWorkspaceDocSummary>;
  readonly workspaceDocs: readonly ProseMirrorWorkspaceDocSummary[];
  readonly rolloverTodos: readonly OutlineNode[];
  readonly rolloverDocDatesById?: ReadonlyMap<DocumentId, string> | undefined;
  readonly kindLabels: OutlineKindLabels;
  readonly tomorrowPreviewDate: string;
  readonly nextMondayPreviewDate: string;
  readonly viewRef: React.RefObject<EditorView | null>;
  readonly latestRef: React.RefObject<OutlineLatestState>;
  readonly metaSlotEntries: ReadonlyArray<{ readonly nodeId: string; readonly el: HTMLElement }>;
  readonly nodeMenu: NodeActionMenuState | null;
  readonly nodeMenuFloatingRef: React.RefObject<HTMLDivElement | null>;
  readonly nodeMenuCoords: { readonly x: number; readonly y: number } | null;
  readonly setNodeMenu: React.Dispatch<React.SetStateAction<NodeActionMenuState | null>>;
  readonly activeTrigger: ActiveTrigger | null;
  readonly filteredTriggerItems: readonly OutlineTriggerItem[];
  readonly triggerIndex: number;
  readonly setTriggerIndex: React.Dispatch<React.SetStateAction<number>>;
  readonly applyTriggerOption: (index: number) => void;
  readonly hoverPreview: HoverPreviewState | null;
  readonly hoverPreviewFloatingRef: React.RefObject<HTMLDivElement | null>;
  readonly hoverPreviewCoords: { readonly x: number; readonly y: number } | null;
  readonly deleteGuard: PendingDeleteGuard | null;
  readonly setDeleteGuard: (guard: PendingDeleteGuard | null) => void;
  readonly handleConfirmProtectedDelete: () => void;
  readonly rolloverDialogOpen: boolean;
  readonly setRolloverDialogOpen: (open: boolean) => void;
  readonly rolloverSelection: ReadonlySet<OutlineNodeId>;
  readonly setRolloverSelection: React.Dispatch<React.SetStateAction<Set<OutlineNodeId>>>;
  readonly onRolloverSelected?: ((nodeIds: readonly OutlineNodeId[]) => void) | undefined;
  readonly mirrorDialogState: OutlineMirrorDialogState | null;
  readonly setMirrorDialogState: React.Dispatch<React.SetStateAction<OutlineMirrorDialogState | null>>;
  readonly setFocusRootId: (nextId: OutlineNodeId | null) => void;
  readonly resolveLiveItemPos: (fallbackItemPos: number, nodeId?: string | null) => number | null;
  readonly ensurePersistedNode: (itemPos: number, knownNodeId?: string | null) => Promise<OutlineNode | null>;
  readonly executeAddOrFocusNote: (itemPos: number, nodeId?: string | null) => void;
  readonly executeDeferNode: (itemPos: number, target: OutlineDeferTarget, knownNodeId?: string | null) => Promise<void>;
  readonly executeProtectedDelete: (itemPos: number, nodeId: string | null, sourceBindingId: string | null, force?: boolean) => void;
  readonly executeToggleCollapse?: ((itemPos: number, nodeId?: string | null) => void) | undefined;
  readonly executeToggleTodo: (itemPos: number, nodeId?: string | null) => void;
  readonly hasDeferHandler: boolean;
  readonly hasMirrorHandler: boolean;
  readonly hasDispatchHandler?: boolean | undefined;
  readonly hasPromoteHandler?: boolean | undefined;
  readonly onMarkBindingRead?: ((binding: AdeThreadBinding) => void) | undefined;
  readonly onOpenBinding?: ((binding: AdeThreadBinding) => void) | undefined;
  readonly onOpenDate?: ((date: string) => void) | undefined;
  readonly onOpenDocument?: ((docIdOrSlug: string) => void) | undefined;
  readonly resolveTagColor?: TagColorResolver | undefined;
  readonly onOpenMirroredSource?: ((mirrorOfNodeId: OutlineNodeId) => void) | undefined;
  readonly onUnbindBinding?: ((binding: AdeThreadBinding) => void) | undefined;
  readonly onCopyBlockLink?: ((nodeId: OutlineNodeId, deepLinkUri: string) => void) | undefined;
  readonly onCreateMirror?:
    | ((
        sourceNode: OutlineNode,
        placement: {
          readonly targetDocumentId: DocumentId;
          readonly parentNodeId?: OutlineNodeId | null | undefined;
          readonly afterNodeId?: OutlineNodeId | undefined;
        },
      ) => Promise<OutlineNode | void> | void)
    | undefined;
  readonly onSearchWorkspaceNodes?:
    | ((query: string) => Promise<readonly WorkspaceOutlineSearchMatch[]>)
    | undefined;
}

export function OutlineOverlays(props: OutlineOverlaysProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const {
    documentId,
    focusRootId,
    activeNodes,
    activeById,
    bindingsByNode,
    docsByKey,
    workspaceDocs,
    rolloverTodos,
    rolloverDocDatesById,
    kindLabels,
    tomorrowPreviewDate,
    nextMondayPreviewDate,
    viewRef,
    latestRef,
    metaSlotEntries,
    nodeMenu,
    nodeMenuFloatingRef,
    nodeMenuCoords,
    setNodeMenu,
    activeTrigger,
    filteredTriggerItems,
    triggerIndex,
    setTriggerIndex,
    applyTriggerOption,
    hoverPreview,
    hoverPreviewFloatingRef,
    hoverPreviewCoords,
    deleteGuard,
    setDeleteGuard,
    handleConfirmProtectedDelete,
    rolloverDialogOpen,
    setRolloverDialogOpen,
    rolloverSelection,
    setRolloverSelection,
    onRolloverSelected,
    mirrorDialogState,
    setMirrorDialogState,
    setFocusRootId,
    resolveLiveItemPos,
    ensurePersistedNode,
    executeAddOrFocusNote,
    executeDeferNode,
    executeProtectedDelete,
    executeToggleCollapse,
    executeToggleTodo,
    hasDeferHandler,
    hasMirrorHandler,
    hasDispatchHandler = false,
    hasPromoteHandler = false,
    onMarkBindingRead,
    onOpenBinding,
    onOpenDate,
    onOpenDocument,
    onOpenMirroredSource,
    onUnbindBinding,
    onCopyBlockLink,
    onCreateMirror,
    onSearchWorkspaceNodes,
  } = props;

  return (
    <>
      <OutlineMetaPortals
        activeById={activeById}
        bindingsByNode={bindingsByNode}
        metaSlotEntries={metaSlotEntries}
        onFocusNode={setFocusRootId}
        onMarkBindingRead={onMarkBindingRead}
        onOpenBinding={onOpenBinding}
        onOpenDate={onOpenDate}
        onOpenDocument={onOpenDocument}
        onOpenMirroredSource={onOpenMirroredSource}
        onUnbindBinding={onUnbindBinding}
        rolloverDocDatesById={rolloverDocDatesById}
      />
      {nodeMenu && (() => {
        const menuLivePos = resolveLiveItemPos(nodeMenu.itemPos, nodeMenu.nodeId);
        const menuItem = menuLivePos !== null ? viewRef.current?.state.doc.nodeAt(menuLivePos) : null;
        let hasChildren = false;
        if (menuItem) {
          for (let i = 0; i < menuItem.childCount; i += 1) {
            if (menuItem.child(i).type.name === "outlineItem") {
              hasChildren = true;
              break;
            }
          }
        }
        const collapsed = menuItem ? getOutlineItemAttrs(menuItem.attrs).collapsed : false;
        return (
        <OutlineNodeActionMenu
          collapsed={collapsed}
          coords={nodeMenuCoords}
          floatingRef={nodeMenuFloatingRef}
          hasChildren={hasChildren}
          hasDeferHandler={hasDeferHandler}
          hasDispatchHandler={hasDispatchHandler}
          hasMirrorHandler={hasMirrorHandler}
          hasPromoteHandler={hasPromoteHandler}
          nextMondayPreviewDate={nextMondayPreviewDate}
          nodeMenu={nodeMenu}
          onAddOrFocusNote={executeAddOrFocusNote}
          onClose={() => setNodeMenu(null)}
          onIndentNode={(itemPos, nodeId) => {
            const view = viewRef.current;
            const pos = resolveLiveItemPos(itemPos, nodeId);
            if (view && !latestRef.current.readOnly && pos !== null) {
              indentOutlineItemAtPos(view.state, pos, view.dispatch);
            }
          }}
          onOutdentNode={(itemPos, nodeId) => {
            const view = viewRef.current;
            const pos = resolveLiveItemPos(itemPos, nodeId);
            if (view && !latestRef.current.readOnly && pos !== null) {
              outdentOutlineItemAtPos(view.state, pos, view.dispatch);
            }
          }}
          onToggleCollapse={executeToggleCollapse}
          onCopyBlockLink={(itemPos, nodeId) => {
            void ensurePersistedNode(itemPos, nodeId)
              .then((nodeObj) => {
                if (!nodeObj) return;
                const deepLink = buildOutlineBlockDeepLink(documentId, nodeObj.id);
                onCopyBlockLink?.(nodeObj.id, deepLink);
              })
              .catch((err) => inkadeNotifier.error(t("controlUi.copyFailed"), err));
          }}
          onCreateMirror={(itemPos, nodeId) => {
            void ensurePersistedNode(itemPos, nodeId)
              .then((nodeObj) => {
                if (nodeObj) setMirrorDialogState({ mode: "push", sourceNode: nodeObj });
              })
              .catch((err) => inkadeNotifier.error(t("document.actionFailed"), err));
          }}
          onDefer={(itemPos, target, nodeId) => void executeDeferNode(itemPos, target, nodeId)}
          onDeleteNode={(itemPos, nodeId, sourceBindingId) =>
            executeProtectedDelete(itemPos, nodeId, sourceBindingId)
          }
          onDispatchToAde={(itemPos, nodeId) => {
            void ensurePersistedNode(itemPos, nodeId)
              .then((nodeObj) => {
                if (nodeObj) latestRef.current.onDispatchToAde?.(nodeObj);
              })
              .catch((err) => inkadeNotifier.error(t("document.actionFailed"), err));
          }}
          onPromoteToArticle={(itemPos, nodeId) => {
            void ensurePersistedNode(itemPos, nodeId)
              .then((nodeObj) => {
                if (!nodeObj) return;
                const subtreeIds = new Set(
                  collectSubtreeIds(latestRef.current.activeNodes, nodeObj.id, { activeOnly: true }),
                );
                latestRef.current.onPromoteToArticle?.(
                  nodeObj,
                  latestRef.current.activeNodes.filter((n) => subtreeIds.has(n.id)),
                );
              })
              .catch((err) => inkadeNotifier.error(t("document.actionFailed"), err));
          }}
          onToggleTodo={executeToggleTodo}
          onZoomIntoNode={(itemPos, nodeId) => {
            const livePos = resolveLiveItemPos(itemPos, nodeId);
            if (livePos === null) return;
            const liveItem = viewRef.current?.state.doc.nodeAt(livePos);
            const liveId = liveItem ? getOutlineItemAttrs(liveItem.attrs).nodeId : nodeId;
            if (liveId && !isClientTempNodeId(liveId)) {
              setFocusRootId(asOutlineNodeId(liveId));
              return;
            }
            void ensurePersistedNode(livePos, liveId)
              .then((nodeObj) => {
                if (nodeObj) setFocusRootId(nodeObj.id);
              })
              .catch((err) => inkadeNotifier.error(t("document.actionFailed"), err));
          }}
          tomorrowPreviewDate={tomorrowPreviewDate}
        />
        );
      })()}
      {activeTrigger && (
        <OutlineTriggerPopover
          activeTrigger={activeTrigger}
          docsByKey={docsByKey}
          filteredTriggerItems={filteredTriggerItems}
          kindLabels={kindLabels}
          onHoverIndex={setTriggerIndex}
          onSelectIndex={applyTriggerOption}
          resolveTagColor={props.resolveTagColor}
          triggerIndex={triggerIndex}
        />
      )}
      {hoverPreview && (
        <OutlineHoverPreviewCard
          activeById={activeById}
          coords={hoverPreviewCoords}
          docsByKey={docsByKey}
          floatingRef={hoverPreviewFloatingRef}
          hoverPreview={hoverPreview}
          resolveTagColor={props.resolveTagColor}
        />
      )}
      <OutlineRolloverAndDeleteDialogs
        deleteGuard={deleteGuard}
        onCloseDeleteGuard={() => setDeleteGuard(null)}
        onConfirmProtectedDelete={handleConfirmProtectedDelete}
        onConfirmRolloverSelected={() => {
          onRolloverSelected?.([...rolloverSelection]);
          setRolloverDialogOpen(false);
        }}
        onRolloverDialogOpenChange={setRolloverDialogOpen}
        onToggleRolloverItem={(id, checked) => {
          setRolloverSelection((prev) => {
            const updated = new Set(prev);
            if (checked) updated.add(id);
            else updated.delete(id);
            return updated;
          });
        }}
        rolloverDialogOpen={rolloverDialogOpen}
        rolloverSelection={rolloverSelection}
        rolloverTodos={rolloverTodos}
      />
      <OutlineMirrorDialog
        currentDocumentId={documentId}
        localNodes={activeNodes}
        onClose={() => setMirrorDialogState(null)}
        onConfirmPullMirror={async (match) => {
          if (onCreateMirror && mirrorDialogState?.mode === "pull") {
            await onCreateMirror(match.node, {
              targetDocumentId: documentId,
              parentNodeId: focusRootId,
              afterNodeId: mirrorDialogState.insertAfterNodeId,
            });
          }
        }}
        onConfirmPushMirror={async (sourceNode, targetDocumentId: DocumentId) => {
          if (onCreateMirror) {
            await onCreateMirror(sourceNode, { targetDocumentId, parentNodeId: null });
          }
        }}
        onSearchWorkspaceNodes={onSearchWorkspaceNodes}
        state={mirrorDialogState}
        workspaceDocs={workspaceDocs}
      />
    </>
  );
}
