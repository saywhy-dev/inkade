"use client";

import {
  formatRelativeTime,
  resolveDocumentDisplayTitle,
  type DocumentKind,
  type Space,
} from "@inkade/core";
import { useInkadeLocale, useInkadeTranslation } from "@inkade/i18n";
import {
  Badge,
  Button,
  cn,
  DocumentKindIcon,
  SpaceIcon,
  TagPill,
} from "@inkade/ui";
import { FileAddIcon } from "@solar-icons/react/linear/file-add";
import { SquareTopDownIcon } from "@solar-icons/react/linear/square-top-down";
import type React from "react";
import { InkadeInlineMarkdown } from "./InkadeInlineMarkdown.tsx";

export interface DocumentHoverPreviewDoc {
  readonly id: string;
  readonly kind: DocumentKind;
  readonly title?: string | null | undefined;
  readonly slug?: string | null | undefined;
  readonly spaceId?: string | null | undefined;
  readonly tags?: readonly string[] | undefined;
  readonly excerpt?: string | null | undefined;
  readonly updatedAt?: string | undefined;
}

export interface DocumentHoverPreviewCardProps {
  readonly doc?: DocumentHoverPreviewDoc | null | undefined;
  readonly space?: Pick<Space, "id" | "name" | "color" | "icon"> | null | undefined;
  readonly missingTargetTitle?: string | undefined;
  readonly onOpenDocument?: ((docId: string, event?: React.MouseEvent) => void) | undefined;
  readonly onCreateMissingDoc?: ((title: string) => void) | undefined;
  readonly onClickTag?: ((tag: string) => void) | undefined;
  readonly compact?: boolean | undefined;
  readonly className?: string | undefined;
}

/**
 * Shared calm object preview card rendered across hover popovers (`WikilinkNodeView`,
 * `MarkdownComponents`, `OutlineHoverPreviewCard`, `BacklinksPanel`) and dual-column
 * `@`/`[[` trigger menus (`FloatingTriggerMenu`).
 */
export function DocumentHoverPreviewCard({
  doc,
  space,
  missingTargetTitle,
  onOpenDocument,
  onCreateMissingDoc,
  onClickTag,
  compact = false,
  className,
}: DocumentHoverPreviewCardProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { locale } = useInkadeLocale();

  if (!doc) {
    const missingLabel = missingTargetTitle?.trim() || t("common.untitled");
    return (
      <div className={cn("flex w-full min-w-0 flex-col gap-2", className)} data-slot="doc-hover-preview">
        <p className="text-xs leading-relaxed text-muted-foreground">
          {t("reader.missingDocHint", { title: missingLabel })}
        </p>
        {onCreateMissingDoc && (
          <div>
            <Button
              onClick={() => onCreateMissingDoc(missingLabel)}
              size="xs"
              type="button"
              variant="outline"
            >
              <FileAddIcon className="size-3.5" />
              {t("reader.createMissingDoc")}
            </Button>
          </div>
        )}
      </div>
    );
  }

  const kindLabels: Readonly<Record<DocumentKind, string>> = {
    outline: t("common.kindOutline"),
    article: t("common.kindArticle"),
    clip: t("common.kindClip"),
  };

  const displayTitle = resolveDocumentDisplayTitle(doc, t("common.untitled"));
  const updatedLabel = doc.updatedAt
    ? formatRelativeTime(doc.updatedAt, { locale, maxRelativeDays: 30 })
    : "";
  const rawExcerpt = doc.excerpt?.trim() ?? "";
  const normalizedTitle = displayTitle.trim().replace(/\s+/g, " ").toLowerCase();
  const normalizedExcerpt = rawExcerpt
    .replace(/^#+\s+/, "")
    .trim()
    .replace(/\s+/g, " ")
    .toLowerCase();
  const distinctExcerpt =
    rawExcerpt.length > 0 && normalizedExcerpt !== normalizedTitle ? rawExcerpt : "";

  return (
    <div className={cn("flex w-full min-w-0 flex-col gap-2", className)} data-slot="doc-hover-preview">
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <Badge className="shrink-0" size="sm" variant="secondary">
            <DocumentKindIcon kind={doc.kind} size="xs" />
            <span>{kindLabels[doc.kind]}</span>
          </Badge>
          {space && (
            <span className="inline-flex min-w-0 items-center gap-1 text-[11px] text-muted-foreground">
              <SpaceIcon color={space.color} icon={space.icon} size="xs" />
              <span className="truncate">{space.name}</span>
            </span>
          )}
        </div>
        {updatedLabel && (
          <span className="shrink-0 text-[10.5px] text-muted-foreground tabular-nums">
            {updatedLabel}
          </span>
        )}
      </div>

      <p className="text-sm leading-snug font-semibold text-foreground [overflow-wrap:anywhere]">
        {displayTitle}
      </p>

      {distinctExcerpt ? (
        <div
          className={cn(
            "text-xs leading-relaxed text-muted-foreground",
            compact ? "line-clamp-3" : "line-clamp-4 rounded-md border border-border/60 bg-muted/30 px-2.5 py-2",
          )}
        >
          <InkadeInlineMarkdown compact hideTags text={distinctExcerpt} />
        </div>
      ) : !rawExcerpt ? (
        <p className="text-xs italic text-muted-foreground">{t("outline.noExcerpt")}</p>
      ) : null}

      {doc.tags && doc.tags.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {doc.tags.slice(0, 4).map((tag) => (
            <TagPill
              key={tag}
              onClick={onClickTag ? () => onClickTag(tag) : undefined}
              size="sm"
              tag={tag}
            />
          ))}
        </div>
      )}

      {onOpenDocument && (
        <div className="flex justify-end pt-0.5">
          <Button
            onClick={(e) => {
              e.stopPropagation();
              onOpenDocument(doc.id, e);
            }}
            size="xs"
            type="button"
            variant="outline"
          >
            <SquareTopDownIcon className="size-3.5" />
            {t("reader.openDocumentAction")}
          </Button>
        </div>
      )}
    </div>
  );
}
