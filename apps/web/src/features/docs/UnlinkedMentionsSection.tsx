import { asDocumentId, type DocumentId, type DocumentSummary, type OutlineNodeId, type Space, type UnlinkedMentionItem } from "@inkade/core";
import { DocumentHoverPreviewPopup, InkadeInlineMarkdown } from "@inkade/editor/render";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Badge,
  Button,
  cn,
  DocumentKindIcon,
  PreviewCard,
  PreviewCardTrigger,
  type SemanticHue,
} from "@inkade/ui";
import { LinkIcon } from "@inkade/ui/icons";
import type React from "react";

export interface UnlinkedMentionsSectionProps {
  readonly hasGroupedLinks: boolean;
  readonly unlinkedMentions: readonly UnlinkedMentionItem[];
  readonly docMap: ReadonlyMap<string, Pick<DocumentSummary, "id" | "title" | "slug" | "kind"> & Partial<Pick<DocumentSummary, "spaceId" | "tags" | "excerpt" | "updatedAt">>>;
  readonly spaceMap: ReadonlyMap<string, Space>;
  readonly linkingMentionKey?: string | null | undefined;
  readonly onNavigate?: ((sourceDocumentId: DocumentId, sourceNodeId: OutlineNodeId | null) => void) | undefined;
  readonly onLinkMention?: ((mention: UnlinkedMentionItem) => void) | undefined;
  readonly resolveTagColor?: ((tag: string) => SemanticHue | (string & {}) | null | undefined) | undefined;
}

export function UnlinkedMentionsSection({
  hasGroupedLinks,
  unlinkedMentions,
  docMap,
  spaceMap,
  linkingMentionKey,
  onNavigate,
  onLinkMention,
  resolveTagColor,
}: UnlinkedMentionsSectionProps): React.ReactElement {
  const { t } = useInkadeTranslation();

  return (
    <div className={cn("flex flex-col gap-2", hasGroupedLinks && "border-t pt-3")}>
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
          {t("reader.unlinkedMentionsTitle", { count: unlinkedMentions.length })}
        </span>
      </div>

      {unlinkedMentions.length === 0 ? (
        <p className="text-xs text-muted-foreground">{t("reader.unlinkedMentionsEmpty")}</p>
      ) : (
        <div className="flex flex-col gap-2">
          {unlinkedMentions.map((mention) => {
            const mentionKey = `${mention.documentId}:${mention.nodeId ?? "doc"}`;
            const isLinking = linkingMentionKey === mentionKey;
            const mentionDoc = docMap.get(mention.documentId) ?? null;
            const mentionSpace = mentionDoc?.spaceId ? spaceMap.get(mentionDoc.spaceId) : undefined;
            const mentionTriggerBtn = (
              <button
                className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-left hover:underline"
                onClick={() => onNavigate?.(mention.documentId, mention.nodeId)}
                type="button"
              >
                <DocumentKindIcon kind={mention.kind} size="xs" />
                <span className="truncate text-xs font-semibold">
                  {mention.documentTitle.trim() || t("common.untitled")}
                </span>
              </button>
            );
            return (
              <div
                className="flex flex-col gap-1.5 rounded-lg border border-border bg-card p-3 text-card-foreground"
                key={mentionKey}
              >
                <div className="flex items-center justify-between gap-2">
                  {mentionDoc ? (
                    <PreviewCard>
                      <PreviewCardTrigger render={mentionTriggerBtn} />
                      <DocumentHoverPreviewPopup
                        doc={mentionDoc}
                        onOpenDocument={onNavigate ? (id) => onNavigate(asDocumentId(id), null) : undefined}
                        resolveTagColor={resolveTagColor}
                        space={mentionSpace}
                      />
                    </PreviewCard>
                  ) : (
                    mentionTriggerBtn
                  )}
                  <Badge size="sm" variant="outline">
                    {t("reader.mentionCount", { count: mention.matchCount })}
                  </Badge>
                </div>

                {mention.snippet && (
                  <p className="line-clamp-2 text-xs leading-relaxed text-muted-foreground">
                    <InkadeInlineMarkdown text={mention.snippet} />
                  </p>
                )}

                {onLinkMention && (
                  <div className="flex justify-end">
                    <Button
                      loading={isLinking}
                      onClick={() => onLinkMention(mention)}
                      size="xs"
                      variant="outline"
                    >
                      <LinkIcon />
                      {t("reader.linkMentionAction")}
                    </Button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
