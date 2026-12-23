import type { DocumentId } from "@inkade/core";
import { useInkadeLocale, useInkadeTranslation } from "@inkade/i18n";
import {
  Button,
  Checkbox,
  cn,
  DocumentKindIcon,
  SpaceColorBadge,
  StatusDot,
  TagList,
} from "@inkade/ui";
import { PinIcon, SidebarRightIcon } from "@inkade/ui/icons";
import type React from "react";
import { useShiftClickCapture } from "../../../lib/selection-range.ts";
import { ClipFavicon } from "../../shared/clip-media.tsx";
import { formatTimestamp } from "../../shell/dates.ts";
import { EntityContextMenu } from "../../shell/EntityContextMenu.tsx";
import type { EntityContextMenuEntry } from "../../shell/EntityContextMenu.tsx";
import { MasterListRow } from "../../shell/MasterListPane.tsx";
import { useAppNavigation } from "../../shell/navigation.ts";
import { formatLibraryCompactDate, type AdeSummary, type LibraryCardViewModel } from "../document-presenters.ts";
import type { LibraryDisplayOptions } from "../types.ts";

export interface LibraryListRowItemProps {
  readonly card: LibraryCardViewModel;
  readonly virtualIndex: number;
  readonly virtualStart: number;
  readonly isCompact: boolean;
  readonly isBulkSelected: boolean;
  readonly hasAnyBulkSelected: boolean;
  readonly displayOptions: LibraryDisplayOptions;
  readonly rowRef: (el: HTMLDivElement | null) => void;
  readonly onSelectRow: (event: React.MouseEvent<HTMLElement>) => void;
  readonly onToggleSelection: (docId: DocumentId, shiftKey?: boolean) => void;
  /** Full 15-handler document context menu entries built by `useLibraryDocRowActions`. */
  readonly contextMenuItems: readonly EntityContextMenuEntry[];
}

function LibraryAdeAttentionDot({
  summary,
}: {
  readonly summary: AdeSummary | null;
}): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  if (!summary) return null;
  const hasWaiting = summary.waitingCount > 0;
  const hasFailed = summary.failedCount > 0;
  if (!hasWaiting && !hasFailed) return null;
  let label: string;
  if (hasWaiting && hasFailed) {
    label = t("library.adeAttentionTooltip", {
      waiting: summary.waitingCount,
      failed: summary.failedCount,
    });
  } else if (hasWaiting) {
    label = t("library.adeWaitingCount", { count: summary.waitingCount });
  } else {
    label = t("library.adeFailedCount", { count: summary.failedCount });
  }
  return (
    <StatusDot
      aria-label={label}
      data-testid="library-row-ade-attention-dot"
      size="xs"
      title={label}
      tone={hasWaiting ? "warning" : "danger"}
    />
  );
}

function LibraryListRowTrailingMeta({
  card,
  displayOptions,
}: {
  readonly card: LibraryCardViewModel;
  readonly displayOptions: LibraryDisplayOptions;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { locale } = useInkadeLocale();
  const { doc, space, adeSummary, propsInfo } = card;

  return (
    <div className="flex shrink-0 items-center gap-1.5 text-[11px] text-muted-foreground transition-opacity group-hover/row:opacity-0 group-focus-within/row:opacity-0 [@media(hover:none)]:opacity-100">
      {displayOptions.showAdeBadge && <LibraryAdeAttentionDot summary={adeSummary} />}
      {displayOptions.showProperties && propsInfo.sourceDomain ? (
        <span
          className="hidden items-center gap-1 sm:inline-flex"
          title={t("library.sourceDomainAria", { domain: propsInfo.sourceDomain })}
        >
          <ClipFavicon className="size-3" domain={propsInfo.sourceDomain} faviconUrl={propsInfo.faviconUrl} />
        </span>
      ) : null}
      <span title={space?.name ?? undefined}>
        <SpaceColorBadge color={space?.color} size="sm" />
      </span>
      <span
        className="shrink-0 font-mono tabular-nums"
        title={formatTimestamp(doc.updatedAt, { variant: "local-full", locale })}
      >
        {formatLibraryCompactDate(doc.updatedAt, Date.now(), locale)}
      </span>
    </div>
  );
}

/**
 * Linear-grade high-signal document row: one primary axis
 * `[hover checkbox] [muted kind icon] [title + pin + tags] … [attention dot?] [space dot] [short date]`
 * with a zero-width hover peek overlay and optional single excerpt line.
 */
export function LibraryListRowItem({
  card,
  virtualIndex,
  virtualStart,
  isCompact,
  isBulkSelected,
  hasAnyBulkSelected,
  displayOptions,
  rowRef,
  onSelectRow,
  onToggleSelection,
  contextMenuItems,
}: LibraryListRowItemProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const navigation = useAppNavigation();
  const shiftClick = useShiftClickCapture();
  const { doc, excerpt, listRowTone, isListSelected } = card;
  const showCheckbox = hasAnyBulkSelected || isBulkSelected;

  const handleRowClick = (event: React.MouseEvent<HTMLElement>): void => {
    if (event.shiftKey) {
      event.preventDefault();
      onToggleSelection(doc.id, true);
      return;
    }
    if (event.altKey) {
      event.preventDefault();
      navigation.openSidePeek(doc.id);
      return;
    }
    onSelectRow(event);
  };

  return (
    <EntityContextMenu items={contextMenuItems}>
      <MasterListRow
        as="div"
        className={cn("group/row absolute top-0 left-0 cursor-pointer @container/row", isCompact && "gap-0.5 py-1")}
        data-index={virtualIndex}
        onClick={handleRowClick}
        density={isCompact ? "compact" : "default"}
        elementRef={rowRef}
        selected={isListSelected}
        style={{ transform: `translateY(${virtualStart}px)` }}
        tone={listRowTone}
      >
        <div className="relative flex min-w-0 items-center gap-2">
          <span className="relative flex size-4 shrink-0 items-center justify-center">
            <span
              className={cn(
                "flex items-center justify-center transition-opacity",
                showCheckbox
                  ? "opacity-0"
                  : "opacity-100 group-hover/row:opacity-0 group-focus-within/row:opacity-0",
              )}
            >
              <DocumentKindIcon
                className="text-muted-foreground dark:text-muted-foreground"
                kind={doc.kind}
                size="xs"
              />
            </span>
            <span
              className={cn(
                "absolute inset-0 flex items-center justify-center transition-opacity",
                showCheckbox
                  ? "opacity-100"
                  : "pointer-events-none opacity-0 group-hover/row:pointer-events-auto group-hover/row:opacity-100 focus-within:pointer-events-auto focus-within:opacity-100 group-focus-within/row:pointer-events-auto group-focus-within/row:opacity-100",
              )}
              onClick={(event) => event.stopPropagation()}
              onClickCapture={shiftClick.onClickCapture}
            >
              <Checkbox
                aria-label={t("library.selectItemAria", { title: doc.title })}
                checked={isBulkSelected}
                onCheckedChange={() => onToggleSelection(doc.id, shiftClick.consumeShiftKey())}
              />
            </span>
          </span>

          <div className="flex min-w-0 flex-1 items-center gap-2">
            <button
              className="inline-flex min-w-0 max-w-full cursor-pointer items-center gap-1.5 text-left text-sm font-medium text-foreground focus-visible:outline-none focus-visible:underline"
              data-library-row-doc={doc.id}
              onClick={(event) => {
                event.stopPropagation();
                handleRowClick(event);
              }}
              title={doc.title}
              type="button"
            >
              {doc.unreadAgentUpdate && (
                <StatusDot size="xs" title={t("library.unreadAgentUpdate")} tone="primary" />
              )}
              <span className="min-w-0 truncate">{doc.title}</span>
              {doc.pinned && (
                <PinIcon
                  aria-label={t("library.pinnedFilterBadge")}
                  className="size-3 shrink-0 text-amber-500 dark:text-warning"
                />
              )}
            </button>
            {displayOptions.showTags && doc.tags.length > 0 ? (
              <span
                className="hidden min-w-0 max-w-48 shrink-0 @[440px]/row:flex"
                onClick={(event) => event.stopPropagation()}
              >
                <TagList
                  className="min-w-0 w-full"
                  formatOverflow={(count) => t("library.moreTagsCount", { count })}
                  maxFallbackVisible={2}
                  size="sm"
                  tags={doc.tags}
                />
              </span>
            ) : null}
          </div>

          <LibraryListRowTrailingMeta card={card} displayOptions={displayOptions} />
          <div
            className="pointer-events-none absolute right-0 top-1/2 z-10 flex -translate-y-1/2 items-center bg-gradient-to-l from-background via-background/95 to-transparent pl-6 opacity-0 transition-opacity group-hover/row:pointer-events-auto group-hover/row:opacity-100 group-focus-within/row:pointer-events-auto group-focus-within/row:opacity-100 focus-within:pointer-events-auto focus-within:opacity-100 [@media(hover:none)]:pointer-events-auto [@media(hover:none)]:static [@media(hover:none)]:translate-y-0 [@media(hover:none)]:bg-none [@media(hover:none)]:pl-0 [@media(hover:none)]:opacity-100"
            onClick={(event) => event.stopPropagation()}
          >
            <Button
              aria-label={t("document.openInSidePeek")}
              data-testid={`library-list-row-peek-${doc.id}`}
              onClick={(event) => {
                event.stopPropagation();
                navigation.openSidePeek(doc.id);
              }}
              size="icon-xs"
              title={t("document.openInSidePeek")}
              type="button"
              variant="ghost"
            >
              <SidebarRightIcon className="size-3" />
            </Button>
          </div>
        </div>

        {displayOptions.showExcerpt && excerpt ? (
          <p
            className={cn(
              "line-clamp-1 pl-6 text-muted-foreground",
              isCompact ? "text-[11px] leading-snug" : "text-xs leading-relaxed",
            )}
          >
            {excerpt}
          </p>
        ) : null}
      </MasterListRow>
    </EntityContextMenu>
  );
}
