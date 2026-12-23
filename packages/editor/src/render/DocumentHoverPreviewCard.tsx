"use client";

import { formatRelativeTime, resolveDocumentDisplayTitle } from "@inkade/core/pure";
import type { DocumentKind, DocumentStatus, Space } from "@inkade/core";
import { useInkadeLocale, useInkadeTranslation } from "@inkade/i18n";
import { isSemanticHue } from "@inkade/ui";
import {
  Badge,
  Button,
  cn,
  DocumentKindIcon,
  PreviewCardPopup,
  SpaceIcon,
  TagPill,
} from "@inkade/ui";
import { ExternalLinkIcon, FilePlusIcon, SidebarRightIcon } from "@inkade/ui/icons";
import type React from "react";
import { formatDocumentKindLabel } from "../core/document-kind-labels.ts";
import type { TagColorResolver } from "../core/editor-surface-context.tsx";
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
  readonly icon?: string | null | undefined;
  readonly docStatus?: DocumentStatus | null | undefined;
}

export interface DocumentHoverPreviewCardProps {
  readonly doc?: DocumentHoverPreviewDoc | null | undefined;
  readonly space?: Pick<Space, "id" | "name" | "color" | "icon"> | null | undefined;
  readonly missingTargetTitle?: string | undefined;
  readonly onOpenDocument?: ((docId: string, event?: React.MouseEvent) => void) | undefined;
  readonly onSidePeek?: ((event?: React.MouseEvent) => void) | undefined;
  readonly onCreateMissingDoc?: ((title: string) => void) | undefined;
  readonly onClickTag?: ((tag: string) => void) | undefined;
  readonly resolveTagColor?: TagColorResolver | undefined;
  readonly compact?: boolean | undefined;
  readonly className?: string | undefined;
}

export interface DocumentHoverPreviewPopupProps extends DocumentHoverPreviewCardProps {
  readonly align?: React.ComponentProps<typeof PreviewCardPopup>["align"] | undefined;
  readonly side?: React.ComponentProps<typeof PreviewCardPopup>["side"] | undefined;
  readonly sideOffset?: number | undefined;
  readonly popupClassName?: string | undefined;
}

const DOC_STATUS_BADGE_MAP: Readonly<
  Record<
    DocumentStatus,
    {
      readonly key:
        | "document.statusDraft"
        | "document.statusActive"
        | "document.statusEvergreen"
        | "document.statusArchived";
      readonly variant: "outline" | "info" | "success" | "secondary";
    }
  >
> = {
  draft: { key: "document.statusDraft", variant: "outline" },
  active: { key: "document.statusActive", variant: "info" },
  evergreen: { key: "document.statusEvergreen", variant: "success" },
  archived: { key: "document.statusArchived", variant: "secondary" },
} as const;

/**
 * Shared calm object preview card rendered across hover popovers (`WikilinkNodeView`,
 * `MarkdownComponents`, `OutlineHoverPreviewCard`, `UnlinkedMentionsSection`, `BacklinksPanel`)
 * and dual-column `@`/`[[` trigger menus (`FloatingTriggerMenu`).
 */
export function DocumentHoverPreviewCard({
  doc,
  space,
  missingTargetTitle,
  onOpenDocument,
  onSidePeek,
  onCreateMissingDoc,
  onClickTag,
  resolveTagColor,
  compact = false,
  className,
}: DocumentHoverPreviewCardProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { locale } = useInkadeLocale();

  if (!doc) {
    const missingLabel = missingTargetTitle?.trim() || t("common.untitled");
    return (
      <div
        className={cn("flex w-full min-w-0 flex-col", compact ? "gap-1.5" : "gap-2", className)}
        data-compact={compact ? "true" : undefined}
        data-slot="doc-hover-preview"
      >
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
              <FilePlusIcon className="size-3.5" />
              {t("reader.createMissingDoc")}
            </Button>
          </div>
        )}
      </div>
    );
  }

  const displayTitle = resolveDocumentDisplayTitle(doc, t("common.untitled"));
  const icon = typeof doc.icon === "string" && doc.icon.trim() ? doc.icon.trim() : null;
  const statusMeta = doc.docStatus ? DOC_STATUS_BADGE_MAP[doc.docStatus] : null;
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
    <div
      className={cn("flex w-full min-w-0 flex-col", compact ? "gap-1.5" : "gap-2", className)}
      data-compact={compact ? "true" : undefined}
      data-slot="doc-hover-preview"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <span className="inline-flex shrink-0 items-center gap-1 text-[11px] font-medium leading-none text-muted-foreground">
            <DocumentKindIcon className="size-3" kind={doc.kind} size="xs" />
            <span>{formatDocumentKindLabel(doc.kind, t)}</span>
          </span>
          {statusMeta && (
            <Badge className="shrink-0" size="sm" variant={statusMeta.variant}>
              {t(statusMeta.key)}
            </Badge>
          )}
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

      <p
        className={cn(
          "flex items-center gap-1.5 leading-snug font-semibold text-foreground [overflow-wrap:anywhere]",
          compact ? "text-[13px]" : "text-sm",
        )}
      >
        {icon && (
          <span aria-hidden="true" className="shrink-0">
            {icon}
          </span>
        )}
        <span>{displayTitle}</span>
      </p>

      {distinctExcerpt ? (
        <div
          className={cn(
            "text-xs leading-relaxed text-muted-foreground",
            compact ? "line-clamp-2" : "line-clamp-3",
          )}
        >
          <InkadeInlineMarkdown compact hideTags text={distinctExcerpt} />
        </div>
      ) : !rawExcerpt ? (
        <p className="text-xs italic text-muted-foreground">{t("outline.noExcerpt")}</p>
      ) : null}

      {doc.tags && doc.tags.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {doc.tags.slice(0, 3).map((tag) => {
            const rawColor = resolveTagColor?.(tag);
            const tagColor = isSemanticHue(rawColor) ? rawColor : undefined;
            return (
              <TagPill
                color={tagColor}
                key={tag}
                onClick={onClickTag ? () => onClickTag(tag) : undefined}
                size="sm"
                tag={tag}
              />
            );
          })}
        </div>
      )}

      {(onSidePeek || onOpenDocument) && (
        <div
          className={cn(
            "flex items-center justify-end gap-1 border-t border-border/45",
            compact ? "pt-1" : "pt-1.5",
          )}
        >
          {onSidePeek && (
            <Button
              data-side-peek="true"
              onClick={(e) => {
                e.stopPropagation();
                onSidePeek(e);
              }}
              size="xs"
              type="button"
              variant="ghost"
            >
              <SidebarRightIcon className="size-3.5" />
              {t("document.openInSidePeek")}
            </Button>
          )}
          {onOpenDocument && (
            <Button
              onClick={(e) => {
                e.stopPropagation();
                onOpenDocument(doc.id, e);
              }}
              size="xs"
              type="button"
              variant="ghost"
            >
              <ExternalLinkIcon className="size-3.5" />
              {t("reader.openDocumentAction")}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * Single-source-of-truth floating preview popup wrapping `PreviewCardPopup` and
 * `DocumentHoverPreviewCard` with uniform dimensions and balanced bottom spacing.
 */
export function DocumentHoverPreviewPopup({
  align = "start",
  side,
  sideOffset,
  popupClassName,
  compact = false,
  ...cardProps
}: DocumentHoverPreviewPopupProps): React.ReactElement {
  return (
    <PreviewCardPopup
      align={align}
      className={cn(
        "not-typeset flex-col",
        compact ? "w-72 gap-1.5 p-2.5 pb-2" : "w-80 gap-2 p-3 pb-2.5",
        popupClassName,
      )}
      side={side}
      sideOffset={sideOffset}
    >
      <DocumentHoverPreviewCard compact={compact} {...cardProps} />
    </PreviewCardPopup>
  );
}
