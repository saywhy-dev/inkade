"use client";

import type {
  AdeThreadBinding,
  BridgeSessionId,
  BridgeSessionRecord,
  DocumentHighlight,
  HighlightColor,
  HighlightComment,
  HighlightId,
  ThreadBindingId,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Badge, Button, Checkbox, cn } from "@inkade/ui";
import { AltArrowDownIcon } from "@solar-icons/react/linear/alt-arrow-down";
import { AltArrowRightIcon } from "@solar-icons/react/linear/alt-arrow-right";
import { ChatSquarePlusIcon } from "@solar-icons/react/linear/chat-square-plus";
import { CheckCircleIcon } from "@solar-icons/react/linear/check-circle";
import { CheckIcon } from "@solar-icons/react/linear/check";
import { CloseIcon } from "@solar-icons/react/linear/close";
import { Pen2Icon } from "@solar-icons/react/linear/pen-2";
import { RotateAnticlockwiseIcon } from "@solar-icons/react/linear/rotate-anticlockwise";
import { SparklesIcon } from "@solar-icons/react/linear/sparkles";
import { TrashBinMinimalisticIcon } from "@solar-icons/react/linear/trash-bin-minimalistic";
import type React from "react";
import {
  HIGHLIGHT_COLOR_SPEC_MAP,
  HIGHLIGHT_COLOR_SPECS,
} from "../markdown/block-specs.ts";
import {
  formatThreadReceiptInfo,
  isLegacyArtifactBoilerplateNote,
  resolveHighlightBinding,
  type MarginaliaDeliveryReceipt,
} from "./marginalia-helpers.ts";
import {
  getMarginaliaSlots,
  type MarginaliaComposerSlotProps,
  type MarginaliaRichTextSlotProps,
} from "./marginalia-slots.tsx";
import {
  HighlightCommentThread,
  MarginaliaReplyComposer,
} from "./MarginaliaReplyComposer.tsx";

export interface MarginaliaHighlightCardProps {
  readonly highlight: DocumentHighlight;
  readonly comments: readonly HighlightComment[];
  readonly bindings: readonly AdeThreadBinding[];
  readonly onlineBridgeSessions: readonly BridgeSessionRecord[];
  readonly deliveryReceipt?: MarginaliaDeliveryReceipt | undefined;
  readonly isActive: boolean;
  readonly isHovered?: boolean | undefined;
  readonly isDimmed?: boolean | undefined;
  readonly isDrifted?: boolean | undefined;
  readonly selectable?: boolean | undefined;
  readonly isSelected?: boolean | undefined;
  readonly onToggleSelected?: ((highlightId: HighlightId) => void) | undefined;
  readonly isEditing: boolean;
  readonly isExpanded: boolean;
  readonly isSending: boolean;
  readonly isReplying: boolean;
  readonly noteDraft: string;
  readonly replyDraft: string;
  readonly sessionPickerOpen: boolean;
  readonly readOnly: boolean;
  readonly style?: React.CSSProperties | undefined;
  readonly cardRef?: ((node: HTMLDivElement | null) => void) | undefined;
  readonly RichTextSlot?: React.ComponentType<MarginaliaRichTextSlotProps> | undefined;
  readonly ComposerSlot?: React.ComponentType<MarginaliaComposerSlotProps> | undefined;
  readonly onSelectHighlight?: ((highlightId: HighlightId) => void) | undefined;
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
  readonly onToggleResolvedExpand: () => void;
  readonly onReplyDraftChange: (next: string) => void;
  readonly onSubmitReply: () => Promise<void>;
  readonly onSessionPickerOpenChange: (open: boolean) => void;
  readonly onDispatchToAgent: (options?: {
    readonly bridgeSessionId?: BridgeSessionId | null | undefined;
    readonly bindingId?: ThreadBindingId | null | undefined;
  }) => Promise<void>;
  readonly canAddComment: boolean;
  readonly canSendToAgent: boolean;
}

function HighlightCardHeader({
  highlight: hl,
  readOnly,
  isResolved,
  isDrifted,
  selectable,
  isSelected,
  onToggleSelected,
  onSelectHighlight,
  onResolveHighlight,
  onReopenHighlight,
  onToggleEdit,
  onAskFromHighlight,
  onDeleteHighlight,
  onUpdateHighlight,
}: Pick<
  MarginaliaHighlightCardProps,
  | "highlight"
  | "readOnly"
  | "isDrifted"
  | "selectable"
  | "isSelected"
  | "onToggleSelected"
  | "onSelectHighlight"
  | "onResolveHighlight"
  | "onReopenHighlight"
  | "onToggleEdit"
  | "onAskFromHighlight"
  | "onDeleteHighlight"
  | "onUpdateHighlight"
> & { readonly isResolved: boolean }): React.ReactElement {
  const { t } = useInkadeTranslation();
  const colorSpec = HIGHLIGHT_COLOR_SPEC_MAP[hl.color];

  return (
    <div className="mb-1.5 flex items-center justify-between gap-1.5">
      <div className="flex min-w-0 flex-1 items-center gap-1.5">
        {selectable && !readOnly && !isResolved && onToggleSelected && (
          <Checkbox
            aria-label={t("reader.selectHighlightForBatchAria")}
            checked={Boolean(isSelected)}
            data-testid={`marginalia-select-${hl.id}`}
            onCheckedChange={() => onToggleSelected(hl.id)}
          />
        )}
        <button className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-left" onClick={() => onSelectHighlight?.(hl.id)} title={t("reader.jumpToHighlight")} type="button">
          <span className={cn("size-2 shrink-0 rounded-full", colorSpec.dotClass)} />
          <span className="line-clamp-1 min-w-0 break-all font-medium text-muted-foreground">{hl.quote}</span>
        </button>
      </div>
      <div className="flex shrink-0 items-center gap-0.5">
        {isDrifted && <Badge size="sm" variant="warning">{t("reader.anchorDriftedBadge")}</Badge>}
        {isResolved && <Badge size="sm" variant="secondary">{t("reader.commentResolvedBadge")}</Badge>}
        {!readOnly && !isResolved && onResolveHighlight && (
          <Button aria-label={t("reader.resolveThread")} onClick={() => onResolveHighlight(hl.id)} size="icon-xs" title={t("reader.resolveThread")} variant="ghost">
            <CheckCircleIcon className="size-3" />
          </Button>
        )}
        {!readOnly && isResolved && onReopenHighlight && (
          <Button aria-label={t("reader.reopenThread")} onClick={() => onReopenHighlight(hl.id)} size="icon-xs" title={t("reader.reopenThread")} variant="ghost">
            <RotateAnticlockwiseIcon className="size-3" />
          </Button>
        )}
        {!readOnly && onUpdateHighlight && (
          <Button aria-label={t("reader.editNote")} onClick={onToggleEdit} size="icon-xs" variant="ghost"><Pen2Icon className="size-3" /></Button>
        )}
        {!readOnly && onAskFromHighlight && (
          <Button aria-label={t("reader.askAgent")} onClick={() => onAskFromHighlight(hl)} size="icon-xs" variant="ghost"><SparklesIcon className="size-3" /></Button>
        )}
        {!readOnly && onDeleteHighlight && (
          <Button aria-label={t("reader.deleteHighlight")} onClick={() => onDeleteHighlight(hl.id)} size="icon-xs" variant="ghost">
            <TrashBinMinimalisticIcon className="size-3 text-muted-foreground hover:text-destructive-text" />
          </Button>
        )}
      </div>
    </div>
  );
}

function HighlightNoteBody({
  highlight: hl,
  isEditing,
  showNoteText,
  noteDraft,
  readOnly,
  hasComments,
  RichTextSlot,
  ComposerSlot,
  onUpdateHighlight,
  onNoteDraftChange,
  onCancelEdit,
  onSaveEdit,
  onToggleEdit,
}: Pick<
  MarginaliaHighlightCardProps,
  "highlight" | "isEditing" | "noteDraft" | "readOnly" | "RichTextSlot" | "ComposerSlot" | "onUpdateHighlight" | "onNoteDraftChange" | "onCancelEdit" | "onSaveEdit" | "onToggleEdit"
> & { readonly showNoteText: boolean; readonly hasComments: boolean }): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const slots = getMarginaliaSlots();
  const MarkdownView = RichTextSlot ?? slots.RichText;
  const MarkdownComposer = ComposerSlot ?? slots.MarkdownComposer;

  if (isEditing) {
    return (
      <div className="flex flex-col gap-1.5">
        {onUpdateHighlight && (
          <div className="flex items-center gap-1">
            {HIGHLIGHT_COLOR_SPECS.map((spec) => (
              <button
                aria-label={t(spec.i18nKey)}
                className={cn("size-4 cursor-pointer rounded-full border", spec.dotClass, hl.color === spec.color && "ring-2 ring-foreground/50 ring-offset-1")}
                key={spec.color}
                onClick={() => onUpdateHighlight(hl.id, { color: spec.color })}
                type="button"
              />
            ))}
          </div>
        )}
        <MarkdownComposer
          ariaLabel={t("reader.notePlaceholder")}
          autoFocus
          minRows={2}
          onCancel={onCancelEdit}
          onChange={onNoteDraftChange}
          onSubmit={onSaveEdit}
          placeholder={t("reader.notePlaceholder")}
          preset="inline"
          value={noteDraft}
        />
        <div className="flex justify-end gap-1">
          <Button onClick={onCancelEdit} size="xs" variant="ghost"><CloseIcon className="size-3" />{t("common.cancel")}</Button>
          <Button onClick={onSaveEdit} size="xs" variant="default"><CheckIcon className="size-3" />{t("reader.saveNote")}</Button>
        </div>
      </div>
    );
  }
  if (showNoteText) {
    return (
      <MarkdownView
        className="text-foreground"
        compact
        markdown={hl.noteMarkdown}
      />
    );
  }
  if (!readOnly && onUpdateHighlight && !hasComments) {
    return (
      <button className="inline-flex cursor-pointer items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground" onClick={onToggleEdit} type="button">
        <ChatSquarePlusIcon className="size-3" />{t("reader.addNote")}
      </button>
    );
  }
  return null;
}

export function MarginaliaHighlightCard(props: MarginaliaHighlightCardProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const {
    highlight: hl,
    comments,
    bindings,
    deliveryReceipt,
    isActive,
    isHovered = false,
    isDimmed = false,
    isExpanded,
    readOnly,
    style,
    cardRef,
    RichTextSlot,
    ComposerSlot,
    onHoverChange,
  } = props;
  const isResolved = hl.status === "resolved";
  const boundThread = resolveHighlightBinding(hl, bindings);
  const receiptSummary = formatThreadReceiptInfo({ highlight: hl, comments, receipt: deliveryReceipt, bindings });
  const cardKey = `highlight:${hl.id}`;
  const showNoteText = Boolean(hl.noteMarkdown && !isLegacyArtifactBoilerplateNote(hl));

  return (
    <div
      className={cn(
        "min-w-0 max-w-full rounded-lg border border-border bg-card p-2.5 text-xs text-card-foreground transition-[opacity,border-color,box-shadow] [overflow-wrap:anywhere]",
        isResolved && "opacity-80",
        isDimmed && !isActive && !isHovered && "opacity-55",
        isHovered && !isActive && "border-primary/45",
        isActive && "ring-2 ring-primary/40",
        style ? "absolute right-0 left-0" : "relative",
      )}
      data-highlight-status={hl.status}
      data-marginalia-card-key={style ? cardKey : undefined}
      data-marginalia-highlight-id={hl.id}
      onMouseEnter={() => onHoverChange?.(true)}
      onMouseLeave={() => onHoverChange?.(false)}
      ref={style ? cardRef : undefined}
      style={style}
    >
      <HighlightCardHeader {...props} isResolved={isResolved} />
      {isResolved && (
        <div className="mb-1 flex items-center justify-between text-[11px] text-muted-foreground">
          <span>{t("reader.commentCountLabel", { count: comments.length })}</span>
          <button className="inline-flex cursor-pointer items-center gap-0.5 hover:text-foreground" onClick={props.onToggleResolvedExpand} type="button">
            {isExpanded ? <><AltArrowDownIcon className="size-3" />{t("reader.expandResolved")}</> : <><AltArrowRightIcon className="size-3" />{t("reader.collapseResolved")}</>}
          </button>
        </div>
      )}
      {isExpanded && (
        <>
          <HighlightNoteBody {...props} hasComments={comments.length > 0} showNoteText={showNoteText} />
          <HighlightCommentThread comments={comments} RichTextSlot={RichTextSlot} />
          {!readOnly && (props.canAddComment || props.canSendToAgent) && (
            <MarginaliaReplyComposer
              boundThread={boundThread}
              canAddComment={props.canAddComment}
              canSendToAgent={props.canSendToAgent}
              ComposerSlot={ComposerSlot}
              highlightId={hl.id}
              isReplying={props.isReplying}
              isSending={props.isSending}
              onDispatchToAgent={props.onDispatchToAgent}
              onReplyDraftChange={props.onReplyDraftChange}
              onSessionPickerOpenChange={props.onSessionPickerOpenChange}
              onSubmitReply={props.onSubmitReply}
              onlineBridgeSessions={props.onlineBridgeSessions}
              receiptSummary={receiptSummary}
              replyDraft={props.replyDraft}
              sessionPickerOpen={props.sessionPickerOpen}
            />
          )}
        </>
      )}
    </div>
  );
}
