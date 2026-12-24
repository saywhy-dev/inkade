import {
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
  RichMarkdownComposer,
  type RichMarkdownComposerHandle,
} from "@inkade/editor/composer";
import {
  AgentMentionInlineMenu,
  AgentMentionPickerTriggerButton,
  AgentMentionSelectedPill,
  hasOnlineBridgeConsumer,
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
import { Badge, Button, cn } from "@inkade/ui";
import { BotIcon, ChatIcon, CheckCircleIcon, RotateCcwIcon } from "@inkade/ui/icons";
import type React from "react";
import { useEffect, useMemo, useRef, useState } from "react";
import { formatTimestamp } from "../../shell/dates.ts";
import { inkadeNotifier } from "../../shell/notifier.ts";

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
            {comment.status === COMMENT_STATUSES.byKey.Resolved ? <RotateCcwIcon className="size-3" /> : <CheckCircleIcon className="size-3 text-success-text" />}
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
  const composerRef = useRef<RichMarkdownComposerHandle | null>(null);
  const focusedRowRef = useRef<HTMLDivElement | null>(null);
  const onlineBridgeSessions = bridgeSessionsQuery.data ?? EMPTY_BRIDGE_SESSIONS;

  const {
    mentionCandidates,
    filteredMentionCandidates,
    selectedMentionCandidate,
    structuredPayload,
    mentionPickerOpen,
    setMentionPickerOpen,
    showMentionMenu,
    handleSelectMentionCandidate,
    clearMentionSelection,
  } = useAgentMentionComposer({
    draft,
    onDraftChange: setDraft,
    bindings,
    onlineBridgeSessions,
  });

  const onlineMentionCandidates = useMemo(
    () =>
      mentionCandidates.filter((candidate) =>
        hasOnlineBridgeConsumer(onlineBridgeSessions, candidate.binding),
      ),
    [mentionCandidates, onlineBridgeSessions],
  );
  const onlineFilteredMentionCandidates = useMemo(
    () =>
      filteredMentionCandidates.filter((candidate) =>
        hasOnlineBridgeConsumer(onlineBridgeSessions, candidate.binding),
      ),
    [filteredMentionCandidates, onlineBridgeSessions],
  );
  const canMentionLiveAgent = onlineMentionCandidates.length > 0;
  const comments = useMemo(() => (commentsQuery.data ?? []).filter((c) => c.deletedAt === null), [commentsQuery.data]);
  const hasFocusedComment = focusedCommentId !== null && comments.some((c) => c.id === focusedCommentId);
  const focusedCommentMissing =
    focusedCommentId !== null && !commentsQuery.isPending && !commentsQuery.isError && !hasFocusedComment;

  useEffect(() => {
    if (hasFocusedComment) {
      focusedRowRef.current?.scrollIntoView({ block: "nearest" });
    }
  }, [hasFocusedComment, focusedCommentId]);

  const submitCommentMarkdown = async (markdownOverride?: string): Promise<void> => {
    const rawCandidate =
      markdownOverride ?? composerRef.current?.flushMarkdown() ?? structuredPayload.bodyMarkdown;
    const trimmed = (
      structuredPayload.mentionBindingId ? structuredPayload.bodyMarkdown : rawCandidate
    ).trim();
    if (!trimmed) return;
    const bindingId = structuredPayload.mentionBindingId ?? null;
    try {
      const created = await createComment.mutateAsync({ targetType: CORE_ENTITY_TYPES.byKey.Task, targetId: task.id, anchorKind: COMMENT_ANCHOR_KINDS.byKey.Entity, bodyMarkdown: trimmed, bindingId });
      setDraft("");
      composerRef.current?.clear();
      clearMentionSelection();
      if (bindingId) await dispatchComment.mutateAsync({ commentId: created.id, targetType: CORE_ENTITY_TYPES.byKey.Task, targetId: task.id, input: { bindingId, bodyMarkdown: trimmed } });
    } catch { /* handled by mutation onError */ }
  };

  const handleSubmit = async (event: React.FormEvent): Promise<void> => {
    event.preventDefault();
    await submitCommentMarkdown();
  };

  const commentPlaceholder = canMentionLiveAgent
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
        <form
          className="flex flex-col gap-1.5"
          onSubmit={(e) => {
            void handleSubmit(e).catch(() => undefined);
          }}
        >
          <div className="flex items-end gap-1.5">
            <div className="min-w-0 flex-1 border-b border-border/60 px-1 py-1 transition-colors focus-within:border-[var(--border-focus)]">
              <RichMarkdownComposer
                ariaLabel={commentPlaceholder}
                maxHeightClassName="max-h-36"
                minRows={1}
                onChange={setDraft}
                onSubmit={({ markdown }) => {
                  void submitCommentMarkdown(markdown).catch(() => undefined);
                }}
                placeholder={commentPlaceholder}
                preset="inline"
                ref={composerRef}
                testId="task-comment-input"
                value={draft}
                variant="borderless"
              />
            </div>
            {canMentionLiveAgent ? (
              <AgentMentionPickerTriggerButton
                onToggle={() => setMentionPickerOpen((prev) => !prev)}
                open={mentionPickerOpen}
                testId="task-comment-mention-trigger"
              />
            ) : null}
            <Button data-testid="task-comment-submit-btn" disabled={!draft.trim()} loading={createComment.isPending || dispatchComment.isPending} size="sm" type="submit" variant="secondary">{t("tasks.commentSubmitBtn")}</Button>
          </div>
          {showMentionMenu && canMentionLiveAgent ? (
            <AgentMentionInlineMenu
              candidates={onlineFilteredMentionCandidates}
              onSelectCandidate={handleSelectMentionCandidate}
            />
          ) : null}
          {selectedMentionCandidate ? (
            <AgentMentionSelectedPill
              candidate={selectedMentionCandidate}
              onClear={clearMentionSelection}
            />
          ) : null}
        </form>
      ) : null}
    </div>
  );
}
