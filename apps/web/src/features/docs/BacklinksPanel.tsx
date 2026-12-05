"use client";

import {
  resolveDocumentDisplayTitle,
  type DocumentKind,
  type DocumentLink,
  type DocumentSummary,
  type OutlineNode,
  type Space,
  type UnlinkedMentionItem,
} from "@inkade/core";
import { DocumentHoverPreviewCard, InkadeInlineMarkdown } from "@inkade/editor/render";
import { useInkadeTranslation } from "@inkade/i18n";
import { ArrowRightUpIcon } from "@solar-icons/react/linear/arrow-right-up";
import { LinkIcon } from "@solar-icons/react/linear/link";
import { LinkMinimalistic2Icon } from "@solar-icons/react/linear/link-minimalistic-2";
import type React from "react";
import { useMemo } from "react";
import {
  Badge,
  Button,
  cn,
  DocumentKindIcon,
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
  PreviewCard,
  PreviewCardPopup,
  PreviewCardTrigger,
} from "@inkade/ui";
import { ListTreeIcon } from "@inkade/ui/icons";

export type BacklinksPanelSourceDoc = Pick<DocumentSummary, "id" | "title" | "slug" | "kind"> &
  Partial<Pick<DocumentSummary, "spaceId" | "tags" | "excerpt" | "updatedAt">>;

export interface BacklinksPanelProps {
  readonly links: readonly DocumentLink[];
  readonly unlinkedMentions?: readonly UnlinkedMentionItem[] | undefined;
  readonly sourceDocuments?: readonly BacklinksPanelSourceDoc[] | undefined;
  readonly sourceNodes?: readonly Pick<OutlineNode, "id" | "documentId" | "contentText">[] | undefined;
  readonly spaces?: readonly Space[] | undefined;
  readonly variant?: "panel" | "embedded" | undefined;
  readonly onNavigate?: ((sourceDocumentId: string, sourceNodeId: string | null) => void) | undefined;
  readonly onLinkMention?: ((mention: UnlinkedMentionItem) => void) | undefined;
  readonly linkingMentionKey?: string | null | undefined;
  readonly className?: string | undefined;
}

export function BacklinksPanel({
  links,
  unlinkedMentions = [],
  sourceDocuments = [],
  sourceNodes = [],
  spaces = [],
  variant = "panel",
  onNavigate,
  onLinkMention,
  linkingMentionKey,
  className,
}: BacklinksPanelProps): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const kindLabels: Readonly<Record<DocumentKind, string>> = {
    outline: t("common.kindOutline"),
    article: t("common.kindArticle"),
    clip: t("common.kindClip"),
  };

  const docMap = useMemo(
    () => new Map(sourceDocuments.map((doc) => [doc.id, doc])),
    [sourceDocuments],
  );
  const spaceMap = useMemo(
    () => new Map(spaces.map((s) => [s.id, s])),
    [spaces],
  );

  const nodeMap = useMemo(
    () => new Map(sourceNodes.map((node) => [node.id, node])),
    [sourceNodes],
  );

  const grouped = useMemo(() => {
    const groups = new Map<
      string,
      {
        readonly sourceDocumentId: string;
        readonly title: string;
        readonly kind: DocumentKind | null;
        readonly doc: BacklinksPanelSourceDoc | null;
        readonly items: DocumentLink[];
      }
    >();

    for (const link of links) {
      const existing = groups.get(link.sourceDocumentId);
      if (existing) {
        existing.items.push(link);
        continue;
      }
      const doc = docMap.get(link.sourceDocumentId) ?? null;
      groups.set(link.sourceDocumentId, {
        sourceDocumentId: link.sourceDocumentId,
        title: doc ? resolveDocumentDisplayTitle(doc, t("common.untitled")) : link.sourceDocumentId,
        kind: doc?.kind ?? null,
        doc,
        items: [link],
      });
    }
    return [...groups.values()];
  }, [links, docMap, t]);

  if (grouped.length === 0 && unlinkedMentions.length === 0) {
    if (variant === "embedded") {
      return null;
    }
    return (
      <Empty className={cn("py-6", className)} density="compact">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <LinkMinimalistic2Icon />
          </EmptyMedia>
          <EmptyTitle>{t("reader.backlinksEmptyTitle")}</EmptyTitle>
          <EmptyDescription>{t("reader.backlinksEmptyDesc")}</EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }

  return (
    <div className={cn("flex flex-col gap-4", className)}>
      {grouped.length === 0 ? (
        variant === "panel" ? (
          <div className="rounded-xl border border-dashed px-3 py-4 text-center text-xs text-muted-foreground">
            {t("reader.backlinksEmptyTitle")}
          </div>
        ) : null
      ) : (
        <div className="flex flex-col gap-3">
          {grouped.map((group) => {
            const triggerBtn = (
              <button
                className="flex min-w-0 cursor-pointer items-center gap-2 text-left hover:underline"
                onClick={() => onNavigate?.(group.sourceDocumentId, null)}
                type="button"
              >
                {group.kind && (
                  <Badge size="sm" variant="secondary">
                    {kindLabels[group.kind]}
                  </Badge>
                )}
                <span className="truncate text-sm font-semibold">{group.title}</span>
              </button>
            );
            const matchedSpace = group.doc?.spaceId ? spaceMap.get(group.doc.spaceId) : undefined;
            return (
            <div
              className="rounded-lg border border-border bg-card p-3 text-card-foreground"
              key={group.sourceDocumentId}
            >
              <div className="flex items-center justify-between gap-2">
                {group.doc ? (
                  <PreviewCard>
                    <PreviewCardTrigger render={triggerBtn} />
                    <PreviewCardPopup className="w-80 p-3">
                      <DocumentHoverPreviewCard
                        compact
                        doc={group.doc}
                        onOpenDocument={onNavigate ? (id) => onNavigate(id, null) : undefined}
                        space={matchedSpace}
                      />
                    </PreviewCardPopup>
                  </PreviewCard>
                ) : (
                  triggerBtn
                )}
                <Badge size="sm" variant="outline">
                  {group.items.length}
                </Badge>
              </div>

              <div className="mt-2.5 flex flex-col gap-1.5">
                {group.items.map((item) => {
                  const sourceNode = item.sourceNodeId ? nodeMap.get(item.sourceNodeId) : undefined;
                  return (
                    <button
                      className="group flex w-full cursor-pointer flex-col gap-1 rounded-md px-2 py-1.5 text-left transition-colors hover:bg-muted/50"
                      key={item.id}
                      onClick={() => onNavigate?.(item.sourceDocumentId, item.sourceNodeId)}
                      type="button"
                    >
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <div className="flex min-w-0 items-center gap-1.5 text-muted-foreground">
                          {item.sourceNodeId ? (
                            <ListTreeIcon className="size-3.5 shrink-0" />
                          ) : (
                            <LinkMinimalistic2Icon className="size-3.5 shrink-0" />
                          )}
                          <span className="truncate">
                            {sourceNode?.contentText ||
                              (item.anchorText ? `#${item.anchorText}` : t("reader.documentMention"))}
                          </span>
                        </div>
                        <ArrowRightUpIcon className="size-3.5 shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100" />
                      </div>
                      {item.contextSnippet && (
                        <p className="line-clamp-2 text-xs leading-relaxed text-foreground/85">
                          <InkadeInlineMarkdown interactive={false} text={item.contextSnippet} />
                        </p>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
            );
          })}
        </div>
      )}

      {/* Unlinked Mentions */}
      {(variant === "panel" || unlinkedMentions.length > 0) && (
        <div
          className={cn(
            "flex flex-col gap-2",
            grouped.length > 0 && "border-t pt-3",
          )}
        >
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
                          <PreviewCardPopup className="w-80 p-3">
                            <DocumentHoverPreviewCard
                              compact
                              doc={mentionDoc}
                              onOpenDocument={onNavigate ? (id) => onNavigate(id, null) : undefined}
                              space={mentionSpace}
                            />
                          </PreviewCardPopup>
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
      )}
    </div>
  );
}
