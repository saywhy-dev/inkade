import { formatRelativeTime, type DocumentId } from "@inkade/core";
import { useInkadeLocale, useInkadeTranslation } from "@inkade/i18n";
import {
  Checkbox,
  cn,
  DocumentKindIcon,
  SpaceColorBadge,
  TagList,
} from "@inkade/ui";
import { PinIcon } from "@inkade/ui/icons";
import type React from "react";
import { ClipFavicon } from "../../shared/clip-media.tsx";
import { EntityContextMenu } from "../../shell/EntityContextMenu.tsx";
import type { EntityContextMenuEntry } from "../../shell/EntityContextMenu.tsx";
import { MasterListRow } from "../../shell/MasterListPane.tsx";
import type { LibraryCardViewModel } from "../document-presenters.ts";
import { DocAdeBadge } from "../LibrarySharedControls.tsx";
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
  readonly onToggleSelection: (docId: DocumentId) => void;
  /** Full 15-handler document context menu entries built by `useLibraryDocRowActions`. */
  readonly contextMenuItems: readonly EntityContextMenuEntry[];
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
    <div className="flex shrink-0 items-center gap-1.5 text-[11px] text-muted-foreground">
      {displayOptions.showAdeBadge && <DocAdeBadge summary={adeSummary} />}
      {displayOptions.showProperties && propsInfo.sourceDomain ? (
        <span
          className="hidden items-center gap-1 sm:inline-flex"
          title={t("library.sourceDomainAria", { domain: propsInfo.sourceDomain })}
        >
          <ClipFavicon className="size-3" domain={propsInfo.sourceDomain} faviconUrl={propsInfo.faviconUrl} />
        </span>
      ) : null}
      {displayOptions.showTags && doc.tags.length > 0 ? (
        <TagList
          className="hidden min-w-0 max-w-40 md:flex"
          formatOverflow={(count) => t("library.moreTagsCount", { count })}
          maxFallbackVisible={2}
          size="sm"
          tags={doc.tags}
        />
      ) : null}
      <span title={space?.name ?? undefined}>
        <SpaceColorBadge color={space?.color} size="sm" />
      </span>
      <span className="shrink-0 font-mono tabular-nums">
        {formatRelativeTime(doc.updatedAt, { locale })}
      </span>
    </div>
  );
}

/**
 * Linear-grade high-signal document row: one primary axis
 * `[hover checkbox] [kind icon] [title] … [ADE] [tags] [space dot] [updated]`
 * plus an optional single excerpt line. Row-level property actions live exclusively in the
 * right-click menu, never as a floating button strip.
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
  const { doc, excerpt, listRowTone, isListSelected } = card;
  const showCheckbox = hasAnyBulkSelected || isBulkSelected;

  return (
    <EntityContextMenu items={contextMenuItems}>
      <MasterListRow
        as="div"
        className="absolute top-0 left-0"
        data-index={virtualIndex}
        density={isCompact ? "compact" : "default"}
        elementRef={rowRef}
        selected={isListSelected}
        style={{ transform: `translateY(${virtualStart}px)` }}
        tone={listRowTone}
      >
        <div className="flex min-w-0 items-center gap-2">
          <span className="relative flex size-4 shrink-0 items-center justify-center">
            <span
              className={cn(
                "flex items-center justify-center transition-opacity",
                showCheckbox ? "opacity-0" : "opacity-100 group-hover:opacity-0 group-focus-within:opacity-0",
              )}
            >
              <DocumentKindIcon kind={doc.kind} size="xs" />
            </span>
            <span
              className={cn(
                "absolute inset-0 flex items-center justify-center",
                showCheckbox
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
          </span>

          <button
            className="min-w-0 flex-1 cursor-pointer truncate text-left text-sm font-medium text-foreground focus-visible:outline-none focus-visible:underline"
            onClick={onSelectRow}
            title={doc.title}
            type="button"
          >
            {doc.unreadAgentUpdate && (
              <span
                aria-hidden="true"
                className="mr-1.5 inline-block size-1.5 shrink-0 rounded-full bg-primary align-middle"
                title={t("library.unreadAgentUpdate")}
              />
            )}
            {doc.pinned && (
              <PinIcon className="mr-1 inline size-3 align-[-2px] text-amber-500 dark:text-warning" />
            )}
            {doc.title}
          </button>

          <LibraryListRowTrailingMeta card={card} displayOptions={displayOptions} />
        </div>

        {displayOptions.showExcerpt && excerpt ? (
          <p className="line-clamp-1 pl-6 text-xs leading-relaxed text-muted-foreground">{excerpt}</p>
        ) : null}
      </MasterListRow>
    </EntityContextMenu>
  );
}
