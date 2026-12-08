import type { AdeThreadBinding } from "@inkade/core";
import type React from "react";
import { AgentStepsLog } from "../agents/AgentStepsLog.tsx";
import { ApprovalCard } from "../agents/ApprovalCard.tsx";
import type { BindingActionDescriptor } from "./thread-binding-actions.ts";
import { resolveThreadScopePosture } from "./thread-projections.ts";
import {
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

export function ThreadBindingCard({ binding, state, variant = "card" }: ThreadBindingCardProps): React.ReactElement {
  const { navigation, isReadOnly, scopePermission, docMap, steeringDraftById, setSteeringDraftById, steeringModeById, setSteeringModeById, recentApprovalIds, updateBindingMutation, approveBindingMutation, undoApprovalMutation, steerBindingMutation, deleteBindingMutation } = state;

  const isRunning = binding.status === "running";
  const isCompletedCalm =
    (binding.status === "completed" || binding.status === "archived") && !binding.unreadResult;
  const steeringDraft = steeringDraftById[binding.id] ?? "";
  const steeringMode = steeringModeById[binding.id] ?? "queued";
  const hasPendingApproval = Boolean(
    binding.pendingApproval &&
      (!binding.pendingApproval.decision || recentApprovalIds.has(binding.id)),
  );
  const isDetail = variant === "detail";
  const scopePosture = resolveThreadScopePosture({ scopePermission, isReadOnly, binding });

  const invokeBindingAction = (action: BindingActionDescriptor): void => {
    if (action.patch) updateBindingMutation.mutate({ id: binding.id, patch: action.patch });
    else deleteBindingMutation.mutate(binding.id);
  };

  return (
    <div
      className={
        isDetail
          ? "flex flex-col divide-y divide-border/60 text-foreground"
          : "flex min-h-[9.5rem] flex-col justify-between gap-2.5 rounded-lg border border-border bg-card p-3.5 text-foreground shadow-[var(--shadow-card)] transition-colors duration-[var(--duration-fast)] ease-[var(--ease-smooth-out)] hover:border-foreground/25"
      }
      key={binding.id}
    >
      <ThreadBindingCardHeader
        binding={binding}
        isCompletedCalm={isCompletedCalm}
        isDetail={isDetail}
        onInvokeAction={invokeBindingAction}
        onMarkRead={(item) => updateBindingMutation.mutate({ id: item.id, patch: { unreadResult: false } })}
        onUnbind={(item) => deleteBindingMutation.mutate(item.id)}
        scopePosture={scopePosture}
      />

      <div className={isDetail ? "flex flex-col gap-3 py-4" : "flex flex-col gap-2.5"}>
        <ThreadBindingSummaryBlock
          binding={binding}
          isDetail={isDetail}
          onOpenDocument={() => navigation.openDocument(binding.documentId)}
        />

        {hasPendingApproval && binding.pendingApproval && (
          <ApprovalCard
            adeKind={binding.adeKind}
            approval={binding.pendingApproval}
            createdAt={binding.createdAt}
            onDecision={(decision, note) =>
              approveBindingMutation.mutateAsync({
                id: binding.id,
                approvalId: binding.pendingApproval?.id,
                decision,
                note,
              })
            }
            onUndo={() => undoApprovalMutation.mutateAsync(binding)}
            pending={approveBindingMutation.isPending}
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

        {isRunning && (
          <ThreadBindingSteeringPanel
            binding={binding}
            isPending={steerBindingMutation.isPending}
            onDraftChange={(value) => setSteeringDraftById((prev) => ({ ...prev, [binding.id]: value }))}
            onSend={() =>
              steerBindingMutation.mutate({ bindingId: binding.id, text: steeringDraft.trim(), mode: steeringMode })
            }
            onToggleMode={() =>
              setSteeringModeById((prev) => ({
                ...prev,
                [binding.id]: steeringMode === "queued" ? "interrupt" : "queued",
              }))
            }
            steeringDraft={steeringDraft}
            steeringMode={steeringMode}
          />
        )}
      </div>

      <ThreadBindingCardFooter
        binding={binding}
        hasPendingApproval={hasPendingApproval}
        isDetail={isDetail}
        onInvokeAction={invokeBindingAction}
        onOpenDocument={() => navigation.openDocument(binding.documentId)}
        sourceDocTitle={docMap.get(binding.documentId)?.title}
      />
    </div>
  );
}
