import { AUDIO_TRANSCRIBE_TARGETS, CORE_ENTITY_TYPES, DAILY_VIEW_MODES } from "@inkade/core";
import { DocumentCanvasFrame } from "@inkade/editor/core";
import {
  Button,
  cn,
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
  InlineCallout,
  resolveUserFacingError,
} from "@inkade/ui";
import { CalendarIcon } from "@inkade/ui/icons";
import { HotkeysProvider } from "@tanstack/react-hotkeys";
import type React from "react";
import { useEffect } from "react";
import { VoiceCaptureBar } from "../../components/VoiceCaptureBar.tsx";
import { WorkspaceLayout } from "../../components/shell/WorkspaceLayout.tsx";
import { useKatexStylesheet } from "@inkade/editor/katex-css";
import { DocumentHistoryReviewView } from "../docs/history/DocumentHistoryReviewView.tsx";
import { useDocumentReviewRequestHost } from "../docs/history/useDocumentReviewRequestHost.ts";
import { DispatchAdeDialog } from "../shell/DispatchAdeDialog.tsx";
import { openBindingInHostOrTab } from "../shell/embed-host-bridge.ts";
import { resolveWidthContainerClass } from "../shell/geometry.ts";
import { useWorkspaceShellStore } from "../shell/workspace-shell-store.ts";
import { ViewHeaderVariantProvider } from "../shell/ViewHeaderBar.tsx";
import { OutlineTreeSkeleton, TasksListSkeleton } from "../shell/ViewSkeletons.tsx";
import { TaskDetailDrawer } from "../tasks/TaskDetailDrawer.tsx";
import { useTaskContextJump } from "../tasks/tasks-workspace-actions.ts";
import { DailyContinueLastBanner } from "./DailyContinueLastBanner.tsx";
import { DailyFocusRail } from "./DailyFocusRail.tsx";
import { DailyHeaderBar } from "./DailyHeaderBar.tsx";
import { DailyMainCanvas } from "./DailyMainCanvas.tsx";
import { DailyTemplateOfferBanner } from "./DailyWorkspaceStrips.tsx";
import type {
  DailyOutlineViewProps,
  DailyViewMode,
  DailyViewUrlState,
} from "./types.ts";
import { useDailyWorkspace } from "./useDailyWorkspace.ts";

export type { DailyOutlineViewProps, DailyViewMode, DailyViewUrlState };

function DailyCanvasMainBody({
  state,
  resolvedError,
  redactedErrorDetail,
  embedded,
}: {
  readonly state: ReturnType<typeof useDailyWorkspace>;
  readonly resolvedError: ReturnType<typeof resolveUserFacingError> | null;
  readonly redactedErrorDetail: string;
  readonly embedded: boolean;
}): React.ReactElement {
  const { t, activeDate, readerMeasure, viewMode, dailyQuery, dailyDoc } = state;
  if (dailyQuery.isPending) {
    if (viewMode === DAILY_VIEW_MODES.byKey.Tasks) {
      return (
        <TasksListSkeleton
          className={cn(
            "w-full",
            resolveWidthContainerClass({ kind: "reader", measure: readerMeasure }),
          )}
          showComposer
        />
      );
    }
    return (
      <div className="min-h-0 flex-1 overflow-y-auto pb-4">
        <OutlineTreeSkeleton rows={7} showToolbar />
      </div>
    );
  }
  if (dailyQuery.isError) {
    return (
      <div className="min-h-0 flex-1 overflow-y-auto pb-4">
        <Empty className="rounded-lg py-12" data-testid="daily-load-error-card" surface="dashed">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <CalendarIcon />
            </EmptyMedia>
            <EmptyTitle>{t("daily.loadFailedTitle", { date: activeDate })}</EmptyTitle>
            <EmptyDescription>
              {resolvedError?.description ?? t("daily.loadFailedFallback")}
            </EmptyDescription>
            {redactedErrorDetail ? (
              <details
                className="mt-2 w-full max-w-md rounded-md border border-border/70 bg-muted/25 px-2.5 py-1.5 text-left"
                data-testid="daily-load-error-details"
              >
                <summary className="cursor-pointer text-[11px] font-medium text-muted-foreground">
                  {t("daily.technicalDetails")}
                </summary>
                <p className="mt-1 break-words font-mono text-[11px] text-muted-foreground">
                  {redactedErrorDetail}
                </p>
              </details>
            ) : null}
          </EmptyHeader>
          <EmptyContent>
            <Button onClick={() => void dailyQuery.refetch()} size="sm" variant="outline">
              {t("common.retry")}
            </Button>
          </EmptyContent>
        </Empty>
      </div>
    );
  }
  if (!dailyDoc) {
    return (
      <div className="min-h-0 flex-1 overflow-y-auto pb-4">
        <Empty className="rounded-lg py-12" data-testid="daily-empty-note-card" surface="dashed">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <CalendarIcon />
            </EmptyMedia>
            <EmptyTitle>{t("daily.emptyNoteTitle")}</EmptyTitle>
            <EmptyDescription>{t("daily.emptyNoteDesc")}</EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <Button
              onClick={() =>
                state.isToday ? void dailyQuery.refetch() : state.goDate(state.todayStr)
              }
              size="sm"
              type="button"
              variant="outline"
            >
              {state.isToday ? t("common.retry") : t("daily.backToTodayCta")}
            </Button>
          </EmptyContent>
        </Empty>
      </div>
    );
  }
  return <DailyMainCanvas embedded={embedded} state={state} />;
}

function DailyOutlineViewInner(props: DailyOutlineViewProps = {}): React.ReactElement {
  useKatexStylesheet();
  const embedded = Boolean(props.embedded);
  const setDailyBodyMounted = useWorkspaceShellStore((s) => s.setDailyBodyMounted);
  useEffect(() => {
    if (embedded) return;
    setDailyBodyMounted(true);
    return () => setDailyBodyMounted(false);
  }, [embedded, setDailyBodyMounted]);
  const hideHeader = Boolean(props.hideHeader);
  const state = useDailyWorkspace(props);
  const {
    t,
    isCompact,
    activeDate,
    readerMeasure,
    highlightedNodeId,
    dispatchTarget,
    setDispatchTarget,
    dailyQuery,
    dailyDoc,
  } = state;
  const reviewHost = useDocumentReviewRequestHost(dailyDoc?.id ?? null);
  const handleJumpToTaskContext = useTaskContextJump(state.navigation);

  const dailyError: unknown = dailyQuery.isError ? dailyQuery.error : null;
  const resolvedError = dailyError
    ? resolveUserFacingError(dailyError, {
        title: t("daily.loadFailedTitle", { date: activeDate }),
        fallbackDescription: t("daily.loadFailedFallback"),
      })
    : null;
  const redactedErrorDetail = resolvedError?.technicalDetail?.trim() ?? "";

  const invalidNodeTarget = Boolean(
    props.focusNodeId &&
      !dailyQuery.isPending &&
      dailyDoc &&
      !state.nodes.some((node) => node.id === props.focusNodeId),
  );

  const canvasBody = (
    <>
      {invalidNodeTarget ? (
        <InlineCallout
          className="px-3 py-1.5 text-xs"
          data-testid="daily-invalid-node-notice"
          role="status"
          tone="warning"
        >
          {t("entities.dailyInvalidNodeNotice")}
        </InlineCallout>
      ) : null}
      <DailyTemplateOfferBanner state={state} />
      <DailyContinueLastBanner state={state} />
      {state.voiceOpen && !state.isReadOnly && dailyDoc ? (
        <VoiceCaptureBar
          className="shrink-0"
          dailyDate={activeDate}
          onClose={() => state.setVoiceOpen(false)}
          spaceId={dailyDoc.spaceId}
          target={AUDIO_TRANSCRIBE_TARGETS.byKey.Daily}
        />
      ) : null}
      <div className="flex min-h-0 flex-1 flex-col items-stretch gap-6 overflow-hidden lg:flex-row">
        <div className="flex min-h-0 min-w-0 w-full flex-1 flex-col gap-3 overflow-hidden">
          <DailyCanvasMainBody
            embedded={embedded}
            redactedErrorDetail={redactedErrorDetail}
            resolvedError={resolvedError}
            state={state}
          />
        </div>
      </div>
    </>
  );

  const body = (
    <div className="flex h-full min-h-0 w-full flex-col overflow-hidden">
      {embedded && !hideHeader && (
        <ViewHeaderVariantProvider value="inline">
          <DailyHeaderBar state={state} />
        </ViewHeaderVariantProvider>
      )}

      {reviewHost.open && dailyDoc ? (
        <div className="flex min-h-0 w-full flex-1 flex-col overflow-hidden" data-testid="daily-history-review-container">
          <DocumentHistoryReviewView
            doc={dailyDoc}
            isReadOnly={state.isReadOnly}
            onClearReviewRequest={reviewHost.clearRequest}
            onClose={reviewHost.close}
            reviewRequest={reviewHost.request}
          />
        </div>
      ) : (
        <div className="flex min-h-0 w-full flex-1 flex-col overflow-hidden" data-testid="daily-body-container">
          <DocumentCanvasFrame
            className="flex min-h-0 flex-1 flex-col overflow-hidden"
            compactTop
            gridClassName={cn(
              "flex min-h-0 flex-1 flex-col overflow-hidden",
              isCompact ? "gap-2 px-3 pt-2 pb-0" : "gap-2.5 pt-2 pb-0",
            )}
            hasMarginRail={false}
            mainClassName="min-h-0 flex-1 overflow-hidden"
            measure={readerMeasure}
          >
            {canvasBody}
          </DocumentCanvasFrame>
        </div>
      )}

      <DispatchAdeDialog onClose={() => setDispatchTarget(null)} target={dispatchTarget} />
      <TaskDetailDrawer
        bindings={
          state.detailTask ? (state.bindingsByTaskId.get(state.detailTask.id) ?? []) : []
        }
        convertingNoteToDoc={state.convertNoteToDocMutation.isPending}
        deleting={state.deleteTaskDetailMutation.isPending}
        loading={state.detailTaskLoading}
        members={state.members}
        membersLoaded={state.membersLoaded}
        onBackToSource={state.closeTaskDetail}
        onConvertNoteToDoc={
          state.isReadOnly
            ? undefined
            : async (task, noteMarkdown) => {
                const res = await state.convertNoteToDocMutation.mutateAsync({ task, noteMarkdown });
                return res.nextNote;
              }
        }
        onDelete={async (task) => {
          await state.deleteTaskDetailMutation.mutateAsync(task);
          state.closeTaskDetail();
        }}
        onDispatchAde={(task) =>
          state.openDispatch({
            target: { entityType: CORE_ENTITY_TYPES.byKey.Task, entityId: task.id },
            spaceId: task.spaceId,
            title: task.title,
            excerpt: task.descriptionText || task.descriptionMarkdown || task.title,
          })
        }
        onJumpToContext={handleJumpToTaskContext}
        onOpenBinding={(b) => openBindingInHostOrTab(b)}
        onOpenChange={(open) => {
          if (!open) state.closeTaskDetail();
        }}
        onOpenDocument={(docId) => state.navigation.openSidePeek(docId)}
        onSave={async (task, patch) => {
          await state.saveTaskDetailMutation.mutateAsync({ task, patch });
        }}
        onSelectSubtask={(sub) => state.openTaskDetail(sub.id)}
        onToggleComplete={(task, nextCompleted) =>
          state.toggleFocusTaskMutation.mutate({ task, nextCompleted })
        }
        open={state.detailTaskId !== null}
        pending={state.saveTaskDetailMutation.isPending}
        project={
          state.detailTask?.projectId
            ? state.projectsById.get(state.detailTask.projectId)
            : undefined
        }
        projects={state.projects}
        readonly={state.isReadOnly}
        space={
          state.detailTask
            ? state.spaces.find((item) => item.id === state.detailTask?.spaceId)
            : undefined
        }
        spaces={state.spaces}
        task={state.detailTask}
        todayDate={state.todayStr}
        unavailable={state.detailTaskUnavailable}
        workflowState={
          state.detailTask ? state.workflowStatesById.get(state.detailTask.statusId) : undefined
        }
        workflowStates={state.workflowStates}
        workspaceDocs={state.allDocsQuery.data ?? []}
      />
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

export function DailyOutlineView(props: DailyOutlineViewProps = {}): React.ReactElement {
  return (
    <HotkeysProvider scope="view:daily">
      <DailyOutlineViewInner {...props} />
    </HotkeysProvider>
  );
}
