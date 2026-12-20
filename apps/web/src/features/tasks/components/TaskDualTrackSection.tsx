import {
  ADE_THREAD_STATUSES,
  AGENT_STEERING_MODES,
  DEFAULT_HOST_KIND,
  formatHostDisplayName,
  type AdeKind,
  type AdeThreadBinding,
  type AdeThreadStatus,
  type AgentSteeringMode,
  type BridgeSessionRecord,
  type TaskRecord,
  type UserId,
  type WorkspaceMember,
} from "@inkade/core";
import { AdeThreadChip } from "@inkade/editor/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  useCancelTaskDelegateMutation,
  useDelegateTaskMutation,
  useInkadeBridgeSessions,
  useReleaseTaskDelegateMutation,
  useSessionCapabilities,
} from "@inkade/sdk/react";
import {
  Badge,
  Button,
  Input,
  Popover,
  PopoverPopup,
  PopoverTrigger,
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
  StatusDot,
} from "@inkade/ui";
import { BotIcon, HOST_BRAND_REGISTRY, StopIcon, UnlinkIcon, UserIcon } from "@inkade/ui/icons";
import type React from "react";
import { useMemo, useState } from "react";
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

function DelegatePopoverControl({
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
  const [delegateOpen, setDelegateOpen] = useState(false);
  const [adeKind, setAdeKind] = useState<AdeKind>(DEFAULT_HOST_KIND);
  const [prompt, setPrompt] = useState("");
  const onlineHostSet = useMemo(
    () => new Set(onlineBridgeSessions.map((session) => session.adeKind)),
    [onlineBridgeSessions],
  );
  const matchingOnlineCount = activeDelegatedBinding
    ? onlineBridgeSessions.filter(
        (s) =>
          s.externalThreadId === activeDelegatedBinding.externalThreadId ||
          s.adeKind === activeDelegatedBinding.adeKind,
      ).length
    : onlineBridgeSessions.length;
  const delegateMutation = useDelegateTaskMutation({
    onSuccess: () => { inkadeNotifier.success(t("tasks.delegateStartedToast")); setDelegateOpen(false); setPrompt(""); },
    onError: (err) => inkadeNotifier.error(t("tasks.delegateActionFailed"), err),
  });
  const cancelMutation = useCancelTaskDelegateMutation({ onSuccess: () => inkadeNotifier.success(t("tasks.delegateStoppedToast")), onError: (err) => inkadeNotifier.error(t("tasks.delegateActionFailed"), err) });
  const releaseMutation = useReleaseTaskDelegateMutation({ onSuccess: () => inkadeNotifier.success(t("tasks.delegateReleasedToast")), onError: (err) => inkadeNotifier.error(t("tasks.delegateActionFailed"), err) });

  if (task.delegatedBindingId) {
    return (
      <div className="flex min-w-0 flex-wrap items-center justify-end gap-1.5">
        <BridgeOnlineIndicator count={matchingOnlineCount} />
        {activeDelegatedBinding ? (
          <AdeThreadChip binding={activeDelegatedBinding} onOpenInAde={onOpenBinding} />
        ) : (
          <Badge data-testid="task-delegated-capsule" size="sm" variant="info"><BotIcon className="size-3" /><span>{t("tasks.delegateAgentLabel")}</span></Badge>
        )}
        {!readonly ? (
          <>
            <Button data-testid="task-delegate-stop-btn" loading={cancelMutation.isPending} onClick={() => cancelMutation.mutate({ taskId: task.id, input: { revertToPriorStatus: true, expectedVersion: task.version } })} size="xs" type="button" variant="destructive">
              <StopIcon className="size-3" />
              <span>{t("tasks.delegateStopBtn")}</span>
            </Button>
            <Button aria-label={t("tasks.delegateReleaseBtn")} data-testid="task-delegate-release-btn" loading={releaseMutation.isPending} onClick={() => releaseMutation.mutate({ taskId: task.id, input: { expectedVersion: task.version } })} size="xs" title={t("tasks.delegateReleaseBtn")} type="button" variant="ghost">
              <UnlinkIcon className="size-3" />
            </Button>
          </>
        ) : null}
      </div>
    );
  }
  if (readonly) return <BridgeOnlineIndicator count={onlineBridgeSessions.length} />;

  return (
    <div className="flex items-center gap-1.5">
      <BridgeOnlineIndicator count={onlineBridgeSessions.length} />
      <Popover onOpenChange={setDelegateOpen} open={delegateOpen}>
        <PopoverTrigger render={<Button data-testid="task-delegate-start-btn" size="xs" type="button" variant="outline" />}>
          <BotIcon className="size-3.5" />
          <span>{t("tasks.delegateToAgentBtn")}</span>
        </PopoverTrigger>
        <PopoverPopup align="end" className="w-72 p-3" density="flush">
          <div className="flex flex-col gap-2">
            <span className="text-xs font-semibold text-foreground">{t("tasks.delegateToAgentBtn")}</span>
            <Select onValueChange={(v) => v && setAdeKind(v)} value={adeKind}>
              <SelectTrigger data-testid="task-delegate-host-select" size="sm">
                <SelectValue>
                  <span className="inline-flex items-center gap-1.5">
                    {onlineHostSet.has(adeKind) ? (
                      <StatusDot className="bg-emerald-500" size="xs" />
                    ) : null}
                    <span>{formatHostDisplayName(adeKind)}</span>
                  </span>
                </SelectValue>
              </SelectTrigger>
              <SelectPopup>
                {HOST_BRAND_REGISTRY.map((host) => (
                  <SelectItem key={host.canonicalKey} value={host.canonicalKey}>
                    <span className="inline-flex items-center gap-1.5">
                      {onlineHostSet.has(host.canonicalKey) ? (
                        <StatusDot className="bg-emerald-500" size="xs" />
                      ) : null}
                      <span>{formatHostDisplayName(host.canonicalKey)}</span>
                    </span>
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
            <Input data-testid="task-delegate-prompt-input" onChange={(e) => setPrompt(e.target.value)} placeholder={t("tasks.delegatePromptPlaceholder")} size="sm" value={prompt} />
            <div className="flex justify-end gap-1.5">
              <Button onClick={() => setDelegateOpen(false)} size="xs" type="button" variant="ghost">{t("common.cancel")}</Button>
              <Button data-testid="task-delegate-confirm-btn" loading={delegateMutation.isPending} onClick={() => delegateMutation.mutate({ taskId: task.id, input: { adeKind, title: task.title, ...(prompt.trim() ? { prompt: prompt.trim() } : {}), expectedVersion: task.version } })} size="xs" type="button">{t("tasks.delegateToAgentBtn")}</Button>
            </div>
          </div>
        </PopoverPopup>
      </Popover>
    </div>
  );
}

export interface TaskDualTrackSectionProps {
  readonly task: TaskRecord;
  readonly members: readonly WorkspaceMember[];
  readonly bindings: readonly AdeThreadBinding[];
  readonly readonly: boolean;
  readonly assigneeIdDraft: UserId | null;
  readonly onUpdateAssignee: (assigneeId: UserId | null) => void;
  readonly onOpenBinding?: ((binding: AdeThreadBinding) => void) | undefined;
}

export function TaskDualTrackSection({
  task,
  members,
  bindings,
  readonly,
  assigneeIdDraft,
  onUpdateAssignee,
  onOpenBinding,
}: TaskDualTrackSectionProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const sessionCapabilities = useSessionCapabilities();
  const isOperatorReadOnly = Boolean(readonly || sessionCapabilities.isOperatorReadOnly);
  const bridgeSessionsQuery = useInkadeBridgeSessions({ status: "online" });
  const onlineBridgeSessions = bridgeSessionsQuery.data ?? EMPTY_BRIDGE_SESSIONS;
  const [steeringDraft, setSteeringDraft] = useState("");
  const [steeringMode, setSteeringMode] = useState<AgentSteeringMode>("queued");
  const controls = useThreadBindingControlMutations();

  const activeDelegatedBinding = task.delegatedBindingId
    ? (bindings.find((b) => b.id === task.delegatedBindingId) ?? null)
    : null;
  const showSteeringBar =
    !isOperatorReadOnly &&
    Boolean(activeDelegatedBinding && isActiveBindingStatus(activeDelegatedBinding.status));

  return (
    <section aria-label={t("tasks.delegateSectionTitle")} className="flex flex-col gap-2 rounded-lg border border-border/70 bg-muted/20 p-2.5" data-testid="task-dual-track-section">
      <div className="flex min-w-0 flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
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
        <div className="flex min-w-0 w-full justify-end sm:w-auto sm:shrink-0">
          <DelegatePopoverControl
            activeDelegatedBinding={activeDelegatedBinding}
            onlineBridgeSessions={onlineBridgeSessions}
            onOpenBinding={onOpenBinding}
            readonly={isOperatorReadOnly}
            task={task}
          />
        </div>
      </div>
      {showSteeringBar && activeDelegatedBinding ? (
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
