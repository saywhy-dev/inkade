"use client";

import type {
  AdeThreadBinding,
  BridgeSessionId,
  BridgeSessionRecord,
  CommentColor,
  EntityCommentId,
  EntityCommentRecord,
  ThreadBindingId,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Badge, Button, Checkbox, cn, GridDisclosure } from "@inkade/ui";
import {
  ChatPlusIcon,
  CheckCircleIcon,
  CheckIcon,
  CheckSquareIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CloseIcon,
  PencilIcon,
  RotateCcwIcon,
  SparklesIcon,
  TrashIcon,
} from "@inkade/ui/icons";
import type React from "react";
import type { StructuredCommentMentionOutput } from "./agent-mention.ts";
import {
  COMMENT_COLOR_SPECS,
  getCommentColorSpec,
} from "./marginalia-colors.ts";
import {
  formatThreadReceiptInfo,
  isLegacyArtifactBoilerplateComment,
  resolveCommentBinding,
  type MarginaliaDeliveryReceipt,
} from "./marginalia-helpers.ts";
import type { LinkedCommentTaskSummary } from "./marginalia-overlay-props.ts";
import {
  getMarginaliaSlots,
  type MarginaliaComposerSlotProps,
  type MarginaliaRichTextSlotProps,
} from "./marginalia-slots.tsx";
import {
  EntityCommentReplyThread,
  MarginaliaReplyComposer,
} from "./MarginaliaReplyComposer.tsx";

export interface MarginaliaCommentCardItem {
  readonly comment: EntityCommentRecord;
  readonly replies: readonly EntityCommentRecord[];
  readonly bindings: readonly AdeThreadBinding[];
  readonly onlineBridgeSessions: readonly BridgeSessionRecord[];
  readonly deliveryReceipt?: MarginaliaDeliveryReceipt | undefined;
  readonly linkedTasks?: readonly LinkedCommentTaskSummary[] | undefined;
}

export interface MarginaliaCommentCardState {
  readonly isActive: boolean;
  readonly isHovered?: boolean | undefined;
  readonly isDimmed?: boolean | undefined;
  readonly isDrifted?: boolean | undefined;
  readonly selectable?: boolean | undefined;
  readonly isSelected?: boolean | undefined;
  readonly isEditing: boolean;
  readonly isExpanded: boolean;
  readonly isSending: boolean;
  readonly isReplying: boolean;
  readonly bodyDraft: string;
  readonly replyDraft: string;
  readonly sessionPickerOpen: boolean;
  readonly readOnly: boolean;
  readonly canAddComment: boolean;
  readonly canSendToAgent: boolean;
}

export interface MarginaliaCommentCardActions {
  readonly onToggleSelected?: ((commentId: EntityCommentId) => void) | undefined;
  readonly onSelectComment?: ((commentId: EntityCommentId) => void) | undefined;
  readonly onToggleExpand?: (() => void) | undefined;
  readonly onHoverChange?: ((hovered: boolean) => void) | undefined;
  readonly onToggleEdit: () => void;
  readonly onBodyDraftChange: (next: string) => void;
  readonly onCancelEdit: () => void;
  readonly onSaveEdit: () => void;
  readonly onUpdateComment?: ((
    commentId: EntityCommentId,
    patch: { readonly color?: CommentColor; readonly bodyMarkdown?: string },
  ) => void | Promise<unknown>) | undefined;
  readonly onDeleteComment?: ((commentId: EntityCommentId) => void) | undefined;
  readonly onResolveComment?: ((commentId: EntityCommentId) => void) | undefined;
  readonly onReopenComment?: ((commentId: EntityCommentId) => void) | undefined;
  readonly onAskFromComment?: ((comment: EntityCommentRecord) => void) | undefined;
  readonly onConvertToTask?: ((comment: EntityCommentRecord) => void | Promise<unknown>) | undefined;
  readonly onToggleLinkedTask?: ((taskId: string, nextChecked: boolean) => void | Promise<unknown>) | undefined;
  readonly onReplyDraftChange: (next: string) => void;
  readonly onSubmitReply: (structured: StructuredCommentMentionOutput) => Promise<void>;
  readonly shouldSubmitOnKeyDown?: ((event: React.KeyboardEvent) => boolean) | undefined;
  readonly onSessionPickerOpenChange: (open: boolean) => void;
  readonly onDispatchToAgent: (options?: {
    readonly bridgeSessionId?: BridgeSessionId | null | undefined;
    readonly bindingId?: ThreadBindingId | null | undefined;
    readonly mentionBindingId?: ThreadBindingId | null | undefined;
  }) => Promise<void>;
}

export interface MarginaliaCommentCardSlots {
  readonly RichTextSlot?: React.ComponentType<MarginaliaRichTextSlotProps> | undefined;
  readonly ComposerSlot?: React.ComponentType<MarginaliaComposerSlotProps> | undefined;
}

export interface MarginaliaHighlightCardProps {
  readonly item: MarginaliaCommentCardItem;
  readonly state: MarginaliaCommentCardState;
  readonly actions: MarginaliaCommentCardActions;
  readonly slots?: MarginaliaCommentCardSlots | undefined;
  readonly surface?: "standalone" | "embedded" | undefined;
  readonly style?: React.CSSProperties | undefined;
  readonly cardRef?: ((node: HTMLDivElement | null) => void) | undefined;
}

function CommentCardHeader({
  comment,
  state,
  actions,
  isResolved,
  isBodyExpanded,
}: {
  readonly comment: EntityCommentRecord;
  readonly state: MarginaliaCommentCardState;
  readonly actions: MarginaliaCommentCardActions;
  readonly isResolved: boolean;
  readonly isBodyExpanded: boolean;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const colorSpec = getCommentColorSpec(comment.color);
  const quote = comment.anchor?.quote ?? "";
  const quoteLabel = comment.anchorKind === "entity" && !quote ? t("document.discussionsTitle") : quote;

  const floatingActionsVisible = isBodyExpanded || state.isActive || state.isHovered;
  const hasActions =
    !state.readOnly &&
    Boolean(
      (!isResolved && actions.onResolveComment) ||
        (isResolved && actions.onReopenComment) ||
        actions.onUpdateComment ||
        actions.onAskFromComment ||
        actions.onConvertToTask ||
        actions.onDeleteComment,
    );

  return (
    <div className="mb-1 flex flex-col gap-1">
      <div className="flex items-center justify-between gap-1.5">
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          {state.selectable && !state.readOnly && !isResolved && (
            <Checkbox aria-label={t("reader.selectHighlightForBatchAria")} checked={Boolean(state.isSelected)} data-testid={`marginalia-select-${comment.id}`} onCheckedChange={() => actions.onToggleSelected?.(comment.id)} />
          )}
          <button aria-expanded={isBodyExpanded} className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-left" onClick={() => { actions.onSelectComment?.(comment.id); actions.onToggleExpand?.(); }} title={comment.anchorKind === "entity" ? quoteLabel : t("reader.jumpToHighlight")} type="button">
            <span aria-hidden="true" className={cn("size-2 shrink-0 rounded-full", colorSpec.dotClass)} />
            <span className="min-w-0 flex-1 truncate font-medium text-muted-foreground">{quoteLabel}</span>
          </button>
        </div>
        {(state.isDrifted || isResolved) && (
          <div className="flex shrink-0 items-center gap-1">
            {state.isDrifted && <Badge size="sm" variant="warning">{t("reader.anchorDriftedBadge")}</Badge>}
            {isResolved && <Badge size="sm" variant="secondary">{t("reader.commentResolvedBadge")}</Badge>}
          </div>
        )}
      </div>
      {hasActions && (
        <div
          className={cn(
            "flex flex-wrap items-center justify-end gap-0.5 transition-opacity duration-[var(--duration-quick)]",
            floatingActionsVisible
              ? "flex opacity-100"
              : "flex opacity-100 md:hidden md:opacity-0 md:group-hover/mcard:flex md:group-hover/mcard:opacity-100 md:group-focus-within/mcard:flex md:group-focus-within/mcard:opacity-100",
          )}
          data-slot="marginalia-card-actions"
        >
          {!isResolved && actions.onResolveComment && (
            <Button aria-label={t("reader.resolveThread")} onClick={() => actions.onResolveComment?.(comment.id)} size="icon-sm" title={t("reader.resolveThread")} variant="ghost"><CheckCircleIcon className="size-4" /></Button>
          )}
          {isResolved && actions.onReopenComment && (
            <Button aria-label={t("reader.reopenThread")} onClick={() => actions.onReopenComment?.(comment.id)} size="icon-sm" title={t("reader.reopenThread")} variant="ghost"><RotateCcwIcon className="size-4" /></Button>
          )}
          {actions.onUpdateComment && (
            <Button aria-label={t("reader.editNote")} onClick={actions.onToggleEdit} size="icon-sm" variant="ghost"><PencilIcon className="size-4" /></Button>
          )}
          {actions.onAskFromComment && (
            <Button aria-label={t("reader.askAgent")} onClick={() => actions.onAskFromComment?.(comment)} size="icon-sm" variant="ghost"><SparklesIcon className="size-4" /></Button>
          )}
          {actions.onConvertToTask && (
            <Button aria-label={t("document.convertToTask")} data-testid={`marginalia-convert-task-${comment.id}`} onClick={() => void actions.onConvertToTask?.(comment)} size="icon-sm" title={t("document.convertToTask")} variant="ghost"><CheckSquareIcon className="size-4" /></Button>
          )}
          {actions.onDeleteComment && (
            <Button aria-label={t("reader.deleteHighlight")} onClick={() => actions.onDeleteComment?.(comment.id)} size="icon-sm" variant="ghost"><TrashIcon className="size-4 text-muted-foreground hover:text-destructive-text" /></Button>
          )}
        </div>
      )}
    </div>
  );
}

function CommentCompactPreview({
  comment,
  replies,
  boundThread,
  showBodyText,
  onActivate,
}: {
  readonly comment: EntityCommentRecord;
  readonly replies: readonly EntityCommentRecord[];
  readonly boundThread: AdeThreadBinding | null;
  readonly showBodyText: boolean;
  readonly onActivate: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const latestReply = replies[replies.length - 1];
  const previewText = showBodyText ? comment.bodyMarkdown : latestReply?.bodyMarkdown ?? "";

  return (
    <button aria-label={t("reader.collapseResolved")} className="flex w-full min-w-0 cursor-pointer flex-col gap-1 text-left" onClick={onActivate} type="button">
      {previewText ? <p className="line-clamp-2 text-xs leading-snug text-foreground">{previewText}</p> : null}
      <div className="flex items-center justify-between gap-1.5 text-[11px] text-muted-foreground">
        <span className="inline-flex min-w-0 items-center gap-1.5 truncate">
          {replies.length > 0 ? <span>{t("reader.commentCountLabel", { count: replies.length })}</span> : null}
          {boundThread ? <span className="max-w-[70%] truncate rounded bg-muted px-1 py-px text-[10px] text-foreground/80">{boundThread.title || boundThread.adeKind}</span> : null}
        </span>
        <ChevronRightIcon className="size-3 shrink-0 text-muted-foreground" />
      </div>
    </button>
  );
}

function CommentNoteBody({
  comment,
  state,
  actions,
  slots,
  showBodyText,
  hasReplies,
}: {
  readonly comment: EntityCommentRecord;
  readonly state: MarginaliaCommentCardState;
  readonly actions: MarginaliaCommentCardActions;
  readonly slots?: MarginaliaCommentCardSlots | undefined;
  readonly showBodyText: boolean;
  readonly hasReplies: boolean;
}): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const runtimeSlots = getMarginaliaSlots();
  const MarkdownView = slots?.RichTextSlot ?? runtimeSlots.RichText;
  const MarkdownComposer = slots?.ComposerSlot ?? runtimeSlots.MarkdownComposer;

  if (state.isEditing) {
    return (
      <div className="flex flex-col gap-1.5">
        {actions.onUpdateComment && (
          <div className="flex items-center gap-1">
            {COMMENT_COLOR_SPECS.map((spec) => (
              <button
                aria-label={t(spec.i18nKey)}
                className={cn("size-4 cursor-pointer rounded-full border", spec.dotClass, comment.color === spec.color && "ring-2 ring-foreground/50 ring-offset-1")}
                key={spec.color}
                onClick={() => {
                  void actions.onUpdateComment?.(comment.id, { color: spec.color });
                }}
                type="button"
              />
            ))}
          </div>
        )}
        <MarkdownComposer
          ariaLabel={t("reader.notePlaceholder")}
          autoFocus
          minRows={2}
          onCancel={actions.onCancelEdit}
          onChange={actions.onBodyDraftChange}
          onSubmit={actions.onSaveEdit}
          placeholder={t("reader.notePlaceholder")}
          preset="inline"
          value={state.bodyDraft}
          variant="borderless"
        />
        <div className="flex justify-end gap-1">
          <Button onClick={actions.onCancelEdit} size="xs" variant="ghost"><CloseIcon />{t("common.cancel")}</Button>
          <Button onClick={actions.onSaveEdit} size="xs" variant="default"><CheckIcon className="size-3" />{t("reader.saveNote")}</Button>
        </div>
      </div>
    );
  }
  if (showBodyText) {
    return <MarkdownView className="text-foreground" compact markdown={comment.bodyMarkdown} />;
  }
  if (!state.readOnly && actions.onUpdateComment && !hasReplies) {
    return (
      <button className="inline-flex cursor-pointer items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground" onClick={actions.onToggleEdit} type="button">
        <ChatPlusIcon className="size-3" />{t("reader.addNote")}
      </button>
    );
  }
  return null;
}

function CommentLinkedTasksRow({
  commentId,
  linkedTasks,
  readOnly,
  onToggleLinkedTask,
}: {
  readonly commentId: EntityCommentId;
  readonly linkedTasks: readonly LinkedCommentTaskSummary[];
  readonly readOnly: boolean;
  readonly onToggleLinkedTask?: ((taskId: string, nextChecked: boolean) => void | Promise<unknown>) | undefined;
}): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  if (linkedTasks.length === 0) return null;
  return (
    <div className="mt-1.5 flex flex-col gap-1 border-t border-border/50 pt-1.5" data-testid={`marginalia-linked-tasks-${commentId}`}>
      <div className="flex items-center gap-1 text-[10px] font-medium text-muted-foreground">
        <CheckSquareIcon className="size-3 shrink-0 text-primary" />
        <span>{t("document.linkedTasksCount", { count: linkedTasks.length })}</span>
      </div>
      {linkedTasks.map((task) => {
        const labelTitle = task.title || t("common.untitled");
        return (
          <label className="flex min-w-0 cursor-pointer items-center gap-1.5 text-[11px] leading-snug text-foreground" key={task.id}>
            <Checkbox aria-label={t("tasks.toggleTaskAria", { title: labelTitle })} checked={task.completed} data-testid={`marginalia-linked-task-checkbox-${task.id}`} disabled={readOnly || !onToggleLinkedTask} onCheckedChange={(checked) => void onToggleLinkedTask?.(task.id, Boolean(checked))} />
            <span className={cn("min-w-0 truncate", task.completed && "line-through text-muted-foreground")}>{labelTitle}</span>
          </label>
        );
      })}
    </div>
  );
}

export function MarginaliaHighlightCard({
  item, state, actions, slots, surface = "standalone", style, cardRef,
}: MarginaliaHighlightCardProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { comment, replies, bindings, onlineBridgeSessions, deliveryReceipt, linkedTasks = [] } = item;
  const isResolved = comment.status === "resolved";
  const boundThread = resolveCommentBinding(comment, bindings);
  const receiptSummary = formatThreadReceiptInfo({ comment, replies, receipt: deliveryReceipt, bindings });
  const cardKey = `comment:${comment.id}`;
  const showBodyText = Boolean(comment.bodyMarkdown && !isLegacyArtifactBoilerplateComment(comment));
  const isBodyExpanded = state.isExpanded || state.isEditing;
  const isEmbedded = surface === "embedded";

  return (
    <div
      className={cn(
        "group/mcard min-w-0 max-w-full text-xs text-card-foreground [overflow-wrap:anywhere]",
        isEmbedded
          ? "rounded-[var(--nest-radius,var(--radius-control))] border-0 bg-transparent p-1.5 shadow-none transition-[opacity,background-color]"
          : "rounded-lg border border-border/80 bg-card p-2.5 transition-[opacity,border-color,box-shadow]",
        isResolved && "opacity-80",
        state.isDimmed && !state.isActive && !state.isHovered && "opacity-55",
        !isEmbedded && state.isHovered && !state.isActive && "border-primary/45",
        !isEmbedded && state.isActive && "border-primary/65 shadow-sm",
        isEmbedded && state.isHovered && !state.isActive && "bg-muted/35",
        isEmbedded && state.isActive && "bg-primary/[0.04]",
        style ? "absolute right-0 left-0" : "relative",
      )}
      data-comment-status={comment.status}
      data-inkade-surface={surface}
      data-marginalia-card-key={style ? cardKey : undefined}
      data-marginalia-comment-id={comment.id}
      data-marginalia-editing={state.isEditing ? "true" : undefined}
      onMouseEnter={() => actions.onHoverChange?.(true)}
      onMouseLeave={() => actions.onHoverChange?.(false)}
      ref={style ? cardRef : undefined}
      style={style}
    >
      <CommentCardHeader actions={actions} comment={comment} isBodyExpanded={isBodyExpanded} isResolved={isResolved} state={state} />
      {!isBodyExpanded ? (
        <CommentCompactPreview
          boundThread={boundThread}
          comment={comment}
          onActivate={() => { actions.onSelectComment?.(comment.id); actions.onToggleExpand?.(); }}
          replies={replies}
          showBodyText={showBodyText}
        />
      ) : null}
      <GridDisclosure duration="quick" open={isBodyExpanded}>
        <div className="flex flex-col gap-1.5">
          {!state.isEditing && (actions.onToggleExpand || (!state.readOnly && actions.onConvertToTask)) ? (
            <div className="flex items-center justify-between gap-2">
              {!state.readOnly && actions.onConvertToTask ? (
                <button className="inline-flex cursor-pointer items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground" data-testid={`marginalia-footer-convert-task-${comment.id}`} onClick={() => void actions.onConvertToTask?.(comment)} type="button">
                  <CheckSquareIcon className="size-4" />{t("document.convertToTask")}
                </button>
              ) : <span />}
              {actions.onToggleExpand ? (
                <button className="inline-flex cursor-pointer items-center gap-0.5 text-[11px] text-muted-foreground hover:text-foreground" onClick={actions.onToggleExpand} type="button">
                  <ChevronDownIcon className="size-3" />{t("reader.expandResolved")}
                </button>
              ) : null}
            </div>
          ) : null}
          <CommentNoteBody actions={actions} comment={comment} hasReplies={replies.length > 0} showBodyText={showBodyText} slots={slots} state={state} />
          <EntityCommentReplyThread RichTextSlot={slots?.RichTextSlot} replies={replies} />
          {!state.readOnly && (state.canAddComment || state.canSendToAgent) && (
            <MarginaliaReplyComposer bindings={bindings} boundThread={boundThread} canAddComment={state.canAddComment} canSendToAgent={state.canSendToAgent} commentId={comment.id} ComposerSlot={slots?.ComposerSlot} isReplying={state.isReplying} isSending={state.isSending} onDispatchToAgent={actions.onDispatchToAgent} onReplyDraftChange={actions.onReplyDraftChange} onSessionPickerOpenChange={actions.onSessionPickerOpenChange} onSubmitReply={actions.onSubmitReply} onlineBridgeSessions={onlineBridgeSessions} receiptSummary={receiptSummary} replyDraft={state.replyDraft} sessionPickerOpen={state.sessionPickerOpen} shouldSubmitOnKeyDown={actions.shouldSubmitOnKeyDown} />
          )}
        </div>
      </GridDisclosure>
      <CommentLinkedTasksRow commentId={comment.id} linkedTasks={linkedTasks} onToggleLinkedTask={actions.onToggleLinkedTask} readOnly={state.readOnly} />
    </div>
  );
}
