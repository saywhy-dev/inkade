import { DocumentFindBar } from "@inkade/editor/core";
import { ProseMirrorOutlineEditor } from "@inkade/editor/outline";
import { useKatexStylesheet } from "../../lib/katex-css.ts";
import {
  Button,
  cn,
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
  ScrollArea,
  Skeleton,
} from "@inkade/ui";
import { OutlineKanbanBoard } from "../kanban/OutlineKanbanBoard.tsx";
import { CalendarIcon } from "@solar-icons/react/linear/calendar";
import type React from "react";
import { useEffect, useRef, useState } from "react";
import { WorkspaceLayout } from "../../components/shell/WorkspaceLayout.tsx";
import { DispatchAdeDialog } from "../shell/DispatchAdeDialog.tsx";
import { resolveWidthContainerClass } from "../shell/geometry.ts";
import { ViewHeaderVariantProvider } from "../shell/ViewHeaderBar.tsx";
import { useOutlineMirrorActions } from "../shell/useOutlineMirrorActions.ts";
import { useScopedFindShortcut } from "../shell/useScopedFindShortcut.ts";
import { TaskSchedulePopover } from "../tasks/TaskSchedulePopover.tsx";
import { OutlineTreeSkeleton } from "../shell/ViewSkeletons.tsx";
import { DailyAgentAndStreamSection } from "./DailyAgentAndStreamSection.tsx";
import { DailyFocusRail } from "./DailyFocusRail.tsx";
import { DailyFocusTasksList } from "./DailyFocusTasksList.tsx";
import { DailyHeaderBar } from "./DailyHeaderBar.tsx";
import { DailyInlineWeekStrip } from "./DailyInlineWeekStrip.tsx";
import {
  DailyQuietTriageStrip,
  DailyTemplateOfferBanner,
  DailyTodayTodosStrip,
} from "./DailyWorkspaceStrips.tsx";
import type {
  DailyOutlineViewProps,
  DailyViewMode,
  DailyViewUrlState,
} from "./types.ts";
import { useDailyWorkspace } from "./useDailyWorkspace.ts";

export type { DailyOutlineViewProps, DailyViewMode, DailyViewUrlState };

export function DailyOutlineView(props: DailyOutlineViewProps = {}): React.ReactElement {
  useKatexStylesheet();
  const embedded = Boolean(props.embedded);
  const hideHeader = Boolean(props.hideHeader);
  const state = useDailyWorkspace(props);
  const {
    t,
    isReadOnly,
    isCompact,
    activeDate,
    todayStr,
    readerMeasure,
    viewMode,
    setViewMode,
    kanbanGroupBy,
    setKanbanGroupBy,
    focusRootId,
    setFocusRootId,
    highlightedNodeId,
    setHighlightedNodeId,
    dispatchTarget,
    setDispatchTarget,
    promoteOutlineNode,
    dailyQuery,
    allDocsQuery,
    bindingsQuery,
    dailyDoc,
    nodes,
    workspaceTags,
    rolloverDocDatesById,
    rolloverTodos,
    dismissRollover,
    goDate,
    openDispatch,
    openBindingTarget,
    handleOpenDocument,
    handleClickTag,
    handleBatchCollapseChange,
    handleBatchMutate,
    handleDeferNode,
    createNodeMutation,
    updateNodeMutation,
    moveNodeMutation,
    deleteNodeMutation,
    rolloverAllMutation,
    rolloverSelectedMutation,
    markBindingReadMutation,
    unbindMutation,
    updateTaskScheduleMutation,
  } = state;

  const mirrorActions = useOutlineMirrorActions({
    documentId: dailyDoc?.id,
    onHighlightLocalNode: setHighlightedNodeId,
  });

  const [findOpen, setFindOpen] = useState(false);
  const dailyFindContainerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setFindOpen(false);
  }, [activeDate]);

  useScopedFindShortcut({
    scope: "primary",
    enabled: !embedded,
    onOpen: () => setFindOpen(true),
  });

  const body = (
    <div className="flex h-full min-h-0 w-full flex-col overflow-hidden">
      {embedded && !hideHeader && (
        <ViewHeaderVariantProvider value="inline">
          <DailyHeaderBar state={state} />
        </ViewHeaderVariantProvider>
      )}

      <div
        className={cn(
          "flex min-h-0 w-full flex-1 flex-col overflow-hidden",
          isCompact ? "gap-2.5 px-3 pt-2.5 pb-0" : "gap-3 px-4 pt-3 pb-0 lg:px-6",
          resolveWidthContainerClass(
            viewMode === "kanban"
              ? { kind: "board-or-agenda" }
              : { kind: "reader", measure: readerMeasure },
          ),
        )}
        data-testid="daily-body-container"
      >
        <DailyInlineWeekStrip
          activeDate={activeDate}
          onSelectDate={goDate}
          onToggleReviewed={
            dailyDoc ? () => state.toggleReviewedMutation.mutate(!state.reviewedAt) : undefined
          }
          reviewedAt={state.reviewedAt}
          reviewedPending={state.toggleReviewedMutation.isPending}
          todayStr={todayStr}
        />
        <DailyTemplateOfferBanner state={state} />

        <div className="flex min-h-0 flex-1 flex-col items-stretch gap-6 overflow-hidden lg:flex-row">
          <div className="flex min-h-0 min-w-0 w-full flex-1 flex-col gap-3.5 overflow-hidden">
            <DailyQuietTriageStrip state={state} />
            <DailyTodayTodosStrip state={state} />

            {dailyQuery.isPending ? (
              <div className="min-h-0 flex-1 overflow-y-auto pb-4">
                {viewMode === "kanban" ? (
                  <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
                    {[0, 1, 2].map((col) => (
                      <div
                        className="flex flex-col gap-2.5 rounded-xl border border-border bg-card p-3"
                        key={col}
                      >
                        <div className="flex items-center justify-between border-b border-border/60 pb-2">
                          <Skeleton className="h-4 w-20" />
                          <Skeleton className="h-4 w-6 rounded-full" />
                        </div>
                        <div className="flex flex-col gap-2 rounded-lg border border-border/70 bg-background p-2.5">
                          <Skeleton className="h-3.5 w-4/5" />
                          <Skeleton className="h-3 w-16 rounded-full" />
                        </div>
                        <div className="flex flex-col gap-2 rounded-lg border border-border/70 bg-background p-2.5">
                          <Skeleton className="h-3.5 w-2/3" />
                          <Skeleton className="h-3 w-12 rounded-full" />
                        </div>
                      </div>
                    ))}
                  </div>
                ) : viewMode === "tasks" ? (
                  <div
                    className={cn(
                      "flex w-full flex-col divide-y divide-border/70 rounded-lg border border-border bg-background",
                      resolveWidthContainerClass({ kind: "reader", measure: readerMeasure }),
                    )}
                  >
                    {["w-3/4", "w-2/3", "w-4/5", "w-1/2", "w-5/6"].map((wClass, idx) => (
                      <div className="flex items-start gap-3 px-3.5 py-2.5" key={idx}>
                        <Skeleton className="mt-0.5 size-4 shrink-0 rounded-sm" />
                        <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                          <Skeleton className={`h-4 ${wClass}`} />
                          <Skeleton className="h-3 w-28" />
                        </div>
                        <Skeleton className="size-6 shrink-0 rounded-md" />
                      </div>
                    ))}
                  </div>
                ) : (
                  <OutlineTreeSkeleton rows={7} showToolbar />
                )}
              </div>
            ) : dailyQuery.isError || !dailyDoc ? (
              <div className="min-h-0 flex-1 overflow-y-auto pb-4">
                <Empty className="rounded-lg border border-dashed py-12">
                  <EmptyHeader>
                    <EmptyMedia variant="icon">
                      <CalendarIcon />
                    </EmptyMedia>
                    <EmptyTitle>{t("daily.loadFailedTitle", { date: activeDate })}</EmptyTitle>
                    <EmptyDescription>
                      {dailyQuery.error instanceof Error
                        ? dailyQuery.error.message
                        : t("daily.loadFailedFallback")}
                    </EmptyDescription>
                  </EmptyHeader>
                  <Button onClick={() => void dailyQuery.refetch()} size="sm" variant="outline">
                    {t("common.retry")}
                  </Button>
                </Empty>
              </div>
            ) : viewMode === "kanban" ? (
              <div
                className={cn(
                  "relative flex min-h-0 flex-1 flex-col gap-3 overflow-hidden transition-opacity duration-[var(--duration-quick)]",
                  dailyQuery.isPlaceholderData && "pointer-events-none opacity-70",
                )}
                ref={dailyFindContainerRef}
              >
                <DocumentFindBar
                  canReplace={false}
                  containerRef={dailyFindContainerRef}
                  onClose={() => setFindOpen(false)}
                  open={findOpen}
                />
                <OutlineKanbanBoard
                  bindings={bindingsQuery.data ?? []}
                  className="min-h-0 flex-1 pb-3"
                  currentDate={activeDate}
                  documentId={dailyDoc.id}
                  groupBy={kanbanGroupBy}
                  nodes={nodes}
                  onCreateNode={(input) => createNodeMutation.mutate(input)}
                  onDispatchToAde={(node) =>
                    openDispatch({
                      documentId: dailyDoc.id,
                      documentTitle: dailyDoc.title,
                      nodeId: node.id,
                      excerpt: node.contentText || node.contentMarkdown,
                    })
                  }
                  onFocusNode={(nodeId) => {
                    setFocusRootId(nodeId);
                    setViewMode("outline");
                  }}
                  onGroupByChange={setKanbanGroupBy}
                  onMarkBindingRead={(binding) => markBindingReadMutation.mutate(binding.id)}
                  onMoveNode={(nodeId, move) => moveNodeMutation.mutate({ nodeId, move })}
                  onOpenBinding={openBindingTarget}
                  onUnbindBinding={(binding) => unbindMutation.mutate(binding.id)}
                  onUpdateNode={(nodeId, patch) => updateNodeMutation.mutate({ nodeId, patch })}
                  renderCardScheduleTrigger={(node) => {
                    if (isReadOnly || node.checked === true) return null;
                    return (
                      <TaskSchedulePopover
                        compact
                        onUpdate={(patch) =>
                          updateTaskScheduleMutation.mutate({
                            nodeId: node.id,
                            patch,
                          })
                        }
                        pending={
                          updateTaskScheduleMutation.isPending &&
                          updateTaskScheduleMutation.variables?.nodeId === node.id
                        }
                        todayDate={todayStr}
                        value={{
                          scheduledDate: node.scheduledDate ?? activeDate,
                          scheduledSlot: node.scheduledSlot ?? null,
                          durationMin: node.durationMin ?? null,
                          priority: node.priority ?? null,
                          recurrenceRule: node.recurrenceRule ?? null,
                          dueDate: node.dueDate ?? null,
                        }}
                      />
                    );
                  }}
                />
                {(state.composerOpen ||
                  state.currentDocActiveStepBindings.length > 0 ||
                  state.currentDocCitationCards.length > 0) && (
                  <div className="max-h-[36vh] shrink-0 overflow-y-auto pb-3">
                    <DailyAgentAndStreamSection state={state} />
                  </div>
                )}
              </div>
            ) : (
              <ScrollArea className="min-h-0 flex-1" opticalFade>
                <div
                  className={cn(
                    "relative flex flex-col gap-4 pb-8 transition-opacity duration-[var(--duration-quick)]",
                    dailyQuery.isPlaceholderData && "pointer-events-none opacity-70",
                  )}
                  ref={dailyFindContainerRef}
                >
                  {viewMode === "tasks" ? (
                    <>
                      <DocumentFindBar
                        canReplace={false}
                        containerRef={dailyFindContainerRef}
                        onClose={() => setFindOpen(false)}
                        open={findOpen}
                      />
                      <DailyFocusTasksList state={state} />
                    </>
                  ) : (
                    <ProseMirrorOutlineEditor
                      bindings={bindingsQuery.data ?? []}
                      deferBaseDate={activeDate}
                      documentId={dailyDoc.id}
                      findOpen={findOpen}
                      hideRootBreadcrumbTitle={!focusRootId}
                      highlightedNodeId={highlightedNodeId}
                      initialFocusRootId={focusRootId}
                      nodes={nodes}
                      onBatchCollapseChange={(collapsed, ids) =>
                        void handleBatchCollapseChange(collapsed, ids)
                      }
                      onBatchMutate={handleBatchMutate}
                      onClickTag={handleClickTag}
                      onCopyBlockLink={mirrorActions.handleCopyBlockLink}
                      onCreateMirror={mirrorActions.handleCreateOutlineMirror}
                      onCreateNode={(input) => createNodeMutation.mutate(input)}
                      onDeferNode={(node, target) =>
                        handleDeferNode(dailyDoc.id, activeDate, nodes, node, target)
                      }
                      onDeleteNode={(nodeId) => deleteNodeMutation.mutate(nodeId)}
                      onDismissRollover={dismissRollover}
                      onDispatchToAde={(node) =>
                        openDispatch({
                          documentId: dailyDoc.id,
                          documentTitle: dailyDoc.title,
                          nodeId: node.id,
                          excerpt: node.contentText || node.contentMarkdown,
                        })
                      }
                      onFindOpenChange={setFindOpen}
                      onFocusRootChange={setFocusRootId}
                      onMarkBindingRead={(binding) => markBindingReadMutation.mutate(binding.id)}
                      onMoveNode={(nodeId, move) => moveNodeMutation.mutate({ nodeId, move })}
                      onOpenBinding={openBindingTarget}
                      onOpenBlockDeepLink={mirrorActions.handleOpenBlockDeepLink}
                      onOpenDate={goDate}
                      onOpenDocument={handleOpenDocument}
                      onOpenMirroredSource={(mirrorId) =>
                        void mirrorActions.handleOpenMirroredSource(mirrorId)
                      }
                      onPromoteToArticle={(rootNode, subtree) =>
                        void promoteOutlineNode({
                          documentId: dailyDoc.id,
                          rootNode,
                          subtree,
                        })
                      }
                      onRolloverAll={() => rolloverAllMutation.mutate()}
                      onRolloverSelected={(ids) => rolloverSelectedMutation.mutate(ids)}
                      onSearchWorkspaceNodes={mirrorActions.handleSearchWorkspaceNodes}
                      onUnbindBinding={(binding) => unbindMutation.mutate(binding.id)}
                      onUpdateNode={(nodeId, patch) => updateNodeMutation.mutate({ nodeId, patch })}
                      readOnly={isReadOnly || dailyQuery.isPlaceholderData}
                      rolloverDocDatesById={rolloverDocDatesById}
                      rolloverTodos={rolloverTodos}
                      rootTitle={activeDate}
                      workspaceDocs={allDocsQuery.data ?? []}
                      workspaceTags={workspaceTags}
                    />
                  )}
                  <DailyAgentAndStreamSection state={state} />
                </div>
              </ScrollArea>
            )}
          </div>

        </div>
      </div>

      <DispatchAdeDialog onClose={() => setDispatchTarget(null)} target={dispatchTarget} />
    </div>
  );

  if (embedded) return body;

  return (
    <WorkspaceLayout
      header={<DailyHeaderBar state={state} />}
      paneManaged
      rightRail={{
        focus: <DailyFocusRail state={state} />,
        inspectorDocument: dailyDoc,
        inspectorNodeId: highlightedNodeId,
      }}
    >
      {body}
    </WorkspaceLayout>
  );
}
