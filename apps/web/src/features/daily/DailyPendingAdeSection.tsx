import {
  asDocumentId,
  asOutlineNodeId,
  asProjectId,
  isPlainRecord,
  resolveDocumentDisplayTitle,
  type AdeThreadBinding,
  type OutlineNodeId,
} from "@inkade/core";
import { ADE_STATUS_META } from "@inkade/editor/core";
import {
  Badge,
  Button,
  cn,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  Skeleton,
} from "@inkade/ui";
import { ChevronDownIcon } from "@inkade/ui/icons";
import type React from "react";
import { ApprovalCard } from "../agents/ApprovalCard.tsx";
import { ThreadSteeringBar } from "../agents/ThreadSteeringBar.tsx";
import { getAdeStatusLabel } from "../agents/ade-status-labels.ts";
import { useWorkspaceShellStore } from "../shell/workspace-shell-store.ts";
import type { DailyWorkspaceState } from "./useDailyWorkspace.ts";

function resolveBindingOutlineNodeId(binding: AdeThreadBinding): OutlineNodeId | null {
  if (binding.target.entityType === "outline_node") return asOutlineNodeId(binding.target.entityId);
  if (isPlainRecord(binding.anchor) && typeof binding.anchor.nodeId === "string" && binding.anchor.nodeId.trim()) {
    return asOutlineNodeId(binding.anchor.nodeId);
  }
  return null;
}

function DailyPendingAdeRow({
  binding,
  state,
}: {
  readonly binding: AdeThreadBinding;
  readonly state: DailyWorkspaceState;
}): React.ReactElement {
  const {
    t,
    navigation,
    dailyDoc,
    docsById,
    setViewMode,
    setHighlightedNodeId,
    steeringDraftById,
    setSteeringDraftById,
    steeringModeById,
    setSteeringModeById,
    approveBindingMutation,
    undoApprovalMutation,
    steerBindingMutation,
  } = state;
  const meta = ADE_STATUS_META[binding.status];
  const targetDocId = binding.target.entityType === "document" ? asDocumentId(binding.target.entityId) : null;
  const targetDoc = targetDocId ? docsById.get(targetDocId) : undefined;
  const targetNodeId = resolveBindingOutlineNodeId(binding);
  const isCurrentDaily = Boolean(targetDocId && dailyDoc && targetDocId === dailyDoc.id);
  const isRunning = binding.status === "running";
  const approval = binding.pendingApproval;
  const steeringMode = steeringModeById[binding.id] ?? "queued";

  return (
    <div className="flex flex-col gap-2 py-2 first:pt-0 last:pb-0">
      <button
        className="flex w-full cursor-pointer flex-col gap-1 text-left transition-colors hover:text-primary"
        onClick={() => {
          if (isCurrentDaily && targetNodeId) {
            setHighlightedNodeId(targetNodeId);
            setViewMode("outline");
            useWorkspaceShellStore.getState().openInspectorTab("threads");
          } else if (targetDocId) {
            navigation.openDocument(targetDocId);
            useWorkspaceShellStore.getState().openInspectorTab("threads");
          } else if (binding.target.entityType === "project") {
            navigation.openProject(asProjectId(binding.target.entityId));
          } else {
            navigation.openTasks();
          }
        }}
        title={t("daily.inspectAde")}
        type="button"
      >
        <div className="flex items-center justify-between gap-2">
          <span className="inline-flex min-w-0 items-center gap-1.5 text-xs font-medium text-foreground">
            <span className={cn("size-1.5 shrink-0 rounded-full", meta.dotClassName)} />
            <span className="truncate">
              {binding.title ||
                (targetDoc ? resolveDocumentDisplayTitle(targetDoc, t("common.untitled")) : binding.targetTitle || binding.externalThreadId)}
            </span>
          </span>
          <Badge size="sm" variant={meta.badgeVariant}>
            {getAdeStatusLabel(binding.status, t)}
          </Badge>
        </div>
        {targetDoc && (
          <span className="truncate text-[11px] text-muted-foreground">
            {resolveDocumentDisplayTitle(targetDoc, t("common.untitled"))}
          </span>
        )}
      </button>

      {approval && approval.decision == null ? (
        <ApprovalCard
          adeKind={binding.adeKind}
          approval={approval}
          createdAt={binding.createdAt}
          onDecision={(decision, note) =>
            approveBindingMutation.mutateAsync({
              bindingId: binding.id,
              approvalId: approval.id,
              decision,
              ...(note ? { note } : {}),
            })
          }
          onUndo={() => undoApprovalMutation.mutateAsync(binding)}
          pending={approveBindingMutation.isPending}
          title={binding.title}
          variant="embedded"
        />
      ) : null}

      {isRunning && (
        <ThreadSteeringBar
          binding={binding}
          draft={steeringDraftById[binding.id] ?? ""}
          mode={steeringMode}
          onDraftChange={(text) => setSteeringDraftById((prev) => ({ ...prev, [binding.id]: text }))}
          onSubmit={(payload) => steerBindingMutation.mutate(payload)}
          onToggleMode={() =>
            setSteeringModeById((prev) => ({
              ...prev,
              [binding.id]: steeringMode === "queued" ? "interrupt" : "queued",
            }))
          }
          pending={steerBindingMutation.isPending}
          showQueuePreview
          showThinkingIndicator
          variant="stacked"
        />
      )}
    </div>
  );
}

export function DailyPendingAdeSection({ state }: { readonly state: DailyWorkspaceState }): React.ReactElement {
  const { t, allBindingsQuery, pendingAdeBindings } = state;

  return (
    <Collapsible className="flex flex-col gap-1.5 py-3.5" defaultOpen>
      <CollapsibleTrigger className="group flex w-full cursor-pointer items-center justify-between text-xs font-medium text-foreground">
        <span className="inline-flex items-center gap-1">
          <ChevronDownIcon className="size-3.5 -rotate-90 text-muted-foreground transition-transform duration-[var(--duration-quick)] ease-[var(--ease-out-strong)] group-data-[panel-open]:rotate-0" />
          <span>{t("daily.focusPendingAdeLabel")}</span>
        </span>
        <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
          {pendingAdeBindings.length}
        </span>
      </CollapsibleTrigger>
      <CollapsibleContent>
        {allBindingsQuery.isPending ? (
          <div className="flex flex-col divide-y divide-border/60">
            {[0, 1].map((idx) => (
              <div className="flex flex-col gap-1.5 py-2 first:pt-0 last:pb-0" key={idx}>
                <div className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 flex-1 items-center gap-1.5">
                    <Skeleton className="size-1.5 shrink-0 rounded-full" />
                    <Skeleton className="h-3.5 w-32" />
                  </div>
                  <Skeleton className="h-4 w-14 shrink-0 rounded-full" />
                </div>
                <Skeleton className="h-3 w-24" />
              </div>
            ))}
          </div>
        ) : allBindingsQuery.isError ? (
          <div className="flex flex-col items-start gap-1.5">
            <p className="text-xs text-destructive-text">{t("daily.focusRailLoadFailed")}</p>
            <Button onClick={() => void allBindingsQuery.refetch()} size="xs" variant="outline">
              {t("common.retry")}
            </Button>
          </div>
        ) : pendingAdeBindings.length === 0 ? (
          <p className="text-xs text-muted-foreground">{t("daily.focusPendingAdeEmpty")}</p>
        ) : (
          <div className="flex flex-col divide-y divide-border/60">
            {pendingAdeBindings.slice(0, 6).map((binding) => (
              <DailyPendingAdeRow binding={binding} key={binding.id} state={state} />
            ))}
          </div>
        )}
      </CollapsibleContent>
    </Collapsible>
  );
}
