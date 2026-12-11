"use client";

import {
  HIGHLIGHT_COLOR_SPEC_MAP,
  HIGHLIGHT_COLOR_SPECS,
  type AdeThreadBinding,
  type BridgeSessionId,
  type BridgeSessionRecord,
  type DocumentHighlight,
  type HighlightColor,
  type HighlightComment,
  type HighlightId,
  type ThreadBindingId,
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
import {
  formatThreadReceiptInfo,
  isLegacyArtifactBoilerplateNote,
  resolveHighlightBinding,
  type MarginaliaDeliveryReceipt,
} from "./marginalia-helpers.ts";
import type { LinkedHighlightTaskSummary } from "./marginalia-overlay-props.ts";
import {
  getMarginaliaSlots,
  type MarginaliaComposerSlotProps,
  type MarginaliaRichTextSlotProps,
} from "./marginalia-slots.tsx";
import {
  HighlightCommentThread,
  MarginaliaReplyComposer,
} from "./MarginaliaReplyComposer.tsx";

export interface MarginaliaHighlightCardItem {
  readonly highlight: DocumentHighlight;
  readonly comments: readonly HighlightComment[];
  readonly bindings: readonly AdeThreadBinding[];
  readonly onlineBridgeSessions: readonly BridgeSessionRecord[];
  readonly deliveryReceipt?: MarginaliaDeliveryReceipt | undefined;
  readonly linkedTasks?: readonly LinkedHighlightTaskSummary[] | undefined;
}

export interface MarginaliaHighlightCardState {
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
  readonly noteDraft: string;
  readonly replyDraft: string;
  readonly sessionPickerOpen: boolean;
  readonly readOnly: boolean;
  readonly canAddComment: boolean;
  readonly canSendToAgent: boolean;
}

export interface MarginaliaHighlightCardActions {
  readonly onToggleSelected?: ((highlightId: HighlightId) => void) | undefined;
  readonly onSelectHighlight?: ((highlightId: HighlightId) => void) | undefined;
  readonly onToggleExpand?: (() => void) | undefined;
  readonly onHoverChange?: ((hovered: boolean) => void) | undefined;
  readonly onToggleEdit: () => void;
  readonly onNoteDraftChange: (next: string) => void;
  readonly onCancelEdit: () => void;
  readonly onSaveEdit: () => void;
  readonly onUpdateHighlight?: ((
    highlightId: HighlightId,
    patch: { readonly color?: HighlightColor; readonly noteMarkdown?: string },
  ) => void) | undefined;
  readonly onDeleteHighlight?: ((highlightId: HighlightId) => void) | undefined;
  readonly onResolveHighlight?: ((highlightId: HighlightId) => void) | undefined;
  readonly onReopenHighlight?: ((highlightId: HighlightId) => void) | undefined;
  readonly onAskFromHighlight?: ((highlight: DocumentHighlight) => void) | undefined;
  readonly onConvertToTask?: ((highlight: DocumentHighlight) => void | Promise<unknown>) | undefined;
  readonly onToggleLinkedTask?: ((taskId: string, nextChecked: boolean) => void | Promise<unknown>) | undefined;
  readonly onReplyDraftChange: (next: string) => void;
  readonly onSubmitReply: () => Promise<void>;
  readonly shouldSubmitOnKeyDown?: ((event: React.KeyboardEvent) => boolean) | undefined;
  readonly onSessionPickerOpenChange: (open: boolean) => void;
  readonly onDispatchToAgent: (options?: {
    readonly bridgeSessionId?: BridgeSessionId | null | undefined;
    readonly bindingId?: ThreadBindingId | null | undefined;
  }) => Promise<void>;
}

export interface MarginaliaHighlightCardSlots {
  readonly RichTextSlot?: React.ComponentType<MarginaliaRichTextSlotProps> | undefined;
  readonly ComposerSlot?: React.ComponentType<MarginaliaComposerSlotProps> | undefined;
}

export interface MarginaliaHighlightCardProps {
  readonly item: MarginaliaHighlightCardItem;
  readonly state: MarginaliaHighlightCardState;
  readonly actions: MarginaliaHighlightCardActions;
  readonly slots?: MarginaliaHighlightCardSlots | undefined;
  readonly style?: React.CSSProperties | undefined;
  readonly cardRef?: ((node: HTMLDivElement | null) => void) | undefined;
}

function HighlightCardHeader({
  highlight: hl,
  state,
  actions,
  isResolved,
  isBodyExpanded,
}: {
  readonly highlight: DocumentHighlight;
  readonly state: MarginaliaHighlightCardState;
  readonly actions: MarginaliaHighlightCardActions;
  readonly isResolved: boolean;
  readonly isBodyExpanded: boolean;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const colorSpec = HIGHLIGHT_COLOR_SPEC_MAP[hl.color];
  const quoteLabel = hl.anchorKind === "document" && !hl.quote ? t("document.discussionsTitle") : hl.quote;

  const floatingActionsVisible = isBodyExpanded || state.isActive || state.isHovered;
  const hasActions =
    !state.readOnly &&
    Boolean(
      (!isResolved && actions.onResolveHighlight) ||
        (isResolved && actions.onReopenHighlight) ||
        actions.onUpdateHighlight ||
        actions.onAskFromHighlight ||
        actions.onConvertToTask ||
        actions.onDeleteHighlight,
    );

  return (
    <div className="mb-1 flex items-center justify-between gap-1.5">
      <div className="flex min-w-0 flex-1 items-center gap-1.5">
        {state.selectable && !state.readOnly && !isResolved && (
          <Checkbox aria-label={t("reader.selectHighlightForBatchAria")} checked={Boolean(state.isSelected)} data-testid={`marginalia-select-${hl.id}`} onCheckedChange={() => actions.onToggleSelected?.(hl.id)} />
        )}
        <button className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-left" onClick={() => { actions.onSelectHighlight?.(hl.id); actions.onToggleExpand?.(); }} title={hl.anchorKind === "document" ? quoteLabel : t("reader.jumpToHighlight")} type="button">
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
      {hasActions && (
        <div
          className={cn(
            "absolute top-1.5 right-1.5 z-10 flex items-center gap-0.5 rounded-md bg-card/95 px-0.5 shadow-xs backdrop-blur-xs transition-opacity duration-[var(--duration-quick)]",
            floatingActionsVisible
              ? "opacity-100"
              : "opacity-100 md:pointer-events-none md:opacity-0 md:group-hover/mcard:pointer-events-auto md:group-hover/mcard:opacity-100 md:group-focus-within/mcard:pointer-events-auto md:group-focus-within/mcard:opacity-100",
          )}
        >
          {!isResolved && actions.onResolveHighlight && (
            <Button aria-label={t("reader.resolveThread")} onClick={() => actions.onResolveHighlight?.(hl.id)} size="icon-xs" title={t("reader.resolveThread")} variant="ghost"><CheckCircleIcon className="size-3" /></Button>
          )}
          {isResolved && actions.onReopenHighlight && (
            <Button aria-label={t("reader.reopenThread")} onClick={() => actions.onReopenHighlight?.(hl.id)} size="icon-xs" title={t("reader.reopenThread")} variant="ghost"><RotateCcwIcon className="size-3" /></Button>
          )}
          {actions.onUpdateHighlight && (
            <Button aria-label={t("reader.editNote")} onClick={actions.onToggleEdit} size="icon-xs" variant="ghost"><PencilIcon className="size-3" /></Button>
          )}
          {actions.onAskFromHighlight && (
            <Button aria-label={t("reader.askAgent")} onClick={() => actions.onAskFromHighlight?.(hl)} size="icon-xs" variant="ghost"><SparklesIcon className="size-3" /></Button>
          )}
          {actions.onConvertToTask && (
            <Button aria-label={t("document.convertToTask")} data-testid={`marginalia-convert-task-${hl.id}`} onClick={() => void actions.onConvertToTask?.(hl)} size="icon-xs" title={t("document.convertToTask")} variant="ghost"><CheckSquareIcon className="size-3" /></Button>
          )}
          {actions.onDeleteHighlight && (
            <Button aria-label={t("reader.deleteHighlight")} onClick={() => actions.onDeleteHighlight?.(hl.id)} size="icon-xs" variant="ghost"><TrashIcon className="size-3 text-muted-foreground hover:text-destructive-text" /></Button>
          )}
        </div>
      )}
    </div>
  );
}

function HighlightCompactPreview({
  highlight: hl,
  comments,
  boundThread,
  showNoteText,
  onActivate,
}: {
  readonly highlight: DocumentHighlight;
  readonly comments: readonly HighlightComment[];
  readonly boundThread: AdeThreadBinding | null;
  readonly showNoteText: boolean;
  readonly onActivate: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const latestComment = comments[comments.length - 1];
  const previewText = showNoteText ? hl.noteMarkdown : latestComment?.bodyMarkdown ?? "";

  return (
    <button aria-label={t("reader.collapseResolved")} className="flex w-full min-w-0 cursor-pointer flex-col gap-1 text-left" onClick={onActivate} type="button">
      {previewText ? <p className="line-clamp-2 text-xs leading-snug text-foreground">{previewText}</p> : null}
      <div className="flex items-center justify-between gap-1.5 text-[11px] text-muted-foreground">
        <span className="inline-flex min-w-0 items-center gap-1.5 truncate">
          {comments.length > 0 ? <span>{t("reader.commentCountLabel", { count: comments.length })}</span> : null}
          {boundThread ? <span className="max-w-[70%] truncate rounded bg-muted px-1 py-px text-[10px] text-foreground/80">{boundThread.title || boundThread.adeKind}</span> : null}
        </span>
        <ChevronRightIcon className="size-3 shrink-0 text-muted-foreground" />
      </div>
    </button>
  );
}

function HighlightNoteBody({
  highlight: hl,
  state,
  actions,
  slots,
  showNoteText,
  hasComments,
}: {
  readonly highlight: DocumentHighlight;
  readonly state: MarginaliaHighlightCardState;
  readonly actions: MarginaliaHighlightCardActions;
  readonly slots?: MarginaliaHighlightCardSlots | undefined;
  readonly showNoteText: boolean;
  readonly hasComments: boolean;
}): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const runtimeSlots = getMarginaliaSlots();
  const MarkdownView = slots?.RichTextSlot ?? runtimeSlots.RichText;
  const MarkdownComposer = slots?.ComposerSlot ?? runtimeSlots.MarkdownComposer;

  if (state.isEditing) {
    return (
      <div className="flex flex-col gap-1.5">
        {actions.onUpdateHighlight && (
          <div className="flex items-center gap-1">
            {HIGHLIGHT_COLOR_SPECS.map((spec) => (
              <button
                aria-label={t(spec.i18nKey)}
                className={cn("size-4 cursor-pointer rounded-full border", spec.dotClass, hl.color === spec.color && "ring-2 ring-foreground/50 ring-offset-1")}
                key={spec.color}
                onClick={() => actions.onUpdateHighlight?.(hl.id, { color: spec.color })}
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
          onChange={actions.onNoteDraftChange}
          onSubmit={actions.onSaveEdit}
          placeholder={t("reader.notePlaceholder")}
          preset="inline"
          value={state.noteDraft}
          variant="borderless"
        />
        <div className="flex justify-end gap-1">
          <Button onClick={actions.onCancelEdit} size="xs" variant="ghost"><CloseIcon className="size-3" />{t("common.cancel")}</Button>
          <Button onClick={actions.onSaveEdit} size="xs" variant="default"><CheckIcon className="size-3" />{t("reader.saveNote")}</Button>
        </div>
      </div>
    );
  }
  if (showNoteText) {
    return <MarkdownView className="text-foreground" compact markdown={hl.noteMarkdown} />;
  }
  if (!state.readOnly && actions.onUpdateHighlight && !hasComments) {
    return (
      <button className="inline-flex cursor-pointer items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground" onClick={actions.onToggleEdit} type="button">
        <ChatPlusIcon className="size-3" />{t("reader.addNote")}
      </button>
    );
  }
  return null;
}

function HighlightLinkedTasksRow({
  highlightId,
  linkedTasks,
  readOnly,
  onToggleLinkedTask,
}: {
  readonly highlightId: HighlightId;
  readonly linkedTasks: readonly LinkedHighlightTaskSummary[];
  readonly readOnly: boolean;
  readonly onToggleLinkedTask?: ((taskId: string, nextChecked: boolean) => void | Promise<unknown>) | undefined;
}): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  if (linkedTasks.length === 0) return null;
  return (
    <div className="mt-1.5 flex flex-col gap-1 border-t border-border/50 pt-1.5" data-testid={`marginalia-linked-tasks-${highlightId}`}>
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
  item, state, actions, slots, style, cardRef,
}: MarginaliaHighlightCardProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { highlight: hl, comments, bindings, onlineBridgeSessions, deliveryReceipt, linkedTasks = [] } = item;
  const isResolved = hl.status === "resolved";
  const boundThread = resolveHighlightBinding(hl, bindings);
  const receiptSummary = formatThreadReceiptInfo({ highlight: hl, comments, receipt: deliveryReceipt, bindings });
  const cardKey = `highlight:${hl.id}`;
  const showNoteText = Boolean(hl.noteMarkdown && !isLegacyArtifactBoilerplateNote(hl));
  const isBodyExpanded = state.isExpanded || state.isEditing;

  return (
    <div
      className={cn(
        "group/mcard min-w-0 max-w-full rounded-lg border border-border/80 bg-card p-2.5 text-xs text-card-foreground transition-[opacity,border-color,box-shadow] [overflow-wrap:anywhere]",
        isResolved && "opacity-80",
        state.isDimmed && !state.isActive && !state.isHovered && "opacity-55",
        state.isHovered && !state.isActive && "border-primary/45",
        state.isActive && "border-primary/65 shadow-sm",
        style ? "absolute right-0 left-0" : "relative",
      )}
      data-highlight-status={hl.status}
      data-marginalia-card-key={style ? cardKey : undefined}
      data-marginalia-highlight-id={hl.id}
      onMouseEnter={() => actions.onHoverChange?.(true)}
      onMouseLeave={() => actions.onHoverChange?.(false)}
      ref={style ? cardRef : undefined}
      style={style}
    >
      <HighlightCardHeader actions={actions} highlight={hl} isBodyExpanded={isBodyExpanded} isResolved={isResolved} state={state} />
      {!isBodyExpanded ? (
        <HighlightCompactPreview
          boundThread={boundThread}
          comments={comments}
          highlight={hl}
          onActivate={() => { actions.onSelectHighlight?.(hl.id); actions.onToggleExpand?.(); }}
          showNoteText={showNoteText}
        />
      ) : null}
      <GridDisclosure duration="quick" open={isBodyExpanded}>
        <div className="flex flex-col gap-1.5">
          {!state.isEditing && (actions.onToggleExpand || (!state.readOnly && actions.onConvertToTask)) ? (
            <div className="flex items-center justify-between gap-2">
              {!state.readOnly && actions.onConvertToTask ? (
                <button className="inline-flex cursor-pointer items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground" data-testid={`marginalia-footer-convert-task-${hl.id}`} onClick={() => void actions.onConvertToTask?.(hl)} type="button">
                  <CheckSquareIcon className="size-3" />{t("document.convertToTask")}
                </button>
              ) : <span />}
              {actions.onToggleExpand ? (
                <button className="inline-flex cursor-pointer items-center gap-0.5 text-[11px] text-muted-foreground hover:text-foreground" onClick={actions.onToggleExpand} type="button">
                  <ChevronDownIcon className="size-3" />{t("reader.expandResolved")}
                </button>
              ) : null}
            </div>
          ) : null}
          <HighlightNoteBody actions={actions} hasComments={comments.length > 0} highlight={hl} showNoteText={showNoteText} slots={slots} state={state} />
          <HighlightCommentThread comments={comments} RichTextSlot={slots?.RichTextSlot} />
          {!state.readOnly && (state.canAddComment || state.canSendToAgent) && (
            <MarginaliaReplyComposer boundThread={boundThread} canAddComment={state.canAddComment} canSendToAgent={state.canSendToAgent} ComposerSlot={slots?.ComposerSlot} highlightId={hl.id} isReplying={state.isReplying} isSending={state.isSending} onDispatchToAgent={actions.onDispatchToAgent} onReplyDraftChange={actions.onReplyDraftChange} onSessionPickerOpenChange={actions.onSessionPickerOpenChange} onSubmitReply={actions.onSubmitReply} onlineBridgeSessions={onlineBridgeSessions} receiptSummary={receiptSummary} replyDraft={state.replyDraft} sessionPickerOpen={state.sessionPickerOpen} shouldSubmitOnKeyDown={actions.shouldSubmitOnKeyDown} />
          )}
        </div>
      </GridDisclosure>
      <HighlightLinkedTasksRow highlightId={hl.id} linkedTasks={linkedTasks} onToggleLinkedTask={actions.onToggleLinkedTask} readOnly={state.readOnly} />
    </div>
  );
}
