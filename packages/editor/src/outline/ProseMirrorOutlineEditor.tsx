"use client";

import { asOutlineNodeId } from "@inkade/core/pure";
import type { OutlineNodeId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { redo, undo } from "@tiptap/pm/history";
import type { EditorView } from "@tiptap/pm/view";
import type React from "react";
import { forwardRef, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from "react";
import { useMediaQuery } from "usehooks-ts";
import { cn, INKADE_MEDIA_QUERIES, useOverlayDismiss } from "@inkade/ui";
import { DocumentFindBar } from "../core/DocumentFindBar.tsx";
import { getDocumentKindLabelMap } from "../core/document-kind-labels.ts";
import { isClientTempNodeId } from "./outline-diff-ops.ts";
import "./outline-editor/outline-editor.css";
import { resolveOutlineHoverPreview } from "./outline-editor/outline-dom-events.ts";
import {
  focusOutlineStart,
  indentOutlineItemAtPos,
  indentOutlineSelection,
  insertNewRootOutlineItem,
  outdentOutlineItemAtPos,
  outdentOutlineSelection,
} from "./outline-editor/outline-tree-commands.ts";
import { findItemPosByNodeId } from "./outline-editor/pm-helpers.ts";
import { getOutlineItemAttrs } from "./outline-schema.ts";
import {
  buildOutlineLatestState,
  getCollapsedNodeIds,
  getCollapsibleParentIds,
  resolveDeferPreviewDates,
  useOutlineWorkspaceIndexes,
} from "./outline-editor/outline-tree-selectors.ts";
import type { OutlineMirrorDialogState } from "./outline-editor/OutlineMirrorDialog.tsx";
import { OutlineOverlays } from "./outline-editor/OutlineOverlays.tsx";
import { OutlineRolloverBanner } from "./outline-editor/OutlineRolloverBannerAndDialogs.tsx";
import { OutlineToolbarHeader } from "./outline-editor/OutlineToolbarHeader.tsx";
import type {
  HoverPreviewState,
  NodeActionMenuState,
  OutlineLatestState,
  ProseMirrorOutlineEditorHandle,
  ProseMirrorOutlineEditorProps,
} from "./outline-editor/types.ts";
import { useAnchoredFloatingPosition } from "./outline-editor/use-anchored-floating.ts";
import { useOutlineTriggers } from "./outline-editor/use-outline-triggers.ts";
import { useOutlineEditorView } from "./outline-editor/useOutlineEditorView.ts";
import { IDLE_FLIGHT_SYNC_STATE, type FlightSyncState } from "./outline-editor/useOutlineFlushQueue.ts";
import { useOutlineSyncCoordinator } from "./outline-editor/useOutlineSyncCoordinator.ts";

export const ProseMirrorOutlineEditor = forwardRef<
  ProseMirrorOutlineEditorHandle,
  ProseMirrorOutlineEditorProps
>(function ProseMirrorOutlineEditor(props, ref): React.ReactElement {
  const {
    documentId, editorSessionKey, rootTitle, hideRootBreadcrumbTitle = false, deferBaseDate,
    sectionTitle, borderless = false,
    nodes, bindings = [], workspaceDocs = [], workspaceTags = [], rolloverTodos = [],
    rolloverDocDatesById, highlightedNodeId, initialFocusRootId = null, onFocusRootChange,
    onRolloverAll, onRolloverSelected, onDismissRollover, onBatchMutate,
    onBatchCollapseChange, readOnly = false,
    hideHistoryActions = false, onHistoryStateChange, viewMode = "outline",
    findOpen = false, onFindOpenChange,
    syncDebounceMs, className,
  } = props;
  const effectiveEditorKey = editorSessionKey ?? documentId;
  const { t } = useInkadeTranslation();
  const isMdUp = useMediaQuery(INKADE_MEDIA_QUERIES.md);
  const resolvedEmptyLineHint = isMdUp ? t("outline.emptyLineHint") : t("outline.emptyLineHintCompact");
  const resolvedRootTitle = rootTitle ?? t("outline.defaultTitle");

  const [focusRootId, setFocusRootIdState] = useState<OutlineNodeId | null>(initialFocusRootId);
  const [rolloverDialogOpen, setRolloverDialogOpen] = useState(false);
  const [rolloverSelection, setRolloverSelection] = useState<Set<OutlineNodeId>>(() => new Set());
  const [hoverPreview, setHoverPreview] = useState<HoverPreviewState | null>(null);
  const [nodeMenu, setNodeMenu] = useState<NodeActionMenuState | null>(null);
  const [mirrorDialogState, setMirrorDialogState] = useState<OutlineMirrorDialogState | null>(null);
  const [isComposingIme, setIsComposingIme] = useState(false);

  const editorHostRef = useRef<HTMLDivElement>(null);
  const nodeMenuFloatingRef = useRef<HTMLDivElement>(null);
  const hoverPreviewFloatingRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const metaSlotsMapRef = useRef<Map<string, HTMLElement>>(new Map());
  const lastSyncedNodesRef = useRef<ProseMirrorOutlineEditorProps["nodes"]>(nodes);
  const flightSyncRef = useRef<FlightSyncState>(IDLE_FLIGHT_SYNC_STATE);
  const isApplyingExternalRef = useRef<boolean>(false);

  const commitFocusRootId = useCallback(
    (nextId: OutlineNodeId | null, notifyParent: boolean) => {
      setFocusRootIdState(nextId);
      if (notifyParent) onFocusRootChange?.(nextId);
    },
    [onFocusRootChange],
  );

  const setFocusRootIdImplRef = useRef<(nextId: OutlineNodeId | null) => void>((nextId) => {
    commitFocusRootId(nextId, true);
  });
  const setFocusRootId = useCallback((nextId: OutlineNodeId | null) => {
    setFocusRootIdImplRef.current(nextId);
  }, []);

  const indexes = useOutlineWorkspaceIndexes({
    nodes, bindings, workspaceDocs, workspaceTags, focusRootId, resolvedRootTitle,
    untitledLabel: t("common.untitled"),
  });

  const handleOpenMirrorPull = useCallback(
    (context: { readonly itemPos: number; readonly nodeId: string | null }) => {
      setMirrorDialogState(
        context.nodeId && !isClientTempNodeId(context.nodeId)
          ? { mode: "pull", insertAfterNodeId: asOutlineNodeId(context.nodeId) }
          : { mode: "pull" },
      );
    },
    [],
  );

  const latestOutlineSnapshot = buildOutlineLatestState({
    props, indexes, focusRootId,
    onOpenMirrorPull: handleOpenMirrorPull,
    setFocusRootId,
    emptyLineHint: resolvedEmptyLineHint,
  });
  const latestRef = useRef<OutlineLatestState>(latestOutlineSnapshot);

  const sync = useOutlineSyncCoordinator({
    viewRef, editorHostRef, metaSlotsMapRef, lastSyncedNodesRef, flightSyncRef,
    isApplyingExternalRef, latestRef, nodes, bindings, rolloverDocDatesById,
    focusRootId, highlightedNodeId,
    onCommitFocusRootId: commitFocusRootId, isComposingIme, syncDebounceMs,
  });

  const { requestFocusRootChange } = sync;

  useLayoutEffect(() => {
    latestRef.current = latestOutlineSnapshot;
    setFocusRootIdImplRef.current = (nextId) => {
      void requestFocusRootChange(nextId, { notifyParent: true });
    };
  });

  const prevInitialFocusRootIdRef = useRef<OutlineNodeId | null>(initialFocusRootId);
  useEffect(() => {
    if (prevInitialFocusRootIdRef.current === initialFocusRootId) return;
    prevInitialFocusRootIdRef.current = initialFocusRootId;
    void requestFocusRootChange(initialFocusRootId, { notifyParent: false });
  }, [initialFocusRootId, requestFocusRootChange]);

  const triggers = useOutlineTriggers({
    viewRef,
    latestRef,
    documentId,
    activeNodes: indexes.activeNodes,
    workspaceDocs,
    allKnownTags: indexes.allKnownTags,
    hasMirrorHandler: Boolean(props.onCreateMirror),
    hasDispatchHandler: Boolean(props.onDispatchToAde),
    hasPromoteHandler: Boolean(props.onPromoteToArticle),
    ensurePersistedNode: sync.ensurePersistedNode,
    t,
  });

  const nodeMenuCoords = useAnchoredFloatingPosition(nodeMenu?.rect ?? null, nodeMenuFloatingRef);
  const hoverPreviewCoords = useAnchoredFloatingPosition(hoverPreview?.rect ?? null, hoverPreviewFloatingRef);

  const editorViewState = useOutlineEditorView({
    effectiveEditorKey, documentId, readOnly, viewMode, rolloverDocDatesById,
    onBatchMutate,
    editorHostRef, viewRef, metaSlotsMapRef,
    lastSyncedNodesRef, isApplyingExternalRef, latestRef,
    activeTriggerRef: triggers.activeTriggerRef, triggerSelectionRef: triggers.triggerSelectionRef,
    setActiveTrigger: triggers.setActiveTrigger, setTriggerIndex: triggers.setTriggerIndex,
    updateTriggerFromView: triggers.updateTriggerFromView, setNodeMenu,
    setDeleteGuard: sync.setDeleteGuard, resetSyncScope: sync.resetSyncScope,
    scheduleFlush: sync.scheduleFlush, flushPendingSnapshot: sync.flushPendingSnapshot,
    syncMetaSlotsState: sync.syncMetaSlotsState, syncHighlightScroll: sync.syncHighlightScroll, executeToggleTodo: sync.executeToggleTodo,
    executeToggleTodoCheckbox: sync.executeToggleTodoCheckbox, executeDeferNode: sync.executeDeferNode,
    executeToggleCollapse: sync.executeToggleCollapse, executeAddOrFocusNote: sync.executeAddOrFocusNote,
    executeProtectedDelete: sync.executeProtectedDelete,
    onHistoryStateChange,
  });

  const { flushPendingChanges } = editorViewState;

  useImperativeHandle(
    ref,
    () => ({
      focusStart: () => focusOutlineStart(viewRef.current, latestRef.current.readOnly),
      toggleTodoById: (nodeId: string) => {
        const view = viewRef.current;
        if (!view || latestRef.current.readOnly) return false;
        const pos = findItemPosByNodeId(view.state.doc, nodeId);
        if (pos === null) return false;
        sync.executeToggleTodo(pos, nodeId);
        return true;
      },
      toggleCollapseById: (nodeId: string) => {
        const view = viewRef.current;
        if (!view) return false;
        const pos = findItemPosByNodeId(view.state.doc, nodeId);
        if (pos === null) return false;
        sync.executeToggleCollapse(pos, nodeId);
        return true;
      },
      indentNodeById: (nodeId: string) => {
        const view = viewRef.current;
        if (!view || latestRef.current.readOnly) return false;
        const pos = findItemPosByNodeId(view.state.doc, nodeId);
        return pos !== null ? indentOutlineItemAtPos(view.state, pos, view.dispatch) : false;
      },
      outdentNodeById: (nodeId: string) => {
        const view = viewRef.current;
        if (!view || latestRef.current.readOnly) return false;
        const pos = findItemPosByNodeId(view.state.doc, nodeId);
        return pos !== null ? outdentOutlineItemAtPos(view.state, pos, view.dispatch) : false;
      },
      deleteNodeById: (nodeId: string) => {
        const view = viewRef.current;
        if (!view || latestRef.current.readOnly) return false;
        const pos = findItemPosByNodeId(view.state.doc, nodeId);
        const item = pos !== null ? view.state.doc.nodeAt(pos) : null;
        if (pos === null || !item) return false;
        const attrs = getOutlineItemAttrs(item.attrs);
        sync.executeProtectedDelete(pos, nodeId, attrs.sourceBindingId);
        return true;
      },
      undo: () => {
        const view = viewRef.current;
        if (!view || latestRef.current.readOnly) return false;
        return undo(view.state, view.dispatch);
      },
      redo: () => {
        const view = viewRef.current;
        if (!view || latestRef.current.readOnly) return false;
        return redo(view.state, view.dispatch);
      },
      readHistoryState: () => {
        const view = viewRef.current;
        if (!view) return { canUndo: false, canRedo: false };
        return { canUndo: undo(view.state), canRedo: redo(view.state) };
      },
      flushPendingChanges: () => {
        flushPendingChanges();
      },
    }),
    [flushPendingChanges, sync],
  );

  useOverlayDismiss({
    open: Boolean(nodeMenu),
    onClose: () => setNodeMenu(null),
    surfaceRef: nodeMenuFloatingRef,
  });

  const runViewCommand = (command: (state: EditorView["state"], dispatch: EditorView["dispatch"]) => unknown): void => {
    const view = viewRef.current;
    if (!view) return;
    command(view.state, view.dispatch);
    view.focus();
  };

  return (
    <div className={cn("relative flex w-full flex-col gap-3", className)}>
      <DocumentFindBar
        canReplace={false}
        onClose={() => onFindOpenChange?.(false)}
        open={findOpen}
        prosemirrorTxSeq={editorViewState.searchTxSeq}
        prosemirrorView={editorViewState.searchView}
      />
      <OutlineRolloverBanner
        onDismissRollover={onDismissRollover}
        onOpenSelectDialog={
          onRolloverSelected
            ? () => {
                setRolloverSelection(new Set(rolloverTodos.map((item) => item.id)));
                setRolloverDialogOpen(true);
              }
            : undefined
        }
        onRolloverAll={onRolloverAll}
        rolloverCount={rolloverTodos.length}
      />
      <OutlineToolbarHeader
        borderless={borderless}
        breadcrumbs={indexes.breadcrumbs}
        canRedo={editorViewState.canRedo}
        canUndo={editorViewState.canUndo}
        hasBatchCollapse={Boolean(onBatchCollapseChange)}
        hideRootBreadcrumbTitle={hideRootBreadcrumbTitle}
        onAddRootNode={() => insertNewRootOutlineItem(viewRef.current, readOnly)}
        onCollapseAll={() => onBatchCollapseChange?.(true, getCollapsibleParentIds(indexes.activeNodes))}
        onExpandAll={() => onBatchCollapseChange?.(false, getCollapsedNodeIds(indexes.activeNodes))}
        onIndent={() => runViewCommand(indentOutlineSelection)}
        onOutdent={() => runViewCommand(outdentOutlineSelection)}
        onRedo={() => runViewCommand(redo)}
        onSelectBreadcrumb={setFocusRootId}
        onUndo={() => runViewCommand(undo)}
        readOnly={readOnly}
        sectionTitle={sectionTitle}
        showHistoryActions={!hideHistoryActions}
      />
      <div
        className="inkade-pm-outliner relative min-h-[160px] rounded-xl px-0.5 py-1"
        data-ime-composing={isComposingIme ? "true" : undefined}
        data-outline-view-mode={viewMode}
        onCompositionEnd={() => setIsComposingIme(false)}
        onCompositionStart={() => setIsComposingIme(true)}
        onMouseDownCapture={(e) => {
          // Hand focus to the outline view in the same tick as the pointer press: browsers delay
          // contenteditable focus transfer by 15–120ms, and during that window `document.activeElement`
          // is still the document title with a selection collapsed to offset 0 (title corruption).
          const view = viewRef.current;
          if (!view || readOnly || view.hasFocus()) return;
          const target = e.target as HTMLElement | null;
          if (target?.closest("[data-inkade-ui-overlay='true'], input, textarea, button, [role='menu']")) {
            return;
          }
          view.focus();
        }}
        onMouseLeave={() => setHoverPreview(null)}
        onMouseOver={(e) => setHoverPreview(resolveOutlineHoverPreview(e.target))}
        ref={editorHostRef}
      />
      <OutlineOverlays
        activeById={indexes.activeById}
        activeNodes={indexes.activeNodes}
        activeTrigger={triggers.activeTrigger}
        applyTriggerOption={triggers.applyTriggerOption}
        bindingsByNode={indexes.bindingsByNode}
        deleteGuard={sync.deleteGuard}
        docsByKey={indexes.docsByKey}
        documentId={documentId}
        ensurePersistedNode={sync.ensurePersistedNode}
        executeAddOrFocusNote={sync.executeAddOrFocusNote}
        executeDeferNode={sync.executeDeferNode}
        executeProtectedDelete={sync.executeProtectedDelete}
        executeToggleCollapse={sync.executeToggleCollapse}
        executeToggleTodo={sync.executeToggleTodo}
        filteredTriggerItems={triggers.filteredTriggerItems}
        focusRootId={focusRootId}
        handleConfirmProtectedDelete={sync.handleConfirmProtectedDelete}
        hasDeferHandler={Boolean(props.onDeferNode)}
        hasDispatchHandler={Boolean(props.onDispatchToAde)}
        hasMirrorHandler={Boolean(props.onCreateMirror)}
        hasPromoteHandler={Boolean(props.onPromoteToArticle)}
        hoverPreview={hoverPreview}
        hoverPreviewCoords={hoverPreviewCoords}
        hoverPreviewFloatingRef={hoverPreviewFloatingRef}
        kindLabels={getDocumentKindLabelMap(t)}
        latestRef={latestRef}
        metaSlotEntries={sync.metaSlotEntries}
        mirrorDialogState={mirrorDialogState}
        nextMondayPreviewDate={resolveDeferPreviewDates(deferBaseDate).nextMondayPreviewDate}
        nodeMenu={nodeMenu}
        nodeMenuCoords={nodeMenuCoords}
        nodeMenuFloatingRef={nodeMenuFloatingRef}
        onCopyBlockLink={props.onCopyBlockLink}
        onCreateMirror={props.onCreateMirror}
        onMarkBindingRead={props.onMarkBindingRead}
        onOpenBinding={props.onOpenBinding}
        onOpenDate={props.onOpenDate}
        onOpenDocument={props.onOpenDocument}
        onOpenMirroredSource={props.onOpenMirroredSource}
        onRolloverSelected={onRolloverSelected}
        onSearchWorkspaceNodes={props.onSearchWorkspaceNodes}
        onUnbindBinding={props.onUnbindBinding}
        resolveLiveItemPos={sync.resolveLiveItemPos}
        resolveTagColor={props.resolveTagColor}
        rolloverDialogOpen={rolloverDialogOpen}
        rolloverDocDatesById={rolloverDocDatesById}
        rolloverSelection={rolloverSelection}
        rolloverTodos={rolloverTodos}
        setDeleteGuard={sync.setDeleteGuard}
        setFocusRootId={setFocusRootId}
        setMirrorDialogState={setMirrorDialogState}
        setNodeMenu={setNodeMenu}
        setRolloverDialogOpen={setRolloverDialogOpen}
        setRolloverSelection={setRolloverSelection}
        setTriggerIndex={triggers.setTriggerIndex}
        tomorrowPreviewDate={resolveDeferPreviewDates(deferBaseDate).tomorrowPreviewDate}
        triggerIndex={triggers.triggerIndex}
        viewRef={viewRef}
        workspaceDocs={workspaceDocs}
      />
    </div>
  );
});
