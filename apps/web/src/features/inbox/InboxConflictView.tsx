import {
  ADE_THREAD_STATUSES,
  AGENT_STEERING_MODES,
  CORE_ENTITY_TYPES,
  resolveDocumentDisplayTitle,
  type AdeThreadBinding,
  type AgentSteeringMode,
  type DocumentId,
  type DocumentSummary,
  type ThreadBindingId,
} from "@inkade/core";
import { ADE_STATUS_META } from "@inkade/editor/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Badge, Button, StatusDot, ThinkingIndicator } from "@inkade/ui";
import { ArrowLeftIcon, ExternalLinkIcon, GitDiffIcon, StopIcon } from "@inkade/ui/icons";
import type React from "react";
import { ConflictRadarBanner } from "../agents/ConflictRadarBanner.tsx";
import { ThreadSteeringBar } from "../agents/ThreadSteeringBar.tsx";
import { InboxDetailShell } from "./InboxDetailShell.tsx";
import {
  getConflictDocumentId,
  hasNavigableInboxEntityTarget,
  type InboxDocumentOpenOptions,
  isActiveThreadStatus,
  resolveConflictDocumentOpenOptions,
} from "./inbox-binding-helpers.ts";
import type { UnifiedInboxItem } from "./types.ts";

function InboxConflictThreadRow({
  binding,
  isReadOnly,
  draft,
  steeringMode,
  steerPending,
  cancelPending,
  cancelingBindingId,
  releasePending,
  onChangeSteeringDraft,
  onToggleSteeringMode,
  onSteer,
  onCancelBinding,
  onReleaseBinding,
}: {
  readonly binding: AdeThreadBinding;
  readonly isReadOnly: boolean;
  readonly draft: string;
  readonly steeringMode: AgentSteeringMode;
  readonly steerPending: boolean;
  readonly cancelPending: boolean;
  readonly cancelingBindingId?: ThreadBindingId | undefined;
  readonly releasePending: boolean;
  readonly onChangeSteeringDraft: (bindingId: ThreadBindingId, text: string) => void;
  readonly onToggleSteeringMode: (bindingId: ThreadBindingId, nextMode: AgentSteeringMode) => void;
  readonly onSteer: (vars: { readonly bindingId: ThreadBindingId; readonly text: string; readonly mode: AgentSteeringMode }) => void;
  readonly onCancelBinding?: ((bindingId: ThreadBindingId) => void) | undefined;
  readonly onReleaseBinding?: ((bindingId: ThreadBindingId) => void) | undefined;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const meta = ADE_STATUS_META[binding.status];
  const isRunning = binding.status === ADE_THREAD_STATUSES.byKey.Running;
  const isActive = isActiveThreadStatus(binding.status);
  const canStop = !isReadOnly && isActive && !binding.cancelRequestedAt && Boolean(onCancelBinding);
  const isCanceling = Boolean(binding.cancelRequestedAt) && isActive;
  const isStoppingThis = cancelingBindingId === binding.id;

  return (
    <div className="flex flex-col gap-2 p-3" data-conflict-binding-id={binding.id}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <StatusDot className={meta.dotClassName} size="xs" />
          <span className="truncate text-xs font-medium text-foreground">
            {binding.title || binding.externalThreadId}
          </span>
          <Badge className="uppercase" size="sm" variant="outline">
            {binding.adeKind}
          </Badge>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {isRunning && (
            <ThinkingIndicator showTimer size="sm" startedAt={binding.runningSince ?? binding.lastSyncedAt} />
          )}
          {canStop && (
            <Button
              data-testid={`inbox-conflict-stop-row-${binding.id}`}
              disabled={cancelPending || isStoppingThis}
              loading={isStoppingThis}
              onClick={() => onCancelBinding?.(binding.id)}
              size="xs"
              title={t("tasks.delegateStopBtn")}
              variant="destructive"
            >
              <StopIcon />
              <span>{t("tasks.delegateStopBtn")}</span>
            </Button>
          )}
          {!isReadOnly && isCanceling ? (
            <>
              <Badge size="sm" variant="warning">
                {t("threads.cancelRequested")}
              </Badge>
              {onReleaseBinding ? (
                <Button
                  disabled={releasePending}
                  onClick={() => onReleaseBinding(binding.id)}
                  size="xs"
                  title={t("threads.releaseThread")}
                  variant="outline"
                >
                  <span>{t("threads.releaseThread")}</span>
                </Button>
              ) : null}
            </>
          ) : null}
        </div>
      </div>

      {isRunning && !isReadOnly && (
        <ThreadSteeringBar
          binding={binding}
          draft={draft}
          mode={steeringMode}
          onDraftChange={(text) => onChangeSteeringDraft(binding.id, text)}
          onSubmit={onSteer}
          onToggleMode={() =>
            onToggleSteeringMode(binding.id, steeringMode === AGENT_STEERING_MODES.byKey.Queued ? "interrupt" : "queued")
          }
          pending={steerPending}
          showQueuePreview={false}
          showThinkingIndicator={false}
          variant="inline"
        />
      )}
    </div>
  );
}

export function InboxConflictView({
  item,
  targetDoc,
  docTitlesRecord,
  metaControls,
  isReadOnly = false,
  steeringDraftById,
  steeringModeById,
  steerPending,
  cancelPending = false,
  cancelingBindingId,
  releasePending = false,
  onBackToQueue,
  onOpenDocument,
  onOpenDocumentDiff,
  onOpenEntityTarget,
  onChangeSteeringDraft,
  onToggleSteeringMode,
  onSteer,
  onCancelBinding,
  onReleaseBinding,
}: {
  readonly item: Extract<UnifiedInboxItem, { kind: "conflict" }>;
  readonly targetDoc: DocumentSummary | undefined;
  readonly docTitlesRecord: Readonly<Record<string, string>>;
  readonly metaControls: React.ReactNode;
  readonly isReadOnly?: boolean | undefined;
  readonly steeringDraftById: Readonly<Record<ThreadBindingId, string>>;
  readonly steeringModeById: Readonly<Record<ThreadBindingId, AgentSteeringMode>>;
  readonly steerPending: boolean;
  readonly cancelPending?: boolean | undefined;
  readonly cancelingBindingId?: ThreadBindingId | undefined;
  readonly releasePending?: boolean | undefined;
  readonly onBackToQueue: () => void;
  readonly onOpenDocument: (docId: DocumentId, options?: InboxDocumentOpenOptions) => void;
  readonly onOpenDocumentDiff?: ((docId: DocumentId, options?: InboxDocumentOpenOptions) => void) | undefined;
  readonly onOpenEntityTarget?:
    | ((
        target: AdeThreadBinding["target"],
        docOptions?: InboxDocumentOpenOptions,
      ) => void)
    | undefined;
  readonly onChangeSteeringDraft: (bindingId: ThreadBindingId, text: string) => void;
  readonly onToggleSteeringMode: (bindingId: ThreadBindingId, nextMode: AgentSteeringMode) => void;
  readonly onSteer: (vars: {
    readonly bindingId: ThreadBindingId;
    readonly text: string;
    readonly mode: AgentSteeringMode;
  }) => void;
  readonly onCancelBinding?: ((bindingId: ThreadBindingId) => void) | undefined;
  readonly onReleaseBinding?: ((bindingId: ThreadBindingId) => void) | undefined;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const conflict = item.conflict;
  const conflictDocId = getConflictDocumentId(conflict);
  const conflictTitle =
    (targetDoc ? resolveDocumentDisplayTitle(targetDoc, t("common.untitled")) : null) ||
    conflict.bindings.find((b) => b.targetTitle?.trim())?.targetTitle?.trim() ||
    conflict.target.entityId;
  const stoppableBinding =
    !isReadOnly && onCancelBinding
      ? ([...conflict.bindings]
          .reverse()
          .find((b) => isActiveThreadStatus(b.status) && !b.cancelRequestedAt) ?? null)
      : null;
  const canOpenTarget =
    Boolean(conflictDocId) ||
    Boolean(onOpenEntityTarget && hasNavigableInboxEntityTarget(conflict.target));
  const targetActionLabel = conflictDocId
    ? t("reader.viewDiff")
    : conflict.target.entityType === CORE_ENTITY_TYPES.byKey.Task
      ? t("agentControl.threadsOpenTask")
      : t("agentControl.threadsOpenProject");
  const openConflictTarget = () => {
    const conflictOptions = resolveConflictDocumentOpenOptions(conflict, { reviewDiff: true });
    if (conflictDocId) {
      (onOpenDocumentDiff ?? onOpenDocument)(conflictDocId, conflictOptions);
      return;
    }
    if (onOpenEntityTarget && hasNavigableInboxEntityTarget(conflict.target)) {
      onOpenEntityTarget(conflict.target, conflictOptions);
    }
  };

  return (
    <InboxDetailShell
      headerLeft={
        <>
          <Button className="md:hidden" onClick={onBackToQueue} size="xs" variant="ghost">
            <ArrowLeftIcon />
            {t("inbox.backToQueue")}
          </Button>
          <Badge size="sm" variant="outline">
            {t("inbox.kindConflict")}
          </Badge>
          <span className="truncate text-sm font-medium text-foreground">{conflictTitle}</span>
        </>
      }
      headerRight={
        <>
          {metaControls}
          {metaControls && ((!isReadOnly && stoppableBinding) || canOpenTarget) ? (
            <span aria-hidden="true" className="mx-0.5 hidden h-3.5 w-px bg-border/70 sm:inline-block" />
          ) : null}
          {!isReadOnly && stoppableBinding && onCancelBinding ? (
            <Button
              data-testid="inbox-conflict-stop-one-btn"
              disabled={cancelPending}
              loading={cancelingBindingId === stoppableBinding.id}
              onClick={() => onCancelBinding(stoppableBinding.id)}
              size="xs"
              title={t("tasks.delegateStopBtn")}
              variant="destructive"
            >
              <StopIcon />
              <span>{t("tasks.delegateStopBtn")}</span>
            </Button>
          ) : null}
          {canOpenTarget ? (
            <Button
              data-testid="inbox-conflict-open-diff-btn"
              onClick={openConflictTarget}
              size="xs"
              title={targetActionLabel}
              variant="secondary"
            >
              {conflictDocId ? <GitDiffIcon /> : <ExternalLinkIcon />}
              <span>{targetActionLabel}</span>
            </Button>
          ) : null}
        </>
      }
    >
      <ConflictRadarBanner
        conflicts={[conflict]}
        documentTitlesById={docTitlesRecord}
        onCompare={canOpenTarget ? openConflictTarget : undefined}
        onSelectBinding={canOpenTarget ? () => openConflictTarget() : undefined}
      />

      <div className="flex flex-col gap-2">
        <h2 className="text-xs font-medium text-muted-foreground">{t("inbox.conflictThreadsHeading")}</h2>
        <div className="divide-y divide-border/70 rounded-lg border border-border bg-background">
          {conflict.bindings.map((binding) => (
            <InboxConflictThreadRow
              binding={binding}
              cancelPending={cancelPending}
              cancelingBindingId={cancelingBindingId}
              draft={steeringDraftById[binding.id] ?? ""}
              isReadOnly={isReadOnly}
              key={binding.id}
              onCancelBinding={onCancelBinding}
              onChangeSteeringDraft={onChangeSteeringDraft}
              onReleaseBinding={onReleaseBinding}
              onSteer={onSteer}
              onToggleSteeringMode={onToggleSteeringMode}
              releasePending={releasePending}
              steerPending={steerPending}
              steeringMode={steeringModeById[binding.id] ?? "queued"}
            />
          ))}
        </div>
      </div>
    </InboxDetailShell>
  );
}
