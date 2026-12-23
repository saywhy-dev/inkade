import {
  COMMENT_STATUSES,
  ENTITY_LINK_REANCHOR_STATUSES,
  type CommentColor,
  type EntityCommentId,
  type EntityCommentListItem,
  type OpenEntityType,
  type Space,
} from "@inkade/core";
import { getCommentColorSpec } from "@inkade/editor/core";
import { InkadeRichText } from "@inkade/editor/render";
import { useInkadeTranslation } from "@inkade/i18n";
import { Badge, Button, Card, Checkbox, cn, SpaceIcon } from "@inkade/ui";
import {
  ArrowUpRightIcon,
  ChatIcon,
  CheckCircleIcon,
  CheckSquareIcon,
  QuoteIcon,
  RotateCcwIcon,
} from "@inkade/ui/icons";
import type React from "react";
import { useShiftClickCapture } from "../../../lib/selection-range.ts";

export function getCommentDotClass(color: CommentColor): string {
  return getCommentColorSpec(color).dotClass;
}

export function getCommentColorLabelKey(color: CommentColor) {
  return getCommentColorSpec(color).i18nKey;
}

export interface HighlightFeedCardProps {
  readonly item: EntityCommentListItem;
  readonly space: Space | undefined;
  readonly isSelected: boolean;
  readonly isReadOnly: boolean;
  readonly isQuoting: boolean;
  readonly onToggleSelect: (id: EntityCommentId, shiftKey?: boolean) => void;
  readonly onOpenTarget: (item: EntityCommentListItem) => void;
  readonly onQuoteToDaily: (item: EntityCommentListItem) => void;
  readonly onConvertToTask: (item: EntityCommentListItem) => void;
  readonly convertingToTask: boolean;
  readonly onResolve: (commentId: EntityCommentId, targetType: OpenEntityType, targetId: string) => void;
  readonly onReopen: (commentId: EntityCommentId, targetType: OpenEntityType, targetId: string) => void;
}

function HighlightFeedCardActions({
  item,
  isReadOnly,
  isResolved,
  isQuoting,
  onQuoteToDaily,
  onConvertToTask,
  convertingToTask,
  onResolve,
  onReopen,
}: {
  readonly item: EntityCommentListItem;
  readonly isReadOnly: boolean;
  readonly isResolved: boolean;
  readonly isQuoting: boolean;
  readonly onQuoteToDaily: (item: EntityCommentListItem) => void;
  readonly onConvertToTask: (item: EntityCommentListItem) => void;
  readonly convertingToTask: boolean;
  readonly onResolve: (commentId: EntityCommentId, targetType: OpenEntityType, targetId: string) => void;
  readonly onReopen: (commentId: EntityCommentId, targetType: OpenEntityType, targetId: string) => void;
}): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  if (isReadOnly) return null;

  return (
    <div className="flex shrink-0 items-center gap-1">
      <Button
        data-testid={`highlight-to-task-btn-${item.id}`}
        disabled={convertingToTask}
        onClick={() => onConvertToTask(item)}
        size="xs"
        title={t("library.highlightToTaskAction")}
        type="button"
        variant="ghost"
      >
        <CheckSquareIcon className="size-3" />
        <span>{t("library.highlightToTaskAction")}</span>
      </Button>
      <Button
        disabled={isQuoting}
        onClick={() => onQuoteToDaily(item)}
        size="xs"
        type="button"
        variant="ghost"
      >
        <QuoteIcon className="size-3" />
        <span>{t("daily.serendipityQuoteToToday")}</span>
      </Button>
      {!isResolved ? (
        <Button
          aria-label={t("reader.resolveThread")}
          data-testid={`highlight-resolve-btn-${item.id}`}
          onClick={() => onResolve(item.id, item.targetType, item.targetId)}
          size="xs"
          title={t("reader.resolveThread")}
          type="button"
          variant="ghost"
        >
          <CheckCircleIcon className="size-3" />
          <span>{t("reader.resolveThread")}</span>
        </Button>
      ) : (
        <Button
          aria-label={t("reader.reopenThread")}
          data-testid={`highlight-reopen-btn-${item.id}`}
          onClick={() => onReopen(item.id, item.targetType, item.targetId)}
          size="xs"
          title={t("reader.reopenThread")}
          type="button"
          variant="ghost"
        >
          <RotateCcwIcon className="size-3" />
          <span>{t("reader.reopenThread")}</span>
        </Button>
      )}
    </div>
  );
}

export function HighlightFeedCard({
  item,
  space,
  isSelected,
  isReadOnly,
  isQuoting,
  onToggleSelect,
  onOpenTarget,
  onQuoteToDaily,
  onConvertToTask,
  convertingToTask = false,
  onResolve,
  onReopen,
}: HighlightFeedCardProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const shiftClick = useShiftClickCapture();
  const isResolved = item.status === COMMENT_STATUSES.byKey.Resolved;
  const quote = item.anchor && item.anchor.quote ? item.anchor.quote.trim() : "";
  const note = item.bodyMarkdown.trim();
  const isDetachedAnchor =
    item.anchor?.anchorStatus === ENTITY_LINK_REANCHOR_STATUSES.byKey.Orphaned;
  const targetLabel = item.targetTitle ? item.targetTitle.trim() || item.targetId : item.targetId;
  const dotClass = getCommentDotClass(item.color);

  return (
    <Card
      className={cn(
        "gap-2.5 p-3.5 transition-colors",
        isSelected && "border-primary/65 bg-surface-active",
        isResolved && "opacity-75",
      )}
      data-testid={`highlight-feed-card-${item.id}`}
      onClick={(event) => {
        if (!event.shiftKey) return;
        const target = event.target as HTMLElement | null;
        if (target?.closest("button, a, input, textarea, select")) return;
        event.preventDefault();
        onToggleSelect(item.id, true);
      }}
    >
      <div className="flex items-start gap-2.5">
        <span
          className="mt-0.5 inline-flex shrink-0"
          onClick={(e) => e.stopPropagation()}
          onClickCapture={shiftClick.onClickCapture}
        >
          <Checkbox
            aria-label={t("library.highlightsSelectAria")}
            checked={isSelected}
            onCheckedChange={() => onToggleSelect(item.id, shiftClick.consumeShiftKey())}
          />
        </span>
        <div className="flex min-w-0 flex-1 flex-col gap-2">
          {quote ? (
            <div className="flex flex-col gap-1" data-testid={`highlight-quote-layer-${item.id}`}>
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[11px] font-medium text-muted-foreground">
                  {t("entities.highlightQuoteLayerLabel")}
                </span>
                {isDetachedAnchor ? (
                  <Badge
                    data-testid={`highlight-detached-anchor-${item.id}`}
                    size="sm"
                    variant="warning"
                  >
                    {t("entities.highlightDetachedAnchorBadge")}
                  </Badge>
                ) : null}
              </div>
              <blockquote className="flex items-start gap-2 text-sm leading-relaxed text-foreground">
                <span aria-hidden="true" className={cn("mt-2 size-2 shrink-0 rounded-full border", dotClass)} />
                <span className="min-w-0 flex-1">{quote}</span>
              </blockquote>
            </div>
          ) : null}
          {note ? (
            <div
              className="flex flex-col gap-1 rounded-md bg-muted/40 px-2.5 py-1.5 text-xs text-foreground/90"
              data-testid={`highlight-note-layer-${item.id}`}
            >
              <span className="text-[11px] font-medium text-muted-foreground">
                {t("entities.highlightNoteLayerLabel")}
              </span>
              <InkadeRichText compact markdown={item.bodyMarkdown} />
            </div>
          ) : null}
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/50 -mx-3.5 -mb-3.5 px-3.5 py-2.5 text-xs">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <button
            aria-label={`${targetLabel} — ${t("reader.jumpToHighlight")}`}
            className="inline-flex min-w-0 cursor-pointer items-center gap-1.5 font-medium text-foreground/85 underline-offset-2 transition-colors hover:text-primary hover:underline"
            data-testid={`highlight-doc-link-${item.id}`}
            onClick={() => onOpenTarget(item)}
            title={t("reader.jumpToHighlight")}
            type="button"
          >
            <ChatIcon className="size-3.5 shrink-0 text-muted-foreground" />
            <span className="max-w-64 truncate">{targetLabel}</span>
            <ArrowUpRightIcon className="size-3 shrink-0 opacity-60" />
          </button>
          {space ? (
            <span className="inline-flex items-center gap-1 text-[11px] text-muted-foreground">
              <SpaceIcon color={space.color} icon={space.icon} size="xs" />
              <span className="max-w-28 truncate">{space.name}</span>
            </span>
          ) : null}
          {isResolved ? (
            <Badge size="sm" variant="secondary">
              {t("reader.commentResolvedBadge")}
            </Badge>
          ) : null}
        </div>

        <HighlightFeedCardActions
          convertingToTask={convertingToTask}
          isQuoting={isQuoting}
          isReadOnly={isReadOnly}
          isResolved={isResolved}
          item={item}
          onConvertToTask={onConvertToTask}
          onQuoteToDaily={onQuoteToDaily}
          onReopen={onReopen}
          onResolve={onResolve}
        />
      </div>
    </Card>
  );
}
