import {
  asUserId,
  DEFAULT_HOST_KIND,
  formatHostDisplayName,
  type AdeKind,
  type AdeThreadBinding,
  type TaskRecord,
  type UserId,
  type WorkspaceMember,
} from "@inkade/core";
import { AdeThreadChip } from "@inkade/editor/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  useCancelTaskDelegateMutation,
  useDelegateTaskMutation,
  useReleaseTaskDelegateMutation,
} from "@inkade/sdk/react";
import {
  Badge,
  Button,
  Input,
  OptionalSelect,
  Popover,
  PopoverPopup,
  PopoverTrigger,
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "@inkade/ui";
import { BotIcon, HOST_BRAND_REGISTRY, StopIcon, UnlinkIcon, UserIcon } from "@inkade/ui/icons";
import type React from "react";
import { useState } from "react";
import { inkadeNotifier } from "../../shell/notifier.ts";

function DelegatePopoverControl({
  task,
  onOpenBinding,
  activeDelegatedBinding,
  readonly,
}: {
  readonly task: TaskRecord;
  readonly activeDelegatedBinding: AdeThreadBinding | null;
  readonly readonly: boolean;
  readonly onOpenBinding?: ((binding: AdeThreadBinding) => void) | undefined;
}): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const [delegateOpen, setDelegateOpen] = useState(false);
  const [adeKind, setAdeKind] = useState<AdeKind>(DEFAULT_HOST_KIND);
  const [prompt, setPrompt] = useState("");
  const delegateMutation = useDelegateTaskMutation({
    onSuccess: () => { inkadeNotifier.success(t("tasks.delegateStartedToast")); setDelegateOpen(false); setPrompt(""); },
    onError: (err) => inkadeNotifier.error(t("tasks.delegateActionFailed"), err),
  });
  const cancelMutation = useCancelTaskDelegateMutation({ onSuccess: () => inkadeNotifier.success(t("tasks.delegateStoppedToast")), onError: (err) => inkadeNotifier.error(t("tasks.delegateActionFailed"), err) });
  const releaseMutation = useReleaseTaskDelegateMutation({ onSuccess: () => inkadeNotifier.success(t("tasks.delegateReleasedToast")), onError: (err) => inkadeNotifier.error(t("tasks.delegateActionFailed"), err) });

  if (task.delegatedBindingId) {
    return (
      <div className="flex min-w-0 flex-wrap items-center justify-end gap-1.5">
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
  if (readonly) return null;

  return (
    <Popover onOpenChange={setDelegateOpen} open={delegateOpen}>
      <PopoverTrigger render={<Button data-testid="task-delegate-start-btn" size="xs" type="button" variant="outline" />}>
        <BotIcon className="size-3.5" />
        <span>{t("tasks.delegateToAgentBtn")}</span>
      </PopoverTrigger>
      <PopoverPopup align="end" className="w-72" viewportClassName="gap-2 p-3">
        <div className="flex flex-col gap-2">
          <span className="text-xs font-semibold text-foreground">{t("tasks.delegateToAgentBtn")}</span>
          <Select onValueChange={(v) => v && setAdeKind(v)} value={adeKind}>
            <SelectTrigger data-testid="task-delegate-host-select" size="sm"><SelectValue>{formatHostDisplayName(adeKind)}</SelectValue></SelectTrigger>
            <SelectPopup>{HOST_BRAND_REGISTRY.map((host) => <SelectItem key={host.canonicalKey} value={host.canonicalKey}>{formatHostDisplayName(host.canonicalKey)}</SelectItem>)}</SelectPopup>
          </Select>
          <Input data-testid="task-delegate-prompt-input" onChange={(e) => setPrompt(e.target.value)} placeholder={t("tasks.delegatePromptPlaceholder")} size="sm" value={prompt} />
          <div className="flex justify-end gap-1.5">
            <Button onClick={() => setDelegateOpen(false)} size="xs" type="button" variant="ghost">{t("common.cancel")}</Button>
            <Button data-testid="task-delegate-confirm-btn" loading={delegateMutation.isPending} onClick={() => delegateMutation.mutate({ taskId: task.id, input: { adeKind, title: task.title, ...(prompt.trim() ? { prompt: prompt.trim() } : {}), expectedVersion: task.version } })} size="xs" type="button">{t("tasks.delegateToAgentBtn")}</Button>
          </div>
        </div>
      </PopoverPopup>
    </Popover>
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
  const activeDelegatedBinding = task.delegatedBindingId ? bindings.find((b) => b.id === task.delegatedBindingId) ?? null : null;

  return (
    <section aria-label={t("tasks.delegateSectionTitle")} className="flex flex-col gap-2 rounded-lg border border-border/70 bg-muted/20 p-2.5" data-testid="task-dual-track-section">
      <div className="flex min-w-0 flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex min-w-0 w-full items-center gap-1.5 sm:flex-1">
          <UserIcon className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="shrink-0 text-xs font-medium text-muted-foreground">{t("tasks.assigneeLabel")}</span>
          <OptionalSelect
            ariaLabel={t("tasks.assigneeLabel")}
            className="h-7 min-w-0 flex-1 text-xs"
            disabled={readonly}
            emptyLabel={t("tasks.unassignedOption")}
            onValueChange={(next) => onUpdateAssignee(next ? asUserId(next) : null)}
            options={members.map((m) => ({ value: m.userId, label: m.name }))}
            placeholder={t("tasks.unassignedOption")}
            size="sm"
            testId="task-human-assignee-select"
            value={assigneeIdDraft}
          />
        </div>
        <div className="flex min-w-0 w-full justify-end sm:w-auto sm:shrink-0">
          <DelegatePopoverControl activeDelegatedBinding={activeDelegatedBinding} onOpenBinding={onOpenBinding} readonly={readonly} task={task} />
        </div>
      </div>
    </section>
  );
}
