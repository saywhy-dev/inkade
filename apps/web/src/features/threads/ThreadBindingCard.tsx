import type { AdeThreadBinding } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Card, ConfirmActionDialog } from "@inkade/ui";
import type React from "react";
import { useState } from "react";
import { AgentStepsLog } from "../agents/AgentStepsLog.tsx";
import { ApprovalCard } from "../agents/ApprovalCard.tsx";
import { inkadeNotifier } from "../shell/notifier.ts";
import type { BindingActionDescriptor } from "./thread-binding-actions.ts";
import {
  getBindingEntityKey,
  openBindingTarget,
  resolveThreadScopePosture,
} from "./thread-projections.ts";
import {
  ThreadBindingActivitiesBlock,
  ThreadBindingCardFooter,
  ThreadBindingCardHeader,
  ThreadBindingSteeringPanel,
  ThreadBindingSummaryBlock,
} from "./ThreadBindingCardParts.tsx";
import type { ThreadsWorkspaceState } from "./useThreadsWorkspace.ts";

export interface ThreadBindingCardProps {
  readonly binding: AdeThreadBinding;
  readonly state: ThreadsWorkspaceState;
  readonly variant?: "card" | "detail" | undefined;
}

function dispatchBindingAction(
  action: BindingActionDescriptor,
  bindingId: AdeThreadBinding["id"],
  state: ThreadsWorkspaceState,
  onStartRename: () => void,
): void {
  if (action.id === "rename") {
    onStartRename();
  } else if (action.patch) {
    state.updateBindingMutation.mutate({ id: bindingId, patch: action.patch });
  } else if (action.id === "retry") {
    state.retryBindingMutation.mutate(bindingId);
  } else if (action.id === "mark_completed") {
    state.completeBindingMutation.mutate(bindingId);
  } else if (action.id === "archive") {
    state.archiveBindingMutation.mutate(bindingId);
  } else if (action.id === "cancel") {
    state.cancelBindingMutation.mutate(bindingId);
  } else if (action.id === "release") {
    state.releaseBindingMutation.mutate(bindingId);
  } else {
    state.deleteBindingMutation.mutate(bindingId);
  }
}

function ThreadBindingCardBody({
  binding,
  state,
  isDetail,
  isRunning,
  hasPendingApproval,
  onOpenTarget,
}: {
  readonly binding: AdeThreadBinding;
  readonly state: ThreadsWorkspaceState;
  readonly isDetail: boolean;
  readonly isRunning: boolean;
  readonly hasPendingApproval: boolean;
  readonly onOpenTarget: () => void;
}): React.ReactElement {
  const steeringDraft = state.steeringDraftById[binding.id] ?? "";
  const steeringMode = state.steeringModeById[binding.id] ?? "queued";

  return (
    <div className={isDetail ? "flex flex-col gap-3 py-4" : "flex flex-col gap-2.5"}>
      <ThreadBindingSummaryBlock
        binding={binding}
        isDetail={isDetail}
        onOpenTarget={onOpenTarget}
      />

      {hasPendingApproval && binding.pendingApproval && (
        <ApprovalCard
          adeKind={binding.adeKind}
          activities={binding.activities}
          approval={binding.pendingApproval}
          createdAt={binding.createdAt}
          deepLink={binding.deepLink}
          onDecision={(decision, note) =>
            state.approveBindingMutation.mutateAsync({
              id: binding.id,
              approvalId: binding.pendingApproval?.id,
              decision,
              note,
            })
          }
          onUndo={() => state.undoApprovalMutation.mutateAsync(binding)}
          pending={state.approveBindingMutation.isPending}
          title={binding.title}
          variant="embedded"
        />
      )}

      {((binding.progressSteps?.length ?? 0) > 0 || isRunning) && (
        <AgentStepsLog
          collapseOnComplete={!isDetail}
          defaultExpanded={isRunning || isDetail}
          steps={binding.progressSteps ?? []}
          variant="embedded"
        />
      )}

      {isDetail && binding.activities.length > 0 && (
        <ThreadBindingActivitiesBlock activities={binding.activities} />
      )}

      {isRunning && (
        <ThreadBindingSteeringPanel
          binding={binding}
          isPending={state.steerBindingMutation.isPending}
          onDraftChange={(value) =>
            state.setSteeringDraftById((prev) => ({ ...prev, [binding.id]: value }))
          }
          onSend={() =>
            state.steerBindingMutation.mutate({
              bindingId: binding.id,
              text: steeringDraft.trim(),
              mode: steeringMode,
            })
          }
          onToggleMode={() =>
            state.setSteeringModeById((prev) => ({
              ...prev,
              [binding.id]: steeringMode === "queued" ? "interrupt" : "queued",
            }))
          }
          steeringDraft={steeringDraft}
          steeringMode={steeringMode}
        />
      )}
    </div>
  );
}

export function ThreadBindingCard({ binding, state, variant = "card" }: ThreadBindingCardProps): React.ReactElement {
  const {
    navigation,
    isReadOnly,
    scopePermission,
    entityTitlesByKey,
    recentApprovalIds,
    updateBindingMutation,
    deleteBindingMutation,
  } = state;

  const { t } = useInkadeTranslation();
  const [unbindOpen, setUnbindOpen] = useState(false);
  const [isRenaming, setIsRenaming] = useState(false);
  const [draftTitle, setDraftTitle] = useState(binding.title);
  const isRunning = binding.status === "running";
  const isCompletedCalm =
    (binding.status === "completed" ||
      binding.status === "archived" ||
      binding.status === "canceled") &&
    !binding.unreadResult;
  const hasPendingApproval = Boolean(
    binding.pendingApproval &&
      (!binding.pendingApproval.decision || recentApprovalIds.has(binding.id)),
  );
  const isDetail = variant === "detail";
  const scopePosture = resolveThreadScopePosture({ scopePermission, isReadOnly, binding });
  const entityKey = getBindingEntityKey(binding);
  const startRename = (): void => {
    setDraftTitle(binding.title);
    setIsRenaming(true);
  };
  const cancelRename = (): void => {
    setDraftTitle(binding.title);
    setIsRenaming(false);
  };
  const confirmRename = (): void => {
    const trimmed = draftTitle.trim();
    if (!trimmed || trimmed === binding.title) {
      setIsRenaming(false);
      return;
    }
    void updateBindingMutation
      .mutateAsync({ id: binding.id, patch: { title: trimmed } })
      .then(() => {
        setIsRenaming(false);
        inkadeNotifier.success(t("threads.renamedToast"));
      })
      .catch(() => undefined);
  };
  const invokeBindingAction = (action: BindingActionDescriptor): void => {
    if (action.id === "unbind") {
      setUnbindOpen(true);
      return;
    }
    dispatchBindingAction(action, binding.id, state, startRename);
  };
  const handleOpenTarget = (): void => openBindingTarget(binding, navigation);

  const cardContent = (
    <>
      <ThreadBindingCardHeader
        binding={binding}
        draftTitle={draftTitle}
        isCompletedCalm={isCompletedCalm}
        isDetail={isDetail}
        isRenaming={isRenaming}
        onCancelRename={cancelRename}
        onConfirmRename={confirmRename}
        onDraftTitleChange={setDraftTitle}
        onInvokeAction={invokeBindingAction}
        onMarkRead={(item) => updateBindingMutation.mutate({ id: item.id, patch: { unreadResult: false } })}
        onUnbind={() => setUnbindOpen(true)}
        renamePending={updateBindingMutation.isPending}
        scopePosture={scopePosture}
      />

      <ThreadBindingCardBody
        binding={binding}
        hasPendingApproval={hasPendingApproval}
        isDetail={isDetail}
        isRunning={isRunning}
        onOpenTarget={handleOpenTarget}
        state={state}
      />

      <ThreadBindingCardFooter
        binding={binding}
        hasPendingApproval={hasPendingApproval}
        isDetail={isDetail}
        onInvokeAction={invokeBindingAction}
        onOpenTarget={handleOpenTarget}
        sourceTargetTitle={entityTitlesByKey.get(entityKey)}
      />
      <ConfirmActionDialog
        confirmLabel={t("threads.unbindThread")}
        description={t("threads.unbindConfirmDesc")}
        destructive
        onConfirm={() => {
          if (deleteBindingMutation.isPending) return;
          void deleteBindingMutation
            .mutateAsync(binding.id)
            .then(() => setUnbindOpen(false))
            .catch(() => undefined);
        }}
        onOpenChange={(nextOpen) => {
          if (!nextOpen && deleteBindingMutation.isPending) return;
          setUnbindOpen(nextOpen);
        }}
        open={unbindOpen}
        pending={deleteBindingMutation.isPending}
        testId="thread-binding-unbind-confirm"
        title={t("threads.unbindConfirmTitle")}
      />
    </>
  );

  if (isDetail) {
    return (
      <div className="flex flex-col divide-y divide-border/60 text-foreground" key={binding.id}>
        {cardContent}
      </div>
    );
  }

  return (
    <Card
      className="min-h-[9.5rem] justify-between gap-2.5 p-3.5 text-foreground transition-colors duration-[var(--duration-fast)] ease-[var(--ease-smooth-out)] hover:border-foreground/25"
      elevation="raised"
      key={binding.id}
    >
      {cardContent}
    </Card>
  );
}
