import type { DocumentId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Badge, Button } from "@inkade/ui";
import {
  ArrowRightIcon,
  CloseIcon,
  ExternalLinkIcon,
  QuoteIcon,
} from "@inkade/ui/icons";
import type React from "react";
import type { GraphSimLink } from "./LocalGraphPanel.tsx";
import { DOCUMENT_GRAPH_EDGE_DIRECTIONS, DOCUMENT_GRAPH_EDGE_KINDS } from "@inkade/core";

function resolveEdgeDirectionLabel(
  t: ReturnType<typeof useInkadeTranslation>["t"],
  direction: GraphSimLink["direction"],
): string {
  if (direction === DOCUMENT_GRAPH_EDGE_DIRECTIONS.byKey.Out) return t("reader.graphEdgeDirectionOut");
  return t("reader.graphEdgeDirectionIn");
}

export function LocalGraphEdgeEvidenceCard({
  link,
  centerDocumentId,
  onClose,
  onOpenDocument,
}: {
  readonly link: GraphSimLink;
  readonly centerDocumentId: DocumentId;
  readonly onClose: () => void;
  readonly onOpenDocument?: ((documentId: DocumentId) => void) | undefined;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const isLink = link.kind === DOCUMENT_GRAPH_EDGE_KINDS.byKey.Link;
  const relatedDocumentId = link.sourceId === centerDocumentId ? link.targetId : link.sourceId;
  const quote = link.evidenceQuote?.trim() ?? "";
  const sourceTitle = link.sourceTitle.trim() || t("common.untitled");
  const targetTitle = link.targetTitle.trim() || t("common.untitled");
  return (
    <section
      aria-label={t("reader.graphEdgeEvidenceAria")}
      className="flex flex-col gap-2 border-t border-border/70 bg-muted/20 px-3 py-2 text-xs"
      data-testid="local-graph-edge-evidence"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 flex-col gap-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <Badge
              data-edge-kind={link.kind}
              size="sm"
              variant={isLink ? "secondary" : "outline"}
            >
              {isLink ? t("reader.graphEdgeKindLink") : t("reader.graphEdgeKindSemantic")}
            </Badge>
            <span className="text-[11px] text-muted-foreground">
              {resolveEdgeDirectionLabel(t, link.direction)}
            </span>
          </div>
          <div className="flex min-w-0 items-center gap-1.5 text-[11px] text-muted-foreground">
            <span className="max-w-28 truncate font-medium text-foreground">{sourceTitle}</span>
            <ArrowRightIcon className="size-3 shrink-0" />
            <span className="max-w-28 truncate font-medium text-foreground">{targetTitle}</span>
          </div>
          {link.relationKind ? (
            <span className="text-[11px] text-muted-foreground">
              {t("reader.graphEdgeRelation", { relation: link.relationKind })}
            </span>
          ) : null}
        </div>
        <Button
          aria-label={t("common.close")}
          onClick={onClose}
          size="icon-xs"
          variant="ghost"
        >
          <CloseIcon />
        </Button>
      </div>

      {isLink ? (
        quote.length > 0 ? (
          <div className="flex flex-col gap-1" data-testid="local-graph-edge-quote">
            <span className="flex items-center gap-1 text-[11px] uppercase tracking-wider text-muted-foreground">
              <QuoteIcon className="size-3" />
              <span>{t("reader.graphEdgeQuoteLabel")}</span>
            </span>
            <blockquote className="border-l-2 border-primary/40 pl-2 text-[11px] italic leading-snug text-foreground">
              {quote}
            </blockquote>
          </div>
        ) : (
          <p className="text-[11px] text-muted-foreground">{t("reader.graphEdgeNoQuote")}</p>
        )
      ) : (
        <div className="flex flex-col gap-1">
          <p className="text-[11px] text-muted-foreground" data-testid="local-graph-edge-semantic-notice">
            {t("reader.graphEdgeSemanticNotice")}
          </p>
          {link.weight !== null ? (
            <span className="text-[11px] text-muted-foreground">
              {t("reader.graphEdgeSimilarity", { percent: Math.round(link.weight * 100) })}
            </span>
          ) : null}
        </div>
      )}

      {onOpenDocument ? (
        <div>
          <Button
            data-testid="local-graph-edge-open-related"
            onClick={() => onOpenDocument(relatedDocumentId)}
            size="xs"
            variant="outline"
          >
            <ExternalLinkIcon />
            <span>{t("reader.graphEdgeOpenRelated")}</span>
          </Button>
        </div>
      ) : null}
    </section>
  );
}
