import { formatRelativeTime, type DocumentId, type DocumentSummary } from "@inkade/core";
import { useInkadeLocale, useInkadeTranslation } from "@inkade/i18n";
import {
  Badge,
  Button,
  Card,
  CardContent,
  Checkbox,
  cn,
  DocumentKindIcon,
  SpaceColorBadge,
  TagList,
} from "@inkade/ui";
import { Columns2Icon, PinIcon, PinOffIcon } from "@inkade/ui/icons";
import type React from "react";
import { ClipCoverThumbnail, ClipFavicon } from "../../shared/clip-media.tsx";
import { EntityContextMenu, type EntityContextMenuEntry } from "../../shell/EntityContextMenu.tsx";
import type { LibraryCardViewModel, LibraryGridCardTone } from "../document-presenters.ts";
import { DocAdeBadge } from "../LibrarySharedControls.tsx";
import type { LibraryDisplayOptions } from "../types.ts";

const GRID_CARD_TONE_CLASSES: Readonly<Record<LibraryGridCardTone, string | false>> = {
  bulk: "border-primary/55 bg-surface-active",
  cursor: "border-primary/60 ring-1 ring-primary/30",
  unread: "border-primary/35 bg-brand-subtle/20",
  default: false,
};

export interface LibraryGridCardProps {
  readonly card: LibraryCardViewModel;
  readonly isBulkSelected: boolean;
  readonly hasAnyBulkSelected: boolean;
  readonly isCompact: boolean;
  readonly isLgUp: boolean;
  readonly displayOptions: LibraryDisplayOptions;
  readonly kindLabel: string;
  readonly onOpen: (doc: DocumentSummary, event: React.MouseEvent<HTMLElement>) => void;
  readonly onToggleSelection: (docId: DocumentId) => void;
  readonly onTogglePin: (docId: DocumentId, pinned: boolean) => void;
  readonly onSplit: (doc: DocumentSummary) => void;
  readonly registerRef: (docId: DocumentId, el: HTMLElement | null) => void;
  /** Shared document context menu (open/split/tags/pin/print/export/share/trash). */
  readonly contextMenuItems?: readonly EntityContextMenuEntry[] | undefined;
}

function LibraryGridCardHeader({
  doc,
  isBulkSelected,
  hasAnyBulkSelected,
  isLgUp,
  onToggleSelection,
  onTogglePin,
  onSplit,
}: {
  readonly doc: DocumentSummary;
  readonly isBulkSelected: boolean;
  readonly hasAnyBulkSelected: boolean;
  readonly isLgUp: boolean;
  readonly onToggleSelection: (docId: DocumentId) => void;
  readonly onTogglePin: (docId: DocumentId, pinned: boolean) => void;
  readonly onSplit: (doc: DocumentSummary) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();

  return (
    <div className="flex items-start justify-between gap-2">
      <div className="flex min-w-0 flex-1 items-start gap-2">
        <div
          className="relative mt-0.5 flex size-4 shrink-0 items-center justify-center"
          onClick={(e) => e.stopPropagation()}
        >
          <span
            className={cn(
              "transition-opacity",
              hasAnyBulkSelected || isBulkSelected ? "opacity-0" : "opacity-100 group-hover:opacity-0",
            )}
          >
            <DocumentKindIcon kind={doc.kind} size="sm" />
          </span>
          <span
            className={cn(
              "absolute inset-0 flex items-center justify-center transition-opacity",
              hasAnyBulkSelected || isBulkSelected
                ? "opacity-100"
                : "pointer-events-none opacity-0 group-hover:pointer-events-auto group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100 [@media(hover:none)]:pointer-events-auto [@media(hover:none)]:opacity-100",
            )}
          >
            <Checkbox
              aria-label={t("library.selectItemAria", { title: doc.title })}
              checked={isBulkSelected}
              onCheckedChange={() => onToggleSelection(doc.id)}
            />
          </span>
        </div>
        <h2 className="line-clamp-2 min-w-0 flex-1 break-words [overflow-wrap:anywhere] text-sm font-semibold leading-snug text-foreground">
          {doc.title}
        </h2>
      </div>

      <div className="flex shrink-0 items-center gap-1" onClick={(e) => e.stopPropagation()}>
        {doc.unreadAgentUpdate && (
          <>
            <span
              aria-hidden="true"
              className="size-2 rounded-full bg-primary animate-pulse"
              title={t("library.unreadAgentUpdate")}
            />
            <span className="sr-only">{t("library.unreadAgentUpdate")}</span>
          </>
        )}
        <Button
          aria-label={doc.pinned ? t("library.unpinAction") : t("library.pinAction")}
          className={cn("group/pin", !doc.pinned && "opacity-0 transition-opacity group-hover:opacity-100")}
          onClick={() => onTogglePin(doc.id, !doc.pinned)}
          size="icon-xs"
          title={doc.pinned ? t("library.unpinAction") : t("library.pinAction")}
          variant="ghost"
        >
          {doc.pinned ? (
            <>
              <PinIcon className="text-amber-500 dark:text-warning group-hover/pin:hidden" />
              <PinOffIcon className="hidden text-amber-500 dark:text-warning group-hover/pin:block" />
            </>
          ) : (
            <PinIcon className="text-muted-foreground" />
          )}
        </Button>
        {isLgUp && (
          <Button
            aria-label={t("library.openInSplitPane")}
            className="opacity-0 transition-opacity group-hover:opacity-100"
            onClick={() => onSplit(doc)}
            size="icon-xs"
            title={t("library.openInSplitPane")}
            variant="ghost"
          >
            <Columns2Icon />
          </Button>
        )}
      </div>
    </div>
  );
}

function LibraryGridCardFooter({
  card,
  isCompact,
  displayOptions,
  kindLabel,
}: {
  readonly card: LibraryCardViewModel;
  readonly isCompact: boolean;
  readonly displayOptions: LibraryDisplayOptions;
  readonly kindLabel: string;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { locale } = useInkadeLocale();
  const { doc, space, adeSummary, propsInfo, cardProperties } = card;

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <span className="inline-flex max-w-36 items-center gap-1 text-[11px] font-medium text-foreground/80">
            <SpaceColorBadge color={space?.color} size="sm" />
            <span className="truncate">{space?.name ?? kindLabel}</span>
          </span>

          {displayOptions.showProperties && propsInfo.sourceDomain && (
            <span
              className="inline-flex min-w-0 max-w-36 items-center gap-1.5 text-[11px] text-muted-foreground"
              title={t("library.sourceDomainAria", { domain: propsInfo.sourceDomain })}
            >
              <ClipFavicon
                className="size-3.5"
                domain={propsInfo.sourceDomain}
                faviconUrl={propsInfo.faviconUrl}
              />
              <span className="truncate">{propsInfo.sourceDomain}</span>
            </span>
          )}

          {displayOptions.showProperties && propsInfo.primaryStatus && (
            <Badge size="sm" variant="secondary">
              {propsInfo.primaryStatus}
            </Badge>
          )}

          {displayOptions.showProperties &&
            cardProperties.map((prop) => (
              <Badge key={prop.key} size="sm" variant="outline">
                <span className="text-muted-foreground">
                  {prop.labelKey ? t(prop.labelKey) : prop.key}
                </span>
                <span>{prop.displayValue}</span>
              </Badge>
            ))}

          {displayOptions.showAdeBadge && <DocAdeBadge summary={adeSummary} />}
        </div>

        <span
          className="shrink-0 font-mono text-[11px] text-muted-foreground tabular-nums"
          title={doc.updatedAt}
        >
          {formatRelativeTime(doc.updatedAt, { locale })}
        </span>
      </div>

      {displayOptions.showTags && doc.tags.length > 0 && (
        <div className={cn("border-t border-border/60", isCompact ? "pt-2" : "pt-2.5")}>
          <TagList
            className="min-w-0 flex-1"
            emptyFallback={<span />}
            formatOverflow={(count) => t("library.moreTagsCount", { count })}
            maxFallbackVisible={3}
            size="sm"
            tags={doc.tags}
          />
        </div>
      )}
    </div>
  );
}

export function LibraryGridCard({
  card,
  isBulkSelected,
  hasAnyBulkSelected,
  isCompact,
  isLgUp,
  displayOptions,
  kindLabel,
  onOpen,
  onToggleSelection,
  onTogglePin,
  onSplit,
  registerRef,
  contextMenuItems = [],
}: LibraryGridCardProps): React.ReactElement {
  const { doc, propsInfo, excerpt, gridCardTone } = card;

  return (
    <EntityContextMenu items={contextMenuItems}>
    <Card
      className={cn(
        "group cursor-pointer p-0 bg-card transition-colors duration-[var(--duration-quick)] hover:border-foreground/25 hover:bg-accent/25",
        GRID_CARD_TONE_CLASSES[gridCardTone],
      )}
      onClick={(e) => onOpen(doc, e)}
      ref={(el) => registerRef(doc.id, el)}
    >
      <CardContent
        className={cn("flex h-full flex-col justify-between", isCompact ? "gap-2 p-3" : "gap-2.5 p-4")}
      >
        <div className="flex flex-col gap-2">
          <LibraryGridCardHeader
            doc={doc}
            hasAnyBulkSelected={hasAnyBulkSelected}
            isBulkSelected={isBulkSelected}
            isLgUp={isLgUp}
            onSplit={onSplit}
            onTogglePin={onTogglePin}
            onToggleSelection={onToggleSelection}
          />
          {doc.kind === "clip" && propsInfo.coverImageUrl && (
            <ClipCoverThumbnail coverImageUrl={propsInfo.coverImageUrl} />
          )}
          {displayOptions.showExcerpt && excerpt && (
            <p className="line-clamp-3 break-words [overflow-wrap:anywhere] text-xs leading-relaxed text-muted-foreground">
              {excerpt}
            </p>
          )}
        </div>

        <LibraryGridCardFooter
          card={card}
          displayOptions={displayOptions}
          isCompact={isCompact}
          kindLabel={kindLabel}
        />
      </CardContent>
    </Card>
    </EntityContextMenu>
  );
}
