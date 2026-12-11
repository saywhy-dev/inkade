import type {
  DocumentId,
  HighlightColor,
  HighlightId,
  Space,
  WorkspaceHighlightItem,
} from "@inkade/core";
import { InkadeRichText } from "@inkade/editor/render";
import { useInkadeTranslation } from "@inkade/i18n";
import { Badge, Button, Checkbox, cn, DocumentKindIcon, SpaceIcon } from "@inkade/ui";
import { ArrowUpRightIcon, CheckCircleIcon, QuoteIcon, RotateCcwIcon } from "@inkade/ui/icons";
import type React from "react";

export const HIGHLIGHT_COLOR_DOT_CLASSES: Readonly<Record<HighlightColor, string>> = {
  amber: "bg-amber-400 border-amber-500",
  emerald: "bg-emerald-400 border-emerald-500",
  blue: "bg-sky-400 border-sky-500",
  rose: "bg-rose-400 border-rose-500",
};

export const HIGHLIGHT_COLOR_LABEL_KEYS: Readonly<
  Record<
    HighlightColor,
    | "pdfStudy.highlightAmber"
    | "pdfStudy.highlightEmerald"
    | "pdfStudy.highlightBlue"
    | "pdfStudy.highlightRose"
  >
> = {
  amber: "pdfStudy.highlightAmber",
  emerald: "pdfStudy.highlightEmerald",
  blue: "pdfStudy.highlightBlue",
  rose: "pdfStudy.highlightRose",
};

export interface HighlightFeedCardProps {
  readonly item: WorkspaceHighlightItem;
  readonly space: Space | undefined;
  readonly isSelected: boolean;
  readonly isReadOnly: boolean;
  readonly isQuoting: boolean;
  readonly onToggleSelect: (id: HighlightId) => void;
  readonly onOpenDocument: (
    docId: DocumentId,
    options?: { readonly highlightId?: HighlightId },
  ) => void;
  readonly onQuoteToDaily: (item: WorkspaceHighlightItem) => void;
  readonly onResolve: (highlightId: HighlightId, documentId: DocumentId) => void;
  readonly onReopen: (highlightId: HighlightId, documentId: DocumentId) => void;
}

function HighlightFeedCardActions({
  item,
  isReadOnly,
  isResolved,
  isQuoting,
  onQuoteToDaily,
  onResolve,
  onReopen,
}: {
  readonly item: WorkspaceHighlightItem;
  readonly isReadOnly: boolean;
  readonly isResolved: boolean;
  readonly isQuoting: boolean;
  readonly onQuoteToDaily: (item: WorkspaceHighlightItem) => void;
  readonly onResolve: (highlightId: HighlightId, documentId: DocumentId) => void;
  readonly onReopen: (highlightId: HighlightId, documentId: DocumentId) => void;
}): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  if (isReadOnly) return null;

  return (
    <div className="flex shrink-0 items-center gap-1">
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
          onClick={() => onResolve(item.id, item.documentId)}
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
          onClick={() => onReopen(item.id, item.documentId)}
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
  onOpenDocument,
  onQuoteToDaily,
  onResolve,
  onReopen,
}: HighlightFeedCardProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const isResolved = item.status === "resolved";

  return (
    <article
      className={cn(
        "flex flex-col gap-2.5 rounded-xl border border-border bg-card p-3.5 transition-colors",
        isSelected && "border-primary/65 bg-surface-active",
        isResolved && "opacity-75",
      )}
      data-testid={`highlight-feed-card-${item.id}`}
    >
      <div className="flex items-start gap-2.5">
        <Checkbox
          aria-label={t("library.highlightsSelectAria")}
          checked={isSelected}
          className="mt-0.5"
          onCheckedChange={() => onToggleSelect(item.id)}
        />
        <div className="flex min-w-0 flex-1 flex-col gap-1.5">
          <blockquote className="flex items-start gap-2 text-sm leading-relaxed text-foreground">
            <span
              aria-hidden="true"
              className={cn(
                "mt-2 size-2 shrink-0 rounded-full border",
                HIGHLIGHT_COLOR_DOT_CLASSES[item.color],
              )}
            />
            <span className="min-w-0 flex-1">{item.quote}</span>
          </blockquote>
          {item.noteMarkdown.trim() ? (
            <div className="rounded-md bg-muted/40 px-2.5 py-1.5 text-xs text-foreground/90">
              <InkadeRichText compact markdown={item.noteMarkdown} />
            </div>
          ) : null}
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/50 pt-2 text-xs">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <button
            aria-label={`${item.documentTitle} — ${t("reader.jumpToHighlight")}`}
            className="inline-flex min-w-0 cursor-pointer items-center gap-1.5 font-medium text-foreground/85 underline-offset-2 transition-colors hover:text-primary hover:underline"
            data-testid={`highlight-doc-link-${item.id}`}
            onClick={() => onOpenDocument(item.documentId, { highlightId: item.id })}
            title={t("reader.jumpToHighlight")}
            type="button"
          >
            <DocumentKindIcon kind={item.documentKind} size="xs" />
            <span className="max-w-64 truncate">{item.documentTitle}</span>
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
          isQuoting={isQuoting}
          isReadOnly={isReadOnly}
          isResolved={isResolved}
          item={item}
          onQuoteToDaily={onQuoteToDaily}
          onReopen={onReopen}
          onResolve={onResolve}
        />
      </div>
    </article>
  );
}
