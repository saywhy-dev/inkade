import {
  ADE_THREAD_STATUSES,
  AGENT_STEERING_MODES,
  type AdeThreadBinding,
  type AdeThreadStatus,
  type AgentSteeringMode,
  type BridgeSessionRecord,
  type TaskRecord,
  type UserId,
  type WorkspaceMember,
  BRIDGE_SESSION_STATUSES,
} from "@inkade/core";
import { AdeThreadChip } from "@inkade/editor/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  useCancelTaskDelegateMutation,
  useInkadeBridgeSessions,
  useReleaseTaskDelegateMutation,
  useSessionCapabilities,
} from "@inkade/client-runtime";
import { Badge, Button, StatusDot } from "@inkade/ui";
import { BotIcon, ChevronDownIcon, StopIcon, UnlinkIcon, UserIcon } from "@inkade/ui/icons";
import type React from "react";
import { useState } from "react";
import { ThreadSteeringBar } from "../../agents/ThreadSteeringBar.tsx";
import { useThreadBindingControlMutations } from "../../agents/useThreadBindingControlMutations.ts";
import { inkadeNotifier } from "../../shell/notifier.ts";
import { MemberPicker } from "../../shell/pickers/MemberPicker.tsx";

const EMPTY_BRIDGE_SESSIONS: readonly BridgeSessionRecord[] = [];

function isActiveBindingStatus(status: AdeThreadStatus): boolean {
  return status === ADE_THREAD_STATUSES.byKey.Queued || status === ADE_THREAD_STATUSES.byKey.Running || status === ADE_THREAD_STATUSES.byKey.WaitingInput;
}

function BridgeOnlineIndicator({
  count,
}: {
  readonly count: number;
}): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  if (count <= 0) return null;
  return (
    <span
      className="inline-flex shrink-0 items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-1.5 py-0.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-300"
      data-testid="task-bridge-online-indicator"
    >
      <StatusDot className="bg-emerald-500" size="xs" />
      <span>{t("tasks.delegateBridgeOnline", { count })}</span>
    </span>
  );
}

function BoundDelegateControls({
  task,
  onOpenBinding,
  activeDelegatedBinding,
  onlineBridgeSessions,
  readonly,
}: {
  readonly task: TaskRecord;
  readonly activeDelegatedBinding: AdeThreadBinding | null;
  readonly onlineBridgeSessions: readonly BridgeSessionRecord[];
  readonly readonly: boolean;
  readonly onOpenBinding?: ((binding: AdeThreadBinding) => void) | undefined;
}): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const matchingOnlineCount = activeDelegatedBinding
    ? onlineBridgeSessions.filter(
        (s) =>
          s.externalThreadId === activeDelegatedBinding.externalThreadId ||
          s.adeKind === activeDelegatedBinding.adeKind,
      ).length
    : onlineBridgeSessions.length;
  const cancelMutation = useCancelTaskDelegateMutation({ onSuccess: () => inkadeNotifier.success(t("tasks.delegateStoppedToast")), onError: (err) => inkadeNotifier.error(t("tasks.delegateActionFailed"), err) });
  const releaseMutation = useReleaseTaskDelegateMutation({ onSuccess: () => inkadeNotifier.success(t("tasks.delegateReleasedToast")), onError: (err) => inkadeNotifier.error(t("tasks.delegateActionFailed"), err) });

  if (!task.delegatedBindingId && !activeDelegatedBinding) return null;
  return (
    <div className="flex min-w-0 flex-wrap items-center justify-end gap-1.5">
      <BridgeOnlineIndicator count={matchingOnlineCount} />
      {activeDelegatedBinding ? (
        <AdeThreadChip binding={activeDelegatedBinding} onOpenInAde={onOpenBinding} />
      ) : (
        <Badge data-testid="task-delegated-capsule" size="sm" variant="info">
          <BotIcon className="size-3" />
          <span>{t("tasks.delegateAgentLabel")}</span>
        </Badge>
      )}
      {!readonly && task.delegatedBindingId ? (
        <>
          <Button
            data-testid="task-delegate-stop-btn"
            loading={cancelMutation.isPending}
            onClick={() => cancelMutation.mutate({ taskId: task.id, input: { revertToPriorStatus: true, expectedVersion: task.version } })}
            size="xs"
            type="button"
            variant="destructive"
          >
            <StopIcon className="size-3" />
            <span>{t("tasks.delegateStopBtn")}</span>
          </Button>
          <Button
            aria-label={t("tasks.delegateReleaseBtn")}
            data-testid="task-delegate-release-btn"
            loading={releaseMutation.isPending}
            onClick={() => releaseMutation.mutate({ taskId: task.id, input: { expectedVersion: task.version } })}
            size="xs"
            title={t("tasks.delegateReleaseBtn")}
            type="button"
            variant="ghost"
          >
            <UnlinkIcon className="size-3" />
          </Button>
        </>
      ) : null}
    </div>
  );
}

export interface TaskDualTrackSectionProps {
  readonly task: TaskRecord;
  readonly members: readonly WorkspaceMember[];
  readonly membersLoaded?: boolean | undefined;
  readonly bindings: readonly AdeThreadBinding[];
  readonly readonly: boolean;
  readonly assigneeIdDraft: UserId | null;
  readonly onUpdateAssignee: (assigneeId: UserId | null) => void;
  readonly onOpenBinding?: ((binding: AdeThreadBinding) => void) | undefined;
}

export function TaskDualTrackSection({
  task,
  members,
  membersLoaded = false,
  bindings,
  readonly,
  assigneeIdDraft,
  onUpdateAssignee,
  onOpenBinding,
}: TaskDualTrackSectionProps): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const sessionCapabilities = useSessionCapabilities();
  const isOperatorReadOnly = Boolean(readonly || sessionCapabilities.isOperatorReadOnly);
  const bridgeSessionsQuery = useInkadeBridgeSessions({ status: BRIDGE_SESSION_STATUSES.byKey.Online });
  const onlineBridgeSessions = bridgeSessionsQuery.data ?? EMPTY_BRIDGE_SESSIONS;
  const [steeringDraft, setSteeringDraft] = useState("");
  const [steeringMode, setSteeringMode] = useState<AgentSteeringMode>("queued");
  const [steerOpen, setSteerOpen] = useState(false);
  const controls = useThreadBindingControlMutations();

  const activeDelegatedBinding = task.delegatedBindingId
    ? (bindings.find((b) => b.id === task.delegatedBindingId) ?? null)
    : null;
  const hasBinding = Boolean(task.delegatedBindingId || activeDelegatedBinding);
  const hasExistingAssignee = Boolean(assigneeIdDraft || task.assigneeId);
  // Hide assignee only after members have definitively loaded as single-user with no existing assignee.
  const hideAssignee = membersLoaded && members.length <= 1 && !hasExistingAssignee;
  const canSteer =
    !isOperatorReadOnly &&
    Boolean(activeDelegatedBinding && isActiveBindingStatus(activeDelegatedBinding.status));

  if (hideAssignee && !hasBinding) return null;

  return (
    <section aria-label={t("tasks.delegateSectionTitle")} className="flex flex-col gap-2 rounded-lg border border-border/70 bg-muted/20 p-2.5" data-testid="task-dual-track-section">
      <div className="flex min-w-0 flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        {!hideAssignee ? (
          <div className="flex min-w-0 w-full items-center gap-1.5 sm:flex-1">
            <UserIcon className="size-3.5 shrink-0 text-muted-foreground" />
            <span className="shrink-0 text-xs font-medium text-muted-foreground">{t("tasks.assigneeLabel")}</span>
            <MemberPicker
              ariaLabel={t("tasks.assigneeLabel")}
              className="min-w-0 flex-1 text-xs"
              clearLabel={t("tasks.unassignedOption")}
              disabled={isOperatorReadOnly}
              members={members}
              onChange={onUpdateAssignee}
              placeholder={t("tasks.unassignedOption")}
              size="xs"
              testId="task-human-assignee-select"
              value={assigneeIdDraft}
            />
          </div>
        ) : null}
        {hasBinding ? (
          <div className="flex min-w-0 w-full flex-wrap items-center justify-end gap-1.5 sm:w-auto sm:shrink-0">
            <BoundDelegateControls
              activeDelegatedBinding={activeDelegatedBinding}
              onlineBridgeSessions={onlineBridgeSessions}
              onOpenBinding={onOpenBinding}
              readonly={isOperatorReadOnly}
              task={task}
            />
            {canSteer ? (
              <Button
                aria-expanded={steerOpen}
                data-testid="task-delegate-manage-toggle"
                onClick={() => setSteerOpen((prev) => !prev)}
                size="xs"
                type="button"
                variant="outline"
              >
                <span>{t("entities.delegateManageSteerToggle")}</span>
                <ChevronDownIcon className={steerOpen ? "size-3 rotate-180 transition-transform" : "size-3 transition-transform"} />
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>
      {canSteer && steerOpen && activeDelegatedBinding ? (
        <div className="border-t border-border/50 pt-1" data-testid="task-delegate-steering-bar">
          <ThreadSteeringBar
            binding={activeDelegatedBinding}
            draft={steeringDraft}
            mode={steeringMode}
            onDraftChange={setSteeringDraft}
            onSubmit={(payload) => {
              if (isOperatorReadOnly) return;
              void controls.steerBindingMutation
                .mutateAsync(payload)
                .then(() => setSteeringDraft(""))
                .catch(() => undefined);
            }}
            onToggleMode={() =>
              setSteeringMode((prev) => (prev === AGENT_STEERING_MODES.byKey.Queued ? "interrupt" : "queued"))
            }
            pending={controls.steerBindingMutation.isPending}
            showQueuePreview={false}
            showThinkingIndicator={activeDelegatedBinding.status === ADE_THREAD_STATUSES.byKey.Running}
            variant="stacked"
          />
        </div>
      ) : null}
    </section>
  );
}
