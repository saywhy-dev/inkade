import type { ContextualRelatedHit, DocumentId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Badge,
  Button,
  DocumentKindIcon,
  Popover,
  PopoverPopup,
  PopoverTrigger,
} from "@inkade/ui";
import { CloseIcon } from "@solar-icons/react/linear/close";
import { LinkMinimalistic2Icon } from "@solar-icons/react/linear/link-minimalistic-2";
import { SquareTopDownIcon } from "@solar-icons/react/linear/square-top-down";
import { SparklesIcon } from "@solar-icons/react/linear/sparkles";
import type React from "react";

export interface ContextualRelatedBadgeProps {
  readonly hits: readonly ContextualRelatedHit[];
  readonly onOpenDocument: (docId: DocumentId) => void;
  readonly onOpenSplit?: ((docId: DocumentId) => void) | undefined;
  readonly onInsertWikilink?: ((hit: ContextualRelatedHit) => void) | undefined;
  readonly onDismiss: (docId: DocumentId) => void;
}

export function ContextualRelatedBadge({
  hits,
  onOpenDocument,
  onOpenSplit,
  onInsertWikilink,
  onDismiss,
}: ContextualRelatedBadgeProps): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  if (hits.length === 0) return null;

  return (
    <Popover>
      <PopoverTrigger
        render={
          <button
            className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-medium text-primary/85 transition-colors hover:bg-accent hover:text-primary"
            data-testid="doc-contextual-related-badge"
            title={t("document.contextualRelatedTitle")}
            type="button"
          />
        }
      >
        <SparklesIcon className="size-3 shrink-0" />
        <span>{t("document.contextualRelatedBadge", { count: hits.length })}</span>
      </PopoverTrigger>
      <PopoverPopup align="end" className="w-80" side="top" viewportClassName="p-3">
        <div className="flex flex-col gap-2.5" data-testid="doc-contextual-related-popover">
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-foreground">
              <SparklesIcon className="size-3.5 text-primary" />
              <span>{t("document.contextualRelatedTitle")}</span>
            </span>
            <span className="text-[11px] text-muted-foreground">
              {t("document.contextualRelatedHint")}
            </span>
          </div>

          <div className="flex flex-col divide-y divide-border/60">
            {hits.map((hit) => {
              const reasonLabel =
                hit.matchReason === "highlight"
                  ? t("document.contextualReasonHighlight")
                  : hit.matchReason === "semantic"
                    ? t("document.contextualReasonSemantic")
                    : t("document.contextualReasonKeyword");
              return (
                <div className="flex flex-col gap-1.5 py-2.5 first:pt-0 last:pb-0" key={hit.documentId}>
                  <div className="flex items-start justify-between gap-2">
                    <button
                      className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-left text-xs font-medium text-foreground hover:text-primary"
                      onClick={() => onOpenDocument(hit.documentId)}
                      type="button"
                    >
                      <DocumentKindIcon kind={hit.kind} size="xs" />
                      <span className="truncate">{hit.title}</span>
                    </button>
                    <div className="flex shrink-0 items-center gap-1">
                      <Badge size="sm" variant="outline">
                        {reasonLabel}
                      </Badge>
                      <Button
                        aria-label={t("document.contextualDismissAria")}
                        onClick={() => onDismiss(hit.documentId)}
                        size="icon-xs"
                        type="button"
                        variant="ghost"
                      >
                        <CloseIcon className="size-3" />
                      </Button>
                    </div>
                  </div>
                  <p className="line-clamp-2 text-[11px] leading-relaxed text-muted-foreground">
                    {hit.matchedExcerpt}
                  </p>
                  <div className="flex flex-wrap items-center gap-1 pt-0.5">
                    {onInsertWikilink && (
                      <Button
                        onClick={() => onInsertWikilink(hit)}
                        size="xs"
                        type="button"
                        variant="ghost"
                      >
                        <LinkMinimalistic2Icon className="size-3" />
                        <span>{t("document.contextualInsertLink")}</span>
                      </Button>
                    )}
                    {onOpenSplit && (
                      <Button
                        onClick={() => onOpenSplit(hit.documentId)}
                        size="xs"
                        type="button"
                        variant="ghost"
                      >
                        <SquareTopDownIcon className="size-3" />
                        <span>{t("document.contextualOpenSplit")}</span>
                      </Button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </PopoverPopup>
    </Popover>
  );
}
