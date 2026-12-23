import {
  asThreadBindingId,
  COMMENT_STATUSES,
  type AdeThreadBinding,
  type BridgeSessionRecord,
  type EntityCommentId,
  type EntityCommentRecord,
  type TaskId,
  type TaskRecord,
  BRIDGE_SESSION_STATUSES,
  COMMENT_ANCHOR_KINDS,
  CORE_ENTITY_TYPES,
} from "@inkade/core";
import {
  AgentMentionInlineMenu,
  AgentMentionPickerTriggerButton,
  AgentMentionSelectedPill,
  useAgentMentionComposer,
} from "@inkade/editor/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  useCreateEntityCommentMutation,
  useDispatchEntityCommentMutation,
  useInkadeBridgeSessions,
  useInkadeEntityComments,
  useReopenEntityCommentMutation,
  useResolveEntityCommentMutation,
} from "@inkade/client-runtime";
import { Badge, Button, cn, Input, OptionalSelect } from "@inkade/ui";
import { BotIcon, ChatIcon, CheckCircleIcon, RotateCcwIcon } from "@inkade/ui/icons";
import type React from "react";
import { useEffect, useMemo, useRef, useState } from "react";
import { formatTimestamp } from "../../shell/dates.ts";
import { inkadeNotifier } from "../../shell/notifier.ts";
import { isImeReactKeyEvent } from "../../../lib/shortcuts.ts";

export interface TaskDetailCommentsSectionProps {
  readonly task: TaskRecord;
  readonly bindings: readonly AdeThreadBinding[];
  readonly focusedCommentId?: EntityCommentId | null | undefined;
  readonly readonly: boolean;
}

function TaskCommentRow({
  comment,
  focused,
  taskId,
  readonly,
  onResolve,
  onReopen,
  rowRef,
}: {
  readonly comment: EntityCommentRecord;
  readonly focused: boolean;
  readonly taskId: TaskId;
  readonly readonly: boolean;
  readonly onResolve: (vars: { readonly commentId: EntityCommentRecord["id"]; readonly targetType: "task"; readonly targetId: TaskId }) => void;
  readonly onReopen: (vars: { readonly commentId: EntityCommentRecord["id"]; readonly targetType: "task"; readonly targetId: TaskId }) => void;
  readonly rowRef?: React.Ref<HTMLDivElement> | undefined;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <div
      className={cn(
        "flex flex-col gap-1 rounded-lg border px-2.5 py-2 text-xs",
        focused
          ? "border-primary bg-primary/5 ring-1 ring-primary/40"
          : "border-border/50 bg-muted/20",
      )}
      data-focused-comment={focused ? "true" : undefined}
      data-testid={`task-comment-${comment.id}`}
      ref={rowRef}
    >
      <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
        <div className="flex items-center gap-1.5">
          <span className="font-medium text-foreground">{comment.authorName}</span>
          <span>{formatTimestamp(comment.createdAt, { variant: "local-short" })}</span>
          {comment.bindingId ? <Badge size="sm" variant="info"><BotIcon className="size-2.5" /></Badge> : null}
        </div>
        {!readonly ? (
          <Button aria-label={comment.status === COMMENT_STATUSES.byKey.Resolved ? t("common.restore") : t("common.done")} onClick={() => (comment.status === COMMENT_STATUSES.byKey.Resolved ? onReopen : onResolve)({ commentId: comment.id, targetType: "task", targetId: taskId })} size="icon-xs" type="button" variant="ghost">
            {comment.status === COMMENT_STATUSES.byKey.Resolved ? <RotateCcwIcon className="size-3" /> : <CheckCircleIcon className="size-3 text-emerald-600" />}
          </Button>
        ) : null}
      </div>
      <p className="whitespace-pre-wrap text-foreground">{comment.bodyMarkdown}</p>
    </div>
  );
}

const EMPTY_BRIDGE_SESSIONS: readonly BridgeSessionRecord[] = [];

export function TaskDetailCommentsSection({
  task,
  bindings,
  focusedCommentId = null,
  readonly,
}: TaskDetailCommentsSectionProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const commentsQuery = useInkadeEntityComments({ targetType: CORE_ENTITY_TYPES.byKey.Task, targetId: task.id });
  const bridgeSessionsQuery = useInkadeBridgeSessions(
    { status: BRIDGE_SESSION_STATUSES.byKey.Online },
    { enabled: !readonly },
  );
  const createComment = useCreateEntityCommentMutation({ onError: (err) => inkadeNotifier.error(t("document.commentFailed"), err) });
  const dispatchComment = useDispatchEntityCommentMutation({ onSuccess: () => inkadeNotifier.success(t("document.sentToAgentBound")), onError: (err) => inkadeNotifier.error(t("document.sentToAgentFailed"), err) });
  const resolveComment = useResolveEntityCommentMutation({ onError: (err) => inkadeNotifier.error(t("document.actionFailed"), err) });
  const reopenComment = useReopenEntityCommentMutation({ onError: (err) => inkadeNotifier.error(t("document.actionFailed"), err) });
  const [draft, setDraft] = useState("");
  const focusedRowRef = useRef<HTMLDivElement | null>(null);
  const onlineBridgeSessions = bridgeSessionsQuery.data ?? EMPTY_BRIDGE_SESSIONS;

  const {
    mentionCandidates,
    filteredMentionCandidates,
    selectedMentionBindingId,
    setSelectedMentionBindingId,
    selectedMentionCandidate,
    structuredPayload,
    mentionPickerOpen,
    setMentionPickerOpen,
    showMentionMenu,
    hasAgentSurface,
    handleSelectMentionCandidate,
    clearMentionSelection,
  } = useAgentMentionComposer({
    draft,
    onDraftChange: setDraft,
    bindings,
    onlineBridgeSessions,
  });

  const bindingOptions = useMemo(
    () => mentionCandidates.map((c) => ({ value: c.bindingId, label: `@${c.adeKind} · ${c.label}` })),
    [mentionCandidates],
  );
  const comments = useMemo(() => (commentsQuery.data ?? []).filter((c) => c.deletedAt === null), [commentsQuery.data]);
  const hasFocusedComment = focusedCommentId !== null && comments.some((c) => c.id === focusedCommentId);
  const focusedCommentMissing =
    focusedCommentId !== null && !commentsQuery.isPending && !commentsQuery.isError && !hasFocusedComment;

  useEffect(() => {
    if (hasFocusedComment) {
      focusedRowRef.current?.scrollIntoView({ block: "nearest" });
    }
  }, [hasFocusedComment, focusedCommentId]);

  const handleSubmit = async (event: React.FormEvent): Promise<void> => {
    event.preventDefault();
    const trimmed = structuredPayload.bodyMarkdown.trim();
    if (!trimmed) return;
    const bindingId = structuredPayload.mentionBindingId ?? null;
    try {
      const created = await createComment.mutateAsync({ targetType: CORE_ENTITY_TYPES.byKey.Task, targetId: task.id, anchorKind: COMMENT_ANCHOR_KINDS.byKey.Entity, bodyMarkdown: trimmed, bindingId });
      setDraft("");
      clearMentionSelection();
      if (bindingId) await dispatchComment.mutateAsync({ commentId: created.id, targetType: CORE_ENTITY_TYPES.byKey.Task, targetId: task.id, input: { bindingId, bodyMarkdown: trimmed } });
    } catch { /* handled by mutation onError */ }
  };

  const commentPlaceholder = hasAgentSurface
    ? t("tasks.commentPlaceholder")
    : (t as unknown as (key: string) => string)("tasks.commentNeutralPlaceholder");

  return (
    <div className="flex flex-col gap-2 border-t border-border/60 pt-3" data-testid="task-comments-section">
      <div className="flex items-center gap-1.5 text-xs font-medium text-foreground">
        <ChatIcon className="size-3.5 text-muted-foreground" />
        <span>{t("tasks.commentsTitle")}</span>
        <span className="font-mono text-[11px] text-muted-foreground tabular-nums">{comments.length}</span>
      </div>
      {focusedCommentMissing ? (
        <p
          className="rounded-md border border-warning-border bg-warning-subtle px-2.5 py-1.5 text-xs text-warning-text"
          data-testid="task-comment-missing-notice"
          role="status"
        >
          {t("tasks.commentNotFoundNotice")}
        </p>
      ) : null}
      {comments.length > 0 ? (
        <div className="flex flex-col gap-1.5">
          {comments.map((c) => (
            <TaskCommentRow
              comment={c}
              focused={c.id === focusedCommentId}
              key={c.id}
              onReopen={reopenComment.mutate}
              onResolve={resolveComment.mutate}
              readonly={readonly}
              rowRef={c.id === focusedCommentId ? focusedRowRef : undefined}
              taskId={task.id}
            />
          ))}
        </div>
      ) : null}
      {!readonly ? (
        <form className="flex flex-col gap-1.5" onSubmit={(e) => void handleSubmit(e)}>
          <div className="flex items-center gap-1.5">
            <Input
              aria-label={commentPlaceholder}
              className="min-w-0 flex-1"
              data-testid="task-comment-input"
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && isImeReactKeyEvent(e)) e.preventDefault();
              }}
              placeholder={commentPlaceholder}
              size="sm"
              value={draft}
            />
            {mentionCandidates.length > 0 ? (
              <AgentMentionPickerTriggerButton
                onToggle={() => setMentionPickerOpen((prev) => !prev)}
                open={mentionPickerOpen}
                testId="task-comment-mention-trigger"
              />
            ) : null}
            <Button data-testid="task-comment-submit-btn" disabled={!draft.trim()} loading={createComment.isPending || dispatchComment.isPending} size="sm" type="submit" variant="secondary">{t("tasks.commentSubmitBtn")}</Button>
          </div>
          {showMentionMenu ? (
            <AgentMentionInlineMenu
              candidates={filteredMentionCandidates}
              onSelectCandidate={handleSelectMentionCandidate}
            />
          ) : null}
          {selectedMentionCandidate ? (
            <AgentMentionSelectedPill
              candidate={selectedMentionCandidate}
              onClear={clearMentionSelection}
            />
          ) : null}
          {bindingOptions.length > 0 ? (
            <OptionalSelect
              ariaLabel={t("tasks.commentMentionAgentLabel")}
              className="h-7 text-xs"
              emptyLabel={t("tasks.commentNoAgentOption")}
              onValueChange={(next) => setSelectedMentionBindingId(next ? asThreadBindingId(next) : null)}
              options={bindingOptions}
              placeholder={t("tasks.commentMentionAgentLabel")}
              size="sm"
              testId="task-comment-mention-select"
              value={selectedMentionBindingId}
            />
          ) : null}
        </form>
      ) : null}
    </div>
  );
}
